import type { RestoredElsewhere } from './cover-elsewhere';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { Role } from '../auth/enums/role.enum';
import { requireSchoolId, requireUserId } from '../common/utils/request-context';
import { todayInZone, zonedTimeToUtc } from '../common/utils/time';
import { recordRead } from '../access-log/access-log';
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { enterGrundschemaWrite } from '../publication/publish-mode';
import { RealtimeService } from '../realtime/realtime.service';
import { pairsStatement, toBoardItem, type PairRow } from './cover-board';
import { asDay, dayDate, localDateOf, schoolTimezone, shiftDay } from './cover-context';
import { lockDaysOfCancelled } from '../calendar/day-lock';
import { decisionsOn, lockLessons, lockTeachers } from './cover-decisions';
import { ABSENCE_OVERLAPS, ABSENCE_SELF_REPORT_OFF, rethrowCoverError } from './cover-errors';
import { CoverService, emptyEffects, merge, undoneDaysIn, unsaid, type CoverEffects, type NoticeReport, type UndoneDays } from './cover.service';
import { passSummaryOf, type PassSummary } from './supervision-board';
import { coversOfAbsence, readPassBoard, type CoverRow } from './supervision-cover-reads';
import { undoCover } from './supervision-cover.service';
import { spansMeet } from '../supervision/pass-days';
import type { CreateAbsenceDto, EndAbsenceDto, ListAbsencesQueryDto, UpdateAbsenceDto } from './dto/cover.dto';
import { TEACHER_ABSENCE_NOT_FOUND } from '../common/problems';

export const ABSENCE_RANGE = 'ABSENCE_RANGE';
export const ABSENCE_TOO_FAR_BACK = 'ABSENCE_TOO_FAR_BACK';
export const ABSENCE_NOT_YOURS = 'ABSENCE_NOT_YOURS';
export const ABSENCE_PERSON = 'ABSENCE_PERSON';
export const ABSENCE_REASON = 'ABSENCE_REASON';
export const ABSENCE_HAS_DECISIONS = 'ABSENCE_HAS_DECISIONS';
export const ABSENCE_HAS_HELD_DECISIONS = 'ABSENCE_HAS_HELD_DECISIONS';
export const ABSENCE_WITHDRAWN = 'ABSENCE_WITHDRAWN';
export const ABSENCE_WITHDRAW_TOO_LATE = 'ABSENCE_WITHDRAW_TOO_LATE';
export const ABSENCE_END = 'ABSENCE_END';

/** The e-mail to the school's administrators when a teacher reports an absence (K6): that it happened, and nothing about it. */
export const ABSENCE_REPORTED_MAIL_SUBJECT = 'A teacher has reported an absence / En lärare har anmält frånvaro';
export const ABSENCE_REPORTED_MAIL_BODY =
  'A teacher has reported an absence. Log in to Rastra timetable to see who it is and whether lessons need cover.\n\n' +
  'En lärare har anmält frånvaro. Logga in i Rastra Schema för att se vem det är och om lektioner behöver täckas.';

/** Half a year of school-local days, inclusive (the CHECK allows the DST hour on top). */
export const MAX_ABSENCE_DAYS = 186;
/** How far back an admin may register an absence. */
export const ADMIN_BACKDATE_DAYS = 30;
/** How long a teacher may take back their own registration once it has started. */
export const SELF_WITHDRAW_MINUTES = 60;

export type AbsencePhase = 'PLANNED' | 'ONGOING' | 'ENDED' | 'WITHDRAWN';

export interface AbsenceView {
  id: string;
  userId: string;
  startsAt: string;
  endsAt: string;
  wholeDays: boolean;
  /** Read only by the admin and the absent teacher (RLS); never anywhere else. */
  reasonId: string | null;
  status: 'ACTIVE' | 'WITHDRAWN';
  phase: AbsencePhase;
  selfReported: boolean;
  createdAt: string;
  counts: { open: number; covered: number; cancelled: number; handled: number; passedOpen: number };
  /** The absent teacher's rastvaktspass over the absence, as the board derives them (20261210090000). */
  passCounts: PassSummary;
}

const ABSENCE_SELECT = {
  id: true,
  userId: true,
  startsAt: true,
  endsAt: true,
  wholeDays: true,
  reasonId: true,
  status: true,
  createdByUserId: true,
  createdAt: true,
} as const;

type AbsenceRow = Prisma.TeacherAbsenceGetPayload<{ select: typeof ABSENCE_SELECT }>;

const BUILTINS = ['SICK', 'CHILD_CARE', 'WORK_TRAVEL', 'PROFESSIONAL_DEVELOPMENT', 'OTHER'] as const;

/**
 * The school's five categories, inserted the first time somebody needs them:
 * an admin listing the reasons or registering an absence, or turning
 * self-report on. Idempotent on the partial unique index; no migration writes
 * them, so a school that never uses the feature has no rows.
 */
export async function ensureDefaultReasons(tx: PrismaClient, schoolId: string): Promise<void> {
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO "TeacherAbsenceReasons" ("schoolId", "builtin", "sortOrder")
    SELECT ${schoolId}::uuid, b::"AbsenceReasonBuiltin", (o * 10)::int
      FROM unnest(${[...BUILTINS]}::text[]) WITH ORDINALITY AS u(b, o)
    ON CONFLICT ("schoolId", "builtin") WHERE "builtin" IS NOT NULL DO NOTHING`);
}

/**
 * Teacher absences (20261012090000): register, list, edit, end early,
 * withdraw. Admins do all of it; a teacher, for themself only and only when
 * the school allows self-report — and the database decides that too (RLS and
 * the guard trigger), this service only answers first and more clearly.
 *
 * The REASON is in the list response alone, which RLS gives to the admin and
 * the absent teacher. No notice, broadcast, log line or board row carries it;
 * logs carry absence and lesson ids.
 */
@Injectable()
export class TeacherAbsencesService {
  private readonly logger = new Logger(TeacherAbsencesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly notifications: NotificationsService,
    private readonly cover: CoverService,
  ) {}

  async list(query: ListAbsencesQueryDto, user: AuthenticatedUser): Promise<AbsenceView[]> {
    const schoolId = requireSchoolId(user);
    const now = this.cover.now();
    return this.prisma.withRls(user, async (tx) => {
      const timezone = await schoolTimezone(tx, schoolId);
      const includeEnded = query.includeEnded === 'true';
      // Current and coming by default; with includeEnded, ended and
      // withdrawn ones too. from/to narrow to absences touching those days.
      const after = [
        includeEnded ? null : now,
        query.from ? zonedTimeToUtc(query.from, '00:00', timezone) : null,
      ].filter((value): value is Date => value !== null);
      const where: Prisma.TeacherAbsenceWhereInput = {
        ...(query.userId ? { userId: query.userId } : {}),
        ...(includeEnded ? {} : { status: 'ACTIVE' as const }),
        ...(after.length > 0 ? { endsAt: { gt: new Date(Math.max(...after.map((value) => value.getTime()))) } } : {}),
        ...(query.to ? { startsAt: { lt: zonedTimeToUtc(shiftDay(query.to, 1), '00:00', timezone) } } : {}),
      };
      const rows = await tx.teacherAbsence.findMany({ where, select: ABSENCE_SELECT, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }] });
      const active = rows.filter((row) => row.status === 'ACTIVE');
      const counts = await this.countsOf(tx, schoolId, active.map((row) => row.id), now);
      const passCounts = await this.passCountsOf(tx, active, timezone, now);
      // When a colleague is away, and why: STAFF_ABSENCES in the läslogg. A
      // teacher's own absences are their own (left out by the log).
      await recordRead(tx, 'STAFF_ABSENCES', rows.map((row) => row.userId), user.channel);
      return rows.map((row) => viewOf(row, now, counts.get(row.id), passCounts.get(row.id)));
    });
  }

  async create(dto: CreateAbsenceDto, user: AuthenticatedUser): Promise<AbsenceView> {
    const schoolId = requireSchoolId(user);
    const me = requireUserId(user);
    const isAdmin = user.role === Role.SCHOOL_ADMIN;
    if (!isAdmin && dto.userId !== me) {
      throw new ForbiddenException({ message: 'En lärare registrerar bara sin egen frånvaro.', code: ABSENCE_NOT_YOURS });
    }
    const now = this.cover.now();
    const row = await this.write(user, async (tx) => {
      const timezone = await schoolTimezone(tx, schoolId);
      if (isAdmin) {
        await ensureDefaultReasons(tx, schoolId);
      } else {
        const settings = await tx.coverSettings.findUnique({ where: { schoolId }, select: { teacherSelfReport: true } });
        if (!settings?.teacherSelfReport) throw selfReportOff();
      }
      const person = await tx.user.findUnique({ where: { id: dto.userId }, select: { id: true, role: true, isActive: true } });
      if (!person || !person.isActive || (person.role !== 'TEACHER' && person.role !== 'SCHOOL_ADMIN')) {
        throw new BadRequestException({ message: 'userId: frånvaro registreras för en aktiv lärare.', code: ABSENCE_PERSON });
      }
      await this.checkReason(tx, dto.reasonId ?? null);
      const period = periodOf(
        { from: dto.from, to: dto.to, startTime: dto.startTime ?? null, endTime: dto.endTime ?? null },
        timezone,
      );
      const today = asDay(todayInZone(timezone, now));
      if (isAdmin && dto.from < shiftDay(today, -ADMIN_BACKDATE_DAYS)) throw tooFarBack();
      if (!isAdmin && dto.from < today) {
        throw new BadRequestException({ message: 'from: en lärare anmäler frånvaro från i dag.', code: ABSENCE_TOO_FAR_BACK });
      }
      await lockTeachers(tx, [dto.userId]);
      await this.refuseOverlap(tx, dto.userId, period, null);
      return tx.teacherAbsence.create({
        data: {
          schoolId,
          userId: dto.userId,
          startsAt: period.startsAt,
          endsAt: period.endsAt,
          wholeDays: period.wholeDays,
          reasonId: dto.reasonId ?? null,
          createdByUserId: me,
        },
        select: ABSENCE_SELECT,
      });
    });
    this.logger.log(`Absence registered [absence=${row.id}]`);
    // A person's own report, a teacher's or an administrator's; a registration of somebody else's tells nobody.
    if (dto.userId === me) await this.tellAdmins(user, row);
    await this.boardChanged(user, row.startsAt, row.endsAt);
    return viewOf(row, now, undefined);
  }

  async update(id: string, dto: UpdateAbsenceDto, user: AuthenticatedUser): Promise<AbsenceView & UndoneDays & RestoredElsewhere & Partial<NoticeReport>> {
    const schoolId = requireSchoolId(user);
    const now = this.cover.now();
    let before: { startsAt: Date; endsAt: Date } | null = null;
    const { row, effects } = await this.write(user, async (tx) => {
      await enterGrundschemaWrite(tx, schoolId);
      const current = await this.requireAbsence(tx, id);
      if (current.status !== 'ACTIVE') throw withdrawn();
      before = { startsAt: current.startsAt, endsAt: current.endsAt };
      const timezone = await schoolTimezone(tx, schoolId);
      const fields = fieldsOf(current, timezone);
      const merged = {
        from: dto.from ?? fields.from,
        to: dto.to ?? fields.to,
        startTime: dto.startTime !== undefined ? dto.startTime : fields.startTime,
        endTime: dto.endTime !== undefined ? dto.endTime : fields.endTime,
      };
      const period = periodOf(merged, timezone);
      const today = asDay(todayInZone(timezone, now));
      if (dto.from !== undefined && dto.from !== fields.from && dto.from < shiftDay(today, -ADMIN_BACKDATE_DAYS)) {
        throw tooFarBack();
      }
      if (dto.reasonId !== undefined) await this.checkReason(tx, dto.reasonId);
      await lockTeachers(tx, [current.userId, ...(dto.undoDecisionsOutside ? await this.restoringOf(tx, id) : [])]);
      await this.refuseOverlap(tx, current.userId, period, id);
      const effects = await this.settleDecisionsOutside(tx, user, id, period, Boolean(dto.undoDecisionsOutside), now);
      const row = await tx.teacherAbsence.update({
        where: { id },
        data: {
          startsAt: period.startsAt,
          endsAt: period.endsAt,
          wholeDays: period.wholeDays,
          ...(dto.reasonId !== undefined ? { reasonId: dto.reasonId } : {}),
        },
        select: ABSENCE_SELECT,
      });
      // The notices of the decisions that were undone are written in this transaction when they fit, so that they come with it (g1 of the time-limit review).
      await this.cover.tellWithin(tx, user, effects);
      return { row, effects };
    });
    const report = await this.cover.afterCommit(user, effects);
    this.logger.log(`Absence changed [absence=${id}]`);
    const span = before as { startsAt: Date; endsAt: Date } | null;
    await this.boardChanged(
      user,
      span && span.startsAt < row.startsAt ? span.startsAt : row.startsAt,
      span && span.endsAt > row.endsAt ? span.endsAt : row.endsAt,
    );
    return { ...viewOf(row, now, undefined), ...undoneDaysIn(effects), ...(await this.cover.restoredElsewhere(user, effects)), ...unsaid(report) };
  }

  /**
   * "Avsluta i förtid". An admin may end it in the past, but not before it
   * started ("came back yesterday"); a teacher not before now. Never later
   * than it was.
   */
  async end(id: string, dto: EndAbsenceDto, user: AuthenticatedUser): Promise<AbsenceView & UndoneDays & RestoredElsewhere & Partial<NoticeReport>> {
    const schoolId = requireSchoolId(user);
    const isAdmin = user.role === Role.SCHOOL_ADMIN;
    const now = this.cover.now();
    const at = new Date(dto.at);
    if (Number.isNaN(at.getTime())) throw new BadRequestException({ message: 'at: en giltig tidpunkt.', code: ABSENCE_END });
    let before: Date | null = null;
    const { row, effects } = await this.write(user, async (tx) => {
      if (isAdmin) await enterGrundschemaWrite(tx, schoolId);
      const current = await this.requireAbsence(tx, id);
      if (current.status !== 'ACTIVE') throw withdrawn();
      if (!isAdmin) await this.requireSelfReport(tx, schoolId);
      before = current.endsAt;
      // A teacher's end is never before now (the guard trigger says the same
      // against the database's clock, so "now" here is a minute ahead of it).
      const endsAt = isAdmin ? at : new Date(Math.max(at.getTime(), now.getTime() + 60_000));
      if (endsAt.getTime() >= current.endsAt.getTime()) {
        throw new BadRequestException({ message: 'at: frånvaron kan bara avslutas tidigare än den slutar.', code: ABSENCE_END });
      }
      if (endsAt.getTime() <= current.startsAt.getTime()) {
        throw new BadRequestException({
          message: 'at: frånvaron har inte börjat då. Återkalla den i stället.',
          code: ABSENCE_END,
        });
      }
      await lockTeachers(tx, [current.userId, ...(dto.undoDecisions && isAdmin ? await this.restoringOf(tx, id) : [])]);
      const effects = await this.settleDecisionsOutside(
        tx,
        user,
        id,
        { startsAt: current.startsAt, endsAt, wholeDays: current.wholeDays },
        Boolean(dto.undoDecisions) && isAdmin,
        now,
      );
      const row = await tx.teacherAbsence.update({ where: { id }, data: { endsAt }, select: ABSENCE_SELECT });
      // The notices of the decisions that were undone are written in this transaction when they fit, so that they come with it (g1 of the time-limit review).
      await this.cover.tellWithin(tx, user, effects);
      return { row, effects };
    });
    const report = await this.cover.afterCommit(user, effects);
    this.logger.log(`Absence ended early [absence=${id}]`);
    await this.boardChanged(user, row.endsAt, (before as Date | null) ?? row.endsAt);
    return { ...viewOf(row, now, undefined), ...undoneDaysIn(effects), ...(await this.cover.restoredElsewhere(user, effects)), ...unsaid(report) };
  }

  /**
   * "Registrerad av misstag". A teacher: before it starts, or within an hour
   * of registering it while nothing has been decided on it. Never when a
   * decision sits on a lesson already held (use Avsluta), and only with
   * `undoDecisions` when decisions sit on lessons still ahead.
   */
  async withdraw(id: string, undoDecisions: boolean, user: AuthenticatedUser): Promise<AbsenceView & UndoneDays & RestoredElsewhere & Partial<NoticeReport>> {
    const schoolId = requireSchoolId(user);
    const me = requireUserId(user);
    const isAdmin = user.role === Role.SCHOOL_ADMIN;
    const now = this.cover.now();
    const { row, effects } = await this.write(user, async (tx) => {
      if (isAdmin) await enterGrundschemaWrite(tx, schoolId);
      const current = await this.requireAbsence(tx, id);
      if (current.status !== 'ACTIVE') throw withdrawn();
      const decisions = await tx.teacherAbsenceCover.findMany({
        where: { absenceId: id },
        select: { calendarLessonId: true, decision: true },
      });
      // A rastvaktspass decided on is a decision too (20261210090000), as the
      // guard trigger reads it.
      const passDecisions = (await tx.supervisionCover.count({ where: { absenceId: id } })) ?? 0;
      if (!isAdmin) {
        await this.requireSelfReport(tx, schoolId);
        const early = current.startsAt.getTime() > now.getTime();
        const fresh =
          now.getTime() - current.createdAt.getTime() <= SELF_WITHDRAW_MINUTES * 60_000 &&
          decisions.length === 0 &&
          passDecisions === 0;
        if (!early && !fresh) {
          throw new ConflictException({
            message: 'Frånvaron har börjat. Avsluta den i förtid i stället.',
            code: ABSENCE_WITHDRAW_TOO_LATE,
          });
        }
      }
      await lockTeachers(tx, [current.userId, ...(undoDecisions && isAdmin ? await this.restoringOf(tx, id) : [])]);
      const effects = await this.settleDecisionsOutside(
        tx,
        user,
        id,
        null,
        undoDecisions && isAdmin,
        now,
      );
      const row = await tx.teacherAbsence.update({
        where: { id },
        data: { status: 'WITHDRAWN', withdrawnAt: now, withdrawnByUserId: me },
        select: ABSENCE_SELECT,
      });
      // The notices of the decisions that were undone are written in this transaction when they fit, so that they come with it (g1 of the time-limit review).
      await this.cover.tellWithin(tx, user, effects);
      return { row, effects };
    });
    const report = await this.cover.afterCommit(user, effects);
    this.logger.log(`Absence withdrawn [absence=${id}]`);
    await this.boardChanged(user, row.startsAt, row.endsAt);
    return { ...viewOf(row, now, undefined), ...undoneDaysIn(effects), ...(await this.cover.restoredElsewhere(user, effects)), ...unsaid(report) };
  }

  // ---------------------------------------------------------------------

  /**
   * The people an undo of this absence's decisions may put back (the absent teacher and any co-teacher a decision took off the lesson with them), read before any lock so that the
   * caller takes their per-person locks with the absent person's, in one id order, as lockAbsent does for the writers of decisions (undoInTransaction reads again under the lesson's lock).
   */
  private async restoringOf(tx: PrismaClient, absenceId: string): Promise<string[]> {
    const rows = (await tx.teacherAbsenceCover.findMany({ where: { absenceId }, select: { calendarLessonId: true } })) ?? [];
    return (await decisionsOn(tx, rows.map((row) => row.calendarLessonId))).flatMap((row) => row.removedTeachers.map((removed) => removed.teacherId));
  }

  /**
   * The decisions a new period leaves behind (null = all of them, for a
   * withdrawal): a held one refuses a withdrawal outright and stays with an
   * edit (outsideAbsence on the board); one still ahead is a 409 listing
   * them, or is undone here when asked. A rastvaktspass's decisions
   * (20261210090000) are asked the same, against the occurrence each
   * stored, and counted in the same 409 (`passes` of `count`); their undo
   * tells the vikarie the pass is off.
   */
  private async settleDecisionsOutside(
    tx: PrismaClient,
    user: AuthenticatedUser,
    absenceId: string,
    period: { startsAt: Date; endsAt: Date; wholeDays: boolean } | null,
    undo: boolean,
    now: Date,
  ): Promise<CoverEffects> {
    const rows = await tx.teacherAbsenceCover.findMany({
      where: { absenceId },
      select: {
        calendarLessonId: true,
        decision: true,
      },
    });
    const passes = await coversOfAbsence(tx, absenceId);
    if (rows.length === 0 && passes.length === 0) return emptyEffects();
    const lessons =
      rows.length > 0
        ? await tx.calendarLesson.findMany({
            where: { id: { in: rows.map((row) => row.calendarLessonId) } },
            select: { id: true, startsAt: true, endsAt: true },
          })
        : [];
    const lessonOf = new Map(lessons.map((lesson) => [lesson.id, lesson]));
    const outside = rows.filter((row) => {
      const lesson = lessonOf.get(row.calendarLessonId);
      if (!lesson) return false;
      if (period === null) return true;
      return !(lesson.startsAt < period.endsAt && lesson.endsAt > period.startsAt);
    });
    const passesOutside = passes.filter((pass) => period === null || !spansMeet(pass, period));
    const held = outside.filter((row) => lessonOf.get(row.calendarLessonId)!.endsAt.getTime() <= now.getTime());
    const passesHeld = passesOutside.filter((pass) => pass.endsAt.getTime() <= now.getTime());
    if (period === null && (held.length > 0 || passesHeld.length > 0)) {
      throw new ConflictException({
        message: 'Beslut finns på lektioner eller rastvaktspass som redan varit. Avsluta frånvaron i förtid i stället.',
        code: ABSENCE_HAS_HELD_DECISIONS,
        params: paramsOf(held, passesHeld),
      });
    }
    const ahead = outside.filter((row) => lessonOf.get(row.calendarLessonId)!.endsAt.getTime() > now.getTime());
    const passesAhead = passesOutside.filter((pass) => pass.endsAt.getTime() > now.getTime());
    if (ahead.length === 0 && passesAhead.length === 0) return emptyEffects();
    if (!undo) {
      throw new ConflictException({
        message: 'Det finns beslut på lektioner eller rastvaktspass som inte längre ingår. Ångra dem, eller skicka undoDecisions.',
        code: ABSENCE_HAS_DECISIONS,
        params: paramsOf(ahead, passesAhead),
      });
    }
    // Undone newest first per lesson, under the lessons' locks. The passes'
    // own locks (the absent teacher's cover lock) are held already.
    const lessonIds = ahead.map((row) => row.calendarLessonId);
    await lockLessons(tx, lessonIds);
    // As a bulk undo: whoever an undo could put back, as the rows now say, and then the days of the cancelled ones, so that no teacher's lock is first taken after a day's.
    await lockTeachers(tx, (await decisionsOn(tx, lessonIds)).flatMap((row) => row.removedTeachers.map((removed) => removed.teacherId)));
    await lockDaysOfCancelled(tx, lessonIds);
    const all = emptyEffects();
    for (const row of ahead) {
      merge(all, await this.cover.undoInTransaction(tx, { lessonId: row.calendarLessonId, absenceId }, user));
    }
    for (const pass of passesAhead) merge(all, await undoCover(tx, pass));
    return all;
  }

  /** The derived counts of each absence's lessons, by the board's own statement. */
  private async countsOf(tx: PrismaClient, schoolId: string, ids: string[], now: Date): Promise<Map<string, AbsenceView['counts']>> {
    const counts = new Map<string, AbsenceView['counts']>();
    if (ids.length === 0) return counts;
    const rows = (await tx.$queryRaw<PairRow[]>(pairsStatement({ schoolId, kind: 'absences', ids }))) ?? [];
    for (const row of rows) {
      const item = toBoardItem(row, now);
      const entry = counts.get(item.absenceId) ?? { open: 0, covered: 0, cancelled: 0, handled: 0, passedOpen: 0 };
      if (item.status === 'OPEN') {
        if (item.passed) entry.passedOpen++;
        else entry.open++;
      } else if (item.status === 'COVERED') entry.covered++;
      else if (item.status === 'CANCELLED') entry.cancelled++;
      else entry.handled++;
      counts.set(item.absenceId, entry);
    }
    return counts;
  }

  /** The absent teachers' rastvaktspass over each ACTIVE absence's own days, by the board's own derivation. */
  private async passCountsOf(
    tx: PrismaClient,
    absences: readonly AbsenceRow[],
    timezone: string,
    now: Date,
  ): Promise<Map<string, PassSummary>> {
    const counts = new Map<string, PassSummary>();
    if (absences.length === 0) return counts;
    const items = await readPassBoard(tx, { kind: 'absences', absences }, timezone, now);
    for (const absence of absences) {
      const mine = items.filter((item) => item.absenceId === absence.id);
      if (mine.length > 0) counts.set(absence.id, passSummaryOf(mine));
    }
    return counts;
  }

  private async refuseOverlap(
    tx: PrismaClient,
    userId: string,
    period: { startsAt: Date; endsAt: Date },
    except: string | null,
  ): Promise<void> {
    const other = await tx.teacherAbsence.findFirst({
      where: {
        userId,
        status: 'ACTIVE',
        startsAt: { lt: period.endsAt },
        endsAt: { gt: period.startsAt },
        ...(except ? { id: { not: except } } : {}),
      },
      // The period of the other absence, never its reason.
      select: { id: true, startsAt: true, endsAt: true },
    });
    if (other) {
      throw new ConflictException({
        message: 'Läraren är redan registrerad som frånvarande under en del av perioden.',
        code: ABSENCE_OVERLAPS,
        params: { otherAbsenceId: other.id, startsAt: other.startsAt.toISOString(), endsAt: other.endsAt.toISOString() },
      });
    }
  }

  private async checkReason(tx: PrismaClient, reasonId: string | null): Promise<void> {
    if (reasonId === null) return;
    const reason = await tx.teacherAbsenceReason.findUnique({ where: { id: reasonId }, select: { archivedAt: true } });
    if (!reason || reason.archivedAt !== null) {
      throw new BadRequestException({ message: 'reasonId: orsaken finns inte i skolans lista.', code: ABSENCE_REASON });
    }
  }

  private async requireSelfReport(tx: PrismaClient, schoolId: string): Promise<void> {
    const settings = await tx.coverSettings.findUnique({ where: { schoolId }, select: { teacherSelfReport: true } });
    if (!settings?.teacherSelfReport) throw selfReportOff();
  }

  private async requireAbsence(tx: PrismaClient, id: string) {
    const row = await tx.teacherAbsence.findUnique({
      where: { id },
      select: { ...ABSENCE_SELECT, status: true },
    });
    if (!row) throw new NotFoundException({ message: 'Frånvaron finns inte.', code: TEACHER_ABSENCE_NOT_FOUND });
    return row;
  }

  /**
   * A self-report: the school's other active admins are told who and when — the
   * person's name (their own row, read under their RLS), the period and
   * whether it is whole days, so the bell can say "Karin Ek, 12 okt" — and
   * never why. The e-mail (K6), when the school has one set up and the
   * administrator has not switched it off, says only that a teacher has
   * reported an absence: no name, no day, no reason, since a mail is read
   * on any screen. It is never pushed (NEVER_PUSHED).
   */
  private async tellAdmins(user: AuthenticatedUser, row: AbsenceRow): Promise<void> {
    const schoolId = requireSchoolId(user);
    await this.prisma
      .withRls(user, async (tx) => {
        // Nobody is told about their own report: an administrator who reports sick is not one of those who hear of it.
        const admins = await tx.user.findMany({ where: { role: 'SCHOOL_ADMIN', isActive: true, id: { not: row.userId } }, select: { id: true } });
        const teacher = await tx.user.findUnique({ where: { id: row.userId }, select: { firstName: true, lastName: true } });
        // One mail for a teacher's reports within ABSENCE_MAIL_QUIET_MS (withdrawn ones count: they stay as rows), so that
        // reporting and withdrawing again does not mail every administrator every time. The inbox notice is written each time.
        const earlier = await tx.teacherAbsence.count({
          where: {
            userId: row.userId,
            id: { not: row.id },
            createdAt: { gte: new Date(row.createdAt.getTime() - ABSENCE_MAIL_QUIET_MS), lte: row.createdAt },
          },
        });
        await this.notifications.notifyUsers(tx, {
          schoolId,
          userIds: admins.map((admin) => admin.id),
          type: 'TEACHER_ABSENCE_REPORTED',
          meta: {
            absenceId: row.id,
            userId: row.userId,
            teacherName: teacher ? `${teacher.firstName} ${teacher.lastName}`.trim() : '',
            startsAt: row.startsAt.toISOString(),
            endsAt: row.endsAt.toISOString(),
            wholeDays: row.wholeDays,
          },
          ...(earlier > 0 ? {} : { email: { subject: ABSENCE_REPORTED_MAIL_SUBJECT, body: ABSENCE_REPORTED_MAIL_BODY } }),
        });
      })
      .catch(() => this.logger.warn(`Absence report notice failed [absence=${row.id}]`));
  }

  private async boardChanged(user: AuthenticatedUser, from: Date, to: Date): Promise<void> {
    const schoolId = requireSchoolId(user);
    try {
      const timezone = await this.prisma.withRls(user, (tx) => schoolTimezone(tx, schoolId));
      const first = localDateOf(from, timezone);
      // The day of the last instant inside the period.
      const last = localDateOf(new Date(to.getTime() - 1), timezone);
      this.realtime.notifyCoverBoardChanged(schoolId, first, last < first ? first : last);
    } catch {
      this.logger.debug(`Cover board broadcast failed [school=${schoolId}]`);
    }
  }

  private async write<T>(user: AuthenticatedUser, body: (tx: PrismaClient) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.withRls(user, body, { timeoutMs: 60_000 });
    } catch (error) {
      rethrowCoverError(error);
    }
  }
}

/**
 * A period from the form: whole days from the school-local midnight of
 * `from` to the midnight after `to`; with times, `startTime` on the first day
 * and `endTime` on the last. The bounds of the DTO's comment, with the field
 * named.
 */
export function periodOf(
  input: { from: string; to: string; startTime: string | null; endTime: string | null },
  timezone: string,
): { startsAt: Date; endsAt: Date; wholeDays: boolean } {
  if (input.to < input.from) {
    throw new BadRequestException({ message: 'to: tidigast samma dag som from.', code: ABSENCE_RANGE });
  }
  const days = Math.round((dayDate(input.to).getTime() - dayDate(input.from).getTime()) / 86_400_000) + 1;
  if (days > MAX_ABSENCE_DAYS) {
    throw new BadRequestException({
      message: `Högst ${MAX_ABSENCE_DAYS} dagar. Längre frånvaro är en ändring i tjänstefördelningen.`,
      code: ABSENCE_RANGE,
    });
  }
  const startsAt = zonedTimeToUtc(input.from, input.startTime ?? '00:00', timezone);
  const endsAt = input.endTime
    ? zonedTimeToUtc(input.to, input.endTime, timezone)
    : zonedTimeToUtc(shiftDay(input.to, 1), '00:00', timezone);
  if (endsAt.getTime() <= startsAt.getTime()) {
    throw new BadRequestException({ message: 'endTime: efter startTime.', code: ABSENCE_RANGE });
  }
  return { startsAt, endsAt, wholeDays: input.startTime === null && input.endTime === null };
}

/** The form's fields back from a stored period (the inverse of periodOf). */
export function fieldsOf(
  row: { startsAt: Date; endsAt: Date },
  timezone: string,
): { from: string; to: string; startTime: string | null; endTime: string | null } {
  const clock = (instant: Date) =>
    new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(instant);
  const from = localDateOf(row.startsAt, timezone);
  const startClock = clock(row.startsAt);
  const endClock = clock(row.endsAt);
  return {
    from,
    startTime: startClock === '00:00' ? null : startClock,
    to: endClock === '00:00' ? shiftDay(localDateOf(row.endsAt, timezone), -1) : localDateOf(row.endsAt, timezone),
    endTime: endClock === '00:00' ? null : endClock,
  };
}

function viewOf(
  row: AbsenceRow,
  now: Date,
  counts: AbsenceView['counts'] | undefined,
  passCounts?: PassSummary,
): AbsenceView {
  const phase: AbsencePhase =
    row.status === 'WITHDRAWN'
      ? 'WITHDRAWN'
      : row.endsAt.getTime() <= now.getTime()
        ? 'ENDED'
        : row.startsAt.getTime() <= now.getTime()
          ? 'ONGOING'
          : 'PLANNED';
  return {
    id: row.id,
    userId: row.userId,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    wholeDays: row.wholeDays,
    reasonId: row.reasonId,
    status: row.status,
    phase,
    selfReported: row.createdByUserId !== null && row.createdByUserId === row.userId,
    createdAt: row.createdAt.toISOString(),
    counts: counts ?? { open: 0, covered: 0, cancelled: 0, handled: 0, passedOpen: 0 },
    passCounts: passCounts ?? { open: 0, covered: 0, handled: 0, passedOpen: 0 },
  };
}

/**
 * The decisions a 409 names, as the error filter's scalar params: how many
 * (`count`, lessons and passes together; `passes` of them rastvaktspass),
 * and the first lesson (the register opens the board on its day) — or, with
 * no lesson, the first pass's date.
 */
function paramsOf(
  rows: { calendarLessonId: string; decision: string }[],
  passes: readonly CoverRow[] = [],
): Record<string, string | number> {
  const first = [...rows].sort((a, b) => a.calendarLessonId.localeCompare(b.calendarLessonId))[0];
  // `lessons` and `passes` beside the total, so the question names what it is
  // about: lessons, rastvaktspass, or both.
  if (first) {
    return {
      count: rows.length + passes.length,
      lessons: rows.length,
      passes: passes.length,
      lessonId: first.calendarLessonId,
      decision: first.decision,
    };
  }
  const pass = passes[0]!;
  return { count: passes.length, lessons: 0, passes: passes.length, date: pass.date, decision: pass.decision };
}

/** How long after a teacher's report another of theirs goes to the administrators' inbox only (K6): ten minutes. */
const ABSENCE_MAIL_QUIET_MS = 10 * 60_000;

function selfReportOff(): ForbiddenException {
  return new ForbiddenException({
    message: 'Skolan låter inte lärare registrera sin egen frånvaro.',
    code: ABSENCE_SELF_REPORT_OFF,
  });
}

function tooFarBack(): BadRequestException {
  return new BadRequestException({
    message: `from: högst ${ADMIN_BACKDATE_DAYS} dagar bakåt.`,
    code: ABSENCE_TOO_FAR_BACK,
  });
}

function withdrawn(): ConflictException {
  return new ConflictException({ message: 'Frånvaron är återkallad.', code: ABSENCE_WITHDRAWN });
}
