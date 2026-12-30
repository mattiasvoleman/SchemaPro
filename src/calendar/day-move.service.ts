import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { lessonState } from '../class-teacher/class-teacher-engine';
import type { DatedContext } from '../class-teacher/dated-conflicts';
import type { GradeNumbering } from '../common/grade-numbering';
import {
  DAY_MOVE_ACTIVITY,
  DAY_MOVE_CHANGED,
  DAY_MOVE_COVER_REQUEST,
  DAY_MOVE_END_BEFORE_START,
  DAY_MOVE_NOTHING_CHANGES,
  DAY_MOVE_NOT_A_SCHOOL_DAY,
  DAY_MOVE_NOT_SCHEDULED,
  DAY_MOVE_OTHER_WEEK,
  DAY_MOVE_PUPIL_MOVED,
  DAY_MOVE_RULES,
  DAY_MOVE_STARTED,
  DAY_MOVE_TIME_TAKEN,
  LESSON_NOT_FOUND,
  ROOM_NOT_FOUND,
} from '../common/problems';
import { requireSchoolId } from '../common/utils/request-context';
import { lockLessons, lockTeachersTogether } from '../cover/cover-decisions';
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { enterGrundschemaWrite } from '../publication/publish-mode';
import { RealtimeService } from '../realtime/realtime.service';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { CalendarLessonsService, type LessonActionResult } from './calendar-lessons.service';
import { dayMoveRefusal, judgeDayMove, readMovingLesson, targetSpan, unacceptedRules, type DayMoveRefusal, type DayMoveTarget, type DayMoveVerdict, type MovingLesson } from './day-move-rules';
import type { DayMoveDto, DayMovePreviewDto } from './dto/day-move.dto';
import { scopeOf } from './lesson-roster';
import { MasterLessonsService } from './master-lessons.service';

export interface DayMovePreview extends DayMoveVerdict {
  /** The lesson as this answer saw it (lessonState); the write answers for it. */
  version: string;
}

const lessonGone = () => new NotFoundException({ message: 'Lesson not found.', code: LESSON_NOT_FOUND });

/** Why the lesson is not moved at all, as the answer the gateway gives. */
function refused(refusal: DayMoveRefusal, lesson: MovingLesson): BadRequestException | ConflictException {
  switch (refusal) {
    case 'NOT_SCHEDULED':
      return new ConflictException({ message: 'Only a scheduled lesson is moved.', code: DAY_MOVE_NOT_SCHEDULED, params: { status: lesson.status } });
    case 'END_BEFORE_START':
      return new BadRequestException({ message: 'The lesson must end after it starts.', code: DAY_MOVE_END_BEFORE_START });
    case 'STARTED':
      return new ConflictException({ message: 'A lesson that has begun is not moved, and none is moved to a time that has passed.', code: DAY_MOVE_STARTED });
    case 'NOT_A_SCHOOL_DAY':
      return new BadRequestException({ message: 'A lesson is moved to a day Monday to Friday.', code: DAY_MOVE_NOT_A_SCHOOL_DAY });
    case 'OTHER_WEEK':
      return new BadRequestException({ message: 'A lesson is moved within its week.', code: DAY_MOVE_OTHER_WEEK });
    case 'NOTHING_CHANGES':
      return new BadRequestException({ message: 'The day and the time are the lesson’s own. A change of the room alone is made with Byt sal.', code: DAY_MOVE_NOTHING_CHANGES });
    case 'PUPIL_MOVED':
      return new ConflictException({ message: 'A pupil is moved to or from the lesson for the day. Undo that first.', code: DAY_MOVE_PUPIL_MOVED });
    case 'COVER_REQUEST':
      return new ConflictException({ message: 'A request for a substitute is waiting for an answer. Withdraw it first.', code: DAY_MOVE_COVER_REQUEST });
    case 'ACTIVITY':
      return new ConflictException({ message: 'The lesson replaces others for an activity. Change the activity instead.', code: DAY_MOVE_ACTIVITY });
  }
}

/**
 * A lesson moved for its day by the scheduler (V1b). The preview and the write ask the same rules (day-move-rules.ts); the write asks them again under the locks, writes the move with the
 * day operations’ own write (CalendarLessonsService.moveIn, which keeps where the lesson stood), and tells the class, its guardians and its teachers.
 */
@Injectable()
export class DayMoveService {
  private readonly logger = new Logger(DayMoveService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly masters: MasterLessonsService,
    private readonly dated: CalendarLessonsService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeService,
  ) {}

  /** What stands against the new time. Writes and locks nothing. */
  async preview(id: string, dto: DayMovePreviewDto, user: AuthenticatedUser): Promise<DayMovePreview> {
    return this.prisma.withRls(user, async (tx) => {
      const lesson = await this.movable(tx, id, dto);
      const state = await lessonState(tx, 'calendar', id);
      if (!state) throw lessonGone();
      return { version: state.version, ...(await judgeDayMove(tx, await this.contextOf(tx, lesson), lesson, dto)) };
    });
  }

  async move(id: string, dto: DayMoveDto, user: AuthenticatedUser): Promise<LessonActionResult> {
    const schoolId = requireSchoolId(user);
    const moved = await this.prisma.withRls(user, async (tx) => {
      // The publication lock, shared, first, as every writer of the schedule; then the lesson; then its teachers, as a cover write takes them; then the day it goes to.
      await enterGrundschemaWrite(tx, schoolId);
      await lockLessons(tx, [id]);
      const standing = await readMovingLesson(tx, id, new Date());
      if (standing) {
        await lockTeachersTogether(tx, standing.teachers.map((row) => row.teacherId));
        await lockDayMoves(tx, schoolId, dto.date);
      }
      // Read again behind the locks: what was waited for may have changed the lesson's teachers or its day.
      const lesson = await this.movable(tx, id, dto);
      const state = await lessonState(tx, 'calendar', id);
      if (!state || state.version !== dto.version) {
        throw new ConflictException({ message: 'The lesson has changed since it was looked at.', code: DAY_MOVE_CHANGED });
      }
      const verdict = await judgeDayMove(tx, await this.contextOf(tx, lesson), lesson, dto);
      if (verdict.stops.length > 0) throw new ConflictException({ message: 'Something stands against the new time.', code: DAY_MOVE_TIME_TAKEN });
      const unaccepted = unacceptedRules(verdict.rules, dto.accept);
      if (unaccepted.length > 0) {
        throw new ConflictException({ message: 'The move breaks a rule that has not been accepted.', code: DAY_MOVE_RULES, params: { rules: unaccepted.join(',') } });
      }

      const row = await tx.calendarLesson.findUniqueOrThrow({
        where: { id },
        select: {
          id: true,
          status: true,
          note: true,
          date: true,
          startsAt: true,
          endsAt: true,
          roomId: true,
          movedFromDate: true,
          movedFromStartsAt: true,
          movedFromEndsAt: true,
          movedFromRoomId: true,
          subjectId: true,
          studentGroupId: true,
          subject: { select: { name: true } },
          teachers: { select: { teacherId: true } },
          extraGroups: { select: { studentGroupId: true } },
          participants: { select: { studentId: true } },
        },
      });
      const span = targetSpan(dto, lesson.timezone);
      await this.dated.moveIn(tx, row, { date: dto.date, ...span, roomId: dto.roomId });
      const recipients = await this.notifications.recipientsForLessons(tx, [scopeOf({ ...row, movedOff: [] })]);
      await this.notifications.notifyUsers(tx, {
        schoolId,
        userIds: [...new Set([...recipients, ...row.teachers.map((teacher) => teacher.teacherId)])],
        type: 'SCHEDULE_CHANGED',
        meta: { subjectName: row.subject.name, startsAt: span.startsAt.toISOString() },
      });
      return { result: { id: row.id, status: row.status, note: row.note }, from: lesson.date };
    });

    this.tell(user, schoolId, id, moved.from, dto.date);
    this.logger.log(`Lesson moved for its date [lesson=${id}]`);
    return moved.result;
  }

  /** The lesson, when it may be moved to `target` at all and the room asked for is the school's. */
  private async movable(tx: PrismaClient, id: string, target: DayMoveTarget): Promise<MovingLesson> {
    const now = new Date();
    const lesson = await readMovingLesson(tx, id, now);
    if (!lesson) throw lessonGone();
    const refusal = dayMoveRefusal(lesson, target, now);
    if (refusal) throw refused(refusal, lesson);
    if (target.roomId !== null && !(await tx.room.findUnique({ where: { id: target.roomId }, select: { id: true } }))) {
      throw new BadRequestException({ message: 'Room not found.', code: ROOM_NOT_FOUND });
    }
    return lesson;
  }

  /** What the clash rule and the board read a year through (as the klasslärare's engine builds it). */
  private async contextOf(tx: PrismaClient, lesson: MovingLesson): Promise<DatedContext> {
    const year = await tx.academicYear.findUnique({ where: { id: lesson.academicYearId }, select: { gradeNumbering: true } });
    return {
      masters: this.masters,
      basis: await rostersOfYear(tx, { role: 'SCHOOL_ADMIN' }, lesson.academicYearId),
      gradeNumbering: (year?.gradeNumbering ?? 'NIOARIG') as GradeNumbering,
    };
  }

  /** After the COMMIT: the board for both days, and the lesson to the apps, read in a transaction of its own (they write what they are sent into their offline cache). Best effort. */
  private tell(user: AuthenticatedUser, schoolId: string, lessonId: string, from: string, to: string): void {
    try {
      this.realtime.notifyCoverBoardChanged(schoolId, from < to ? from : to, from < to ? to : from);
    } catch {
      this.logger.debug(`Cover board broadcast failed [school=${schoolId}]`);
    }
    void this.prisma
      .withRls(user, (tx) => this.realtime.notifyLessonChanged(tx, lessonId))
      .catch(() => this.logger.warn(`The lesson's broadcast failed [lesson=${lessonId}]`));
  }
}

/** Two moves to one day of one school take turns, so that the second is judged with the first written: two lessons cannot be given the same hour and room. */
async function lockDayMoves(tx: PrismaClient, schoolId: string, date: string): Promise<void> {
  await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended('day-move:' || ${schoolId} || ':' || ${date}, 0))`);
}
