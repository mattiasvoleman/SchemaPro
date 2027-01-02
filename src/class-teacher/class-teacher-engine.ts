import { ConflictException, HttpException, Injectable, Logger } from '@nestjs/common';
import { Prisma, type ClassTeacherChange, type PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../database/prisma.service';
import { LESSON_IS_PLACED, MasterLessonsService, type DayLesson } from '../calendar/master-lessons.service';
import { corridorOfYear } from '../calendar/lesson-judge';
import { CalendarLessonsService } from '../calendar/calendar-lessons.service';
import { reconcilableLessons, removedOnUpdateAsCarried, rowsCarryingDayWork, standingDays } from '../calendar/propagate-template';
import { isoWeekday } from '../calendar/publish-days';
import { substituteNotedLessons } from '../lesson-log/substitute-noted';
import type { GradeNumbering } from '../common/grade-numbering';
import { boardCodeOf, readBoardFacts } from '../swaps/board-rules';
import { NotificationsService } from '../notifications/notifications.service';
import { RealtimeService } from '../realtime/realtime.service';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { enterGrundschemaWrite, publishModeOf, type PublishMode } from '../publication/publish-mode';
import { lockYearForGrundschemaEdit } from '../optimization/regeneration-lock';
import { errorTagOf, PUBLISH_LIMITS, PUBLISH_STATEMENTS, stoppedByOf } from './class-teacher-publish';
import { DIRECT_REACH_UNANSWERED } from '../publication/direct-reach';
import { lockDayMoves } from '../calendar/day-lock';
import { lockLessons } from '../cover/cover-decisions';
import { schoolTimezone } from '../cover/cover-context';
import { scopeOf } from '../calendar/lesson-roster';
import { toWallClock, zonedTimeToUtc } from '../common/utils/time';
import { windowOf } from '../common/lunch-window';
import { requireSchoolId } from '../common/utils/request-context';
import { datedConflicts, localMinutes, type DatedContext } from './dated-conflicts';
import { EvaluateScope, placementOf } from './evaluate-scope';
import { directDayReads, movesToUnpublishedDay } from './published-day';
import {
  isOccasionKind,
  DIRECT_REACH_UNANSWERED_REASON,
  LESSON_IS_PLACED_REASON,
  NOT_PUBLISHED_REASON,
  type ChangeKind,
  type ChangeView,
  type ConflictView,
  type FieldChange,
  type FrameReason,
  type PublishOutcome,
  type RemovalView,
  type StoppedBy,
  type Verdict,
} from './class-teacher.types';
import { CHANGE_LESSON_CANNOT_MOVE, CHANGE_LESSON_CHANGED, CHANGE_LESSON_GONE, CHANGE_TIME_TAKEN } from '../common/problems';

/** A draft as the Prisma client hands it. */
export type ChangeRow = ClassTeacherChange;

const minutesOf = (time: Date): number => Number(toWallClock(time).slice(0, 2)) * 60 + Number(toWallClock(time).slice(3));
const dayString = (date: Date | null): string | null => (date ? date.toISOString().slice(0, 10) : null);
const clockString = (time: Date | null): string | null => (time ? toWallClock(time) : null);
/** The problem `code` a 409 of the editor carries, when its body has one. */
const conflictCodeOf = (error: ConflictException): string | null => {
  const body = error.getResponse();
  return typeof body === 'object' && body !== null && typeof (body as { code?: unknown }).code === 'string' ? (body as { code: string }).code : null;
};
/** HH:MM on the school's clock of an instant. */
const clockOfInstant = (instant: Date, timezone: string): string => {
  const minutes = localMinutes(instant, timezone);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
};

export function toChangeView(row: ChangeRow): ChangeView {
  return {
    id: row.id,
    studentGroupId: row.studentGroupId,
    kind: row.kind,
    status: row.status,
    masterLessonId: row.masterLessonId,
    calendarLessonId: row.calendarLessonId,
    date: dayString(row.date),
    targetDate: dayString(row.targetDate),
    targetDayOfWeek: row.targetDayOfWeek,
    targetStart: clockString(row.targetStart),
    targetEnd: clockString(row.targetEnd),
    targetRoomId: row.targetRoomId,
    keepEnd: clockString(row.keepEnd),
    note: row.note,
    baseVersion: row.baseVersion,
    rev: row.rev,
    authorId: row.authorId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
  };
}

/** What differs between two snapshots of a lesson, field by field. Pure. */
export function diffSnapshots(was: unknown, now: unknown): FieldChange[] {
  const a = (was && typeof was === 'object' ? was : {}) as Record<string, unknown>;
  const b = (now && typeof now === 'object' ? now : {}) as Record<string, unknown>;
  const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  return fields
    .filter((field) => JSON.stringify(a[field] ?? null) !== JSON.stringify(b[field] ?? null))
    .map((field) => ({ field, was: a[field] ?? null, now: b[field] ?? null }));
}

/**
 * The parts of a draft the frame function reads, as the SQL arguments it takes.
 * `creating` is true only for a draft not yet written.
 */
export interface FrameInput {
  teacherId: string | null;
  studentGroupId: string;
  kind: ChangeKind;
  masterLessonId: string | null;
  calendarLessonId: string | null;
  targetDate: string | null;
  targetDayOfWeek: number | null;
  targetStart: string | null;
  targetEnd: string | null;
  targetRoomId: string | null;
  keepEnd: string | null;
}

export const frameInputOf = (row: ChangeRow): FrameInput => ({
  teacherId: row.authorId,
  studentGroupId: row.studentGroupId,
  kind: row.kind,
  masterLessonId: row.masterLessonId,
  calendarLessonId: row.calendarLessonId,
  targetDate: dayString(row.targetDate),
  targetDayOfWeek: row.targetDayOfWeek,
  targetStart: clockString(row.targetStart),
  targetEnd: clockString(row.targetEnd),
  targetRoomId: row.targetRoomId,
  keepEnd: clockString(row.keepEnd),
});

/** Asks the database's frame (app.class_teacher_frame); null when the change is the teacher's to make. */
export async function askFrame(tx: PrismaClient, input: FrameInput, creating: boolean): Promise<FrameReason | null> {
  const rows = await tx.$queryRaw<{ reason: string | null }[]>(Prisma.sql`
    SELECT app.class_teacher_frame(
      ${input.teacherId}::uuid, ${input.studentGroupId}::uuid, ${input.kind}::"ClassTeacherChangeKind",
      ${input.masterLessonId}::uuid, ${input.calendarLessonId}::uuid,
      ${input.targetDate}::date, ${input.targetDayOfWeek}::integer, ${input.targetStart}::time, ${input.targetEnd}::time,
      ${input.targetRoomId}::uuid, ${input.keepEnd}::time, ${creating}::boolean) AS "reason"`);
  return (rows[0]?.reason ?? null) as FrameReason | null;
}

/** The lesson's version and snapshot as the database has them now; null when it is gone. */
export async function lessonState(
  tx: PrismaClient,
  layer: 'master' | 'calendar',
  lessonId: string,
): Promise<{ version: string; snapshot: Record<string, unknown> } | null> {
  const rows =
    layer === 'master'
      ? await tx.$queryRaw<{ version: string | null; snapshot: Record<string, unknown> | null }[]>(
          Prisma.sql`SELECT app.class_teacher_master_version(${lessonId}::uuid) AS "version", app.class_teacher_master_snapshot(${lessonId}::uuid) AS "snapshot"`,
        )
      : await tx.$queryRaw<{ version: string | null; snapshot: Record<string, unknown> | null }[]>(
          Prisma.sql`SELECT app.class_teacher_calendar_version(${lessonId}::uuid) AS "version", app.class_teacher_calendar_snapshot(${lessonId}::uuid) AS "snapshot"`,
        );
  const row = rows[0];
  if (!row || row.version === null || row.snapshot === null) return null;
  return { version: row.version, snapshot: row.snapshot };
}

/**
 * Which of the template's lessons Generera wrote from a förläggning on a timplanspost (MasterLessons.fromPlacement). The editor refuses
 * every change of such a lesson but lock, unlock and park (LESSON_IS_PLACED), so a draft of the template for one is refused here
 * before it is written, and not found out at the editor with no clash to name.
 */
export async function placedMasters(tx: PrismaClient, lessonIds: readonly string[]): Promise<Set<string>> {
  if (lessonIds.length === 0) return new Set();
  const rows = await tx.masterLesson.findMany({ where: { id: { in: [...lessonIds] }, fromPlacement: true }, select: { id: true } });
  return new Set(rows.map((row) => row.id));
}

/** What a verdict is asked for. */
export interface EvaluateOptions {
  /** A NEW draft, not yet written: a change waiting on the other layer stops it. */
  creating?: boolean;
  /**
   * The verdict goes to a klasslärare and not to an administrator. In a school
   * that publishes through a draft the grundschema is hidden from teachers
   * (20261011100000), so a clash with it is named by its kind alone: "the room
   * is taken", never whose lesson or when.
   */
  forTeacher?: boolean;
  /**
   * The reads made once for a LIST of drafts (evaluate-scope.ts): the administrator's list of waiting drafts and a klasslärare's check judge every draft in one transaction, and the
   * scope answers what each would have read for itself. Absent for a draft judged alone (publication, the preview), which reads as it always did. Never with `creating`.
   */
  scope?: EvaluateScope;
  /**
   * The publication carries the change out and says what it took from the editor's own answer (`PublishOutcome.removed`), so it does not ask what the change would take beforehand: that
   * is the preview's, and its reads (a statement for the template's rows, two for what the rows carry) are made in the transaction that holds the publication's locks and thrown away.
   */
  withoutRemoval?: boolean;
}

/**
 * A klasslärare's drafts, judged and carried out.
 *
 * ONE CHECK. A draft is judged by the rules the schemaläggare's editor holds a
 * placement to, and by no rules of its own: the clash rule
 * (MasterLessonsService.findConflicts) for the grundschema and, held against
 * the date's lessons, for one date (dated-conflicts.ts); the board's three
 * hard rules, ramtid, the class's meal and a closure on årskurser, as G1's swap
 * search holds a landing to them (swaps/board-rules.ts), for both layers. The
 * frame is the database's (app.class_teacher_frame), asked again at every check
 * and every publication, since the schemaläggare may close an hour or give a
 * lesson another teacher after a draft was written.
 *
 * WHAT PUBLISHING A CHANGE OF THE TEMPLATE DOES TO THE CALENDAR is said before
 * it is done. In a school that publishes at once, MasterLessonsService.update
 * moves the future dated lessons with the template and removes the ones that
 * would land in the past or past the template's own end
 * (propagateTemplateChange; wouldRemoveOnUpdate counts them, as the swap dialog
 * does, and the rows it takes because they would land beside a row of the lesson that
 * stays, NO TWIN, with the days those rows stand on). It also rewrites the day, the time and the room of a lesson that was
 * changed for one date, which would put a moved lesson on a third day and a
 * lesson with its own room for the date back in the template's: a change of the
 * template meets such a lesson as a clash (EXCEPTION), and waits until the date
 * has passed or the lesson is put back.
 *
 * ONE WRITER. A published draft is carried out by the services the editor and
 * the day operations use (MasterLessonsService.update and create,
 * CalendarLessonsService.cancel and changeRoom), as the administrator the
 * appointment runs as, so every lock, notice and log they have is kept. The one
 * write with no service of its own, a lesson moved for one date, is below and
 * judged by datedConflicts under the lesson's row lock. A draft is carried out in
 * the same transaction that marks it published, behind a lock of its own (see
 * publishOne), so that two who publish it at once carry it out once and a
 * failure leaves the lesson and the draft as they were.
 */
@Injectable()
export class ClassTeacherEngine {
  private readonly logger = new Logger(ClassTeacherEngine.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly masters: MasterLessonsService,
    private readonly dated: CalendarLessonsService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeService,
  ) {}

  /**
   * Judges one draft (or an unwritten one, with `creating`) in the caller's
   * transaction. A draft already written is not stopped by the neighbour on
   * the other layer that it was written beside; a new one is.
   */
  async evaluate(tx: PrismaClient, change: ChangeRow, options: EvaluateOptions = {}): Promise<Verdict> {
    const scope = options.creating === true ? undefined : options.scope;
    const layerIsDated = isOccasionKind(change.kind);
    const lessonId = layerIsDated ? change.calendarLessonId : change.masterLessonId;
    if (!lessonId) return { state: 'GONE' };

    const refusal = scope ? await scope.frame(tx, change) : await askFrame(tx, frameInputOf(change), options.creating === true);
    if (refusal === 'LESSON_GONE') return { state: 'GONE' };
    if (refusal) return { state: 'REFUSED', reason: refusal };

    const layer = layerIsDated ? 'calendar' : 'master';
    const now = scope ? await scope.state(tx, layer, lessonId) : await lessonState(tx, layer, lessonId);
    if (!now) return { state: 'GONE' };
    if (now.version !== change.baseVersion) {
      return { state: 'STALE', changed: diffSnapshots(change.baseSnapshot, now.snapshot) };
    }

    // A lesson Generera wrote from a förläggning is not moved by a draft of the template (one date's change is another matter): the
    // editor would refuse it with LESSON_IS_PLACED, and a clash search would find nothing to name.
    if (!layerIsDated && (scope ? await scope.isPlaced(tx, lessonId) : (await placedMasters(tx, [lessonId])).has(lessonId))) return { state: 'REFUSED', reason: LESSON_IS_PLACED_REASON };

    const mode = scope ? await scope.mode(tx, change.schoolId) : await publishModeOf(tx, change.schoolId);
    const conflicts = layerIsDated ? await this.occasionConflicts(tx, change, scope) : await this.templateConflicts(tx, change, mode, scope);
    if (conflicts === NOT_PUBLISHED_REASON) return { state: 'REFUSED', reason: NOT_PUBLISHED_REASON };
    if (conflicts.length > 0) {
      // The clashes with a draft grundschema are named by kind alone to a teacher (a clash with the calendar is the calendar's, which they read).
      const hidden = options.forTeacher === true && mode === 'DRAFT' && !layerIsDated;
      return { state: 'CONFLICT', conflicts: hidden ? conflicts.map(({ kind }) => ({ kind })) : conflicts };
    }
    const removes = mode === 'DRAFT' || options.withoutRemoval === true ? null : await this.removalOf(tx, change, scope);
    return removes ? { state: 'OK', removes } : { state: 'OK' };
  }

  /**
   * A scope read for these drafts: the reads each would make for itself, made once for all of them (evaluate-scope.ts). `evaluate(tx, row, { scope })` takes its facts from it. For a
   * list judged in ONE transaction that writes nothing.
   */
  async scopeFor(tx: PrismaClient, rows: readonly ChangeRow[]): Promise<EvaluateScope> {
    const scope = new EvaluateScope({ masters: this.masters, frameInputOf, askFrame, lessonState, placedMasters });
    await scope.prime(tx, rows);
    return scope;
  }

  // ---------------------------------------------------------------------
  // The conflicts
  // ---------------------------------------------------------------------

  /** What the clash rule and the board read a year through: its pupils (the roster basis) and the way its årskurser are numbered. */
  private async datedContext(tx: PrismaClient, academicYearId: string): Promise<DatedContext> {
    const year = await tx.academicYear.findUnique({ where: { id: academicYearId }, select: { gradeNumbering: true } });
    return {
      masters: this.masters,
      basis: await rostersOfYear(tx, { role: 'SCHOOL_ADMIN' }, academicYearId),
      gradeNumbering: (year?.gradeNumbering ?? 'NIOARIG') as GradeNumbering,
    };
  }

  /** The clashes of a change of one date; NOT_PUBLISHED for a move to a day that has no published schedule to clash with (published-day.ts). */
  private async occasionConflicts(tx: PrismaClient, change: ChangeRow, scope?: EvaluateScope): Promise<ConflictView[] | typeof NOT_PUBLISHED_REASON> {
    if (change.kind === 'OCCASION_CANCEL' || !change.calendarLessonId) return [];
    const lesson = scope
      ? await scope.occasion(tx, change.calendarLessonId)
      : await tx.calendarLesson.findUnique({
          where: { id: change.calendarLessonId },
          select: {
            id: true,
            date: true,
            movedFromDate: true,
            startsAt: true,
            endsAt: true,
            roomId: true,
            subjectId: true,
            studentGroupId: true,
            studentGroup: { select: { academicYearId: true } },
            teachers: { select: { teacherId: true } },
            extraGroups: { select: { studentGroupId: true } },
            participants: { select: { studentId: true } },
          },
        });
    if (!lesson) return [];
    const schoolId = requireSchoolFrom(change);
    const timezone = scope ? await scope.timezone(tx, schoolId) : await schoolTimezone(tx, schoolId);
    if (change.kind === 'OCCASION_MOVE' && change.targetDate && change.targetStart && change.targetEnd) {
      const unpublished = await movesToUnpublishedDay(
        {
          schoolId,
          academicYearId: lesson.studentGroup.academicYearId,
          studentGroupId: lesson.studentGroupId,
          date: lesson.date,
          movedFromDate: lesson.movedFromDate,
          targetDate: change.targetDate,
          targetStart: change.targetStart,
          targetEnd: change.targetEnd,
        },
        scope ? scope.dayReads(tx, timezone) : directDayReads(tx, timezone),
      );
      if (unpublished) return NOT_PUBLISHED_REASON;
    }
    const { date, startsAt, endsAt, roomId } = placementOf(change, lesson, timezone);
    const context = scope ? await scope.datedContext(tx, lesson.studentGroup.academicYearId) : await this.datedContext(tx, lesson.studentGroup.academicYearId);
    return datedConflicts(
      tx,
      context,
      {
        lessonId: lesson.id,
        academicYearId: lesson.studentGroup.academicYearId,
        schoolId: change.schoolId,
        subjectId: lesson.subjectId,
        date,
        startsAt,
        endsAt,
        roomId,
        studentGroupId: lesson.studentGroupId,
        teacherIds: lesson.teachers.map((row) => row.teacherId),
        extraGroupIds: lesson.extraGroups.map((row) => row.studentGroupId),
        participantIds: lesson.participants.map((row) => row.studentId),
        timezone,
      },
      scope?.dated(tx, change.schoolId),
    );
  }

  private async templateConflicts(tx: PrismaClient, change: ChangeRow, mode: PublishMode, scope?: EvaluateScope): Promise<ConflictView[]> {
    if (!change.masterLessonId || change.targetDayOfWeek === null || !change.targetStart || !change.targetEnd) return [];
    const lesson = scope
      ? await scope.master(tx, change.masterLessonId)
      : await tx.masterLesson.findUnique({
          where: { id: change.masterLessonId },
          include: { extraGroups: { select: { studentGroupId: true } }, participants: { select: { studentId: true } }, subject: { select: { name: true } } },
        });
    if (!lesson) return [];
    const context = scope ? await scope.datedContext(tx, lesson.academicYearId) : await this.datedContext(tx, lesson.academicYearId);
    const split = change.kind === 'TEMPLATE_SPLIT';
    const candidate = {
      dayOfWeek: change.targetDayOfWeek,
      startMinutes: minutesOf(change.targetStart),
      endMinutes: minutesOf(change.targetEnd),
      teacherId: lesson.teacherId,
      coTeacherId: lesson.coTeacherId,
      roomId: change.targetRoomId ?? lesson.roomId,
      extraGroupIds: [],
      studentIds: [],
      recurrence: lesson.recurrence,
      startDate: lesson.startDate,
      endDate: lesson.endDate,
    };
    const identity = { id: split ? null : lesson.id, academicYearId: lesson.academicYearId, studentGroupId: lesson.studentGroupId, subjectId: lesson.subjectId };
    // A split's second part is a new lesson beside the first, which is shorter than the lesson was: on the same
    // day it stands in the lesson's place, shortened, so it is not a clash with itself.
    const shortened: DayLesson[] =
      split && change.keepEnd && change.targetDayOfWeek === lesson.dayOfWeek
        ? [{ ...lesson, endTime: change.keepEnd, extraGroups: [], participants: [] }]
        : [];
    const hits = await this.masters.findConflicts(tx, context.basis, identity, candidate, {
      ...(split ? { excludeIds: [lesson.id], alongside: shortened } : {}),
      ...(scope ? { reads: scope.reads } : {}),
      // The corridor between two lessons (changeover.ts, F1): carrying the change out goes through the hand edit's judge, which holds it, so the draft says it before.
      corridor: corridorOfYear(tx, { academicYearId: lesson.academicYearId, schoolId: lesson.schoolId, basis: context.basis, gradeNumbering: context.gradeNumbering }, scope?.reads),
    });
    const hitIds = hits.map((hit) => hit.masterLessonId).filter((id): id is string => Boolean(id));
    const others = scope
      ? await scope.othersNamed(tx, lesson.academicYearId, hitIds)
      : await tx.masterLesson.findMany({
          where: { id: { in: hitIds } },
          select: { id: true, dayOfWeek: true, startTime: true, endTime: true, subject: { select: { name: true } }, studentGroup: { select: { name: true } } },
        });
    const byId = new Map(others.map((other) => [other.id, other]));
    const views: ConflictView[] = [];
    for (const hit of hits) {
      const other = hit.masterLessonId ? byId.get(hit.masterLessonId) : undefined;
      views.push({
        kind: hit.kind === 'DAY' ? 'DAY' : hit.corridorMinutes ? 'CHANGEOVER' : hit.kind,
        ...(other
          ? { other: { className: other.studentGroup.name, subjectName: other.subject.name, day: other.dayOfWeek, start: toWallClock(other.startTime), end: toWallClock(other.endTime) } }
          : {}),
      });
    }

    // The board's hard rules, as G1's swap search holds a landing to them: the new slot of the lesson (of a split, the second part).
    const groups = [lesson.studentGroupId, ...lesson.extraGroups.map((row) => row.studentGroupId)];
    const boardInput = {
      academicYearId: lesson.academicYearId,
      schoolId: lesson.schoolId,
      gradeNumbering: context.gradeNumbering,
      basis: context.basis,
      groupIds: groups,
      weekday: change.targetDayOfWeek,
    };
    const facts = scope ? await scope.boardFacts(tx, boardInput) : await readBoardFacts(tx, boardInput);
    // The weeks the lesson runs in: a meal of another part of the läsår is not its meal.
    const board = boardCodeOf(
      facts,
      groups,
      { dayOfWeek: change.targetDayOfWeek, startMinutes: candidate.startMinutes, endMinutes: candidate.endMinutes },
      windowOf(lesson),
    );
    if (board !== null) views.push({ kind: board });

    if (mode === 'DIRECT') views.push(...(await this.exceptionsOf(tx, lesson, scope)));
    return views;
  }

  /**
   * The future dated lessons of a template that were changed for their date
   * (to another day, another hour or another room than the template's). A
   * change of the template in a school that publishes at once rewrites the day
   * (by the template's shift from where the lesson stands now), the hour and
   * the room of every such lesson (propagateTemplateChange, 'update'), which
   * carries a lesson moved from a Monday to a Tuesday to a third day and puts a
   * lesson whose room was changed for its date (OCCASION_ROOM) back in the
   * template's room, unasked and unannounced. Named by the date's lesson, so
   * that the klasslärare sees which date is in the way; the first five.
   */
  private async exceptionsOf(
    tx: PrismaClient,
    lesson: { id: string; schoolId: string; dayOfWeek: number; startTime: Date; endTime: Date; roomId: string | null; subject: { name: string }; studentGroupId: string },
    scope?: EvaluateScope,
  ): Promise<ConflictView[]> {
    const timezone = scope ? await scope.timezone(tx, lesson.schoolId) : await schoolTimezone(tx, lesson.schoolId);
    const rows = scope
      ? await scope.reconcilableOf(tx, lesson.id)
      : await tx.calendarLesson.findMany({
          where: reconcilableLessons(lesson.id),
          select: { date: true, startsAt: true, endsAt: true, roomId: true, studentGroup: { select: { name: true } } },
          orderBy: { startsAt: 'asc' },
        });
    const start = minutesOf(lesson.startTime);
    const end = minutesOf(lesson.endTime);
    return rows
      .filter((row) => {
        const day = dayString(row.date)!;
        return (
          isoWeekday(day) !== lesson.dayOfWeek ||
          localMinutes(row.startsAt, timezone) !== start ||
          localMinutes(row.endsAt, timezone) !== end ||
          row.roomId !== lesson.roomId
        );
      })
      .slice(0, 5)
      .map((row) => ({
        kind: 'EXCEPTION' as const,
        other: {
          className: row.studentGroup.name,
          subjectName: lesson.subject.name,
          date: dayString(row.date)!,
          start: clockOfInstant(row.startsAt, timezone),
          end: clockOfInstant(row.endsAt, timezone),
        },
      }));
  }

  /**
   * How many of the template's future dated lessons publishing the change
   * removes (and how many of those carry a log, a homework or a note to a
   * vikarie): propagateTemplateChange's own removal decision (standsAt) asked
   * of the rows it would reconcile, before anything is written. Only a move
   * carries lessons to another day; a split leaves the first part where it is.
   */
  private async removalOf(tx: PrismaClient, change: ChangeRow, scope?: EvaluateScope): Promise<RemovalView | null> {
    if (change.kind !== 'TEMPLATE_MOVE' || !change.masterLessonId || change.targetDayOfWeek === null || !change.targetStart || !change.targetEnd) return null;
    const lesson = scope
      ? await scope.master(tx, change.masterLessonId)
      : await tx.masterLesson.findUnique({
          where: { id: change.masterLessonId },
          select: { dayOfWeek: true, startTime: true, endTime: true, recurrence: true, startDate: true, endDate: true, roomId: true },
        });
    if (!lesson) return null;
    const rows = scope
      ? await scope.reconcilableOf(tx, change.masterLessonId)
      : await tx.calendarLesson.findMany({
          where: reconcilableLessons(change.masterLessonId),
          select: { id: true, date: true, startsAt: true, movedFromDate: true, movedFromStartsAt: true, movedFromEndsAt: true, _count: { select: { lessonLogs: true } } },
        });
    if (rows.length === 0) return null;
    const timezone = scope ? await scope.timezone(tx, change.schoolId) : await schoolTimezone(tx, change.schoolId);
    const now = new Date();
    const after = {
      dayOfWeek: change.targetDayOfWeek,
      startTime: change.targetStart,
      endTime: change.targetEnd,
      recurrence: lesson.recurrence,
      startDate: lesson.startDate,
      endDate: lesson.endDate,
    };
    // A row that would land beside a row of the lesson that stays (a cancelled one, one with a register) is taken as well (NO TWIN, propagateTemplateChange): the days those rows
    // stand on are asked, in one more statement, of a move that changes the weekday only.
    const standing = lesson.dayOfWeek === change.targetDayOfWeek ? undefined : (await standingDays(tx, [change.masterLessonId], now)).get(change.masterLessonId);
    // A change that moves nothing (the weekday and the clock are the lesson's own) is carried as the editor carries an edit that moved nothing: it takes only the rows that no longer stand, and
    // leaves a row a klasslärare has moved for its day (onlyDrift, g656 #3). Where two rows of the lesson would land on one day, the heavier keeps it, as the edit decides (g645 F5, g656 #2).
    const onlyDrift =
      lesson.dayOfWeek === change.targetDayOfWeek &&
      lesson.startTime?.getTime() === change.targetStart.getTime() &&
      lesson.endTime?.getTime() === change.targetEnd.getTime() &&
      // Another room is a change of the slot to the editor (slotMoved in MasterLessonsService.update): it carries every row then, and takes a row a klasslärare has moved that no longer stands.
      (change.targetRoomId === null || change.targetRoomId === lesson.roomId);
    const removed = await removedOnUpdateAsCarried(tx, rows, { dayOfWeek: lesson.dayOfWeek }, after, timezone, now, { ...(standing ? { standing } : {}), lessonRoomId: lesson.roomId, onlyDrift });
    if (removed.length === 0) return null;
    const noted = scope ? await scope.notedAmong(tx, removed.map((row) => row.id)) : await substituteNotedLessons(tx, removed.map((row) => row.id));
    // What the rows carry of their day, of every kind Direkt says of the rows it takes (a vikarie, a room of its own, a note, a log, a pupil moved ...): two statements for the rows that are taken, and none
    // when none is.
    const carrying = await rowsCarryingDayWork(tx, removed, lesson.roomId);
    return { lessons: removed.length, withLog: removed.filter((row) => row._count.lessonLogs > 0 || noted.has(row.id)).length, withDayWork: carrying.size };
  }

  // ---------------------------------------------------------------------
  // Carrying a draft out
  // ---------------------------------------------------------------------

  /**
   * Judges a draft and, if it passes, writes it through the editor's own services as `actor` and marks it published: ALL IN ONE TRANSACTION. Each draft is its own transaction:
   * what one does not stop another that does not need it, and a draft that fails is left a draft, untouched (the transaction rolled back).
   *
   * THE ORDER OF THE LOCKS is the editor's own, with the draft's own lock among them:
   *   1. the school's publication lock, shared (`enterGrundschemaWrite`), which every writer of the schedule takes first;
   *   2. for a change of the template, the year's lock for a grundschema edit (`lockYearForGrundschemaEdit`: shared, at most 5 s, then 409 SCHEDULE_BUSY), which the editor's
   *      `update` and `create` take themselves at their start; here it is taken before the draft's lock, so that a rewrite of the year (Generera, an apply, a restore: the year
   *      exclusively) that waits for a publisher and a publisher that waits for the year never hold each other's;
   *   3. the draft's LOCK, an advisory lock on the draft's id (`lockDraft`), which only a publisher of that same draft takes;
   *   4. the lessons' rows, in the order the services take them (a lesson's own row, in id order where they take several);
   *   5. (the weekday, when a service takes it, as the last of them;)
   *   6. the draft's ROW, at the mark, as the last thing before the COMMIT, and never waited for (`holdUnchanged`).
   * The draft's row is NOT held across the writing. It is the target of every foreign key that points at what a draft is about: deleting a lesson, a room, a class, a year or a person
   * sets the draft's reference to NULL (ON DELETE SET NULL) or deletes the draft (CASCADE), and that statement takes the draft's row while the deleter still holds the rows it
   * deleted. A publisher that held the row while it asked for a lesson's row, and a deleter that held the lesson while the key action asked for the row, waited for each other
   * (40P01): the row was no leaf. The advisory lock is: nothing but a publisher of the same draft takes it, and a publisher that holds it waits for lessons' rows only, which are
   * held by writers that never ask for the draft's lock.
   * Nor is the row WAITED FOR at the mark, where the publisher holds the lessons. Somebody who deletes a room, a class, a year or a person takes the drafts' rows and the lessons' rows
   * in the order the keys' actions run, which is the order of their triggers' names: that is the keys' ids compared as TEXT, so it is not the order they were made in and can differ
   * between two databases with the same schema. A deleter that came to the draft first would hold it and wait for a lesson the publisher holds. A row that is held by somebody
   * else is being written or deleted: the publisher does not wait for it, rolls back and answers GONE. So no cycle can go through the draft's row, whatever the order is.
   *
   * ONE WINNER. Two who publish the same draft at once (the klasslärare and the schemaläggare, two tabs, two administrators) meet at the draft's lock: the second waits for the
   * first's COMMIT, reads the row as it stands then (published) and answers GONE, whenever it started. (A compare-and-set on the revision in a transaction of its own, which this
   * used to be, let a second publisher that read the draft after the first's claim and before its mark claim it again and carry it out a second time: a lesson split twice was
   * three lessons.) A draft edited, discarded or published by somebody else after it was read has another revision or status: also GONE, said at the start when it is seen there and at
   * the mark when it happens during the writing (the mark is held to the revision that was read, so the transaction rolls back and the lesson is as it was).
   * A publisher whose transaction FAILS before its mark (a wait for the draft's lock that ran out of time, a connection that went) and then finds the draft published is the second one too:
   * GONE, and it says nothing of what the other carried out (`afterFailure`, g597 L-3).
   *
   * The services take the first two locks again: a lock that the transaction holds already is given at once, whoever waits for it exclusively meanwhile (kl-l10).
   *
   * WHAT IS LEFT AFTER THE COMMIT, for a change of one date: the cover board's broadcast, and the lesson to the teachers' apps (`lessonAndBoard`), which the apps keep offline and
   * which must therefore not be told of a lesson that was rolled back. A change of the template is told by its service after the commit, as a hand edit is. Nobody waits for these, so
   * a process that stops between the COMMIT and them tells nobody, and the next read of the lesson shows it. The notices and the change log are written in the transaction,
   * as the services always did, so they go with the lesson or not at all.
   */
  async publishOne(actor: AuthenticatedUser, change: ChangeRow, options: Pick<EvaluateOptions, 'forTeacher'> = {}): Promise<PublishOutcome> {
    const schoolId = requireSchoolId(actor);
    const after: Array<() => void> = [];
    // Set when this call's own transaction has made the mark: only then is a PUBLISHED row after a failure this call's (a COMMIT whose answer was lost), and not somebody else's (g597 L-3).
    let reachedMark = false;
    // Only what the type says: a publication judges with what it reads here, behind the draft's lock, and never with a scope that a list read earlier (or `creating`), whatever object it was handed.
    const judging: EvaluateOptions = options.forTeacher === true ? { forTeacher: true, withoutRemoval: true } : { withoutRemoval: true };
    try {
      const outcome = await this.prisma.withRls(actor, async (tx): Promise<PublishOutcome> => {
        await enterGrundschemaWrite(tx, schoolId);
        if (!isOccasionKind(change.kind)) await lockYearForGrundschemaEdit(tx, change.academicYearId);
        const held = await lockDraft(tx, change.id);
        if (!held || held.status !== 'DRAFT' || held.rev !== change.rev) return { id: change.id, outcome: 'GONE' };
        const verdict = await this.evaluate(tx, change, judging);
        switch (verdict.state) {
          case 'GONE':
            return { id: change.id, outcome: 'GONE' };
          case 'REFUSED':
            return { id: change.id, outcome: 'REFUSED', reason: verdict.reason };
          case 'STALE':
            return { id: change.id, outcome: 'STALE', changed: verdict.changed };
          case 'CONFLICT':
            return { id: change.id, outcome: 'CONFLICT', conflicts: verdict.conflicts };
          case 'OK':
            break;
        }
        const removed = await this.carryOut(tx, actor, change, after);
        // The klasslärare saved or discarded the draft while it was carried out (nothing held its row), or somebody is writing it now: the transaction is rolled back, and the
        // draft is as they leave it.
        if (!(await holdUnchanged(tx, change))) throw new DraftMovedUnderPublication();
        // The mark, with the lesson's change in the same transaction: the guard stamps who published and when, and counts the revision up once.
        const marked = await tx.classTeacherChange.updateMany({ where: { id: change.id, rev: change.rev, status: 'DRAFT' }, data: { status: 'PUBLISHED' } });
        if (marked.count !== 1) throw new DraftMovedUnderPublication();
        reachedMark = true;
        return { id: change.id, outcome: 'PUBLISHED', ...(removed && removed.lessons > 0 ? { removed } : {}) };
      });
      for (const say of after) say();
      return outcome;
    } catch (error) {
      if (error instanceof DraftMovedUnderPublication) return { id: change.id, outcome: 'GONE' };
      if (error instanceof ConflictException && conflictCodeOf(error) === LESSON_IS_PLACED) {
        // Written from a förläggning in between the judging and the writing: not a clash, and said as what it is.
        return { id: change.id, outcome: 'REFUSED', reason: LESSON_IS_PLACED_REASON };
      }
      if (error instanceof ConflictException && conflictCodeOf(error) === DIRECT_REACH_UNANSWERED) {
        // The editor's guard (P5): the change would have reached families in Direkt and the school has not been asked. Not a clash, and nothing
        // a retry changes: an administrator answers the question when she makes a change in Schema.
        return { id: change.id, outcome: 'REFUSED', reason: DIRECT_REACH_UNANSWERED_REASON };
      }
      if (error instanceof ConflictException) {
        // The editor's own check found a clash this one did not (a write in between): named by asking again.
        const again = await this.prisma.withRls(actor, (tx) => this.evaluate(tx, change, judging)).catch(() => null);
        return { id: change.id, outcome: 'CONFLICT', conflicts: again?.state === 'CONFLICT' ? again.conflicts : [] };
      }
      if (error instanceof HttpException) {
        this.logger.warn(`A class teacher change was refused by the editor [change=${change.id}, status=${error.getStatus()}]`);
        return { id: change.id, outcome: 'FAILED' };
      }
      return this.afterFailure(actor, change, error, after, reachedMark);
    }
  }

  /**
   * What a failure that is no refusal came to. The draft is one transaction, so there are only two things it can have been: the transaction rolled back (a connection that went, a time that
   * ran out, a database error: nothing of the lesson or the draft is saved, and nothing was told), or it COMMITTED and the answer was lost on the way back. The draft's row says which: it is
   * PUBLISHED when this call's own commit happened (the answer is PUBLISHED, and what is left for after the commit is said now; only a transaction that reached its mark can have
   * made it, `reachedMark`), a draft as it was when it did not (FAILED: the lesson is as it was and the draft is still there), and not there at all when somebody threw it away meanwhile
   * (GONE). A row that is PUBLISHED after a failure BEFORE the mark is another publisher's: GONE too, carrying `stoppedBy` as any failure does, and nothing is said. The row is read BEHIND the publishers' lock: a transaction whose answer was lost can still be on its way to its COMMIT, and it holds the lock until it has
   * ended, so a row read past it could say DRAFT of a draft that is published a moment later. If the row cannot be read either (the wait for the lock ran out of time among the reasons),
   * nothing can be said: MAYBE_PUBLISHED, and the person looks at the lesson before they publish again. A transaction that
   * never started (no connection to give) wrote nothing and says so as NOT_TRIED. A failure that is the server running out of time or connections carries `stoppedBy` on its outcome, and
   * `publishClass` stops after it.
   */
  private async afterFailure(actor: AuthenticatedUser, change: ChangeRow, error: unknown, after: Array<() => void>, reachedMark: boolean): Promise<PublishOutcome> {
    const stoppedBy = stoppedByOf(error);
    if (stoppedBy === 'BUSY') return { id: change.id, outcome: 'NOT_TRIED', stoppedBy };
    let row: { status: string } | null | undefined;
    let reading: ReturnType<typeof stoppedByOf> = null;
    try {
      row = await this.prisma.withRls(actor, async (tx) => {
        await takeDraftLock(tx, change.id);
        return tx.classTeacherChange.findUnique({ where: { id: change.id }, select: { status: true } });
      });
    } catch (second) {
      row = undefined;
      // The wait for the lock ran out of time, or there was no connection to read with: the next draft would wait just as long, so the call stops here too (as it does for the first failure).
      reading = stoppedByOf(second);
    }
    const reason = stoppedBy ?? reading;
    const mark = reason ? { stoppedBy: reason } : {};
    this.logger.warn(`A class teacher change failed [change=${change.id}, kind=${change.kind}, row=${row === undefined ? 'UNKNOWN' : (row?.status ?? 'GONE')}, error=${errorTagOf(error)}]`);
    if (row === undefined) return { id: change.id, outcome: 'MAYBE_PUBLISHED', ...mark };
    if (row?.status === 'PUBLISHED') {
      // Published by this call only if its transaction reached the mark and the COMMIT's answer was lost. A transaction that failed before it (it waited for the draft's lock and ran out of time, a connection that went)
      // and finds the draft published has lost it to another publisher, who says what it carried out itself: GONE, as for every draft another got to first, and nothing said twice (g597 L-3).
      if (!reachedMark) return { id: change.id, outcome: 'GONE', ...mark };
      for (const say of after) say();
      return { id: change.id, outcome: 'PUBLISHED', ...mark };
    }
    // The draft is not there: the klasslärare threw it away (or its class, year or school went) while the transaction failed. FAILED says "the draft is still there", so it is GONE, as every other
    // way to find a draft thrown away is.
    if (row === null) return { id: change.id, outcome: 'GONE', ...mark };
    return { id: change.id, outcome: 'FAILED', ...mark };
  }

  /** The clock the call's own time is read from (a method, so that a spec can move it). */
  protected clock(): number {
    return Date.now();
  }

  /**
   * Publishes a class's waiting drafts (or the ones named), as `actor`. A
   * clash that goes away when another draft has been carried out first (a
   * lesson moved into the hour a second lesson leaves) is met by asking again
   * after a pass that published something; nothing is retried that no draft
   * made room for. Two lessons that exchange hours are not met: each one's
   * target is the other's hour, neither comes first, and both stay drafts with
   * the clash (the schemaläggare's swap, G1, moves them together).
   *
   * The answer has an outcome for each draft named, in the order named: one
   * that is no longer waiting is GONE.
   *
   * THE CALL HAS A LIMIT (PUBLISH_LIMITS). Each draft is charged by its kind before it is tried, a draft tried again after a clash is charged again, and
   * when the next draft would take the call over the budget, or the call has been going too long, it stops: the drafts it did not reach are NOT_TRIED with the reason (`stoppedBy`:
   * BUDGET means the page asks again for the rest). One draft's failure never stops the others (each is its own transactions); a server that could not go on does (TIME, BUSY), and
   * what is left is said as not tried.
   */
  async publishClass(
    actor: AuthenticatedUser,
    studentGroupId: string,
    only?: readonly string[],
    options: Pick<EvaluateOptions, 'forTeacher'> = {},
  ): Promise<PublishOutcome[]> {
    const began = this.clock();
    const waiting = await this.prisma.withRls(actor, (tx) =>
      tx.classTeacherChange.findMany({
        where: { studentGroupId, status: 'DRAFT', ...(only ? { id: { in: [...only] } } : {}) },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    );
    const outcomes = new Map<string, PublishOutcome>();
    let pending = waiting;
    let spent = 0;
    let tried = 0;
    let stoppedBy: StoppedBy | null = null;
    passes: for (let pass = 0; pass < 4 && pending.length > 0; pass++) {
      let published = 0;
      const retry: ChangeRow[] = [];
      for (const change of pending) {
        // The first draft of a call is always tried; after it, a draft is tried only if the budget and the time allow it.
        if (tried > 0) {
          if (spent + PUBLISH_STATEMENTS[change.kind] > PUBLISH_LIMITS.statements) {
            stoppedBy = 'BUDGET';
            break passes;
          }
          if (this.clock() - began >= PUBLISH_LIMITS.callMs) {
            stoppedBy = 'TIME';
            break passes;
          }
        }
        tried += 1;
        spent += PUBLISH_STATEMENTS[change.kind];
        const outcome = await this.settle(actor, change, options);
        outcomes.set(change.id, outcome);
        if (outcome.outcome === 'PUBLISHED') published += 1;
        // Only a clash can go away because another draft went first; a lesson that has changed under a draft stays changed.
        else if (outcome.outcome === 'CONFLICT') retry.push(change);
        if (outcome.stoppedBy) {
          stoppedBy = outcome.stoppedBy;
          break passes;
        }
      }
      if (published === 0) break;
      pending = retry;
    }
    // An outcome for each draft the caller named, in the order named (once each), or for each that was waiting when none were named. A named draft that
    // is not waiting (published or withdrawn by somebody else since the caller looked, or not this class's) is GONE: said, not left out of the answer, which
    // for two who publish the same draft was `[]` for the one that came second. A draft the call stopped before is NOT_TRIED, with the reason.
    const waitingIds = new Set(waiting.map((change) => change.id));
    const answered = only ? [...new Set(only)] : waiting.map((change) => change.id);
    const answer = answered.map(
      (id): PublishOutcome =>
        outcomes.get(id) ?? (stoppedBy !== null && waitingIds.has(id) ? { id, outcome: 'NOT_TRIED', stoppedBy } : { id, outcome: 'GONE' }),
    );
    this.reportStop(studentGroupId, answer, stoppedBy);
    return answer;
  }

  /** What a call that did not publish everything says in the log: how many of each, never which and never why in words. */
  private reportStop(studentGroupId: string, answer: readonly PublishOutcome[], stoppedBy: StoppedBy | null): void {
    const count = (outcome: PublishOutcome['outcome']) => answer.filter((one) => one.outcome === outcome).length;
    const failed = count('FAILED');
    const maybe = count('MAYBE_PUBLISHED');
    const notTried = count('NOT_TRIED');
    if (failed === 0 && maybe === 0 && notTried === 0) return;
    const line = `A class's publication did not publish everything [class=${studentGroupId}, published=${count('PUBLISHED')}, failed=${failed}, maybePublished=${maybe}, notTried=${notTried}, stoppedBy=${stoppedBy ?? 'none'}]`;
    if (failed === 0 && maybe === 0 && stoppedBy === 'BUDGET') this.logger.log(line);
    else this.logger.warn(line);
  }

  /** A draft read again (an earlier draft of the pass may have been the one to change the lesson this one names) and carried through, whatever goes wrong: never throws. */
  private async settle(actor: AuthenticatedUser, change: ChangeRow, options: Pick<EvaluateOptions, 'forTeacher'>): Promise<PublishOutcome> {
    let fresh: ChangeRow | null;
    try {
      fresh = await this.prisma.withRls(actor, (tx) => tx.classTeacherChange.findUnique({ where: { id: change.id } }));
    } catch (error) {
      // A read that fails wrote nothing: the call stops if the server could not go on (the draft is NOT_TRIED), and else only this draft failed.
      const stoppedBy = stoppedByOf(error);
      if (stoppedBy !== null) return { id: change.id, outcome: 'NOT_TRIED', stoppedBy };
      this.logger.warn(`A class teacher change could not be read [change=${change.id}, kind=${change.kind}, error=${errorTagOf(error)}]`);
      return { id: change.id, outcome: 'FAILED' };
    }
    if (!fresh || fresh.status !== 'DRAFT') return { id: change.id, outcome: 'GONE' };
    return this.publishOne(actor, fresh, options);
  }

  /**
   * The change itself, through the services the editor and the day operations use, in the transaction that holds the draft. What a service leaves for after its COMMIT (the cover
   * board's broadcast) is put in `after`, and said by the caller when the transaction has committed.
   */
  private async carryOut(tx: PrismaClient, actor: AuthenticatedUser, change: ChangeRow, after: Array<() => void>): Promise<PublishOutcome['removed']> {
    switch (change.kind) {
      case 'OCCASION_CANCEL': {
        const done = await this.dated.cancelIn(tx, change.calendarLessonId!, { reason: change.note ?? undefined, cause: 'MANUAL' }, actor, { broadcastLesson: false });
        after.push(this.lessonAndBoard(actor, change.calendarLessonId!, done.announce));
        return undefined;
      }
      case 'OCCASION_ROOM': {
        const done = await this.dated.changeRoomIn(tx, change.calendarLessonId!, { roomId: change.targetRoomId! }, { broadcastLesson: false, actorId: actor.userId });
        after.push(this.lessonAndBoard(actor, change.calendarLessonId!, done.announce));
        return undefined;
      }
      case 'OCCASION_MOVE':
        await this.moveOccasion(tx, actor, change, after);
        return undefined;
      case 'TEMPLATE_MOVE': {
        // What the editor answers of the dated lessons it took (a lesson that would land on a time that has begun, beyond the template's end or beside one that stays) and of how many of them carried
        // anything the school did on their day: said by the draft's outcome, as Direkt says it of the same change.
        const done = await this.masters.update(
          change.masterLessonId!,
          {
            dayOfWeek: change.targetDayOfWeek!,
            startTime: toWallClock(change.targetStart!),
            endTime: toWallClock(change.targetEnd!),
            ...(change.targetRoomId ? { roomId: change.targetRoomId } : {}),
          },
          actor,
          tx,
        );
        return { lessons: done.removedCalendarLessons ?? 0, withDayWork: done.removedWithDayWork ?? 0 };
      }
      case 'TEMPLATE_SPLIT':
        await this.splitTemplate(tx, actor, change);
        return undefined;
    }
  }

  /**
   * The first part keeps the lesson (shortened), the second is a new lesson of the same class, subject and teacher. Both in the draft's transaction: the first part is shortened first,
   * so that a second part on the same day finds the hour free, and if the second cannot be made the transaction rolls back and the first part is as it was (it used to be put back by
   * hand, in a transaction of its own that could fail too).
   */
  private async splitTemplate(tx: PrismaClient, actor: AuthenticatedUser, change: ChangeRow): Promise<void> {
    const original = await tx.masterLesson.findUnique({ where: { id: change.masterLessonId! } });
    if (!original) throw new ConflictException({ message: 'The lesson is gone.', code: CHANGE_LESSON_GONE });
    await this.masters.update(original.id, { endTime: toWallClock(change.keepEnd!) }, actor, tx);
    await this.masters.create(
      {
        academicYearId: original.academicYearId,
        subjectId: original.subjectId,
        studentGroupId: original.studentGroupId,
        teacherId: original.teacherId,
        coTeacherId: original.coTeacherId,
        roomId: change.targetRoomId ?? original.roomId,
        dayOfWeek: change.targetDayOfWeek!,
        startTime: toWallClock(change.targetStart!),
        endTime: toWallClock(change.targetEnd!),
        isLocked: original.isLocked,
        recurrence: original.recurrence,
        startDate: dayString(original.startDate) ?? undefined,
        endDate: dayString(original.endDate) ?? undefined,
      },
      actor,
      tx,
    );
  }

  /**
   * One date's lesson goes to another time, day or room. There is no service
   * for it: the day operations cancel, reinstate, cover and change a room. The
   * lesson is locked, judged once more by datedConflicts under that lock, and
   * the class, its guardians and its teachers are told.
   */
  private async moveOccasion(tx: PrismaClient, actor: AuthenticatedUser, change: ChangeRow, after: Array<() => void>): Promise<void> {
    const schoolId = requireSchoolId(actor);
    const targetDate = dayString(change.targetDate)!;
    await enterGrundschemaWrite(tx, schoolId);
    await lockLessons(tx, [change.calendarLessonId!]);
    // The day it goes to, as the day planner's move takes it: the two cannot give one hour and room away twice.
    await lockDayMoves(tx, schoolId, targetDate);
    const lesson = await tx.calendarLesson.findUnique({
      where: { id: change.calendarLessonId! },
      select: {
        id: true,
        status: true,
        date: true,
        startsAt: true,
        endsAt: true,
        note: true,
        roomId: true,
        movedFromDate: true,
        movedFromStartsAt: true,
        movedFromEndsAt: true,
        movedFromRoomId: true,
        roomChangedFromId: true,
        subjectId: true,
        studentGroupId: true,
        studentGroup: { select: { academicYearId: true } },
        subject: { select: { name: true } },
        teachers: { select: { teacherId: true } },
        extraGroups: { select: { studentGroupId: true } },
        participants: { select: { studentId: true } },
        movesFrom: { select: { studentId: true } },
      },
    });
    if (!lesson || lesson.status !== 'SCHEDULED') throw new ConflictException({ message: 'The lesson can no longer be moved.', code: CHANGE_LESSON_CANNOT_MOVE });
    const state = await lessonState(tx, 'calendar', lesson.id);
    if (!state || state.version !== change.baseVersion) throw new ConflictException({ message: 'The lesson has changed.', code: CHANGE_LESSON_CHANGED });
    const timezone = await schoolTimezone(tx, schoolId);
    const startsAt = zonedTimeToUtc(targetDate, toWallClock(change.targetStart!), timezone);
    const endsAt = zonedTimeToUtc(targetDate, toWallClock(change.targetEnd!), timezone);
    const roomId = change.targetRoomId ?? lesson.roomId;
    const clashes = await datedConflicts(tx, await this.datedContext(tx, lesson.studentGroup.academicYearId), {
      lessonId: lesson.id,
      academicYearId: lesson.studentGroup.academicYearId,
      schoolId,
      subjectId: lesson.subjectId,
      date: targetDate,
      startsAt,
      endsAt,
      roomId,
      studentGroupId: lesson.studentGroupId,
      teacherIds: lesson.teachers.map((row) => row.teacherId),
      extraGroupIds: lesson.extraGroups.map((row) => row.studentGroupId),
      participantIds: lesson.participants.map((row) => row.studentId),
      timezone,
    });
    if (clashes.length > 0) throw new ConflictException({ message: 'The new time is taken.', code: CHANGE_TIME_TAKEN });
    // The klasslärare's words are added to the lesson's own note ("Ta med gympakläder · Flyttad pga besök"), and the row keeps where it stood (moveIn).
    await this.dated.moveIn(tx, lesson, { date: targetDate, startsAt, endsAt, roomId, note: change.note });
    // The teachers' apps are told of the lesson when the transaction has committed (lessonAndBoard), not here: a draft that is rolled back at the mark has moved nothing.
    // A pupil moved off the lesson for the day (D7) is not on it, and is not told it has moved, as the day operations do not tell them.
    const recipients = await this.notifications.recipientsForLessons(tx, [scopeOf({ ...lesson, movedOff: lesson.movesFrom })]);
    await this.notifications.notifyUsers(tx, {
      schoolId,
      userIds: [...recipients, ...lesson.teachers.map((row) => row.teacherId).filter((id) => id !== actor.userId)],
      type: 'SCHEDULE_CHANGED',
      children: await this.notifications.childrenToName(tx, recipients),
      meta: { subjectName: lesson.subject.name, startsAt: startsAt.toISOString(), fromStartsAt: lesson.startsAt.toISOString() },
    });
    const from = lesson.date.toISOString().slice(0, 10);
    after.push(this.lessonAndBoard(actor, lesson.id, () => this.realtime.notifyCoverBoardChanged(schoolId, from < targetDate ? from : targetDate, from < targetDate ? targetDate : from)));
  }

  /**
   * What is said when the transaction has COMMITTED about a lesson the draft wrote: the board, as the day operations always said it, and the lesson to the teachers' apps, read in a transaction
   * of its own (as RealtimeService.notifyLessonChanged documents and the cover decisions do: the apps write what they are sent into their offline cache, so it must be the lesson as it is, and
   * a transaction that fell at the mark has told no app that it changed).
   */
  private lessonAndBoard(actor: AuthenticatedUser, lessonId: string, board: () => void): () => void {
    return () => {
      board();
      void this.prisma
        .withRls(actor, (tx) => this.realtime.notifyLessonChanged(tx, lessonId))
        .catch(() => this.logger.warn(`The lesson's broadcast failed [lesson=${lessonId}]`));
    };
  }
}

/** Thrown when the draft was edited or discarded between the read that was judged and the mark, or is held by somebody at the mark: the transaction rolls back and the answer is GONE. */
class DraftMovedUnderPublication extends Error {}

/**
 * The publishers' lock on a draft, held to the end of the transaction, and the draft as it stands behind it (its status and revision), or null when it is not there (or not the
 * reader's). An ADVISORY lock, not the row's: see `publishOne` for why the row cannot be held while the lessons are asked for. A second publisher of the same draft waits here
 * and reads the row after the first has committed.
 */
async function lockDraft(tx: PrismaClient, id: string): Promise<{ rev: number; status: string } | null> {
  await takeDraftLock(tx, id);
  const rows = await tx.$queryRaw<Array<{ rev: number; status: string }>>(
    Prisma.sql`SELECT "rev", "status"::text AS "status" FROM "ClassTeacherChanges" WHERE "id" = ${id}::uuid`,
  );
  return rows?.[0] ?? null;
}

/** The publishers' lock on a draft alone, held to the end of the transaction. A statement of its own, so that what is read after it is read when it has been given. */
async function takeDraftLock(tx: PrismaClient, id: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('class-teacher-draft'), hashtext(${id}::uuid::text))`;
}

/**
 * Holds the draft's row for the mark, if it is as it was judged and nobody else has it: SKIP LOCKED, because the publisher holds the lessons here and must wait for nobody who may
 * wait for them (see `publishOne`). False when it was edited, discarded or published, and when somebody else holds it.
 */
async function holdUnchanged(tx: PrismaClient, change: Pick<ChangeRow, 'id' | 'rev'>): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT "id" FROM "ClassTeacherChanges" WHERE "id" = ${change.id}::uuid AND "rev" = ${change.rev} AND "status" = 'DRAFT' FOR NO KEY UPDATE SKIP LOCKED`,
  );
  return rows?.length === 1;
}

function requireSchoolFrom(change: ChangeRow): string {
  return change.schoolId;
}
