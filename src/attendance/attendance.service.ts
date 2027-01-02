import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type AttendanceStatus } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { Role } from '../auth/enums/role.enum';
import { parseDateString, zonedTimeToUtc } from '../common/utils/time';
import { recordRead } from '../access-log/access-log';
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { calendarLessonRosters, movedOffOf, type CalendarRosterLesson } from '../calendar/lesson-roster';
import { isLockTimeout } from '../publication/publish-mode';
import type { ReportAttendanceDto } from './dto/report-attendance.dto';
import { readLessonsWithoutAttendance } from './missing-attendance';
import { ATTENDANCE_NOT_ON_ROSTER, ATTENDANCE_NOT_YOUR_LESSON, LESSON_NOT_FOUND, NO_USER_ON_ACCOUNT, RANGE_TOO_LONG, REQUEST_NOT_VALID } from '../common/problems';
import { requireSchoolId } from '../common/utils/request-context';
import { schoolTimezone } from '../cover/cover-context';
import { childFacts, childLessonsAmong, studentNotFound } from '../family/family-schedule.service';

/**
 * A register save that waited its 5 s for a row another transaction holds:
 * in practice an SS12000 apply that changes the e-mail of a person the save
 * names (the pupil, the teacher, a guardian it alerts), which holds that
 * person's row until it commits, for up to two minutes. The save wrote
 * nothing; the phone's queue sends it again, and the web says to.
 */
export const ATTENDANCE_REGISTER_BUSY = 'ATTENDANCE_REGISTER_BUSY';

export interface AttendanceReportResult {
  created: number;
  updated: number;
  /**
   * Entries turned away because the pupil was moved off the lesson for the day
   * (Elevens lektion för dagen): a mark on a lesson the pupil is not on would
   * count for nobody, and a register queued on a phone before the move must
   * still drain, so the entry is dropped and counted, not refused. Absent when
   * none was.
   */
  movedAway?: number;
}

/** One lesson of a pupil's day as the school reads it: what the register holds about the pupil, and whether a report covers it. */
export interface PupilDayLesson {
  lessonId: string;
  subject: string;
  startsAt: string;
  endsAt: string;
  cancelled: boolean;
  /** The pupil's mark; null where none is saved. */
  status: AttendanceStatus | null;
  note: string | null;
  /** An absence report about the pupil covers the lesson. */
  covered: boolean;
  /** The lesson has ended and no register of it is saved (app.lessons_without_attendance). */
  registerMissing: boolean;
  /** The lesson has ended, by the server's clock: a lesson with no mark that is not among the missing registers says so. */
  ended: boolean;
  /** The pupil is on the lesson's class list now, as the register's write asks it: that write refuses every other. */
  onRoster: boolean;
}

export interface PupilDayResult {
  lessons: PupilDayLesson[];
  /** YYYY-MM-DD: the day the pupil's present class began, where that is after the day asked about; else null. */
  classSince: string | null;
}

/** The pupils of a lesson whose absence was reported before it. */
export interface ReportedAbsencesResult {
  studentIds: string[];
}

/** A pupil on a register: who, and the name the list shows. */
export interface RosterPupil {
  id: string;
  firstName: string;
  lastName: string;
}

/** The pupils a register lists for a lesson. */
export interface LessonRosterResult {
  students: RosterPupil[];
}

/** A lesson's attendance marks, as the register opens with them. */
export interface LessonAttendanceResult {
  records: Array<{
    id: string;
    calendarLessonId: string;
    studentId: string;
    status: string;
    recordedAt: string | null;
    note: string | null;
  }>;
}

/** A class's attendance over a period, for the administrator's report. */
export interface GroupAttendanceResult {
  records: Array<{
    studentId: string;
    status: string;
    lesson: { id: string; date: string; startsAt: string; endsAt: string };
  }>;
}

/** The dashboard's attendance figure: how many marks, how many of them present or late. Counts only. */
export interface AttendanceSummaryResult {
  recorded: number;
  present: number;
}

/** The most rows a class report returns, as the web's direct read did. */
export const GROUP_ATTENDANCE_LIMIT = 20_000;
/** The longest period a class report reads at once. */
export const GROUP_ATTENDANCE_MAX_DAYS = 400;

/** The lesson as the register and the absence check read it. */
const LESSON_SELECT = {
  id: true,
  schoolId: true,
  // The roster reader's: a replacing group takes its pupils off its subject.
  subjectId: true,
  studentGroupId: true,
  date: true,
  startsAt: true,
  endsAt: true,
  subject: { select: { name: true } },
  // `startsAt`/`endsAt` are instants, absence reports are bare wall-clock
  // times. The school's zone is the only thing that relates the two — see
  // coveredBy.
  school: { select: { timezone: true } },
  extraGroups: { select: { studentGroupId: true } },
} as const satisfies Prisma.CalendarLessonSelect;

/**
 * An absence reported for a day, as app.reported_absences answers it: the
 * pupil and the wall-clock times, both null for the whole day. Never the
 * note or the type — see reportedAbsencesOn.
 */
interface ReportedAbsence {
  studentId: string;
  startTime: Date | null;
  endTime: Date | null;
}

/** The parts of a lesson that decide whether a report covers it. */
interface LessonClock {
  date: Date;
  startsAt: Date;
  endsAt: Date;
  school: { timezone: string };
}

/**
 * Processes batched attendance reports from mobile devices.
 *
 * ## Authorization
 *
 * Two checks, and they are not the same kind of check.
 *
 * The teacher-assignment check duplicates RLS: `attendance_teacher_insert` /
 * `attendance_teacher_update` would reject the write anyway, so failing fast
 * here only keeps error messages clear and avoids wasted round-trips.
 *
 * The roster check does not. No policy on `AttendanceRecords` places any
 * predicate on `studentId`, so this service is currently the *only* thing
 * standing between a teacher and an official attendance row — plus the
 * guardian alert it triggers — against a pupil who was never in the room.
 * Until the same predicate exists as a policy, do not weaken it and do not
 * move it out of the write transaction.
 *
 * ## Rate limiting
 *
 * Throttling is handled at the controller layer via `@nestjs/throttler` to
 * protect the endpoint during high-concurrency morning check-in peaks.
 */
@Injectable()
export class AttendanceService {
  private readonly logger = new Logger(AttendanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  async reportAttendance(
    dto: ReportAttendanceDto,
    user: AuthenticatedUser,
  ): Promise<AttendanceReportResult> {
    try {
      return await this.writeReport(dto, user);
    } catch (error) {
      if (isLockTimeout(error)) {
        throw new ConflictException({
          message: 'Registret kunde inte sparas just nu, eftersom lektionen eller någon på den ändras samtidigt, av en publicering av schemat eller från källsystemet. Inget sparades. Försök igen om en stund.',
          code: ATTENDANCE_REGISTER_BUSY,
        });
      }
      throw error;
    }
  }

  private async writeReport(
    dto: ReportAttendanceDto,
    user: AuthenticatedUser,
  ): Promise<AttendanceReportResult> {
    return this.prisma.withRls(user, async (tx) => {
      // A lock is waited for at most 5 s, then the save answers 409
      // ATTENDANCE_REGISTER_BUSY having written nothing, instead of running
      // into the transaction's 15 s and an unexplained 500. Nothing SS12000
      // närvaro adds holds a save up (20261114090000); what can is an SS12000
      // apply that changes the e-mail of a person this save names, which
      // holds that person's row, which the insert's foreign keys share, until
      // it commits. So can a publication that moves or settles the lesson's published row: it
      // holds that row from its start (hold-lesson-rows.ts), which the register lock below takes
      // FOR SHARE, until the publication commits, and in Utkast that may be 240 s
      // (DEPLOYMENT.md, "A publication's time").
      await tx.$executeRaw`SELECT set_config('lock_timeout', '5s', true)`;

      // Verify the lesson exists (RLS will scope this to the caller's school).
      const lesson = await tx.calendarLesson.findUnique({
        where: { id: dto.calendarLessonId },
        select: LESSON_SELECT,
      });

      if (!lesson) {
        throw new NotFoundException(
          { message: `Calendar lesson not found: ${dto.calendarLessonId}`, code: LESSON_NOT_FOUND },
        );
      }

      // For teachers: verify they are explicitly assigned to this lesson.
      // SCHOOL_ADMIN is trusted to record for any lesson in their school.
      if (user.role === Role.TEACHER) {
        await this.assertTeacherIsAssigned(
          tx,
          dto.calendarLessonId,
          user,
        );
      }

      // Elevens lektion för dagen: a move and a register save meet in one order. The
      // lesson's row FOR SHARE conflicts with the FOR NO KEY UPDATE a move takes
      // (app.lesson_pupil_move), so a mark saved before a move is committed when the move
      // sets it aside, and a save that comes after reads the move below. Waits at most the
      // 5 s above, then 409 ATTENDANCE_REGISTER_BUSY, as for any other row it waits for.
      // Taken by a definer function: a teacher has no UPDATE policy on CalendarLessons, and a
      // row lock under row security runs that policy over the row, locking nothing for them.
      await tx.$executeRaw(Prisma.sql`SELECT app.lesson_pupil_register_lock(${dto.calendarLessonId}::uuid)`);
      const movedOff = new Set(
        ((await movedOffOf(tx, [dto.calendarLessonId], dto.records.map((entry) => entry.studentId))).get(dto.calendarLessonId) ?? []).map(
          (row) => row.studentId,
        ),
      );
      const records = dto.records.filter((entry) => !movedOff.has(entry.studentId));
      const movedAway = dto.records.length - records.length;

      // Every role, admins included: being allowed to record for the lesson
      // says nothing about who was in the room. Resolved inside the same
      // transaction as the writes, so a membership removed concurrently cannot
      // let a row slip through between the check and the upsert.
      const studentIds = [...new Set(records.map((entry) => entry.studentId))];
      /**
       * What the register said before this batch.
       *
       * The guardian alert is about a pupil BECOMING absent, not about a
       * request arriving. The device queue retries whenever a response is lost,
       * and the write itself is idempotent — upsert on (lesson, student) — but
       * the alert was not: every retry sent the guardian the same "oanmäld
       * frånvaro" again. Notifications carry no natural key to deduplicate on,
       * and inventing one would be describing the symptom; the transition is
       * the thing that is actually new.
       */
      const prior = new Map(
        (
          await tx.attendanceRecord.findMany({
            where: { calendarLessonId: dto.calendarLessonId, studentId: { in: studentIds } },
            select: { studentId: true, status: true, note: true },
          })
        ).map((row) => [row.studentId, { status: row.status as string, note: row.note ?? null }]),
      );
      const priorStatus = new Map([...prior].map(([studentId, mark]) => [studentId, mark.status]));

      /** Of the pupils sent, those who have left the lesson: their mark is corrected and never written anew. */
      const left = await this.assertStudentsMayBeMarked(tx, lesson, studentIds, priorStatus);

      let created = 0;
      let updated = 0;
      let kept = 0;

      /**
       * The order the rows are written in: by pupil, whatever order the batch
       * came in and whatever this save read. A lesson's record is keyed by its
       * pupil, and at a school that shares attendance with integrations each
       * record's version (20261114090000) is written right after it, so two
       * saves of the same lesson (a phone resending, a second device) take
       * both in the same order and never hold one each of what the other
       * waits for. An SS12000 apply writes none of these: a pupil it links
       * moves one row of the pupil's.
       */
      const inWriteOrder = [...records].sort((a, b) => (a.studentId < b.studentId ? -1 : a.studentId > b.studentId ? 1 : 0));

      const now = new Date();
      const recordedById = user.userId ?? null;

      /**
       * When the teacher marked it, not when the network came back.
       *
       * The offline queue can hold a batch for a day, and stamping arrival time
       * puts a whole class in the register at one instant hours after the
       * lesson — which is what an absence follow-up is then read from. The
       * client's clock is not trusted blindly: a time in the future, or older
       * than a school term, is the device being wrong rather than the teacher
       * being late, and the server's own clock is the safer answer there.
       */
      const MAX_BACKDATE_MS = 120 * 24 * 60 * 60 * 1000;
      const recordedAtOf = (value: string | undefined): Date => {
        if (!value) return now;
        const claimed = new Date(value);
        if (Number.isNaN(claimed.getTime())) return now;
        const age = now.getTime() - claimed.getTime();
        return age < 0 || age > MAX_BACKDATE_MS ? now : claimed;
      };

      /**
       * Each mark is written only over an older one. The phone's queue sends a
       * batch again until it goes through, so a mark can arrive long after it
       * was made, after a correction on the web since; written over it, it
       * would undo the correction and alert the guardians about an old
       * lesson. recordedAt says when the register's mark was made (the
       * teacher's moment on the phone, the server's on the web): a stored one
       * later than this entry's stands, and the entry is neither written nor
       * alerted. An equal one is the same mark sent again, and is written.
       * Per pupil without a race: the update is conditional, and an insert
       * that meets a row a concurrent save has just written tries the
       * conditional update once more. Written again with the same values, a
       * mark sent twice is still idempotent.
       *
       * A pupil who has left the lesson keeps their note unless one is sent,
       * the sender's list not being the one they are on, and is only ever
       * updated: a mark that is gone by now is not written again.
       *
       * A pupil the register already holds as this entry says, sent without
       * a time of its own, is no new mark and is not written: the web saves
       * every pupil it lists, and stamping the ones nobody touched with the
       * server's clock would keep out a phone mark made before that save and
       * delivered after it. A phone entry carries the moment it was marked,
       * and is written as any mark is.
       */
      const holds = new Map(prior);
      const written = new Map<string, string>();
      let unchanged = 0;
      for (const entry of inWriteOrder) {
        const held = holds.get(entry.studentId);
        const gone = left.has(entry.studentId);
        const note = gone && entry.note === undefined ? (held?.note ?? null) : (entry.note ?? null);
        if (!entry.recordedAt && held && held.status === entry.status && held.note === note) {
          unchanged++;
          continue;
        }
        const recordedAt = recordedAtOf(entry.recordedAt);
        const key = { calendarLessonId: dto.calendarLessonId, studentId: entry.studentId };
        const values = { status: entry.status, recordedById, recordedAt, note };
        const overAnOlderMark = async () =>
          (
            await tx.attendanceRecord.updateMany({
              where: { ...key, OR: [{ recordedAt: null }, { recordedAt: { lte: recordedAt } }] },
              data: values,
            })
          ).count > 0;
        const asANewRecord = async () =>
          (
            await tx.attendanceRecord.createMany({
              data: [{ schoolId: lesson.schoolId, ...key, ...values }],
              skipDuplicates: true,
            })
          ).count > 0;

        if (priorStatus.has(entry.studentId) && (await overAnOlderMark())) {
          updated++;
        } else if (gone) {
          kept++;
          continue;
        } else if (await asANewRecord()) {
          created++;
        } else if (await overAnOlderMark()) {
          updated++;
        } else {
          kept++;
          continue;
        }
        written.set(entry.studentId, entry.status);
        holds.set(entry.studentId, { status: entry.status, note });
      }

      this.logger.log(
        `Attendance reported [lesson=${dto.calendarLessonId}, created=${created}, updated=${updated}, kept=${kept}, unchanged=${unchanged}]`,
      );

      // Skola24-style guardian alert: a student was marked ABSENT without a
      // prior absence report covering this lesson.
      const absentIds = [...written]
        .filter(
          ([studentId, status]) =>
            status === 'ABSENT' &&
            // Already absent in the register: this batch changed nothing about
            // them, so there is nothing to tell a guardian that was not told
            // the first time. A correction from PRESENT to ABSENT is a real
            // transition and does alert; a mark a newer one kept out was never
            // written, and alerts nobody.
            priorStatus.get(studentId) !== 'ABSENT',
        )
        .map(([studentId]) => studentId);
      if (absentIds.length > 0) {
        const lessonDate = toDateString(lesson.date);
        const covered = coveredBy(await reportedAbsencesOn(tx, lesson.date), lesson);
        const unreported = absentIds.filter((studentId) => !covered.has(studentId));
        if (unreported.length > 0) {
          const students = await tx.user.findMany({
            where: { id: { in: unreported } },
            select: { id: true, firstName: true, lastName: true },
          });
          // The database answers who may be told: no guardian of a pupil of age, a day the one reporting may not see.
          const guardiansOfPupil = await this.notifications.guardiansToTellOfAbsence(tx, unreported);
          for (const student of students) {
            const guardianIds = guardiansOfPupil.get(student.id) ?? [];
            if (guardianIds.length === 0) continue;
            const studentName = `${student.firstName} ${student.lastName}`;
            await this.notifications.notifyUsers(tx, {
              schoolId: lesson.schoolId,
              userIds: guardianIds,
              type: 'ABSENCE_UNREPORTED',
              meta: {
                // Whom the row is about: the database writes it to no guardian of a pupil of age.
                studentId: student.id,
                studentName,
                subjectName: lesson.subject.name,
                date: lessonDate,
              },
              email: {
                subject: 'Unreported absence / Oanmäld frånvaro',
                body:
                  `${studentName} was marked absent from ${lesson.subject.name} on ` +
                  `${lessonDate} without a prior absence report.\n\n` +
                  `${studentName} markerades frånvarande från ${lesson.subject.name} den ` +
                  `${lessonDate} utan föranmäld frånvaro.`,
              },
            });
          }
        }
      }

      return movedAway > 0 ? { created, updated, movedAway } : { created, updated };
    });
  }

  /**
   * The pupils of a lesson whose absence was reported before it, by a
   * guardian, an adult pupil or a granted leave: what the attendance list
   * opens with as Anmäld frånvaro.
   *
   * Narrower than what app.reported_absences answers. A TEACHER asks only for
   * a lesson they are assigned to, the same rule as recording it, and hears
   * only of pupils on the list the register shows (ACTIVE, lessonRoster
   * below). The teacher learns that a pupil in front of them is away, not who
   * else in the school is, and never why: not a deactivated pupil's, and not
   * a pupil a replacing group takes off the lesson (Elevlistan i
   * uppföljningen: SvA7's pupils are not in front of 7A's svenska teacher,
   * and their report is SvA7's teacher's to see). RECORDED, the superset the
   * write check accepts, would name them, and the läslogg with them.
   */
  async reportedAbsences(
    calendarLessonId: string,
    user: AuthenticatedUser,
  ): Promise<ReportedAbsencesResult> {
    return this.prisma.withRls(user, async (tx) => {
      const lesson = await tx.calendarLesson.findUnique({
        where: { id: calendarLessonId },
        select: LESSON_SELECT,
      });

      if (!lesson) {
        throw new NotFoundException(
          { message: `Calendar lesson not found: ${calendarLessonId}`, code: LESSON_NOT_FOUND },
        );
      }

      if (user.role === Role.TEACHER) {
        await this.assertTeacherIsAssigned(tx, calendarLessonId, user);
      }

      const covered = [
        ...coveredBy(await reportedAbsencesOn(tx, lesson.date), lesson),
      ];
      if (covered.length === 0) return { studentIds: [] };
      const rosters = await calendarLessonRosters(tx, [lesson], { pupils: 'ACTIVE', among: covered });
      const roster = rosters.get(lesson.id) ?? new Set<string>();
      const studentIds = covered.filter((studentId) => roster.has(studentId)).sort();
      // That a pupil's absence was reported is the report's, even without
      // its note: in the läslogg as ABSENCE_REPORTS.
      await recordRead(tx, 'ABSENCE_REPORTS', studentIds, user.channel);
      return { studentIds };
    });
  }

  /**
   * The pupils the register lists for the lesson, by name: its active pupils,
   * as the one roster reader answers it (calendar/lesson-roster.ts), which is
   * also the list the teacher app caches and the broadcast replaces. The web
   * register and the teacher app assembled the same union themselves, from
   * four reads of their own, until they asked here; now a change to who
   * attends a lesson reaches both lists and the check that accepts the
   * register (RECORDED, a superset of this list: see
   * assertStudentsMayBeMarked) at once.
   *
   * Names only, no contact details: the list shows a name and takes a
   * status. A teacher must be assigned to the lesson, as for the report the
   * list is taken for and for reportedAbsences beside it.
   */
  async lessonRoster(
    calendarLessonId: string,
    user: AuthenticatedUser,
  ): Promise<LessonRosterResult> {
    return this.prisma.withRls(user, async (tx) => {
      const lesson = await tx.calendarLesson.findUnique({
        where: { id: calendarLessonId },
        select: LESSON_SELECT,
      });

      if (!lesson) {
        throw new NotFoundException(
          { message: `Calendar lesson not found: ${calendarLessonId}`, code: LESSON_NOT_FOUND },
        );
      }

      if (user.role === Role.TEACHER) {
        await this.assertTeacherIsAssigned(tx, calendarLessonId, user);
      }

      const rosters = await calendarLessonRosters(tx, [lesson], { pupils: 'ACTIVE' });
      const roster = [...(rosters.get(lesson.id) ?? [])];
      if (roster.length === 0) return { students: [] };
      const students = await tx.user.findMany({
        where: { id: { in: roster } },
        select: { id: true, firstName: true, lastName: true },
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
      });
      // The register's hot path: the read log leaves out whoever this
      // teacher already read on a roster in the last quarter-hour, so the
      // list opened again and again within a lesson writes once.
      await recordRead(tx, 'ROSTER', students.map((student) => student.id), user.channel);
      return { students };
    });
  }

  /**
   * The marks already recorded for a lesson, as the register opens with them
   * (the web's useLessonAttendance read them from PostgREST until Läslogg).
   * The same door as the roster: an unknown lesson is a 404, and a teacher
   * must be assigned to it. ATTENDANCE in the läslogg.
   */
  async lessonRecords(
    calendarLessonId: string,
    user: AuthenticatedUser,
  ): Promise<LessonAttendanceResult> {
    return this.prisma.withRls(user, async (tx) => {
      const lesson = await tx.calendarLesson.findUnique({
        where: { id: calendarLessonId },
        select: { id: true },
      });
      if (!lesson) {
        throw new NotFoundException(
          { message: `Calendar lesson not found: ${calendarLessonId}`, code: LESSON_NOT_FOUND },
        );
      }
      if (user.role === Role.TEACHER) {
        await this.assertTeacherIsAssigned(tx, calendarLessonId, user);
      }
      const rows = await tx.attendanceRecord.findMany({
        where: { calendarLessonId },
        select: {
          id: true,
          calendarLessonId: true,
          studentId: true,
          status: true,
          recordedAt: true,
          note: true,
        },
        orderBy: [{ studentId: 'asc' }],
      });
      await recordRead(tx, 'ATTENDANCE', rows.map((row) => row.studentId), user.channel);
      return {
        records: rows.map((row) => ({
          ...row,
          recordedAt: row.recordedAt ? row.recordedAt.toISOString() : null,
        })),
      };
    });
  }

  /**
   * One pupil's lessons of a day with their marks, for the school: the lessons the family's week shows (childLessonsAmong), and
   * those they have a mark on though the lesson is theirs no longer.
   */
  async pupilDay(studentId: string, day: string, user: AuthenticatedUser): Promise<PupilDayResult> {
    const date = parseDateString(day);
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const pupil = await tx.user.findFirst({ where: { id: studentId, schoolId, role: Role.STUDENT }, select: { id: true, studentGroupId: true } });
      if (!pupil) throw studentNotFound();
      const { rows: own } = await childLessonsAmong(tx, schoolId, pupil.id, await childFacts(tx, pupil), day, day, { date });
      const marks = await tx.attendanceRecord.findMany({
        where: { studentId: pupil.id, status: { not: 'UNKNOWN' }, calendarLesson: { schoolId, date } },
        select: { calendarLessonId: true, status: true, note: true },
      });
      const markOf = new Map(marks.map((mark) => [mark.calendarLessonId, mark]));
      const ownIds = new Set(own.map((lesson) => lesson.id));
      const left = [...markOf.keys()].filter((id) => !ownIds.has(id));
      const others =
        left.length === 0
          ? []
          : await tx.calendarLesson.findMany({
              where: { schoolId, id: { in: left } },
              select: {
                id: true,
                startsAt: true,
                endsAt: true,
                status: true,
                subjectId: true,
                studentGroupId: true,
                subject: { select: { name: true } },
                extraGroups: { select: { studentGroupId: true } },
              },
            });
      const rows = [...own, ...others].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || (a.id < b.id ? -1 : 1));
      const classSince = await this.classSince(tx, schoolId, pupil, day);
      if (rows.length === 0) return { lessons: [], classSince };

      // The write's own question (assertStudentsMayBeMarked): a pupil off this roster is written for only where a mark is held.
      const rosters = await calendarLessonRosters(tx, rows, { pupils: 'RECORDED', among: [pupil.id] });
      const now = Date.now();

      const timezone = await schoolTimezone(tx, schoolId);
      const reports = await tx.absenceReport.findMany({
        where: { schoolId, studentId: pupil.id, date },
        select: { studentId: true, startTime: true, endTime: true },
      });
      const missing = new Set((await readLessonsWithoutAttendance(tx, day)).map((row) => row.lesson_id));
      await recordRead(tx, 'ATTENDANCE', [pupil.id], user.channel);
      // That a report covers a lesson is the report's, without its note or type.
      if (reports.length > 0) await recordRead(tx, 'ABSENCE_REPORTS', [pupil.id], user.channel);

      return {
        classSince,
        lessons: rows.map((lesson) => {
          const cancelled = lesson.status === 'CANCELLED';
          const mark = markOf.get(lesson.id);
          return {
            lessonId: lesson.id,
            subject: lesson.subject.name,
            startsAt: lesson.startsAt.toISOString(),
            endsAt: lesson.endsAt.toISOString(),
            cancelled,
            status: mark?.status ?? null,
            note: mark?.note ?? null,
            covered: !cancelled && coveredBy(reports, { date, startsAt: lesson.startsAt, endsAt: lesson.endsAt, school: { timezone } }).has(pupil.id),
            registerMissing: missing.has(lesson.id),
            ended: lesson.endsAt.getTime() <= now,
            onRoster: rosters.get(lesson.id)?.has(pupil.id) ?? false,
          };
        }),
      };
    });
  }

  /**
   * The day the pupil's present class began, where that is after `day` and no earlier time in the same class holds the day:
   * the lessons of the class are then not theirs that day (childLessonsAmong reads the same periods).
   */
  private async classSince(
    tx: Prisma.TransactionClient,
    schoolId: string,
    pupil: { id: string; studentGroupId: string | null },
    day: string,
  ): Promise<string | null> {
    if (!pupil.studentGroupId) return null;
    const periods = await tx.studentEnrollment.findMany({
      where: { schoolId, studentId: pupil.id, studentGroupId: pupil.studentGroupId },
      select: { validFrom: true, validTo: true },
    });
    if (periods.some((period) => toDateString(period.validFrom) <= day && (period.validTo === null || day < toDateString(period.validTo)))) return null;
    const since = periods.find((period) => period.validTo === null);
    return since && toDateString(since.validFrom) > day ? toDateString(since.validFrom) : null;
  }

  /**
   * A class's attendance over a period: every mark of a pupil whose home
   * class is the group, on a lesson dated from..to (the administrator's
   * attendance report; read from PostgREST until Läslogg). At most
   * GROUP_ATTENDANCE_LIMIT marks, as the direct read was. ATTENDANCE in the
   * läslogg, naming the pupils whose marks were returned. UNKNOWN is no
   * mark: it is what a pupil's mark on a lesson they were moved off becomes
   * (Elevens lektion för dagen), and the reports leave it out as the absence
   * watch, the minutes and SS12000 do.
   */
  async groupRecords(
    groupId: string,
    fromDay: string,
    toDay: string,
    user: AuthenticatedUser,
  ): Promise<GroupAttendanceResult> {
    const from = parseDateString(fromDay);
    const to = parseDateString(toDay);
    if (to < from) {
      throw new BadRequestException({ message: 'to must not be before from.', code: REQUEST_NOT_VALID, params: { reason: 'TO_MUST_NOT_BE_BEFORE' } });
    }
    if ((to.getTime() - from.getTime()) / 86_400_000 > GROUP_ATTENDANCE_MAX_DAYS) {
      // The check counts the days between from and to, so one date more than that passes: the web's sentence counts dates, as the other two throws of this code do.
      throw new BadRequestException({ message: `A report reads at most ${GROUP_ATTENDANCE_MAX_DAYS} days at once.`, code: RANGE_TOO_LONG, params: { max: GROUP_ATTENDANCE_MAX_DAYS + 1 } });
    }
    return this.prisma.withRls(user, async (tx) => {
      const rows = await tx.attendanceRecord.findMany({
        where: {
          student: { studentGroupId: groupId },
          calendarLesson: { schoolId: requireSchoolId(user), date: { gte: from, lte: to } },
          status: { not: 'UNKNOWN' },
        },
        select: {
          studentId: true,
          status: true,
          calendarLesson: { select: { id: true, date: true, startsAt: true, endsAt: true } },
        },
        orderBy: [{ calendarLesson: { startsAt: 'asc' } }, { id: 'asc' }],
        take: GROUP_ATTENDANCE_LIMIT,
      });
      await recordRead(tx, 'ATTENDANCE', rows.map((row) => row.studentId), user.channel);
      return {
        records: rows.map((row) => ({
          studentId: row.studentId,
          status: row.status,
          lesson: {
            id: row.calendarLesson.id,
            date: toDateString(row.calendarLesson.date),
            startsAt: row.calendarLesson.startsAt.toISOString(),
            endsAt: row.calendarLesson.endsAt.toISOString(),
          },
        })),
      };
    });
  }

  /**
   * The lessons of a date that have ended without a saved register, as ids. Dagsplanering prints the teachers on each row, so under its filter the list says who has not
   * saved, which is what Rapporteringsgrad says and records: EMPLOYMENT about the teachers on the listed lessons, in the read's own transaction.
   */
  async missing(date: string, user: AuthenticatedUser): Promise<{ lessonIds: string[] }> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const lessonIds = (await readLessonsWithoutAttendance(tx, date)).map((row) => row.lesson_id);
      if (lessonIds.length > 0) {
        const teachers = await tx.calendarLessonTeacher.findMany({ where: { schoolId, calendarLessonId: { in: lessonIds } }, select: { teacherId: true } });
        await recordRead(tx, 'EMPLOYMENT', teachers.map((row) => row.teacherId), user.channel);
      }
      return { lessonIds };
    });
  }

  /**
   * The dashboard's attendance figure since a day. Counts only, so not in the läslogg. A mark of UNKNOWN is not
   * counted as recorded: a move writes one on the lesson the pupil was moved off (recordedAt = the move), and the
   * figure the principal reads first would otherwise count the pupil twice.
   */
  async summary(sinceDay: string, user: AuthenticatedUser): Promise<AttendanceSummaryResult> {
    const since = parseDateString(sinceDay);
    const groups = await this.prisma.queryWithRls(user, (db) =>
      db.attendanceRecord.groupBy({
        by: ['status'],
        where: { recordedAt: { gte: since }, status: { not: 'UNKNOWN' } },
        _count: { _all: true },
      }),
    );
    let recorded = 0;
    let present = 0;
    for (const group of groups) {
      recorded += group._count._all;
      if (group.status === 'PRESENT' || group.status === 'LATE') present += group._count._all;
    }
    return { recorded, present };
  }

  // ---------------------------------------------------------------------------

  private async assertTeacherIsAssigned(
    tx: Prisma.TransactionClient,
    calendarLessonId: string,
    user: AuthenticatedUser,
  ): Promise<void> {
    if (!user.userId) {
      throw new ForbiddenException(
        { message: 'Teacher userId is missing from the authentication token.', code: NO_USER_ON_ACCOUNT },
      );
    }

    const assignment = await tx.calendarLessonTeacher.findUnique({
      where: {
        calendarLessonId_teacherId: {
          calendarLessonId,
          teacherId: user.userId,
        },
      },
      select: { id: true },
    });

    if (!assignment) {
      throw new ForbiddenException(
        { message: 'You are not assigned to this lesson and cannot record attendance for it.', code: ATTENDANCE_NOT_YOUR_LESSON },
      );
    }
  }

  /**
   * Rejects the batch unless every student on it belongs to the lesson, or
   * already has a mark on it (`marked`): a mark can still be corrected for a
   * pupil who has left the lesson, and none is written for one who never was
   * on it. Answers those of them who are on the roster no longer.
   *
   * The roster is the union of four membership sources: the lesson's own
   * class, any extra classes joined to it, teaching-group membership of any of
   * those groups (a nivågrupp or språkval group has no home-class members at
   * all — its roster lives entirely in StudentGroupMembers), and students
   * named on the lesson individually. The list the teacher ticks down is the
   * active pupils of this set, from the same reader (lessonRoster, and the
   * teacher app's broadcast); this check asks it for the recorded ones and
   * accepts nobody outside them, rather than trusting the client.
   *
   * Membership is deliberately not filtered by `isActive` or `role`: a batch
   * queued on a teacher's phone must still drain after the pupil has been
   * deactivated, and being wrongly listed in a group is a catalogue problem,
   * not the forged-attendance one this guards against.
   *
   * Cross-tenant ids need no separate check — every query below runs inside
   * the caller's RLS transaction, so a student from another school is simply
   * absent from all three results and lands in `strangers`.
   */
  private async assertStudentsMayBeMarked(
    tx: Prisma.TransactionClient,
    lesson: CalendarRosterLesson,
    studentIds: string[],
    marked: ReadonlyMap<string, string>,
  ): Promise<Set<string>> {
    const roster = await this.rosterAmong(tx, lesson, studentIds);
    const off = studentIds.filter((studentId) => !roster.has(studentId));
    const strangers = off.filter((studentId) => !marked.has(studentId));
    if (strangers.length > 0) {
      // The ids are what an admin needs: they are what the mobile client sent
      // and what the group membership must be corrected against.
      throw new ForbiddenException({
        message:
          `These students are not on the roster for lesson ${lesson.id}: ` +
          `${strangers.join(', ')}. Attendance can only be recorded for ` +
          'students in the lesson group, in a group joined to the lesson, or ' +
          'named as individual participants — correct the group membership ' +
          'before reporting.',
        code: ATTENDANCE_NOT_ON_ROSTER,
      });
    }
    return new Set(off);
  }

  /**
   * Which of `studentIds` are on the lesson's roster, by the sources above,
   * as the one roster reader answers it (calendar/lesson-roster.ts, which the
   * lesson notices ask too). Membership as recorded: see above. The roster
   * check refuses the rest.
   */
  private async rosterAmong(
    tx: Prisma.TransactionClient,
    lesson: CalendarRosterLesson,
    studentIds: string[],
  ): Promise<Set<string>> {
    const rosters = await calendarLessonRosters(tx, [lesson], { pupils: 'RECORDED', among: studentIds });
    return rosters.get(lesson.id) ?? new Set<string>();
  }
}

/**
 * The absences reported at the caller's school for the day of `date`.
 *
 * Asked of app.reported_absences (20261015120000), not of the table: a
 * TEACHER reads no AbsenceReports row, because the row carries the note a
 * guardian or an adult pupil wrote to the school, and the type of the
 * absence. The function answers who and between which times, to a TEACHER
 * or a SCHOOL_ADMIN of the school. The admin asks it too, so what the
 * register sees of a report has one rule.
 */
function reportedAbsencesOn(
  tx: Prisma.TransactionClient,
  date: Date,
): Promise<ReportedAbsence[]> {
  return tx.$queryRaw<ReportedAbsence[]>(
    Prisma.sql`SELECT "studentId", "startTime", "endTime" FROM app.reported_absences(${toDateString(date)}::date)`,
  );
}

// ---------------------------------------------------------------------------
// Pure helpers. `date` is a calendar day and `startTime`/`endTime` are bare
// wall-clock times, so both are read in UTC parts — that is how Prisma hands
// back `@db.Date` and `@db.Time` regardless of the server's locale.
// ---------------------------------------------------------------------------

function toDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The pupils whose report covers the lesson; a report without both times is the whole day. */
export function coveredBy(
  reports: readonly ReportedAbsence[],
  lesson: LessonClock,
): Set<string> {
  const lessonDate = toDateString(lesson.date);
  return new Set(
    reports
      .filter((report) => {
        if (!report.startTime || !report.endTime) return true; // full day
        // A guardian reporting "away 08:00-12:00" means local clock time;
        // the lesson is a real instant. Lift the report onto the lesson's
        // date through the same conversion that materialised the lesson
        // (see CalendarService.publish) so the two are the same unit —
        // comparing the raw UTC parts is off by the zone offset, which in
        // Europe/Stockholm is one or two hours every day of the year.
        const start = zonedTimeToUtc(
          lessonDate,
          timeToString(report.startTime),
          lesson.school.timezone,
        );
        const end = zonedTimeToUtc(
          lessonDate,
          timeToString(report.endTime),
          lesson.school.timezone,
        );
        return (
          start.getTime() < lesson.endsAt.getTime() &&
          lesson.startsAt.getTime() < end.getTime()
        );
      })
      .map((report) => report.studentId),
  );
}

function timeToString(time: Date): string {
  const h = time.getUTCHours().toString().padStart(2, '0');
  const m = time.getUTCMinutes().toString().padStart(2, '0');
  const s = time.getUTCSeconds().toString().padStart(2, '0');
  return `${h}:${m}:${s}`;
}
