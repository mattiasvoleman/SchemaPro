import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { lessonState } from '../class-teacher/class-teacher-engine';
import { errorTagOf } from '../class-teacher/class-teacher-publish';
import { DATE_LESSON_ORDER } from '../class-teacher/dated-conflicts';
import {
  DAY_MOVE_ACTIVITY,
  DAY_MOVE_CHANGED,
  DAY_MOVE_COVER_REQUEST,
  DAY_MOVE_END_BEFORE_START,
  DAY_MOVE_MOVED_SINCE,
  DAY_MOVE_NOTHING_CHANGES,
  DAY_MOVE_NOT_A_SCHOOL_DAY,
  DAY_MOVE_NOT_SCHEDULED,
  DAY_MOVE_OTHER_WEEK,
  DAY_MOVE_OUTSIDE_YEAR,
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
import { CalendarLessonsService, type LessonActionResult } from './calendar-lessons.service';
import { dayMoveRefusal, judgeDayMove, readMovingLesson, targetSpan, unacceptedRules, type DayMoveRefusal, type DayMoveStop, type DayMoveTarget, type DayMoveVerdict, type MovingLesson } from './day-move-rules';
import type { DayMoveDto, DayMovePreviewDto } from './dto/day-move.dto';
import { scopeOf } from './lesson-roster';
import { MasterLessonsService } from './master-lessons.service';
import { lockDayMoves } from './day-lock';
import { dayMoveContextOf, placeOf, standingStopsIn, type LessonStops } from './standing-stops';

export interface DayMovePreview extends DayMoveVerdict {
  /** The lesson as this answer saw it (lessonState); the write answers for it. */
  version: string;
}

/** A moved lesson and what stands against the time it has now. */
export interface DayMoveStanding {
  lessonId: string;
  stops: DayMoveStop[];
}

const samePlace = (a: DayMoveTarget, b: DayMoveTarget): boolean => a.date === b.date && a.startTime === b.startTime && a.endTime === b.endTime && a.roomId === b.roomId;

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
    case 'OUTSIDE_YEAR':
      return new BadRequestException({ message: 'The day lies outside the school year.', code: DAY_MOVE_OUTSIDE_YEAR });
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
      return { version: state.version, ...(await judgeDayMove(tx, await dayMoveContextOf(tx, this.masters, lesson.academicYearId), lesson, dto)) };
    });
  }

  /**
   * What stands against each of the lessons where it is: asked before a cancelled one is reinstated, and after an undo on the cover board has reinstated. `absentToo` also answers
   * a lesson with nothing against it and an absent teacher.
   */
  async standingStops(lessonIds: readonly string[], user: AuthenticatedUser, absentToo = false): Promise<LessonStops[]> {
    const schoolId = requireSchoolId(user);
    const found = await this.prisma.withRls(user, (tx) => standingStopsIn(tx, this.masters, schoolId, lessonIds, new Date()));
    return absentToo ? found : found.filter((row) => row.stops.length > 0);
  }

  /**
   * *Återinsätt*, never refused for a clash and never stopped by the question: the reinstatement commits first, and what stands against the lesson is asked after, in a transaction of
   * its own. Asked inside the write, a statement of the question that failed, or the write's time limit, took the reinstatement with it. A question that fails leaves the answer
   * without `stops`, also for a year whose class lists cannot be counted yet (409 ROLLOVER_NOT_ACTIVATED). A move committed before the reinstatement is seen by the question, and a
   * move after it is judged against the reinstated lesson.
   */
  async reinstate(id: string, user: AuthenticatedUser): Promise<LessonActionResult & { stops?: DayMoveStop[] }> {
    const reinstated = await this.dated.reinstate(id, user);
    try {
      return { ...reinstated, stops: (await this.standingStops([id], user))[0]?.stops ?? [] };
    } catch (error) {
      // The code or the name, never the text: a database error's text can carry values from the statement.
      this.logger.warn(`What a reinstated lesson meets could not be asked [lesson=${id}, error=${errorTagOf(error)}]`);
      return reinstated;
    }
  }

  /**
   * The date's moved lessons, and its extra ones, that something stands against where they are now. A change of the grundschema is asked against the grundschema's own times, so a lesson that stands on
   * another day for its date can be given a teacher or a room that is busy there, and another lesson or a booking can be laid on it: the judge of a move is asked again, of the place
   * the lesson has. The rules that may be passed are not said (Flytta ändå passed them, and the row does not keep that). Writes and locks nothing.
   */
  async standing(date: string, user: AuthenticatedUser): Promise<DayMoveStanding[]> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const now = new Date();
      const day = new Date(`${date}T00:00:00.000Z`);
      const moved = await tx.calendarLesson.findMany({
        // An extra lesson (G6) too: a later change of the grundschema does not see it either.
        where: { schoolId, date: day, status: 'SCHEDULED', OR: [{ movedFromDate: { not: null } }, { addedAt: { not: null } }], startsAt: { gt: now } },
        select: { id: true },
        orderBy: DATE_LESSON_ORDER,
      });
      if (moved.length === 0) return [];
      const found = await standingStopsIn(tx, this.masters, schoolId, moved.map((row) => row.id), now);
      // An absent teacher alone is no stop: the day's cover says it, on the lesson's own row and on the cover board.
      return found.filter((row) => row.stops.length > 0).map(({ lessonId, stops }) => ({ lessonId, stops }));
    });
  }

  async move(id: string, dto: DayMoveDto, user: AuthenticatedUser): Promise<LessonActionResult> {
    const schoolId = requireSchoolId(user);
    const moved = await this.prisma.withRls(user, async (tx) => {
      // The publication lock, shared, first, as every writer of the schedule; then the lesson's teachers; then its row; then the day it goes to.
      await enterGrundschemaWrite(tx, schoolId);
      // The teachers BEFORE the row, as the cover writers take them (lockAbsent, then lockLessons): the other order deadlocks against a vikarie being put on this lesson.
      // A teacher who has changed meanwhile is refused below by the version.
      const standing = await readMovingLesson(tx, id, new Date());
      if (standing) await lockTeachersTogether(tx, standing.teachers.map((row) => row.teacherId));
      await lockLessons(tx, [id]);
      if (standing) await lockDayMoves(tx, schoolId, dto.date);
      // Read again behind the locks: what was waited for may have changed the lesson's teachers or its day.
      const lesson = await this.movable(tx, id, dto);
      const state = await lessonState(tx, 'calendar', id);
      if (!state || state.version !== dto.version) {
        throw new ConflictException({ message: 'The lesson has changed since it was looked at.', code: DAY_MOVE_CHANGED });
      }
      const verdict = await judgeDayMove(tx, await dayMoveContextOf(tx, this.masters, lesson.academicYearId), lesson, dto);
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
          roomChangedFromId: true,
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
        userIds: [...new Set([...recipients, ...row.teachers.map((teacher) => teacher.teacherId).filter((id) => id !== user.userId)])],
        type: 'SCHEDULE_CHANGED',
        children: await this.notifications.childrenToName(tx, recipients),
        meta: { subjectName: row.subject.name, startsAt: span.startsAt.toISOString(), fromStartsAt: row.startsAt.toISOString() },
      });
      return { result: { id: row.id, status: row.status, note: row.note }, from: lesson.date };
    });

    this.tell(user, schoolId, id, moved.from, dto.date);
    this.logger.log(`Lesson moved for its date [lesson=${id}]`);
    return moved.result;
  }

  /** The lesson, when it may be moved to `target` at all and the room asked for is the school's. Ångra says where its move put the lesson, and it must still stand there. */
  private async movable(tx: PrismaClient, id: string, target: DayMovePreviewDto): Promise<MovingLesson> {
    const now = new Date();
    const lesson = await readMovingLesson(tx, id, now);
    if (!lesson) throw lessonGone();
    if (target.from && !samePlace(placeOf(lesson), target.from)) throw new ConflictException({ message: 'The lesson has been changed since the move.', code: DAY_MOVE_MOVED_SINCE });
    const refusal = dayMoveRefusal(lesson, target, now);
    if (refusal) throw refused(refusal, lesson);
    if (target.roomId !== null && !(await tx.room.findUnique({ where: { id: target.roomId }, select: { id: true } }))) {
      throw new BadRequestException({ message: 'Room not found.', code: ROOM_NOT_FOUND });
    }
    return lesson;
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
