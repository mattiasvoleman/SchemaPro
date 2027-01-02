import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { dayIsUnpublished, directDayReads } from '../class-teacher/published-day';
import {
  DAY_MOVE_COVER_REQUEST,
  DAY_MOVE_END_BEFORE_START,
  EXTRA_LESSON_BEGUN,
  EXTRA_LESSON_HAS_RECORDS,
  EXTRA_LESSON_NOT_ADDED,
  EXTRA_LESSON_NOT_A_SCHOOL_DAY,
  EXTRA_LESSON_NOT_PUBLISHED,
  EXTRA_LESSON_OUTSIDE_YEAR,
  EXTRA_LESSON_RULES,
  EXTRA_LESSON_STARTED,
  EXTRA_LESSON_TIME_TAKEN,
  LESSON_NOT_FOUND,
  ROOM_NOT_FOUND,
  STUDENT_GROUP_NOT_FOUND,
  SUBJECT_NOT_FOUND,
  TEACHER_NOT_FOUND,
} from '../common/problems';
import { requireSchoolId } from '../common/utils/request-context';
import { schoolTimezone } from '../cover/cover-context';
import { lockLessons, lockTeachersTogether } from '../cover/cover-decisions';
import { PrismaService } from '../database/prisma.service';
import { substituteNotedLessons } from '../lesson-log/substitute-noted';
import { LessonMovesService } from '../lesson-moves/lesson-moves.service';
import { NotificationsService } from '../notifications/notifications.service';
import { enterGrundschemaWrite } from '../publication/publish-mode';
import { RealtimeService } from '../realtime/realtime.service';
import { teacherWhereAnd } from '../staffing/teaching-staff';
import type { LessonActionResult } from './calendar-lessons.service';
import { lockDayMoves } from './day-lock';
import { judgeDayMove, targetSpan, unacceptedRules, type DayMoveTarget, type DayMoveVerdict, type MovingLesson } from './day-move-rules';
import type { ExtraLessonDto, ExtraLessonPreviewDto } from './dto/extra-lesson.dto';
import { LESSON_CHANGED } from './lesson-expectation';
import { extraLessonEmail } from './lesson-notices';
import { scopeOf } from './lesson-roster';
import { MasterLessonsService } from './master-lessons.service';
import { isoWeekday } from './publish-days';
import { dayMoveContextOf } from './standing-stops';

const day = (value: Date): string => value.toISOString().slice(0, 10);
const timeOfDay = (clock: string): Date => new Date(`1970-01-01T${clock}:00.000Z`);
const lessonGone = () => new NotFoundException({ message: 'Lesson not found.', code: LESSON_NOT_FOUND });

/** One teacher, or two: the second is not the first again. */
const teachersOf = (dto: ExtraLessonPreviewDto): string[] => [...new Set([dto.teacherId, dto.coTeacherId].filter((id): id is string => typeof id === 'string'))];

/** The lesson that is asked about, as the judge of a move takes a lesson. No row has its id, so nothing of the date is left out as the lesson's own. */
interface Proposed {
  lesson: MovingLesson;
  subjectName: string;
  verdict: DayMoveVerdict;
}

/** What a notice about an extra lesson is told from. */
interface Noticed {
  schoolId: string;
  subjectId: string;
  studentGroupId: string;
  subjectName: string;
  startsAt: Date;
  teacherIds: readonly string[];
  participants: ReadonlyArray<{ studentId: string }>;
  movedOff: ReadonlyArray<{ studentId: string }>;
}

/**
 * AN EXTRA LESSON ON ONE DATE (G6): a lesson the grundschema does not have, added from Dagsplanering. It is an ordinary CalendarLessons row without a master lesson, marked with
 * `addedAt`, so that it is attended, logged, covered, moved and cancelled as any other; the mark is what lets it be taken away again (`remove`) and keeps it out of the
 * timplan's published span.
 *
 * It is held to the rules a lesson moved for its date is held to (day-move-rules.ts), asked by the preview and again by the write under the locks. Besides those: a day that has no
 * published schedule for the class is refused, as a klasslärare's move is (published-day.ts), since the row is shown the moment it is written.
 */
@Injectable()
export class ExtraLessonService {
  private readonly logger = new Logger(ExtraLessonService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly masters: MasterLessonsService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeService,
    private readonly pupilMoves: LessonMovesService,
  ) {}

  /** What stands against the lesson. Writes and locks nothing. */
  async preview(dto: ExtraLessonPreviewDto, user: AuthenticatedUser): Promise<DayMoveVerdict> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => (await this.proposed(tx, dto, schoolId, new Date())).verdict);
  }

  async add(dto: ExtraLessonDto, user: AuthenticatedUser): Promise<LessonActionResult> {
    const schoolId = requireSchoolId(user);
    const added = await this.prisma.withRls(user, async (tx) => {
      // The publication lock, shared, first, as every writer of the schedule; then the teachers; then the day. Two presses of the button take turns, and the second is refused as a clash.
      await enterGrundschemaWrite(tx, schoolId);
      await lockTeachersTogether(tx, teachersOf(dto));
      await lockDayMoves(tx, schoolId, dto.date);
      const { lesson, subjectName, verdict } = await this.proposed(tx, dto, schoolId, new Date());
      if (verdict.stops.length > 0) throw new ConflictException({ message: 'Something stands against the time.', code: EXTRA_LESSON_TIME_TAKEN });
      const unaccepted = unacceptedRules(verdict.rules, dto.accept);
      if (unaccepted.length > 0) {
        throw new ConflictException({ message: 'The lesson breaks a rule that has not been accepted.', code: EXTRA_LESSON_RULES, params: { rules: unaccepted.join(',') } });
      }

      const reason = dto.reason?.trim() || null;
      const row = await tx.calendarLesson.create({
        data: {
          schoolId,
          masterLessonId: null,
          subjectId: lesson.subjectId,
          studentGroupId: lesson.studentGroupId,
          roomId: lesson.roomId,
          date: new Date(`${lesson.date}T00:00:00.000Z`),
          startsAt: lesson.startsAt,
          endsAt: lesson.endsAt,
          status: 'SCHEDULED',
          note: reason,
          addedAt: new Date(),
          teachers: { create: lesson.teachers.map((teacher) => ({ teacherId: teacher.teacherId, role: teacher.role })) },
        },
        select: { id: true, status: true, note: true },
      });
      await this.tellPeople(
        tx,
        'ADDED',
        { ...lesson, subjectName, teacherIds: lesson.teachers.map((teacher) => teacher.teacherId), participants: [], movedOff: [] },
        user,
        lesson.timezone,
        reason,
      );
      return row;
    });

    this.broadcast(user, schoolId, added.id, dto.date);
    this.logger.log(`Extra lesson added [lesson=${added.id}]`);
    return added;
  }

  /**
   * Ta bort: only a lesson that was added this way, that has not begun and that nothing has been written about. A lesson with a register, a log, a note to the substitute or a
   * request waiting for an answer is cancelled instead (Ställ in), which keeps the row. Decisions of the cover go with the row. A pupil moved onto it is moved back first, as
   * Ångra flytten does, so that their mark on the lesson they came from is put back; one moved off it goes with the row.
   */
  async remove(id: string, user: AuthenticatedUser): Promise<{ id: string }> {
    const schoolId = requireSchoolId(user);
    const removed = await this.prisma.withRls(user, async (tx) => {
      await enterGrundschemaWrite(tx, schoolId);
      // The teachers before the rows, as the cover writers take them (day-move.service.ts). Then this lesson and those pupils were moved here from, together and in id order, as
      // Ångra flytten locks the two: it runs under these locks.
      const standing = await tx.calendarLesson.findUnique({ where: { id }, select: { teachers: { select: { teacherId: true } }, movesTo: { select: { fromLessonId: true } } } });
      if (!standing) throw lessonGone();
      await lockTeachersTogether(tx, standing.teachers.map((row) => row.teacherId));
      const held = [id, ...standing.movesTo.map((move) => move.fromLessonId)];
      await lockLessons(tx, held);
      const lesson = await tx.calendarLesson.findUnique({
        where: { id },
        select: {
          schoolId: true,
          addedAt: true,
          status: true,
          date: true,
          startsAt: true,
          subjectId: true,
          studentGroupId: true,
          subject: { select: { name: true } },
          teachers: { select: { teacherId: true } },
          participants: { select: { studentId: true } },
          movesFrom: { select: { studentId: true } },
          movesTo: { select: { id: true, fromLessonId: true } },
          lessonLogs: { select: { id: true } },
          _count: { select: { attendanceRecords: true } },
        },
      });
      if (!lesson || lesson.schoolId !== schoolId) throw lessonGone();
      // A pupil moved here between the first read and the locks comes from a lesson that is not held.
      if (lesson.movesTo.some((move) => !held.includes(move.fromLessonId))) {
        throw new ConflictException({ message: 'The lesson has been changed since it was read.', code: LESSON_CHANGED });
      }
      const now = new Date();
      if (lesson.addedAt === null) throw new ConflictException({ message: 'Only a lesson that was added for its day is removed.', code: EXTRA_LESSON_NOT_ADDED });
      if (lesson.startsAt <= now) throw new ConflictException({ message: 'A lesson that has begun is not removed.', code: EXTRA_LESSON_BEGUN });
      // No administrator reads a note to the substitute; that one exists, the database says (substitute-noted.ts).
      if (lesson._count.attendanceRecords > 0 || lesson.lessonLogs.length > 0 || (await substituteNotedLessons(tx, [id])).size > 0) {
        throw new ConflictException({ message: 'Something has been written about the lesson. Cancel it instead.', code: EXTRA_LESSON_HAS_RECORDS });
      }
      if ((await tx.coverRequestLesson.count({ where: { calendarLessonId: id, open: true, request: { status: 'OPEN', expiresAt: { gt: now } } } })) > 0) {
        throw new ConflictException({ message: 'A request for a substitute is waiting for an answer. Withdraw it first.', code: DAY_MOVE_COVER_REQUEST });
      }

      // Told before the row goes: its class list is read from it. A cancelled one was told as cancelled and is not told again.
      if (lesson.status !== 'CANCELLED') {
        await this.tellPeople(
          tx,
          'REMOVED',
          { ...lesson, subjectName: lesson.subject.name, teacherIds: lesson.teachers.map((row) => row.teacherId), movedOff: lesson.movesFrom },
          user,
          await schoolTimezone(tx, schoolId),
        );
      }
      // After the notice, so that those moved here are told that the lesson is not held too.
      for (const move of lesson.movesTo) await this.pupilMoves.undoIn(tx, move.id, user);
      await tx.calendarLesson.delete({ where: { id } });
      return { date: day(lesson.date) };
    });

    try {
      this.realtime.notifyCoverBoardChanged(schoolId, removed.date, removed.date);
    } catch {
      this.logger.debug(`Cover board broadcast failed [school=${schoolId}]`);
    }
    this.logger.log(`Extra lesson removed [lesson=${id}]`);
    return { id };
  }

  /** Reads what the dialog chose, refuses what cannot be a lesson at all, and asks the judge of a move about the rest. */
  private async proposed(tx: PrismaClient, dto: ExtraLessonPreviewDto, schoolId: string, now: Date): Promise<Proposed> {
    const target: DayMoveTarget = { date: dto.date, startTime: dto.startTime, endTime: dto.endTime, roomId: dto.roomId };
    if (target.endTime <= target.startTime) throw new BadRequestException({ message: 'The lesson must end after it starts.', code: DAY_MOVE_END_BEFORE_START });
    if (isoWeekday(target.date) > 5) throw new BadRequestException({ message: 'An extra lesson is added Monday to Friday.', code: EXTRA_LESSON_NOT_A_SCHOOL_DAY });

    const group = await tx.studentGroup.findUnique({
      where: { id: dto.studentGroupId },
      select: { id: true, schoolId: true, academicYearId: true, academicYear: { select: { startDate: true, endDate: true } } },
    });
    if (!group || group.schoolId !== schoolId) throw new BadRequestException({ message: 'Student group not found.', code: STUDENT_GROUP_NOT_FOUND });
    const year = { startDate: day(group.academicYear.startDate), endDate: day(group.academicYear.endDate) };
    if (target.date < year.startDate || target.date > year.endDate) {
      throw new BadRequestException({ message: 'The day lies outside the school year of the class.', code: EXTRA_LESSON_OUTSIDE_YEAR });
    }
    const subject = await tx.subject.findUnique({ where: { id: dto.subjectId }, select: { name: true, schoolId: true } });
    if (!subject || subject.schoolId !== schoolId) throw new BadRequestException({ message: 'Subject not found.', code: SUBJECT_NOT_FOUND });
    const teacherIds = teachersOf(dto);
    const known = await tx.user.findMany({ where: teacherWhereAnd({ id: { in: teacherIds }, schoolId, isActive: true }), select: { id: true } });
    if (known.length < teacherIds.length) throw new BadRequestException({ message: 'Teacher not found.', code: TEACHER_NOT_FOUND });
    if (target.roomId !== null && !(await tx.room.findFirst({ where: { id: target.roomId, schoolId }, select: { id: true } }))) {
      throw new BadRequestException({ message: 'Room not found.', code: ROOM_NOT_FOUND });
    }

    const timezone = await schoolTimezone(tx, schoolId);
    const span = targetSpan(target, timezone);
    if (span.startsAt <= now) throw new ConflictException({ message: 'A lesson is not added at a time that has passed.', code: EXTRA_LESSON_STARTED });
    const unpublished = await dayIsUnpublished(
      { schoolId, academicYearId: group.academicYearId, studentGroupId: group.id, day: target.date, targetStart: timeOfDay(target.startTime), targetEnd: timeOfDay(target.endTime) },
      directDayReads(tx, timezone),
    );
    if (unpublished) throw new ConflictException({ message: 'The day has no published schedule for the class.', code: EXTRA_LESSON_NOT_PUBLISHED });

    const lesson: MovingLesson = {
      id: randomUUID(),
      schoolId,
      academicYearId: group.academicYearId,
      subjectId: dto.subjectId,
      studentGroupId: group.id,
      status: 'SCHEDULED',
      date: target.date,
      ...span,
      roomId: target.roomId,
      movedFrom: null,
      timezone,
      year,
      teachers: teacherIds.map((teacherId, index) => ({ teacherId, role: index === 0 ? 'LEAD' : 'ASSISTANT' })),
      extraGroupIds: [],
      participantIds: [],
      pupilMoves: 0,
      openCoverRequests: 0,
      activityLesson: false,
    };
    const verdict = await judgeDayMove(tx, await dayMoveContextOf(tx, this.masters, group.academicYearId), lesson, target);
    return { lesson, subjectName: subject.name, verdict };
  }

  /**
   * The class, its guardians and the lesson's teachers, except whoever pressed. `fromStartsAt` is the lesson's own time: an app that does not know `change` yet says that the lesson
   * "har ändrats", and not that it was moved from somewhere.
   */
  private async tellPeople(tx: PrismaClient, change: 'ADDED' | 'REMOVED', lesson: Noticed, user: AuthenticatedUser, timezone: string, reason?: string | null): Promise<void> {
    const pupils = await this.notifications.recipientsForLessons(tx, [scopeOf(lesson)]);
    const userIds = [...new Set([...pupils, ...lesson.teacherIds.filter((id) => id !== user.userId)])];
    if (userIds.length === 0) return;
    const startsAt = lesson.startsAt.toISOString();
    await this.notifications.notifyUsers(tx, {
      schoolId: lesson.schoolId,
      userIds,
      type: 'SCHEDULE_CHANGED',
      children: await this.notifications.childrenToName(tx, pupils),
      meta: { subjectName: lesson.subjectName, startsAt, fromStartsAt: startsAt, change },
      email: extraLessonEmail(change, { subjectName: lesson.subjectName, startsAt: lesson.startsAt }, timezone, reason),
    });
  }

  /** After the COMMIT: the board for the day, and the lesson to the apps, read in a transaction of its own (they write what they are sent into their offline cache). Best effort. */
  private broadcast(user: AuthenticatedUser, schoolId: string, lessonId: string, date: string): void {
    try {
      this.realtime.notifyCoverBoardChanged(schoolId, date, date);
    } catch {
      this.logger.debug(`Cover board broadcast failed [school=${schoolId}]`);
    }
    void this.prisma
      .withRls(user, (tx) => this.realtime.notifyLessonChanged(tx, lessonId))
      .catch(() => this.logger.warn(`The lesson's broadcast failed [lesson=${lessonId}]`));
  }
}
