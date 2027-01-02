import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { LessonCancelCause, PrismaClient, TeacherAssignmentRole, TeacherQualificationKind } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../database/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { NotificationsService, type NoticeChild, type NoticeChildren, type NoticeInput } from '../notifications/notifications.service';
import { readHeldQualifications } from '../staffing/qualification-inheritance';
import { attendanceSpan, lessonQualificationFindings } from '../staffing/staffing-enforcement';
import { toNioarigSpan, type GradeNumbering } from '../common/grade-numbering';
import type { RosterViewer } from '../year-rollover/projected-rosters';
import { settleFindings, type StaffingWarning } from '../staffing/staffing-checks';
import { requireSchoolId } from '../common/utils/request-context';
import { parseDateString } from '../common/utils/time';
import { enterGrundschemaWrite } from '../publication/publish-mode';
import {
  decisionsOn,
  lockAbsent,
  lockLessons,
  lockTeachers,
  lockTeachersTogether,
  mergeRemoved,
  REPLACED_TEACHER_NOT_ON_LESSON,
  SUBSTITUTE_HAS_LESSON,
  SUBSTITUTE_ON_LESSON,
  substituteIsAbsent,
  withNamers,
  writeDecision,
  type PendingNotice,
  type RemovedTeacher,
} from '../cover/cover-decisions';
import { asDay, readPersonDays, schoolTimezone } from '../cover/cover-context';
import { lockDayMoves } from './day-lock';
import { hardFindings, holdsTime, maskWarnings, softWarnings, toldFromPost, type CoverWarningCode } from '../cover/cover-rules';
import { recordRead } from '../access-log/access-log';
import { readsHr } from '../staffing/hr-visibility';
import { readSiteMap, travelBreaches } from '../common/site-travel';
import { coverEmail, coverMeta, withdrawnEmail, withdrawnMeta, type NoticeLesson } from '../cover/cover-notices';
import { substituteNotedLessons } from '../lesson-log/substitute-noted';
import type { AssignStore } from './assign-store';
import { scopeOf } from './lesson-roster';
import { movedFromAfter, type StandingLesson } from './moved-from';
import { roomChangedAfter } from './room-change';
import { sharedRoomTakes } from './shared-room-day';
import { lessonEmail, substituteWeeks, type LessonNoticeType } from './lesson-notices';
import { followReleasedPasses, rememberLessonTeachers } from '../publication/held-passes';
import type {
  AssignSubstituteDto,
  CancelLessonDto,
  ChangeRoomDto,
} from './dto/lesson-action.dto';
import { CALENDAR_LESSON_COMPLETED, CALENDAR_LESSON_NOT_CANCELLED, CALENDAR_LESSON_NOT_SCHEDULED, LESSON_NOT_FOUND, ROOM_HELD_BY_BOOKING, ROOM_NOT_FOUND, ROOM_TAKEN_BY_LESSON, SUBSTITUTE_NOT_ACTIVE_TEACHER } from '../common/problems';

export interface LessonActionResult {
  id: string;
  status: 'SCHEDULED' | 'CANCELLED' | 'COMPLETED' | 'RESCHEDULED';
  note: string | null;
}

/** A hard cover rule a manual pick overrides, informed (cover-rules.ts softWarnings). */
export interface CoverWarning {
  code: CoverWarningCode;
  params: Record<string, string | number>;
}

/**
 * A vikarie assigned, with what the staffing policy says about their behörighet
 * for this lesson (STAFF_TEACHER_NOT_QUALIFIED) — a warning even when the policy
 * says REFUSE; see assignSubstitute — and the cover rules the pick breaks
 * (lunch, daily rest, the daily cap, the limit for teaching in a row, the
 * post's deltid in days — without its figure for a reader without HR-läs — a
 * closure or a booking of theirs, a pool member outside their declared
 * hours), warnings too.
 */
export interface SubstituteResult extends LessonActionResult {
  warnings: Array<StaffingWarning | CoverWarning>;
}

/**
 * Who leaves the lesson when a substitute is put in: every row (undefined, the
 * old PATCH's behaviour), the one row of this teacher (a string), or nobody
 * (null — the board covering a lesson whose absent row an earlier decision
 * already removed).
 */
export type Replaces = string | null | undefined;

/** An assignment written, and what is left to do after it. */
export interface AssignOutcome {
  result: SubstituteResult;
  schoolId: string;
  date: string;
  lesson: LessonForAction;
  /** The rows removed from the lesson. */
  removed: RemovedTeacher[];
  /** Notices for the substitute put in and any substitute removed. */
  notices: PendingNotice[];
  /** The school's clock, read for the cover rules; the notices format on it. */
  timezone: string;
}

/** A qualified, currently-free candidate to cover a lesson. */
export interface SubstituteSuggestion {
  teacherId: string;
  /** true = teaches this exact class+subject; false = teaches the subject elsewhere. */
  isPrimary: boolean;
  /**
   * The strongest behörighet the candidate holds for this subject over the
   * lesson's grade span, valid on the lesson's date — or null: the school has
   * recorded none for them, or none that reaches this class. The badge the
   * picker shows, and the first key it sorts on.
   */
  qualificationKind: TeacherQualificationKind | null;
}

/**
 * LEGITIMATION over BEHORIG over TILLATEN, as skollagen ranks them: the
 * legitimerad teacher sets grades, the behörig one teaches, the one a rektor
 * has allowed does so for this year only.
 */
const QUALIFICATION_RANK: Record<TeacherQualificationKind, number> = {
  LEGITIMATION: 3,
  BEHORIG: 2,
  TILLATEN: 1,
};

export interface LessonForAction {
  id: string;
  schoolId: string;
  status: 'SCHEDULED' | 'CANCELLED' | 'COMPLETED' | 'RESCHEDULED';
  cancelCause?: LessonCancelCause | null;
  note: string | null;
  date: Date;
  startsAt: Date;
  endsAt: Date;
  roomId: string | null;
  /** The room it stood in before somebody changed it for the day (room-change.ts). */
  roomChangedFromId: string | null;
  subjectId: string;
  studentGroupId: string;
  subject: { name: string };
  teachers: { teacherId: string; role: TeacherAssignmentRole }[];
  /** The lesson's attendance beyond its class, for the grade span a vikarie is asked about. */
  extraGroups: { studentGroupId: string }[];
  participants: { studentId: string }[];
  /** The pupils moved off the lesson for the day (Elevens lektion för dagen): not told what happens to it. */
  movesFrom?: { studentId: string }[];
}

/** What `requireLesson` reads of a lesson (and a day's apply reads of all of its own at once, cover/day-apply-store.ts). */
export const LESSON_FOR_ACTION_SELECT = {
  id: true,
  schoolId: true,
  status: true,
  cancelCause: true,
  note: true,
  date: true,
  startsAt: true,
  endsAt: true,
  roomId: true,
  roomChangedFromId: true,
  subjectId: true,
  studentGroupId: true,
  subject: { select: { name: true } },
  teachers: { select: { teacherId: true, role: true } },
  extraGroups: { select: { studentGroupId: true } },
  participants: { select: { studentId: true } },
  movesFrom: { select: { studentId: true } },
} as const;

/** What a cancellation changes of a lesson. */
export interface LessonCancellation {
  status: 'CANCELLED';
  note: string | null;
  cancelCause: NonNullable<CancelLessonDto['cause']> | 'MANUAL';
}

/** What the notice to a lesson's class, its guardians and its teachers says of the lesson. */
type NoticedLesson = Pick<LessonForAction, 'schoolId' | 'startsAt' | 'subject'>;

/** What `boardNotices` reads of a lesson: who its notice reaches, and what it says. */
const LESSON_FOR_NOTICE_SELECT = {
  id: true,
  schoolId: true,
  startsAt: true,
  subjectId: true,
  studentGroupId: true,
  subject: { select: { name: true } },
  extraGroups: { select: { studentGroupId: true } },
  participants: { select: { studentId: true } },
  movesFrom: { select: { studentId: true } },
} as const;

/** The people of a lesson's notice who are named children: each guardian's children that the notice concerns. */
function childrenAmong(named: NoticeChildren, recipients: readonly string[]): NoticeChildren {
  const concerned = new Set(recipients);
  const own = new Map<string, readonly NoticeChild[]>();
  for (const userId of recipients) {
    const children = (named.get(userId) ?? []).filter((child) => concerned.has(child.id));
    if (children.length > 0) own.set(userId, children);
  }
  return own;
}

/** The lesson's notice to the people given, as `notifyUsers` takes it: the e-mail is Swedish on the school's clock (lesson-notices.ts). */
function audienceNotice(
  lesson: NoticedLesson,
  options: {
    type: LessonNoticeType;
    recipients: string[];
    children: NoticeChildren;
    timezone: string;
    /** A cancellation's reason, as the lesson's note says it. */
    reason?: string | null;
    idempotencyKey?: string;
  },
): NoticeInput {
  const said = { subjectName: lesson.subject.name, startsAt: lesson.startsAt };
  return {
    schoolId: lesson.schoolId,
    userIds: options.recipients,
    type: options.type,
    children: options.children,
    meta: { subjectName: said.subjectName, startsAt: said.startsAt.toISOString() },
    email: lessonEmail(options.type, said, options.timezone, options.reason),
    ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
  };
}

/** The cover board's day of a lesson, for its realtime notice. */
const boardOf = (lesson: LessonForAction): { schoolId: string; date: string } => ({
  schoolId: lesson.schoolId,
  date: lesson.date.toISOString().slice(0, 10),
});

const lessonGroupIds = (lesson: LessonForAction): string[] => [
  lesson.studentGroupId,
  ...(lesson.extraGroups ?? []).map((row) => row.studentGroupId),
];
const lessonStudentIds = (lesson: LessonForAction): string[] =>
  (lesson.participants ?? []).map((row) => row.studentId);

/**
 * The läsår of the lesson's class, with the flags its roster basis is decided
 * from (projected-rosters.ts). Null when the group is gone or hidden.
 *
 * Asked of the YEAR, with the group as a relation filter, so it is one
 * statement: Prisma 7 loads a selected relation (the group's `academicYear`)
 * in a statement of its own, and a substitute assigned or suggested in the
 * active year would otherwise make one more round-trip than it did before the
 * flags were needed.
 */
function yearOfLessonGroup(
  tx: PrismaClient,
  studentGroupId: string,
): Promise<{ id: string; isActive: boolean; predecessorId: string | null; gradeNumbering: GradeNumbering } | null> {
  return tx.academicYear.findFirst({
    where: { studentGroups: { some: { id: studentGroupId } } },
    select: { id: true, isActive: true, predecessorId: true, gradeNumbering: true },
  });
}

/**
 * Day-to-day operations on individual calendar lessons: cancellations,
 * reinstatements, substitute-teacher assignments and room changes. These are
 * the "something changed today" workflows, so every mutation broadcasts a
 * `calendar_lesson_updated` event and notifies the affected class (students +
 * guardians) and the teachers involved.
 */
@Injectable()
export class CalendarLessonsService {
  private readonly logger = new Logger(CalendarLessonsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly notifications: NotificationsService,
  ) {}

  async cancel(
    id: string,
    dto: CancelLessonDto,
    user: AuthenticatedUser,
  ): Promise<LessonActionResult> {
    const { updated, announce } = await this.prisma.withRls(user, (tx) => this.cancelIn(tx, id, dto, user));
    announce();
    return updated;
  }

  /**
   * `cancel` in the caller's transaction (the klasslärare's publication carries a draft out in the same transaction that marks it published). Everything is written and told
   * inside it, as `cancel` always did; what is left for after the COMMIT is the cover board's broadcast, which the caller makes by calling `announce`.
   *
   * `broadcastLesson: false` leaves the broadcast of the lesson to the teachers' apps (RealtimeService.notifyLessonChanged: the apps write what they are sent into their offline cache)
   * to the caller too, who makes it when the transaction has COMMITTED: a transaction that is rolled back after this has told no app that a lesson is cancelled.
   */
  async cancelIn(
    tx: PrismaClient,
    id: string,
    dto: CancelLessonDto,
    user: AuthenticatedUser,
    options: { broadcastLesson?: boolean } = {},
  ): Promise<{ updated: LessonActionResult; announce: () => void }> {
    // The publication lock, shared, first: a cover write never lands in a
    // DRAFT publish's read of the rows it carries over (publish-mode.ts).
    await enterGrundschemaWrite(tx, requireSchoolId(user));
    // A cancel "because the teacher cannot come" writes that absence's decision (recordCancellation): the absent teacher's rows first (U14).
    if (dto.cause === 'TEACHER_UNAVAILABLE') await lockAbsent(tx, [id]);
    const lesson = await this.requireLesson(tx, id);
    const updated = await this.cancelInTransaction(tx, lesson, dto);
    if (dto.cause === 'TEACHER_UNAVAILABLE') await this.recordCancellation(tx, lesson, user);

    if (options.broadcastLesson !== false) await this.realtime.notifyLessonChanged(tx, id);
    await this.notifyLessonAudience(tx, lesson, {
      type: 'LESSON_CANCELLED',
      teacherIds: lesson.teachers.map((t) => t.teacherId),
      actorId: user.userId,
      reason: dto.reason,
    });
    this.logger.log(`Lesson cancelled [lesson=${id}]`);
    const board = boardOf(lesson);
    return { updated, announce: () => this.boardChanged(board) };
  }

  /**
   * A cancel "because the teacher cannot come" from the old page or the day
   * planner, for a teacher with an ACTIVE absence over the lesson, is that
   * absence's CANCELLED decision — as the board's own cancel and as an
   * assignment from the old page already are (recordAssignment). Without it
   * the absence could be ended, shortened or withdrawn past the lesson and
   * leave it cancelled with nothing on the board to undo. The period only;
   * never the reason.
   */
  private async recordCancellation(tx: PrismaClient, lesson: LessonForAction, user: AuthenticatedUser): Promise<void> {
    const teacherIds = (lesson.teachers ?? []).map((t) => t.teacherId);
    if (teacherIds.length === 0) return;
    const absences =
      (await tx.teacherAbsence.findMany({
        where: {
          status: 'ACTIVE',
          userId: { in: teacherIds },
          startsAt: { lt: lesson.endsAt },
          endsAt: { gt: lesson.startsAt },
        },
        select: { id: true, userId: true },
        orderBy: { startsAt: 'asc' },
      })) ?? [];
    if (absences.length === 0) return;
    const existing = await decisionsOn(tx, [lesson.id]);
    for (const absence of absences) {
      await writeDecision(tx, {
        schoolId: lesson.schoolId,
        absenceId: absence.id,
        lessonId: lesson.id,
        absentTeacherId: absence.userId,
        decision: 'CANCELLED',
        removed: [],
        substituteId: null,
        decidedByUserId: user.userId ?? null,
        existing: existing.find((row) => row.absenceId === absence.id),
      });
    }
  }

  /**
   * The cancellation itself, in the caller's transaction: no notice, no
   * broadcast (the board sends them after its commit). The caller has
   * entered the publication lock.
   */
  async cancelInTransaction(
    tx: PrismaClient,
    lesson: LessonForAction,
    dto: CancelLessonDto,
    /** `remembered`: the caller has kept the lessons' teachers for all of its passes at once (the board's bulk). `write`: the lesson's change is kept and written by the caller. */
    options: { remembered?: boolean; write?: (id: string, data: LessonCancellation) => Promise<LessonActionResult> } = {},
  ): Promise<LessonActionResult> {
    if (lesson.status !== 'SCHEDULED') {
      throw new BadRequestException({ message: 'Only scheduled lessons can be cancelled.', code: CALENDAR_LESSON_NOT_SCHEDULED });
    }
    // It stops following its lesson: what the lesson's teachers are now is kept, and released it follows from there (held-passes.ts).
    if (!options.remembered) await rememberLessonTeachers(tx, [lesson.id]);
    // The cause is the category the timplan counts lost minutes by; the
    // reason stays free text in the note, which pupils read. No cause
    // sent is the school's own decision (MANUAL), as every cancel was
    // before the absence page started saying TEACHER_UNAVAILABLE.
    const data: LessonCancellation = { status: 'CANCELLED', note: dto.reason ?? lesson.note, cancelCause: dto.cause ?? 'MANUAL' };
    if (options.write) return options.write(lesson.id, data);
    return tx.calendarLesson.update({
      where: { id: lesson.id },
      data: { status: data.status, note: data.note, cancelCause: data.cancelCause },
      select: { id: true, status: true, note: true },
    });
  }

  async reinstate(id: string, user: AuthenticatedUser): Promise<LessonActionResult> {
    const { updated, board } = await this.prisma.withRls(user, async (tx) => {
      await enterGrundschemaWrite(tx, requireSchoolId(user));
      // Its teachers' cover locks before the row, as the writers of a vikarie take them: one put on another lesson at this moment is refused, or said by the reinstatement.
      const taught = await tx.calendarLessonTeacher.findMany({ where: { calendarLessonId: id }, select: { teacherId: true } });
      await lockTeachersTogether(tx, taught.map((row) => row.teacherId));
      // The row before it is read, so that the status read is the one written over.
      await lockLessons(tx, [id]);
      const lesson = await this.requireLesson(tx, id);
      const updated = await this.reinstateInTransaction(tx, lesson);
      // The lesson may have changed teachers while the pass stood cancelled: it follows them here, and those who stand on it now are the ones told.
      const { rewritten } = await followReleasedPasses(tx, [id]);
      const teaching = rewritten.has(id) ? (await this.requireLesson(tx, id)).teachers : lesson.teachers;

      await this.realtime.notifyLessonChanged(tx, id);
      // Told it was cancelled, so told it is not: the class, its guardians
      // and the lesson's teachers, as the cancellation told them.
      await this.notifyLessonAudience(tx, lesson, {
        type: 'LESSON_REINSTATED',
        teacherIds: teaching.map((t) => t.teacherId),
        actorId: user.userId,
      });
      this.logger.log(`Lesson reinstated [lesson=${id}]`);
      return { updated, board: boardOf(lesson) };
    });
    this.boardChanged(board);
    return updated;
  }

  /**
   * The reinstatement itself, in the caller's transaction (see cancelInTransaction), which holds the lesson's row. It takes the day's lock: the lesson takes its hour and room
   * again, so a move or a room change on that day is judged before it or with it. The caller lets the pass follow its lesson (followReleasedPasses).
   */
  async reinstateInTransaction(
    tx: PrismaClient,
    lesson: LessonForAction,
    /** The lesson's change is kept and written by the caller, who holds the day's lock (the board's bulk Ångra). */
    write?: (id: string) => Promise<LessonActionResult>,
  ): Promise<LessonActionResult> {
    if (lesson.status !== 'CANCELLED') {
      throw new BadRequestException({ message: 'Only cancelled lessons can be reinstated.', code: CALENDAR_LESSON_NOT_CANCELLED });
    }
    if (write) return write(lesson.id);
    await lockDayMoves(tx, lesson.schoolId, asDay(lesson.date));
    return tx.calendarLesson.update({
      where: { id: lesson.id },
      // Held after all: no longer cancelled for any reason.
      data: { status: 'SCHEDULED', cancelCause: null },
      select: { id: true, status: true, note: true },
    });
  }

  /**
   * Replaces the lesson's teacher assignments with a single SUBSTITUTE
   * assignment — or, with `replacesTeacherId`, only that teacher's row, so a
   * co-teacher stays. The substitute must be an active teacher in the same
   * school, free at the lesson's time and not absent themself
   * (SUBSTITUTE_IS_ABSENT).
   *
   * BEHÖRIGHET IS ASKED, AND NEVER REFUSES. The staffing policy's
   * qualification question is asked of the vikarie for this lesson's class and
   * subject on the lesson's own date (staffing-enforcement.ts), and a finding
   * comes back in `warnings` — under WARN and under REFUSE alike. Skollagen
   * lets a school put an obehörig vikarie in front of a class for a short time,
   * and a refusal at 07:45 helps no pupil: it leaves the class with nobody. The
   * policy's REFUSE governs the PLAN (the timplan and the grundschema); today's
   * cover is the rektor's call, informed. A product decision, stated in the
   * Fas 2 hand-over for the school to confirm. Never the load question: the
   * load report is computed from the timplan, not from lessons. The cover
   * rules a manual pick breaks — lunch, daily rest, a closure or a booking of
   * theirs, a pool member outside their hours — come back the same way.
   *
   * When a teacher who leaves the lesson has an ACTIVE absence overlapping
   * it, the assignment is recorded as that absence's decision, so a vikarie
   * put in from the old absence page or the day planner shows on the board
   * and can be undone there.
   *
   * The class and the outgoing teachers are told as before; the substitute
   * gets a notice of their own (their cover, with group and room, mirrored
   * to e-mail in Swedish), and a substitute this assignment replaces is told
   * they are no longer needed.
   */
  async assignSubstitute(
    id: string,
    dto: AssignSubstituteDto,
    user: AuthenticatedUser,
  ): Promise<SubstituteResult> {
    const outcome = await this.prisma.withRls(user, async (tx) => {
      const outcome = await this.assignInTransaction(tx, id, dto.teacherId, dto.replacesTeacherId, user, {
        note: dto.note,
      });
      const { lesson, notices } = outcome;
      const withdrawn = new Set(notices.filter((n) => n.kind === 'WITHDRAWN').map((n) => n.userId));

      await this.realtime.notifyLessonChanged(tx, id);
      // The class and the outgoing teacher(s), as before; the substitute is
      // told separately below, in Swedish, with the group and the room.
      await this.notifyLessonAudience(tx, lesson, {
        type: 'LESSON_SUBSTITUTE',
        teacherIds: outcome.removed
          .map((row) => row.teacherId)
          .filter((teacherId) => !withdrawn.has(teacherId) && teacherId !== dto.teacherId),
        actorId: user.userId,
        timezone: outcome.timezone,
      });
      await this.notifyInTransaction(tx, outcome);
      // Ids only in logs — never teacher names.
      this.logger.log(`Substitute assigned [lesson=${id}]`);
      return outcome;
    });
    this.boardChanged({ schoolId: outcome.schoolId, date: outcome.date });
    return outcome.result;
  }

  /** The assignment's reads and writes as they go to the transaction, one lesson at a time: the statements it has always sent. */
  private directStore(tx: PrismaClient, user: AuthenticatedUser): AssignStore {
    return {
      lesson: (id) => this.requireLesson(tx, id),
      substitute: (userId) => tx.user.findUnique({ where: { id: userId }, select: { id: true, role: true, isActive: true } }),
      lockSubstitute: (userId) => lockTeachers(tx, [userId]),
      hasClash: (userId, lesson) => this.teacherHasClash(tx, userId, lesson),
      absences: async (userIds, lesson) =>
        (await tx.teacherAbsence.findMany({
          where: { status: 'ACTIVE', userId: { in: [...userIds] }, startsAt: { lt: lesson.endsAt }, endsAt: { gt: lesson.startsAt } },
          select: { id: true, userId: true, startsAt: true, endsAt: true },
          orderBy: { startsAt: 'asc' },
        })) ?? [],
      year: (studentGroupId) => yearOfLessonGroup(tx, studentGroupId),
      timezone: (schoolId) => schoolTimezone(tx, schoolId),
      personDay: async ({ date, timezone, academicYearId, substitute }) =>
        (
          await readPersonDays(tx, {
          schoolId: requireSchoolId(user),
            date,
            timezone,
            academicYearId,
            userIds: [substitute.id],
            known: [substitute],
            // The absence was read by the caller and refused there.
            skipAbsences: true,
            otherSchool: true,
          })
        ).days.get(substitute.id),
      recordEmploymentRead: (userIds) => recordRead(tx, 'EMPLOYMENT', userIds, user.channel),
      siteMap: (schoolId) => readSiteMap(tx, schoolId),
      rememberTeachers: (lesson) => rememberLessonTeachers(tx, [lesson.id]),
      removeTeachers: async (lesson, teacherIds) => {
        await tx.calendarLessonTeacher.deleteMany({
          where: teacherIds === null ? { calendarLessonId: lesson.id } : { calendarLessonId: lesson.id, teacherId: { in: [...teacherIds] } },
        });
      },
      addSubstitute: async (lesson, teacherId) => {
        await tx.calendarLessonTeacher.create({
          data: { schoolId: lesson.schoolId, calendarLessonId: lesson.id, teacherId, role: 'SUBSTITUTE' },
        });
      },
      updateLesson: (id, note) =>
        tx.calendarLesson.update({ where: { id }, data: note !== undefined ? { note } : {}, select: { id: true, status: true, note: true } }),
      decisionsOn: (lessonIds) => decisionsOn(tx, lessonIds),
      writeDecision: (args) => writeDecision(tx, args),
      retargetDecision: async (decisionId, substituteId) => {
        await tx.teacherAbsenceCover.update({ where: { id: decisionId }, data: { substituteId } });
      },
    };
  }

  /**
   * The assignment itself, in the caller's transaction: the checks, the rows,
   * the decision. No broadcast and no notice — the caller sends them (the old
   * PATCH inside its transaction as before, the board after its commit).
   *
   * `options.locked`: the caller has already entered the publication lock
   * and locked the lesson row (the board, a bulk, an apply). Otherwise this
   * does both, first. Then the per-teacher lock of the substitute, so two
   * writers cannot both put one person on two lessons at one hour.
   * `options.decision`: the absence the board is covering for.
   */
  async assignInTransaction(
    tx: PrismaClient,
    id: string,
    teacherId: string,
    replaces: Replaces,
    user: AuthenticatedUser,
    options: {
      note?: string;
      locked?: boolean;
      decision?: { absenceId: string; absentTeacherId: string };
      /** Where the assignment reads and writes; absent: `tx`, as it always has (assign-store.ts). */
      store?: AssignStore;
    } = {},
  ): Promise<AssignOutcome> {
    const schoolId = requireSchoolId(user);
    if (!options.locked) {
      await enterGrundschemaWrite(tx, schoolId);
      await lockAbsent(tx, [id], [], [teacherId]);
      await lockLessons(tx, [id]);
    }
    const store = options.store ?? this.directStore(tx, user);
    const lesson = await store.lesson(id);
    if (lesson.status === 'COMPLETED') {
      throw new BadRequestException({ message: 'Completed lessons cannot be reassigned.', code: CALENDAR_LESSON_COMPLETED });
    }

    const substitute = await store.substitute(teacherId);
    if (!substitute || !substitute.isActive || substitute.role !== 'TEACHER') {
      throw new BadRequestException({ message: 'The substitute must be an active teacher.', code: SUBSTITUTE_NOT_ACTIVE_TEACHER });
    }

    const teachers = lesson.teachers ?? [];
    let leaving: RemovedTeacher[];
    if (replaces === undefined) {
      leaving = teachers.map((t) => ({ teacherId: t.teacherId, role: t.role ?? 'LEAD' }));
    } else if (replaces === null) {
      leaving = [];
    } else {
      const row = teachers.find((t) => t.teacherId === replaces);
      if (!row) {
        throw new BadRequestException({
          message: 'replacesTeacherId: läraren undervisar inte på lektionen.',
          code: REPLACED_TEACHER_NOT_ON_LESSON,
        });
      }
      leaving = [{ teacherId: row.teacherId, role: row.role ?? 'LEAD' }];
    }
    if (teachers.some((t) => t.teacherId === teacherId) && !leaving.some((row) => row.teacherId === teacherId)) {
      throw new ConflictException({
        message: 'Vikarien undervisar redan på lektionen.',
        code: SUBSTITUTE_ON_LESSON,
      });
    }

    await store.lockSubstitute(teacherId);

    // The substitute must not already teach an overlapping lesson. The
    // message is the old page's; the code lets the board and the old page
    // say it in Swedish.
    if (await store.hasClash(teacherId, lesson)) {
      throw new ConflictException({
        message: 'The substitute already teaches another lesson at this time.',
        code: SUBSTITUTE_HAS_LESSON,
      });
    }

    // One read for the substitute's absence and the leaving teachers' (for
    // the decision): ACTIVE, overlapping the lesson. The period only.
    const absences = await store.absences([...new Set([teacherId, ...leaving.map((row) => row.teacherId)])], lesson);
    if (absences.some((absence) => absence.userId === teacherId)) {
      throw substituteIsAbsent();
    }

    const year = await store.year(lesson.studentGroupId);
    const lessonDay = lesson.date.toISOString().slice(0, 10);
    const warnings: Array<StaffingWarning | CoverWarning> = year
      ? settleFindings(
          await lessonQualificationFindings(tx, {
            schoolId: lesson.schoolId,
            academicYearId: year.id,
            gradeNumbering: year.gradeNumbering,
            subjectId: lesson.subjectId,
            // The whole attendance, as the master-lesson PATCH asks it.
            groupIds: lessonGroupIds(lesson),
            studentIds: lessonStudentIds(lesson),
            assignees: [{ userId: teacherId, role: 'SUBSTITUTE' }],
            window: { startDate: lessonDay, endDate: lessonDay },
            // The year's roster basis from the flags just read: a lesson of
            // a rolled year not yet activated spans the grades its
            // activation would place (projected-rosters.ts).
            rosters: { viewer: user, known: year },
          }, store.qualification),
          { downgrade: true },
        )
      : [];
    const timezone = await store.timezone(schoolId);
    warnings.push(...(await this.coverWarnings(store, lesson, substitute, year?.id ?? null, timezone, user)));

    // Before a row is touched: with a vikarie the pass stops following its lesson, and keeps what its teachers are now.
    await store.rememberTeachers(lesson);
    if (replaces === undefined) {
      await store.removeTeachers(lesson, null);
    } else if (leaving.length > 0) {
      await store.removeTeachers(lesson, leaving.map((row) => row.teacherId));
    }
    await store.addSubstitute(lesson, teacherId);

    const updated = await store.updateLesson(id, options.note);

    const notices = await this.recordAssignment(store, {
      schoolId,
      lesson,
      teacherId,
      leaving,
      absences,
      decision: options.decision,
      decidedByUserId: user.userId ?? null,
    });

    return {
      result: { ...updated, warnings },
      schoolId,
      date: lessonDay,
      lesson,
      removed: leaving,
      notices,
      timezone,
    };
  }

  /**
   * The decision rows an assignment writes, and whom to tell.
   *
   * Each leaving teacher with an ACTIVE absence overlapping the lesson gets
   * (or keeps, replaced in place) a SUBSTITUTE decision on that absence,
   * holding exactly the rows it removed. A leaving teacher who is not absent
   * — a co-teacher an old-style PATCH wipes — is put in the decision of the
   * first absent leaver by id, so an undo restores them too. A substitute
   * replaced (S → T) moves the decision that named S on to T, and S is told.
   */
  private async recordAssignment(
    store: AssignStore,
    args: {
      schoolId: string;
      lesson: LessonForAction;
      teacherId: string;
      leaving: RemovedTeacher[];
      absences: { id: string; userId: string }[];
      decision?: { absenceId: string; absentTeacherId: string };
      decidedByUserId: string | null;
    },
  ): Promise<PendingNotice[]> {
    const { lesson, teacherId, leaving } = args;
    const notices: PendingNotice[] = [{ kind: 'COVER', userId: teacherId, lessonId: lesson.id }];
    const absenceOf = new Map<string, string>();
    for (const absence of args.absences) {
      if (absence.userId !== teacherId && !absenceOf.has(absence.userId)) absenceOf.set(absence.userId, absence.id);
    }
    if (args.decision) absenceOf.set(args.decision.absentTeacherId, args.decision.absenceId);
    const removedSubstitutes = leaving.filter((row) => row.role === 'SUBSTITUTE' && row.teacherId !== teacherId);
    const absentLeavers = leaving.filter((row) => absenceOf.has(row.teacherId)).map((row) => row.teacherId).sort();
    if (args.decision && !absentLeavers.includes(args.decision.absentTeacherId)) absentLeavers.unshift(args.decision.absentTeacherId);
    if (absentLeavers.length === 0 && removedSubstitutes.length === 0) return notices;

    const existing = await store.decisionsOn([lesson.id]);
    const first = absentLeavers[0];
    for (const absentTeacherId of absentLeavers) {
      const absenceId = absenceOf.get(absentTeacherId)!;
      // A vikarie who is replaced because they are away: their own decision notes the ones that named them, for Ångra.
      const own = leaving.filter((row) => row.teacherId === absentTeacherId).map((row) => withNamers(row, existing));
      const attributed =
        absentTeacherId === first
          ? leaving.filter((row) => !absenceOf.has(row.teacherId) && row.role !== 'SUBSTITUTE')
          : [];
      await store.writeDecision({
        schoolId: args.schoolId,
        absenceId,
        lessonId: lesson.id,
        absentTeacherId,
        decision: 'SUBSTITUTE',
        removed: mergeRemoved(own, attributed),
        substituteId: teacherId,
        decidedByUserId: args.decidedByUserId,
        existing: existing.find((row) => row.absenceId === absenceId),
      });
    }
    for (const removed of removedSubstitutes) {
      for (const row of existing) {
        if (row.substituteId !== removed.teacherId || absentLeavers.includes(row.absentTeacherId)) continue;
        await store.retargetDecision(row.id, teacherId);
      }
      notices.push({ kind: 'WITHDRAWN', userId: removed.teacherId, lessonId: lesson.id });
    }
    return notices;
  }

  /**
   * The cover rules a manual pick breaks, as warnings (cover-rules.ts
   * softWarnings), worded for the reader: the post's deltid in days and its
   * limit for teaching in a row without their figures for one without HR-läs
   * (maskWarnings). When either warning fires, the substitute's post was read
   * for the answer, masked or not, and that is recorded (EMPLOYMENT); a pick
   * it does not fire for sends no statement more than it did.
   */
  private async coverWarnings(
    store: AssignStore,
    lesson: LessonForAction,
    substitute: { id: string; role: string; isActive: boolean },
    academicYearId: string | null,
    timezone: string,
    user: AuthenticatedUser,
  ): Promise<CoverWarning[]> {
    const date = lesson.date.toISOString().slice(0, 10);
    const day = await store.personDay({ date, timezone, academicYearId, substitute });
    if (!day) return [];
    const findings = hardFindings(day, {
      id: lesson.id,
      date,
      start: lesson.startsAt.getTime(),
      end: lesson.endsAt.getTime(),
      teacherIds: [],
    });
    if (toldFromPost(findings)) {
      await store.recordEmploymentRead([substitute.id], user.channel);
    }
    const warnings: CoverWarning[] = maskWarnings(softWarnings(findings), readsHr(user));
    // The walks between sites the pick leaves too little time for: from the
    // substitute's own lesson before it that day, and to the one after.
    const sites = await store.siteMap(lesson.schoolId);
    const minute = (at: number) => Math.round(at / 60_000);
    const breaches = travelBreaches(
      sites,
      { id: lesson.id, start: minute(lesson.startsAt.getTime()), end: minute(lesson.endsAt.getTime()), roomId: lesson.roomId },
      day.lessons
        .filter((row) => holdsTime(row) && row.date === date && row.id !== lesson.id)
        .map((row) => ({ id: row.id, start: minute(row.start), end: minute(row.end), roomId: row.roomId ?? null })),
    );
    for (const breach of breaches) {
      warnings.push({
        code: 'COVER_TRAVEL_TIME_SHORT',
        params: {
          from: sites.nameOf.get(breach.walk.fromSite) ?? '',
          to: sites.nameOf.get(breach.walk.toSite) ?? '',
          minutes: breach.walk.minutes,
          gap: breach.gap,
        },
      });
    }
    return warnings;
  }

  /**
   * The substitute's own notices, inside the old PATCH's transaction as its
   * class notice is. The lesson is in hand; only its class's and room's
   * names are read.
   */
  private async notifyInTransaction(
    tx: PrismaClient,
    outcome: AssignOutcome,
  ): Promise<void> {
    const { lesson, notices, schoolId, timezone } = outcome;
    if (notices.length === 0) return;
    const group = await tx.studentGroup.findUnique({ where: { id: lesson.studentGroupId }, select: { name: true } });
    const room = lesson.roomId
      ? await tx.room.findUnique({ where: { id: lesson.roomId }, select: { name: true } })
      : null;
    // Whether the lesson's own teacher left the substitute a note (Lektionslogg):
    // the booking's e-mail says there is one, never what it says.
    const noted = await substituteNotedLessons(tx, [lesson.id]);
    const details: NoticeLesson = {
      id: lesson.id,
      startsAt: lesson.startsAt,
      subjectName: lesson.subject.name,
      groupName: group?.name ?? '',
      roomName: room?.name ?? '—',
      noted: noted.has(lesson.id),
    };
    for (const notice of notices) {
      await this.notifications.notifyUsers(tx, {
        schoolId,
        userIds: [notice.userId],
        type: notice.kind === 'COVER' ? 'LESSON_SUBSTITUTE' : 'LESSON_COVER_WITHDRAWN',
        meta: notice.kind === 'COVER' ? coverMeta(details) : withdrawnMeta(details),
        email: notice.kind === 'COVER' ? coverEmail(details, timezone) : withdrawnEmail(details, timezone),
      });
    }
  }

  /**
   * Tells the cover board's admins that a day changed, after the commit, so
   * a second admin who refetches reads the new state. Best effort: a
   * broadcast never fails a write.
   */
  private boardChanged(board: { schoolId: string; date: string }): void {
    try {
      this.realtime.notifyCoverBoardChanged(board.schoolId, board.date, board.date);
    } catch {
      this.logger.debug(`Cover board broadcast failed [school=${board.schoolId}]`);
    }
  }

  /**
   * Moves a scheduled lesson to a different room (or clears it). Rejects a
   * target room already booked by another scheduled lesson at the same time.
   */
  async changeRoom(
    id: string,
    dto: ChangeRoomDto,
    user: AuthenticatedUser,
  ): Promise<LessonActionResult> {
    const { updated, announce } = await this.prisma.withRls(user, async (tx) => {
      await enterGrundschemaWrite(tx, requireSchoolId(user));
      return this.changeRoomIn(tx, id, dto, { actorId: user.userId });
    });
    announce();
    return updated;
  }

  /** `changeRoom` in the caller's transaction (see cancelIn, which says what `broadcastLesson: false` is): `announce` makes the cover board's broadcast after the COMMIT. */
  async changeRoomIn(
    tx: PrismaClient,
    id: string,
    dto: ChangeRoomDto,
    options: { broadcastLesson?: boolean; actorId?: string } = {},
  ): Promise<{ updated: LessonActionResult; announce: () => void }> {
    // The row first and the day's lock below, as the move takes them.
    await lockLessons(tx, [id]);
    const lesson = await this.requireLesson(tx, id);
    if (lesson.status === 'COMPLETED') {
      throw new BadRequestException({ message: 'Completed lessons cannot be changed.', code: CALENDAR_LESSON_COMPLETED });
    }
    // No-op: same room and nothing else to record — return without notifying.
    if (lesson.roomId === dto.roomId && dto.note === undefined) {
      return { updated: { id: lesson.id, status: lesson.status, note: lesson.note }, announce: () => undefined };
    }

    if (dto.roomId !== null) {
      // Asked and taken under the day's lock: nothing moved or reinstated to this day can take the room in between.
      await lockDayMoves(tx, lesson.schoolId, asDay(lesson.date));
      const room = await tx.room.findUnique({
        where: { id: dto.roomId },
        select: { id: true },
      });
      if (!room) {
        throw new BadRequestException({ message: 'Room not found.', code: ROOM_NOT_FOUND });
      }

      const clash = await tx.calendarLesson.findFirst({
        where: {
          schoolId: lesson.schoolId,
          id: { not: id },
          status: 'SCHEDULED',
          roomId: dto.roomId,
          startsAt: { lt: lesson.endsAt },
          endsAt: { gt: lesson.startsAt },
        },
        select: { id: true },
      });
      // A lesson already there is no clash when the room is a shared one
      // (Delade salar) that holds both classes' pupils; asked only now that
      // one was found, so a free room costs nothing more.
      if (
        clash &&
        !(await sharedRoomTakes(tx, lesson.schoolId, id, dto.roomId, lesson.startsAt, lesson.endsAt))
      ) {
        throw new ConflictException({
          message: 'That room is already booked by another lesson at this time.',
          code: ROOM_TAKEN_BY_LESSON,
        });
      }

      // The room must not be held by an approved self-service booking either.
      const bookingClash = await tx.roomBooking.findFirst({
        where: {
          roomId: dto.roomId,
          status: 'APPROVED',
          startsAt: { lt: lesson.endsAt },
          endsAt: { gt: lesson.startsAt },
        },
        select: { id: true },
      });
      if (bookingClash) {
        throw new ConflictException({
          message: 'That room is reserved by an approved booking at this time.',
          code: ROOM_HELD_BY_BOOKING,
        });
      }
    }

    const updated = await tx.calendarLesson.update({
      where: { id },
      data: {
        roomId: dto.roomId,
        roomChangedFromId: roomChangedAfter(lesson, dto.roomId),
        ...(dto.note !== undefined ? { note: dto.note } : {}),
      },
      select: { id: true, status: true, note: true },
    });

    if (options.broadcastLesson !== false) await this.realtime.notifyLessonChanged(tx, id);
    // A note written on a lesson that stays where it is says nothing about the room.
    if (lesson.roomId !== dto.roomId) {
      await this.notifyLessonAudience(tx, lesson, {
        type: 'LESSON_ROOM_CHANGED',
        teacherIds: lesson.teachers.map((t) => t.teacherId),
        actorId: options.actorId,
      });
    }
    this.logger.log(`Lesson room changed [lesson=${id}]`);
    const board = boardOf(lesson);
    return { updated, announce: () => this.boardChanged(board) };
  }

  /**
   * The write of a lesson moved for its day, in the caller's transaction. The caller holds the row's lock and has judged the new time. The row keeps where it stood before its
   * first move (moved-from.ts); a note is added to the lesson's own, not put in its place. Nobody is told here.
   */
  async moveIn(
    tx: PrismaClient,
    lesson: StandingLesson & { id: string; note: string | null; roomChangedFromId: string | null },
    to: { date: string; startsAt: Date; endsAt: Date; roomId: string | null; note?: string | null },
  ): Promise<void> {
    await tx.calendarLesson.update({
      where: { id: lesson.id },
      data: {
        date: parseDateString(to.date),
        startsAt: to.startsAt,
        endsAt: to.endsAt,
        roomId: to.roomId,
        roomChangedFromId: roomChangedAfter(lesson, to.roomId),
        ...(to.note ? { note: lesson.note ? `${lesson.note} · ${to.note}` : to.note } : {}),
        ...movedFromAfter(lesson, to),
      },
    });
  }

  /**
   * Suggests substitute teachers for a lesson: those who may teach the subject
   * and are free at the lesson's time.
   *
   * RANKED BY BEHÖRIGHET FIRST, then by already teaching this class. A
   * qualification for the subject whose grade span contains the class and is
   * valid on the lesson's date puts a teacher ahead of everyone without one,
   * LEGITIMATION before BEHORIG before TILLATEN; among equals, the teacher of
   * this exact class+subject (isPrimary) comes first, as before.
   *
   * THE OLD HEURISTIC STAYS, AS THE FLOOR. "Has a TeachingRequirement in the
   * subject" was the only notion of qualified this picker had, and it is still
   * how a teacher the school has not written a behörighet for gets suggested at
   * all: with zero qualification rows in the school the list is exactly what it
   * was, so no existing school's suggestions get worse the day the table
   * appears; with rows, a subject teacher nobody has recorded a behörighet for
   * is still listed, after the ones somebody has. The grade span is derived as
   * the optimisation proxy derives it for a group (members' home classes, else
   * the group's own year), so "behörig för åk 7-9" means the same thing here as
   * in the staffing report.
   *
   * Freeness uses the same overlapping-lesson check `assignSubstitute`
   * enforces, so every suggestion is guaranteed to be assignable — and since
   * Vikarieplanering the hard cover rules too (cover-rules.ts): the list is
   * narrower on purpose, never wider, and its shape and order are unchanged.
   */
  async suggestSubstitutes(
    id: string,
    user: AuthenticatedUser,
  ): Promise<SubstituteSuggestion[]> {
    return this.prisma.withRls(user, async (tx) => {
      const lesson = await this.requireLesson(tx, id);

      const requirements = await tx.teachingRequirement.findMany({
        where: { subjectId: lesson.subjectId },
        select: { teacherId: true, coTeacherId: true, studentGroupId: true },
      });

      const primaryIds = new Set<string>();
      const candidateIds = new Set<string>();
      for (const req of requirements) {
        const forThisClass = req.studentGroupId === lesson.studentGroupId;
        for (const teacherId of [req.teacherId, req.coTeacherId]) {
          if (!teacherId) continue;
          candidateIds.add(teacherId);
          if (forThisClass) primaryIds.add(teacherId);
        }
      }

      // Only a school that has recorded any behörighet at all is asked about
      // them; an empty table is not the statement that nobody is qualified.
      const qualificationOf = new Map<string, TeacherQualificationKind>();
      const recorded = await tx.teacherSubjectQualification.count();
      if (recorded > 0) {
        const span = await this.gradeSpanOfLesson(tx, user, lesson);
        // With the derived rows of a subject that uses another's behörighet
        // (qualification-inheritance.ts): a lesson in "SO WS" lists the SO teachers.
        const held = await readHeldQualifications(tx, { subjectIds: [lesson.subjectId] });
        for (const qualification of held) {
          if (span && (qualification.minGradeLevel > span.min || qualification.maxGradeLevel < span.max)) {
            continue;
          }
          if (qualification.validFrom && qualification.validFrom > lesson.date) continue;
          if (qualification.validTo && qualification.validTo < lesson.date) continue;
          const current = qualificationOf.get(qualification.userId);
          if (!current || QUALIFICATION_RANK[qualification.kind] > QUALIFICATION_RANK[current]) {
            qualificationOf.set(qualification.userId, qualification.kind);
          }
          candidateIds.add(qualification.userId);
        }
      }

      // Never suggest a teacher already assigned to this lesson.
      for (const assignment of lesson.teachers) {
        candidateIds.delete(assignment.teacherId);
        primaryIds.delete(assignment.teacherId);
      }
      if (candidateIds.size === 0) return [];

      const teachers = await tx.user.findMany({
        where: {
          id: { in: [...candidateIds] },
          role: 'TEACHER',
          isActive: true,
        },
        select: { id: true },
      });

      const free: { id: string }[] = [];
      for (const teacher of teachers) {
        if (await this.teacherHasClash(tx, teacher.id, lesson)) continue;
        free.push(teacher);
      }
      // The cover rules, intersected: a duty slot, a closure, a booking, the
      // lunch, the rest or the daily cap of a work rule, the post's deltid in
      // days, an absence or an undeclared pool member drops a teacher this
      // picker used to offer, so every suggestion is one the board would make
      // too (cover-rules.ts). The year decides which uppdrag slots block and
      // which posts are read, from the class. Dropped, never named: the list
      // says no reason, so a post's limit leaves it unrecorded, as an
      // absence does (src/access-log/access-log.ts).
      const feasible = await this.feasibleOf(tx, lesson, free.map((teacher) => teacher.id));

      const suggestions: SubstituteSuggestion[] = [];
      for (const teacher of free) {
        if (!feasible.has(teacher.id)) continue;
        suggestions.push({
          teacherId: teacher.id,
          isPrimary: primaryIds.has(teacher.id),
          qualificationKind: qualificationOf.get(teacher.id) ?? null,
        });
      }

      // Strongest behörighet first, then the class's own teachers, then a
      // stable order so two loads of the dialog agree.
      const rank = (s: SubstituteSuggestion) =>
        s.qualificationKind ? QUALIFICATION_RANK[s.qualificationKind] : 0;
      return suggestions.sort(
        (a, b) =>
          rank(b) - rank(a) ||
          Number(b.isPrimary) - Number(a.isPrimary) ||
          a.teacherId.localeCompare(b.teacherId),
      );
    });
  }

  /**
   * The years the lesson's class holds, derived as the proxy derives them for a
   * group. Null when nothing says — a memberless teaching group with no year —
   * and then any behörighet in the subject counts, since the span cannot be
   * judged and refusing all of them would list nobody.
   */
  private async gradeSpanOfLesson(
    tx: PrismaClient,
    viewer: RosterViewer,
    lesson: LessonForAction,
  ): Promise<{ min: number; max: number } | null> {
    const year = await yearOfLessonGroup(tx, lesson.studentGroupId);
    if (!year) return null;
    // The derivation the assignment's own warning uses (attendanceSpan), so
    // the badge here and the warning after the click read one span — in
    // NIOARIG, as the behörigheter it is judged against are stated
    // (grade-numbering.ts), and as the warning judges it.
    return toNioarigSpan(
      await attendanceSpan(tx, {
        academicYearId: year.id,
        groupIds: lessonGroupIds(lesson),
        studentIds: lessonStudentIds(lesson),
        rosters: { viewer, known: year },
      }),
      year.gradeNumbering ?? 'NIOARIG',
    );
  }

  /** Of the active teachers named, those breaking no hard cover rule for the lesson. */
  private async feasibleOf(tx: PrismaClient, lesson: LessonForAction, teacherIds: string[]): Promise<Set<string>> {
    if (teacherIds.length === 0) return new Set();
    const date = lesson.date.toISOString().slice(0, 10);
    const group = await tx.studentGroup.findUnique({
      where: { id: lesson.studentGroupId },
      select: { academicYearId: true },
    });
    const read = await readPersonDays(tx, {
      schoolId: lesson.schoolId,
      date,
      timezone: await schoolTimezone(tx, lesson.schoolId),
      academicYearId: group?.academicYearId ?? null,
      userIds: teacherIds,
      known: teacherIds.map((id) => ({ id, role: 'TEACHER', isActive: true })),
      otherSchool: true,
    });
    const target = {
      id: lesson.id,
      date,
      start: lesson.startsAt.getTime(),
      end: lesson.endsAt.getTime(),
      teacherIds: (lesson.teachers ?? []).map((row) => row.teacherId),
    };
    return new Set(
      teacherIds.filter((id) => {
        const day = read.days.get(id);
        return day !== undefined && hardFindings(day, target).length === 0;
      }),
    );
  }

  /**
   * True when the teacher already teaches another lesson that overlaps and
   * holds its time: SCHEDULED, or COMPLETED (held). A cancelled lesson frees
   * it. The same set the cover rules' BUSY_LESSON and the undo's clash
   * count (amendment N), so a pick the suggestions refuse is refused here.
   */
  async teacherHasClash(
    tx: PrismaClient,
    teacherId: string,
    lesson: { id: string; schoolId: string; startsAt: Date; endsAt: Date },
  ): Promise<boolean> {
    const clash = await tx.calendarLesson.findFirst({
      where: {
        schoolId: lesson.schoolId,
        id: { not: lesson.id },
        status: { in: ['SCHEDULED', 'COMPLETED'] },
        startsAt: { lt: lesson.endsAt },
        endsAt: { gt: lesson.startsAt },
        teachers: { some: { teacherId } },
      },
      select: { id: true },
    });
    return clash !== null;
  }

  /** The lesson as the day operations read it; 404 when RLS or the id says there is none. */
  async requireLesson(
    tx: PrismaClient,
    id: string,
  ): Promise<LessonForAction> {
    const lesson = await tx.calendarLesson.findUnique({
      where: { id },
      select: LESSON_FOR_ACTION_SELECT,
    });
    if (!lesson) {
      throw new NotFoundException({ message: 'Lesson not found.', code: LESSON_NOT_FOUND });
    }
    return lesson;
  }

  /**
   * The notices the cover board owes about its lessons, sent by the board with its decision or after it, as `notifyUsers` takes them, for a caller that writes many together
   * (NotificationsService.notifyMany). Without a reason (the board takes none).
   *
   *  - `arriving`: one teacher who is now on a lesson that goes ahead, told as Ångra tells it (LESSON_REINSTATED), and nobody else: the class is told nothing when the
   *    co-teacher takes the day (cover.service.ts, a pass that followed its lesson on that decision). Whoever decided is not told of their own decision.
   *  - `classes`: the class's notice for a lesson decided on or undone, the same type, meta and e-mail the day operations send.
   *
   * The lessons, the rosters and guardians of the class notices and the families are read once, however many lessons there are; a lesson that is not there is a 404, as one read alone.
   */
  async boardNotices(
    tx: PrismaClient,
    args: {
      arriving: ReadonlyArray<{ lessonId: string; userId: string }>;
      classes: ReadonlyArray<{
        lessonId: string;
        type: 'LESSON_SUBSTITUTE' | 'LESSON_CANCELLED' | 'LESSON_SUPERVISED_STUDY' | 'LESSON_REINSTATED';
        teacherIds: readonly string[];
        /** Pupils named on the lesson before the change, told whether or not they are named on it after it. */
        named?: readonly string[];
      }>;
      timezone: string;
      /** Told under this key, a notice that is told again writes nobody twice (NotificationsService.notifyUsers). */
      idempotencyKey: string;
      /** Users.id of whoever decided, who is not told of their own decision. */
      actorId?: string;
      /** A press that puts a vikarie on many lessons (G5c): who would be told of two or more lessons of a week is told of them in one notice (`substituteWeeks`). */
      byWeek?: boolean;
    },
  ): Promise<{ arriving: NoticeInput[]; classes: NoticeInput[] }> {
    const arriving = args.arriving.filter((notice) => notice.userId !== args.actorId);
    const ids = [...new Set([...arriving, ...args.classes].map((notice) => notice.lessonId))];
    if (ids.length === 0) return { arriving: [], classes: [] };
    const read = (await tx.calendarLesson.findMany({ where: { id: { in: ids } }, select: LESSON_FOR_NOTICE_SELECT })) ?? [];
    const lessons = new Map(read.map((lesson) => [lesson.id, lesson]));
    const lessonOf = (lessonId: string) => {
      const lesson = lessons.get(lessonId);
      if (!lesson) throw new NotFoundException({ message: 'Lesson not found.', code: LESSON_NOT_FOUND });
      return lesson;
    };

    const ofArrivals = arriving.map((notice): NoticeInput => {
      const lesson = lessonOf(notice.lessonId);
      const said = { subjectName: lesson.subject.name, startsAt: lesson.startsAt };
      return {
        schoolId: lesson.schoolId,
        userIds: [notice.userId],
        type: 'LESSON_REINSTATED',
        meta: { subjectName: said.subjectName, startsAt: said.startsAt.toISOString() },
        email: lessonEmail('LESSON_REINSTATED', said, args.timezone),
        idempotencyKey: `${args.idempotencyKey}:${notice.lessonId}:${notice.userId}:ARRIVING`,
      };
    });
    if (args.classes.length === 0) return { arriving: ofArrivals, classes: [] };

    const classLessons = [...new Set(args.classes.map((notice) => notice.lessonId))].map(lessonOf);
    // The lessons are read AFTER the decision. A cancellation has then taken the moves of the lesson with it: a pupil who was moved onto it is no longer named on it, so the notice
    // carries who was (`named`), and one who was moved off it is back on it and is told. Otherwise a pupil moved off the lesson for the day is not told what becomes of it.
    const namedBefore = new Map<string, string[]>();
    for (const notice of args.classes) {
      if (notice.named) namedBefore.set(notice.lessonId, [...(namedBefore.get(notice.lessonId) ?? []), ...notice.named]);
    }
    const audiences = await this.notifications.recipientsPerLesson(
      tx,
      classLessons.map((lesson) =>
        scopeOf({ ...lesson, participants: [...lesson.participants, ...(namedBefore.get(lesson.id) ?? []).map((studentId) => ({ studentId }))], movedOff: lesson.movesFrom }),
      ),
    );
    const audienceOf = new Map(classLessons.map((lesson, at) => [lesson.id, audiences[at] ?? []]));
    const told = args.classes.flatMap((notice) => {
      const recipients = [...new Set([...(audienceOf.get(notice.lessonId) ?? []), ...notice.teacherIds.filter((id) => id !== args.actorId)])];
      return recipients.length === 0 ? [] : [{ notice, recipients }];
    });
    const named = await this.notifications.childrenToName(tx, [...new Set(told.flatMap((entry) => entry.recipients))]);
    const weeks = args.byWeek
      ? substituteWeeks({
          told: told.filter((entry) => entry.notice.type === 'LESSON_SUBSTITUTE').map((entry) => ({ lesson: lessonOf(entry.notice.lessonId), recipients: entry.recipients })),
          named,
          timezone: args.timezone,
          idempotencyKey: args.idempotencyKey,
        })
      : { notices: [], taken: new Set<string>() };
    // Each lesson's own notice, to those who are not told of it with their week.
    const ofLessons = told.flatMap(({ notice, recipients }) => {
      const own = notice.type === 'LESSON_SUBSTITUTE' ? recipients.filter((id) => !weeks.taken.has(`${id}:${notice.lessonId}`)) : recipients;
      return own.length === 0
        ? []
        : [
            audienceNotice(lessonOf(notice.lessonId), {
              type: notice.type,
              recipients: own,
              children: childrenAmong(named, recipients),
              timezone: args.timezone,
              idempotencyKey: `${args.idempotencyKey}:${notice.lessonId}:${notice.type}`,
            }),
          ];
    });
    return { arriving: ofArrivals, classes: [...ofLessons, ...weeks.notices] };
  }

  /**
   * In-app (and e-mail) notice about a lesson change. Fans out to everybody
   * on the lesson's roster (lesson-roster.ts: its classes, their teaching
   * groups and the pupils named on it), their guardians, and the teachers
   * involved. The e-mail is Swedish on the school's clock (lesson-notices.ts).
   */
  private async notifyLessonAudience(
    tx: PrismaClient,
    lesson: Pick<
      LessonForAction,
      'schoolId' | 'subjectId' | 'studentGroupId' | 'startsAt' | 'subject' | 'extraGroups' | 'participants' | 'movesFrom'
    >,
    options: {
      type: LessonNoticeType;
      teacherIds: string[];
      /** Users.id of whoever made the change: left out of the teachers, who hear of what others change. */
      actorId?: string;
      /** A cancellation's reason, as the lesson's note says it. */
      reason?: string | null;
      /** The school's clock, when the caller has read it. */
      timezone?: string;
      idempotencyKey?: string;
    },
  ): Promise<void> {
    // (A pupil moved off the lesson for the day is not told what becomes of it; one moved onto it is a named
    // pupil, read before the change, so a cancellation still reaches the pupil who was to be there.)
    const pupilsAndGuardians = await this.notifications.recipientsForLessons(tx, [scopeOf({ ...lesson, movedOff: lesson.movesFrom })]);
    const recipients = [...new Set([...pupilsAndGuardians, ...options.teacherIds.filter((id) => id !== options.actorId)])];
    if (recipients.length === 0) return;
    const timezone = options.timezone ?? (await schoolTimezone(tx, lesson.schoolId));
    await this.notifications.notifyUsers(
      tx,
      audienceNotice(lesson, {
        type: options.type,
        recipients,
        children: await this.notifications.childrenToName(tx, recipients),
        timezone,
        reason: options.reason,
        idempotencyKey: options.idempotencyKey,
      }),
    );
  }
}
