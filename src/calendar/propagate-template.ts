import { Prisma, type LessonRecurrence, type PrismaClient } from '@prisma/client';
import { timeOfDayInZone, zonedTimeToUtc } from '../common/utils/time';
import { substituteNotedLessons } from '../lesson-log/substitute-noted';
import { dayOperationsOf } from './lost-day-operations';
import type { AheadRow } from './hold-lesson-rows';
import { runsOn, type RecurrenceWindow } from './lesson-recurrence';
import {
  coversTime,
  isoWeekday,
  publishSkips,
  type PublishClosure,
  type PublishDaysContext,
} from './publish-days';
import { PUBLISH_NOTE_ROOM_UNAVAILABLE, PUBLISH_NOTE_TEACHER_UNAVAILABLE } from './calendar.service';
import {
  addFollow,
  appendWrites,
  coTeacherChanged,
  followsFrom,
  coTeacherOf,
  followsNothing,
  keptTeachersJson,
  NOBODY_AWAY,
  putsSomebody,
  teacherFollow,
  withoutRows,
  writeCollectedTeachers,
  writeTeachersOfEdit,
  type TeacherRow,
  type TeacherWrites,
} from './lesson-teacher-rows';
import { reapplyActiveBatches } from '../publication/cancellation-batches.service';
import { keptOffRows } from '../cover/cover-decisions';
import { CLEAR_MOVED_FROM, movedRowUnder, partDayOf, schoolDayFor, schoolDayOf, takesOf, type MarkedRow } from './moved-from';
import { roomChangedWhen } from './room-change';

/**
 * THE ONE RULE BY WHICH A TEMPLATE CHANGE MOVES THE CALENDAR.
 *
 * Reconciles future, still-SCHEDULED calendar lessons that were materialized
 * from this template and carry no attendance yet: they move with the slot,
 * and the ones the template no longer runs on are removed. Lessons in the past
 * or with attendance are left untouched (history must stay accurate).
 *
 * Only the removing half lives here, deliberately. Narrowing a template —
 * every week to odd weeks, a term end pulled forward — strands rows that no
 * later publish can ever reach again, because publishing only ever creates;
 * they would sit in the calendar until the template itself is deleted, so
 * this is the one place that can clear them. Widening leaves the opposite
 * gap, dates that ought to exist and do not, but filling it is
 * materialization: it needs the academic year's bounds, the holiday
 * closures and the idempotency set that `CalendarService.publish` owns.
 * Re-publishing is how those dates appear, and it is idempotent, so it can
 * be run any time after the change.
 *
 * TWO MODES.
 *
 * 'update' (the default) is MasterLessonsService.update's, by the rules it had
 * when it lived there: every reconcilable row moves, its room is written, its
 * LEAD is rewritten unless a vikarie holds the lesson. An edit that moved
 * nothing (`onlyDrift`) does less: it looks at the rows and writes, takes and
 * counts only those that have come apart from the lesson (a clock that is not
 * its, a week it no longer stands on), leaves every room, and leaves a row
 * moved for its date (g551). The rows are written as set
 * statements (writeRows, writeTeachersOfEdit), a few for a lesson whatever its number of
 * rows: the rules are decided row by row in memory, the writing is not.
 *
 * 'publish' is a DRAFT school's publish (src/publication) carrying a template
 * change made days or weeks earlier. In between the school ran its days: a
 * room changed for one date, a vikarie assigned, a note written. DIRECT would
 * have moved the row first and those operations would have been made on the
 * moved row; publishing later must not undo them. So in 'publish':
 *
 *   - only rows dated inside `range` (the segment being published) are asked,
 *     and a row only ever lands inside it: a weekday move that would carry it
 *     across `from` or `to` makes it stale (removed) instead. The days on the
 *     other side belong to another published segment, whose grundschema says
 *     where that week's lesson is; writing into them is rewriting a
 *     publication this one does not replace — and before `validFrom` it is
 *     the very past-of-the-publication the house rule keeps. PUB_WEEK_SPLIT
 *     names the masters this drops a week of;
 *   - the shift is from the row's OWN weekday to the template's, not from the
 *     snapshot's weekday: a row an earlier, shorter publish already carried
 *     to the new day must not be carried the same distance again;
 *   - the date and the time are always written;
 *   - the room only on a row still in the room the template is leaving — the
 *     room optimisation's own rule (room-optimization.service.ts) — so a room
 *     changed for the day stays;
 *   - the LEAD only on a row whose LEAD is the teacher the template is
 *     leaving and that has no SUBSTITUTE, and the co-teacher by the same
 *     rule of its own assignment (lesson-teacher-rows.ts);
 *   - the landing date is asked what materialisation asks it: a lov or a
 *     class closure makes the row stale (removed); a teacher or room closure
 *     writes it CANCELLED with that cause and note.
 *
 * DIRECT's update() does not ask the landing date. That is divergence (3) of
 * the equivalence the publish is tested against, and fixing DIRECT is its
 * own change.
 *
 * THE TEACHERS follow in both modes (lesson-teacher-rows.ts): 'update' writes
 * the lesson's lead and co-teacher on every row no vikarie holds, when they
 * changed. A co-teacher changed alone moves no row and gives none back its
 * room: only the assignments are written.
 *
 * A ROW MOVED FOR ITS DATE (CalendarLessons.movedFrom*) belongs to the day it
 * was moved from: a publication writes it with the part of the year that day is
 * in while the day is ahead (partDayOf), and NO TWIN asks that day of it
 * (takesOf). It is judged by
 * movedRowUnder (moved-from.ts) in both modes: it stays on its day while the
 * lesson stands where it was moved from, or while the lesson's new place in
 * that week has begun or lies outside the range; it goes to that place, moved
 * no longer, otherwise; and it is taken when the lesson has no day there. An
 * edit that moved nothing (`onlyDrift`) does not ask: it leaves every such row.
 *
 * IN BOTH MODES, NO TWIN: a row that changes day and would land where the
 * lesson already has a row that stays (cancelled, held, with a register, or
 * one that does not move) is removed instead, and counted with the removed
 * (see "NO TWIN" in propagateTemplateChange). A lesson changed to another
 * weekday and back is what makes one.
 */

export interface TemplateBefore {
  id: string;
  dayOfWeek: number;
  teacherId: string | null;
  /** 'publish' only: the room rows still in it follow the template. */
  roomId?: string | null;
  /** The co-teacher the rows were laid with. Left out, the co-teacher assignments are not touched. */
  coTeacherId?: string | null;
}

export interface TemplateAfter {
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  roomId: string | null;
  teacherId: string | null;
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
  /** 'publish' only, for the landing rules. */
  studentGroupId?: string;
  /** Who teaches beside: the rows' co-teacher assignments follow when it differs from `before`'s. 'publish' asks it for a closure as well. */
  coTeacherId?: string | null;
}

export interface PropagateOptions {
  timezone: string;
  schoolId: string;
  /**
   * 'update': the year the template belongs to. A row it moves onto a day that
   * a bulk avbokning or a schemabrytande aktivitet still holds is cancelled
   * with the rest (S7, as a publish does), instead of standing there as an
   * ordinary lesson in the middle of the activity. Left out, nothing is
   * re-applied. One SELECT on CancellationBatches when a row changed day, and
   * none when none did (a new teacher, a new room, a new hour).
   */
  academicYearId?: string;
  mode?: 'update' | 'publish';
  /** 'publish': the rows dated in [from, to] only. */
  range?: { from: string; to: string };
  /**
   * 'update', for an edit that moved nothing (the slot is the one the rows were made for): look at the rows and write only those whose clock is not the template's,
   * take only those that no longer stand, count only those, and leave every room alone (a room somebody gave a row for a day is no drift). Without it every
   * upcoming row is written and counted, the room too: that is for a slot that moved.
   */
  onlyDrift?: boolean;
  /** 'publish': lov, closures and years over the range (publish-days.ts). */
  landing?: PublishDaysContext;
  /** "now", for tests; the rows are asked by instant either way. */
  now?: Date;
  /**
   * 'publish': every row of this lesson in the range, read for many lessons at once and ALREADY HELD (hold-lesson-rows.ts: carryDraft, g631 F2). The function then
   * reads no row, holds none, and asks which days are taken from these; what a row carries of its day is read when it is taken, as ever.
   */
  ahead?: readonly AheadRow[];
  /** 'publish': the teacher assignments of the rows are put here instead of written, and written for all the lessons at once by the caller (writeCollectedTeachers). */
  teacherWrites?: TeacherWrites;
  /** 'publish': the slot is as it was published, so only the teacher assignments are written, and only those rows are counted as moved. */
  teachersOnly?: boolean;
  /** 'publish': asked of the rows moved from a day that has passed, what the part of that day was published with (originTemplates); such a row may follow from there (F9). */
  originOf?: (rows: ReadonlyArray<{ id: string; movedFromDate: Date }>) => Promise<ReadonlyMap<string, { teacherId?: string | null; coTeacherId?: string | null; roomId?: string | null }>>;
}

/** A row 'publish' removed that carried something the school did on the day. */
export interface LostDayOperation {
  calendarLessonId: string;
  date: string;
  substitute: boolean;
  roomChanged: boolean;
  note: boolean;
  /**
   * A topic, homework or a note to the substitute a teacher wrote for the
   * lesson (Lektionslogg, 20261203090000), which go with it (ON DELETE
   * CASCADE): homework planned for next week, named before it is lost.
   */
  lessonLog: boolean;
  /** A pupil moved to or from the lesson for the day (Elevens lektion för dagen). */
  pupilMove: boolean;
  /** A decision about a teacher's absence that touches the lesson (Lärarfrånvaro: a substitute, no cover, a cancellation). */
  absenceCover: boolean;
  /** A question to the colleagues that still waits for an answer for the lesson (Vikariefrågan). */
  coverRequest: boolean;
  /** The day's lesson stands on another time or day than before it was moved for that day (CalendarLessons.movedFromDate, moved-from.ts). */
  dayMoved: boolean;
}

/** Whether a row that goes had anything the school did on its day: what PUB_DAY_OPS_LOST counts. */
export const carriesDayOperation = (operation: LostDayOperation): boolean =>
  operation.substitute ||
  operation.roomChanged ||
  operation.note ||
  operation.lessonLog ||
  operation.pupilMove ||
  operation.absenceCover ||
  operation.coverRequest ||
  operation.dayMoved;

export interface PropagateResult {
  moved: number;
  removed: number;
  /** 'publish': rows written CANCELLED because they landed on a closure. */
  cancelled: number;
  /** 'publish': the rows moved, for the batches a publish re-applies. */
  movedIds: string[];
  /**
   * The removed rows that carried a day operation (a vikarie, a room for the day, a note, a lesson log, a pupil moved, a decision about an absence, a request for a vikarie, a lesson
   * moved for its date): the publication says it (PUB_DAY_OPS_LOST), and Direkt's edit does too, in `removedWithDayWork` of what it answers.
   */
  lostDayOperations: LostDayOperation[];
  /** Direkt: the rows this change left with nobody because a day's decision keeps the new teacher off them (writeTeachersOfEdit). 0 when it left none, and in 'publish'. */
  leftOpen: number;
}

/**
 * The materialized lessons a template change may still rewrite or remove.
 *
 * One definition for every caller: deleting the template, narrowing it, and
 * the room optimisation moving its room (RoomOptimizationService.apply) reach
 * the same rows, and a difference between the rules would mean a lesson that
 * one of them rewrites and another leaves alone. Anything that has begun, no
 * longer merely SCHEDULED (cancelled, completed, rescheduled by hand), or
 * with attendance recorded is what happened, and stays as it happened.
 *
 * "Has begun" is an instant, `startsAt`, not a calendar day. A day is the
 * wrong grain twice over. Read as the UTC day it was until now, the school's
 * yesterday is still "today" for an hour or two after local midnight, and
 * deleting the template took yesterday's held lessons with it. Read as any
 * day at all, this morning's lesson that has already ended is still "today's"
 * and was deleted or moved like next week's. Both were lessons the calendar
 * says were held — the timplan's genomförd tid counts exactly those — and a
 * template edited afterwards does not unhold them. A lesson under way is
 * being held and is left alone with the rest.
 *
 * Several templates at once for the room optimisation, which moves hundreds
 * of lessons in one transaction and would otherwise pay a statement each.
 */
export function reconcilableLessons(
  masterLessonIds: string | string[],
  /** The instant "has begun" is asked at. A caller that asks the same rows twice (a restore counts what it takes, then takes it) passes one. */
  now: Date = new Date(),
): Prisma.CalendarLessonWhereInput {
  return {
    masterLessonId:
      typeof masterLessonIds === 'string' ? masterLessonIds : { in: masterLessonIds },
    status: 'SCHEDULED',
    startsAt: { gt: now },
    attendanceRecords: { none: {} },
  };
}

/**
 * The same rule as reconcilableLessons, said in SQL over `"CalendarLessons" c`: for a reader of tens of thousands of rows (a restore of a year),
 * which Prisma's relation loading cannot carry (it binds a parameter per row, and Postgres takes 32 767). Two sayings of one rule: keep them
 * the same (the restore's probe reads the one and deletes by the other, and says when they part).
 */
export const reconcilableRowsSql = (now: Date): Prisma.Sql =>
  Prisma.sql`c."status" = 'SCHEDULED' AND c."startsAt" > ${now}::timestamptz AND NOT EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = c."id")`;

const toHHMM = (time: Date): string =>
  `${time.getUTCHours().toString().padStart(2, '0')}:${time.getUTCMinutes().toString().padStart(2, '0')}`;

/**
 * Whether a row can stand where a template change would carry it. When it
 * cannot, it is removed instead of moved — and that is the one rule by which
 * a lesson of the published calendar is lost to a change of the template, in
 * 'update' and in 'publish' alike (wouldRemoveOnUpdate asks it too, so that a
 * change can say beforehand how many rows it will take).
 *
 * NEVER INTO THE PAST, judged by the instant and not the day. A Thursday
 * lesson moved to Monday on a Thursday would carry this week's row back to
 * Monday; a 13:00 lesson moved to 08:00 at ten o'clock would carry today's row
 * back three hours. Either way the row would stand SCHEDULED with its teacher
 * at a time already lived: a lesson the calendar says was held and nobody
 * held. The timplan's genomförd tid counts exactly such rows, and every other
 * reader takes a past row as what happened. A slot that has already begun
 * cannot be held as scheduled either. The row is stale instead — the week's
 * lesson is gone from the time it was at, as it is from the template — and
 * removed with the others.
 *
 * THEN THE TEMPLATE'S OWN RULE. The date the row would land on is the one that
 * has to survive it — a weekday move can carry a half-term lesson past its end
 * date, and a parity change empties every other week.
 */
export function standsAt(startsAt: Date, newDate: Date, after: RecurrenceWindow, now: Date): boolean {
  if (startsAt <= now) return false;
  return runsOn(after, newDate);
}

/**
 * A row that changes day, as NO TWIN judges it: where it stands (`from`) and where it would land (`date`), both `YYYY-MM-DD`.
 */
export interface Arrival {
  id: string;
  from: string;
  date: string;
  /** When it would start there (ISO): a row of another week that stands at exactly that time is in its way (takesOf). */
  at?: string;
  /** What the row carries of its day (weightOf): of two rows that land together the heavier keeps the day. Absent is none. */
  weight?: number;
}

/**
 * NO TWIN, decided (the one rule of propagateTemplateChange and of wouldRemoveOnUpdate): of the rows that change day, the ones that would land on a day where the lesson already has
 * a row that stays (`standing`: what those rows take, takesOf), and, of the rows that would land on one day together, all but the one that carries most of its day (a vikarie, a note,
 * a room of its own, a lesson log, a pupil moved: `weight`), and of equals the one that stood earlier (by the day it stood on, then by id). These are taken instead of moved.
 */
export function twinsOf(arriving: ReadonlyArray<Arrival>, standing: ReadonlySet<string>): Set<string> {
  const taken = new Set(standing);
  const twins = new Set<string>();
  const ordered = [...arriving].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0) || (a.from < b.from ? -1 : a.from > b.from ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const row of ordered) {
    if (taken.has(row.date) || (row.at !== undefined && taken.has(row.at))) twins.add(row.id);
    else taken.add(row.date);
  }
  return twins;
}

/** A row as the removal predictors read it: its day, and where it was moved from (all null: not moved). */
export type PredictedRow = { date: Date; weight?: number; startsAt?: Date; status?: string } & Pick<MarkedRow, 'movedFromDate' | 'movedFromStartsAt' | 'movedFromEndsAt'>;

type PredictedAfter = Pick<TemplateAfter, 'dayOfWeek' | 'startTime' | 'endTime'> & RecurrenceWindow;

/** Where a change to `after` puts a row in Direkt: taken, left on the day it stands on (a moved lesson's, movedRowUnder), or on `date`, which is its own when the change keeps the weekday. */
function landingUnder(
  row: PredictedRow,
  dayShift: number,
  after: PredictedAfter,
  timezone: string,
  now: Date,
  today?: string,
): { kind: 'TAKEN' } | { kind: 'LEFT' } | { kind: 'ON'; date: string } {
  const verdict = movedRowUnder(row, { ...after, startTime: toHHMM(after.startTime), endTime: toHHMM(after.endTime) }, { timezone, now, today });
  if (verdict?.kind === 'GONE') return { kind: 'TAKEN' };
  if (verdict?.kind === 'STAYS') return { kind: 'LEFT' };
  if (verdict) return { kind: 'ON', date: verdict.date };
  const newDate = new Date(row.date);
  newDate.setUTCDate(newDate.getUTCDate() + dayShift);
  const date = newDate.toISOString().slice(0, 10);
  return standsAt(zonedTimeToUtc(date, toHHMM(after.startTime), timezone), newDate, after, now) ? { kind: 'ON', date } : { kind: 'TAKEN' };
}

/**
 * The rows of a template's reconcilable rows ('update', the DIRECT school's edit) that a change to `after` would remove instead of move: the answer that
 * propagateTemplateChange's `removed` gives afterwards, asked of the rows before anything is written. `rows` are what reconcilableLessons selects for
 * the template (future, SCHEDULED, no attendance), by date.
 *
 * A row's own `weight` (weightOf), when it is given, decides which of two rows that would land on one day is taken, as the edit weighs them (twinsOf); `removedOnUpdateAsCarried` reads the
 * weights of the rows that compete for a day. Left out, the rows weigh the same and the one that stood earlier keeps the day (the answer that the weights, when they differ, can only improve: g645 F5).
 *
 * `standing` is the days on which the lesson has a row that no change of the template reaches (standingDays): a row that would land on one of them is taken because it
 * would stand beside the row that stays (NO TWIN, propagateTemplateChange). Left out, such a row is not counted, as it was not before NO TWIN: a change that undoes an earlier
 * change of weekday can then take more than was said, by the weeks whose row stayed behind.
 */
export function removedOnUpdate<T extends PredictedRow>(
  rows: ReadonlyArray<T>,
  before: Pick<TemplateBefore, 'dayOfWeek'>,
  after: PredictedAfter,
  timezone: string,
  now: Date,
  standing: ReadonlySet<string> = new Set(),
  today?: string,
): T[] {
  const dayShift = after.dayOfWeek - before.dayOfWeek;
  const removed = new Set<number>();
  const arriving: Arrival[] = [];
  // A row that is left on its day is one that a row coming there would stand beside, as the edit sees it.
  const staying = new Set(standing);
  const idOf = (row: T, index: number) => (row as { id?: string }).id ?? String(index).padStart(10, '0');
  rows.forEach((row, index) => {
    const from = row.date.toISOString().slice(0, 10);
    const to = landingUnder(row, dayShift, after, timezone, now, today);
    if (to.kind === 'TAKEN') removed.add(index);
    else if (to.kind === 'ON' && to.date !== from) {
      const at = zonedTimeToUtc(to.date, toHHMM(after.startTime), timezone).toISOString();
      arriving.push({ id: idOf(row, index), from, date: to.date, at, ...(row.weight === undefined ? {} : { weight: row.weight }) });
    } else for (const key of takesOf(row)) staying.add(key);
  });
  if (arriving.length > 0 && (staying.size > 0 || arriving.length > 1)) {
    const twins = twinsOf(arriving, staying);
    rows.forEach((row, index) => {
      if (twins.has(idOf(row, index))) removed.add(index);
    });
  }
  return rows.filter((_row, index) => removed.has(index));
}

/**
 * The rows a change to `after` would take, as the edit takes them (removedOnUpdate, asked of the rows and of the database): the rows that compete for one day are weighed by what they
 * carry of it (rowsCarry, weightOf; two statements, and none for a change where no two rows land together), so that the row the edit keeps is the row the answer keeps (g645 F5, g656 #2); and an
 * edit that moved nothing (`onlyDrift`: the weekday and the clock are the lesson's own) takes only the rows that no longer stand, and leaves every row moved for its date
 * (CalendarLessons.movedFromDate), as propagateTemplateChange does in that mode (g551, g656 #3).
 */
export async function removedOnUpdateAsCarried<T extends PredictedRow & { id: string }>(
  tx: PrismaClient,
  rows: ReadonlyArray<T>,
  before: Pick<TemplateBefore, 'dayOfWeek'>,
  after: PredictedAfter,
  timezone: string,
  now: Date,
  options: { standing?: ReadonlySet<string>; lessonRoomId: string | null; onlyDrift?: boolean },
): Promise<T[]> {
  if (options.onlyDrift) return removedOnUpdate(rows.filter((row) => !row.movedFromDate), before, after, timezone, now);
  const today = await schoolDayFor(tx, rows);
  // Which rows compete for a day: those that land on one together, on a day no row stays on. Only those are weighed.
  const standing = options.standing ?? new Set<string>();
  const landing = new Map<string, string[]>();
  const dayShift = after.dayOfWeek - before.dayOfWeek;
  for (const row of rows) {
    const to = landingUnder(row, dayShift, after, timezone, now, today);
    if (to.kind !== 'ON' || to.date === row.date.toISOString().slice(0, 10) || standing.has(to.date)) continue;
    landing.set(to.date, [...(landing.get(to.date) ?? []), row.id]);
  }
  const rivals = [...landing.values()].filter((ids) => ids.length > 1).flat();
  if (rivals.length === 0) return removedOnUpdate(rows, before, after, timezone, now, options.standing, today);
  const carried = await rowsCarry(tx, rivals, options.lessonRoomId);
  const weights = new Map(rivals.map((id) => [id, carried.has(id) ? weightOf(carried.get(id)!) : 0]));
  return removedOnUpdate(
    rows.map((row) => (weights.has(row.id) ? { ...row, weight: weights.get(row.id)! } : row)),
    before,
    after,
    timezone,
    now,
    options.standing,
    today,
  );
}

/** How many rows a change to `after` would remove instead of move (removedOnUpdate). */
export function wouldRemoveOnUpdate(
  rows: ReadonlyArray<PredictedRow>,
  before: Pick<TemplateBefore, 'dayOfWeek'>,
  after: Pick<TemplateAfter, 'dayOfWeek' | 'startTime' | 'endTime'> & RecurrenceWindow,
  timezone: string,
  now: Date,
  standing?: ReadonlySet<string>,
  today?: string,
): number {
  return removedOnUpdate(rows, before, after, timezone, now, standing, today).length;
}

/**
 * What a row's kinds of day-work weigh against each other (g645): a kind outweighs every kind below it together (the sum of the lower ones is less than it), so that a row that carries a
 * vikarie keeps the day against a row that carries any number of notes, a room and a log, and rows that carry the same kinds and nothing else are equals (the earlier, then the lower id).
 * In the order of what it costs to lose them: a vikarie who has been booked, a decision about a teacher's absence, a question to the colleagues that waits, a pupil moved for the day, a
 * lesson moved for its date, what a teacher wrote (a lesson log, a note to the substitute), a room of its own, a note. The edit (weightOf of rowsCarry) and the restore (planMoves with
 * dayWorkOf) weigh with these alike.
 */
export const DAY_WEIGHT = { substitute: 128, absenceCover: 64, coverRequest: 32, pupilMove: 16, dayMoved: 8, logged: 4, room: 2, noted: 1 } as const;

/** What dayOperationsOf's kinds of a row weigh (DAY_WEIGHT). */
function operationsWeight(flags: { pupilMove: unknown; absenceCover: unknown; coverRequest: unknown; dayMoved: unknown } | undefined): number {
  if (!flags) return 0;
  return (
    Number(flags.pupilMove) * DAY_WEIGHT.pupilMove +
    Number(flags.absenceCover) * DAY_WEIGHT.absenceCover +
    Number(flags.coverRequest) * DAY_WEIGHT.coverRequest +
    Number(flags.dayMoved) * DAY_WEIGHT.dayMoved
  );
}

/** What a row carries of its own day, kind by kind, named as the publication names them (LostDayOperation) without which row it is or which day. */
type DayWork = Omit<LostDayOperation, 'calendarLessonId' | 'date'>;

/** What a row's day-work weighs (DAY_WEIGHT): what the edit weighs the rows that land on one day by. */
const weightOf = (work: DayWork): number =>
  Number(work.substitute) * DAY_WEIGHT.substitute + Number(work.lessonLog) * DAY_WEIGHT.logged + Number(work.roomChanged) * DAY_WEIGHT.room + Number(work.note) * DAY_WEIGHT.noted + operationsWeight(work);

/**
 * What each of these rows carries of its own day, kind by kind: a vikarie, a room other than the lesson's (`roomId`), a note, a lesson log (a note to the substitute counts as one, as the
 * publication and the restore count it: no administrator reads the table, so app.substitute_noted_lessons says which rows have one, inside the same statement), and each of
 * dayOperationsOf's (a pupil moved for the day, a teacher's absence decided, an open request for a vikarie, a lesson moved for its date). Two statements for all the rows. The edit
 * makes both what it weighs (weightOf: NO TWIN keeps the heavier of two rows that would land together) and what it says of the rows it takes (lostDayOperations) of this one answer.
 */
async function rowsCarry(tx: PrismaClient, ids: readonly string[], lessonRoomId: string | null): Promise<Map<string, DayWork>> {
  const rows = await tx.$queryRaw<Array<{ id: string; substitute: boolean; roomChanged: boolean; note: boolean; lessonLog: boolean }>>(Prisma.sql`
    SELECT c."id",
           EXISTS (SELECT 1 FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c."id" AND t."role" = 'SUBSTITUTE') AS "substitute",
           (c."roomId" IS DISTINCT FROM ${lessonRoomId}::uuid) AS "roomChanged",
           (c."note" IS NOT NULL AND c."note" <> '') AS "note",
           (EXISTS (SELECT 1 FROM "LessonLogs" l WHERE l."calendarLessonId" = c."id")
              OR c."id" IN (SELECT n FROM app.substitute_noted_lessons(${[...ids]}::uuid[]) AS n)) AS "lessonLog"
      FROM "CalendarLessons" c
     WHERE c."id" = ANY(${[...ids]}::uuid[])
  `);
  const operations = await dayOperationsOf(tx, ids);
  return new Map(
    (rows ?? []).map((row) => [
      row.id,
      {
        substitute: row.substitute === true,
        roomChanged: row.roomChanged === true,
        note: row.note === true,
        lessonLog: row.lessonLog === true,
        pupilMove: false,
        absenceCover: false,
        coverRequest: false,
        dayMoved: false,
        ...operations.get(row.id),
      },
    ]),
  );
}

/**
 * Which of these rows carry anything the school did on its day (carriesDayOperation: a vikarie, a room other than the lesson's `lessonRoomId`, a note, a lesson log or a note to the substitute,
 * a pupil moved for the day, a teacher's absence decided, an open request for a vikarie, a lesson moved for its date): the answer the edit gives of the rows it takes (lostDayOperations),
 * asked beforehand for a dialog that says what a change would take. The same two statements for all the rows (rowsCarry), and none for no rows.
 */
export async function rowsCarryingDayWork(tx: PrismaClient, rows: ReadonlyArray<{ id: string; date: Date | string }>, lessonRoomId: string | null): Promise<Set<string>> {
  if (rows.length === 0) return new Set();
  const work = await rowsCarry(
    tx,
    rows.map((row) => row.id),
    lessonRoomId,
  );
  return new Set(
    rows.flatMap((row) => {
      const carried = work.get(row.id);
      if (!carried) return [];
      const date = typeof row.date === 'string' ? row.date : row.date.toISOString().slice(0, 10);
      return carriesDayOperation({ calendarLessonId: row.id, date, ...carried }) ? [row.id] : [];
    }),
  );
}

/**
 * What these rows carry of their day that the row itself does not say (a vikarie, a note and a room it does): a lesson log or a note to the substitute, and each of dayOperationsOf's (a pupil
 * moved for the day, a teacher's absence decided, an open request for a vikarie, a lesson moved for its date), weighed by DAY_WEIGHT. What the restore's planner adds to its own
 * weight (planMoves) so that a restore keeps the same row of two as an edit does (weightOf). Two statements for all the rows, and asked only of rows that compete for one day.
 */
export async function dayWorkOf(tx: PrismaClient, ids: readonly string[]): Promise<Map<string, number>> {
  const rows = await tx.$queryRaw<Array<{ id: string; logged: number }>>(Prisma.sql`
    SELECT c."id",
           (EXISTS (SELECT 1 FROM "LessonLogs" l WHERE l."calendarLessonId" = c."id")
              OR c."id" IN (SELECT n FROM app.substitute_noted_lessons(${[...ids]}::uuid[]) AS n))::int AS "logged"
      FROM "CalendarLessons" c
     WHERE c."id" = ANY(${[...ids]}::uuid[])
  `);
  const operations = await dayOperationsOf(tx, ids);
  return new Map(
    (rows ?? []).map((row) => {
      const flags = operations.get(row.id);
      return [row.id, Number(row.logged) * DAY_WEIGHT.logged + operationsWeight(flags)];
    }),
  );
}

/**
 * What the rows of each lesson take (takesOf) that no change of its template reaches: not reconcilable (cancelled, with attendance, begun), from yesterday on (a row
 * lands on no earlier day). What NO TWIN asks of the database when it writes, asked beforehand for the dialogs that say what a change takes. One statement for all the lessons.
 */
export async function standingDays(tx: PrismaClient, masterLessonIds: readonly string[], now: Date = new Date()): Promise<Map<string, Set<string>>> {
  const days = new Map<string, Set<string>>(masterLessonIds.map((id) => [id, new Set<string>()]));
  if (masterLessonIds.length === 0) return days;
  const from = new Date(now.getTime() - 2 * 86_400_000);
  const rows = await tx.calendarLesson.findMany({
    where: {
      masterLessonId: { in: [...masterLessonIds] },
      // A lesson moved to a day that has passed may still be a coming day's lesson (ownDayOf).
      OR: [{ date: { gte: from } }, { movedFromDate: { gte: from } }],
      NOT: { status: 'SCHEDULED', startsAt: { gt: now }, attendanceRecords: { none: {} } },
    },
    select: { masterLessonId: true, date: true, movedFromDate: true, startsAt: true, status: true },
  });
  for (const row of rows) if (row.masterLessonId !== null) for (const key of takesOf(row)) days.get(row.masterLessonId)?.add(key);
  return days;
}

/**
 * A row the change carries: where it lands, and what the one set statement is to write on it. Decided row by row in memory (the rules are the ones the loop in
 * propagateTemplateChange has always applied), written for all the rows together (writeRows).
 */
interface RowWrite {
  id: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** `YYYY-MM-DD`: the day the row stands on before the change. The row changes day when this is not `date`. */
  from: string;
  startsAt: Date;
  endsAt: Date;
  /** 'publish': the row stands in the template's old room, so it follows the template to the new one. A room somebody gave the row for a day is left. */
  followsRoom: boolean;
  /** 'publish': the row lands on a closure of the teacher or the room, and is written CANCELLED. */
  closure: 'teacher' | 'room' | null;
  /** 'publish': so it stops following its lesson, and keeps what the teachers are now (held-passes.ts). Not a row a vikarie holds: that one stopped before. */
  keeps: boolean;
}

/** A row moved for its date that the change leaves on its day (movedRowUnder), and that gets a room, a closure or a teacher of it. */
interface StayWrite {
  id: string;
  roomId: string | null;
  movedFromRoomId: string | null;
  /** Whether the rule changes the room, and the room before the move; where it does not, the row keeps what it holds at the write, so that a room changed for the day meanwhile stands. */
  newRoom: boolean;
  newOriginRoom: boolean;
  closure: 'teacher' | 'room' | null;
  keeps: boolean;
}

/** A set statement over this many rows: a lesson has a few dozen rows a year, so this is a bound that is never reached, not a batch size. */
const WRITE_CHUNK = 5000;

/**
 * The rows the call is about to write or take, held in ASCENDING ID ORDER in one statement before any of them is written (E9, g558 L-3). The set statements that write
 * them reach the rows in the order of their plan (the order of the arrays they are given, which is the order the rows were read in, and not the order of the ids), and
 * a writer that holds several lessons in id order (lockLessons: a vikarie's decision, an absence, a request) holds a row this call waits for while it waits for a row this
 * call holds: a deadlock, which the database ends by aborting one of the two (409 WRITE_CONFLICT; forced, 21 of 25 rounds against lockLessons of a lesson's rows).
 * Held first, in the order the others take them in, the two queue. The ids are cut in ascending order, so the chunks hold the rows in that order too.
 *
 * FOR NO KEY UPDATE: what the UPDATE of the rows would take (the keys are not written), and what the publication takes of its rows (draft-publish.ts). It is the answer, too,
 * to a row that is no longer there: a row somebody removed after it was read is not returned, and the caller leaves it alone (it is neither moved nor taken, and counts
 * as neither), where it used to be a statement that wrote nothing and was counted, or an INSERT against a row that was gone (23503, a 500).
 */
async function holdLessonRows(tx: PrismaClient, ids: readonly string[]): Promise<Set<string>> {
  const held = new Set<string>();
  const sorted = [...new Set(ids)].sort();
  for (let from = 0; from < sorted.length; from += WRITE_CHUNK) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "CalendarLessons" WHERE "id" = ANY(${sorted.slice(from, from + WRITE_CHUNK)}::uuid[]) ORDER BY "id" FOR NO KEY UPDATE
    `);
    for (const row of rows) held.add(row.id);
  }
  return held;
}

/** NO TWIN's question (below) asked of rows read ahead: the days among `days` on which the lesson has a row that stays (every status), the rows that move or go apart. */
function takenDays(rows: readonly AheadRow[], days: readonly string[], away: readonly string[]): Set<string> {
  const wanted = new Set(days);
  const leaving = new Set(away);
  const taken = new Set<string>();
  for (const row of rows) {
    if (leaving.has(row.id)) continue;
    const [own, ...at] = takesOf(row);
    if (wanted.has(own!)) taken.add(own!);
    for (const time of at) taken.add(time);
  }
  return taken;
}

/**
 * The rows' new places, in set statements: the number of statements is the number of KINDS of write, not the number of rows (a lesson of 43 rows was 43 UPDATEs and, for
 * a new teacher, 86 more; a bulk change of twenty lessons was 3 121 statements, 15.6 s at 5 ms). `updatedAt` is written as the client's own update writes it: the API's
 * clock when the rows are written (one instant for the call), and not `now()`, which is the instant the transaction began. The calendar feed's version, and with it every event's
 * SEQUENCE, is made from this column (calendar-feed/ics.ts: "written on the API's clock by whatever moves or cancels it"), and a transaction that has been open for the judge, the
 * locks and the reads of a long edit would otherwise stamp a move with a time before the cancellation another writer committed meanwhile.
 *
 * Every row written here is put on its lesson's place, and is not moved any more (CLEAR_MOVED_FROM): a row the change leaves moved is writeStayed's.
 *
 *  - 'update': the date, the clock and the room on every row. Without `keepRooms` the room is the template's (a slot that moved); with it (an edit that moved nothing,
 *    only the rows that have come apart) the room is left alone.
 *  - 'publish': the date and the clock on every row, the room only on the rows that follow the template's, and CANCELLED, the note and the cause on the rows that
 *    land on a closure.
 *
 * `c."id" = ANY(...)` beside the join keeps the rows read by their key.
 */
async function writeRows(
  tx: PrismaClient,
  rows: readonly RowWrite[],
  mode: { kind: 'update'; roomId: string | null; keepRooms: boolean } | { kind: 'publish'; roomId: string | null; kept: string },
): Promise<void> {
  const stamp = new Date().toISOString();
  for (let from = 0; from < rows.length; from += WRITE_CHUNK) {
    const chunk = rows.slice(from, from + WRITE_CHUNK);
    const ids = chunk.map((row) => row.id);
    const dates = chunk.map((row) => row.date);
    const starts = chunk.map((row) => row.startsAt.toISOString());
    const ends = chunk.map((row) => row.endsAt.toISOString());
    if (mode.kind === 'update') {
      await tx.$executeRaw(Prisma.sql`
        UPDATE "CalendarLessons" c
           SET "date" = v."date", "startsAt" = v."startsAt", "endsAt" = v."endsAt",
               "roomId" = ${mode.keepRooms ? Prisma.sql`c."roomId"` : Prisma.sql`${mode.roomId}::uuid`},
               ${mode.keepRooms ? Prisma.empty : Prisma.sql`${roomChangedWhen(Prisma.sql`${mode.roomId}::uuid`, Prisma.sql`${mode.roomId}::uuid`)},`}
               ${CLEAR_MOVED_FROM}, "updatedAt" = ${stamp}::timestamptz
          FROM unnest(${ids}::uuid[], ${dates}::date[], ${starts}::timestamptz[], ${ends}::timestamptz[]) AS v("id", "date", "startsAt", "endsAt")
         WHERE c."id" = ANY(${ids}::uuid[]) AND c."id" = v."id"
      `);
      continue;
    }
    const follows = chunk.map((row) => row.followsRoom);
    const causes = chunk.map((row) => (row.closure === null ? null : row.closure === 'teacher' ? 'TEACHER_UNAVAILABLE' : 'ROOM_UNAVAILABLE'));
    const notes = chunk.map((row) => (row.closure === null ? null : row.closure === 'teacher' ? PUBLISH_NOTE_TEACHER_UNAVAILABLE : PUBLISH_NOTE_ROOM_UNAVAILABLE));
    const room = Prisma.sql`CASE WHEN v."follows" THEN ${mode.roomId}::uuid WHEN c."movedFromDate" IS NOT NULL THEN c."movedFromRoomId" ELSE c."roomId" END`;
    await tx.$executeRaw(Prisma.sql`
      UPDATE "CalendarLessons" c
         SET "date" = v."date", "startsAt" = v."startsAt", "endsAt" = v."endsAt",
             "roomId" = ${room},
             ${roomChangedWhen(room, Prisma.sql`${mode.roomId}::uuid`)},
             "status" = CASE WHEN v."cause" IS NULL THEN c."status" ELSE 'CANCELLED'::"LessonStatus" END,
             "note" = CASE WHEN v."cause" IS NULL THEN c."note" ELSE v."note" END,
             "cancelCause" = CASE WHEN v."cause" IS NULL THEN c."cancelCause" ELSE v."cause"::"LessonCancelCause" END,
             "teachersWhenLeft" = CASE WHEN v."keeps" THEN ${mode.kept}::jsonb ELSE c."teachersWhenLeft" END,
             ${CLEAR_MOVED_FROM},
             "updatedAt" = ${stamp}::timestamptz
        FROM unnest(${ids}::uuid[], ${dates}::date[], ${starts}::timestamptz[], ${ends}::timestamptz[], ${follows}::boolean[], ${causes}::text[], ${notes}::text[], ${chunk.map((row) => row.keeps)}::boolean[])
             AS v("id", "date", "startsAt", "endsAt", "follows", "cause", "note", "keeps")
       WHERE c."id" = ANY(${ids}::uuid[]) AND c."id" = v."id"
    `);
  }
}

/** The rows left on their days, in one set statement: the room, and in a publication the closure of the day. The day, the clock and the mark are not written. */
async function writeStayed(tx: PrismaClient, rows: readonly StayWrite[], schedule: string | null, kept: string | null): Promise<void> {
  const stamp = new Date().toISOString();
  for (let from = 0; from < rows.length; from += WRITE_CHUNK) {
    const chunk = rows.slice(from, from + WRITE_CHUNK);
    const ids = chunk.map((row) => row.id);
    const rooms = chunk.map((row) => row.roomId ?? '');
    const originRooms = chunk.map((row) => row.movedFromRoomId ?? '');
    const causes = chunk.map((row) => (row.closure === null ? null : row.closure === 'teacher' ? 'TEACHER_UNAVAILABLE' : 'ROOM_UNAVAILABLE'));
    const notes = chunk.map((row) => (row.closure === null ? null : row.closure === 'teacher' ? PUBLISH_NOTE_TEACHER_UNAVAILABLE : PUBLISH_NOTE_ROOM_UNAVAILABLE));
    const room = Prisma.sql`CASE WHEN v."newRoom" THEN NULLIF(v."roomId", '')::uuid ELSE c."roomId" END`;
    await tx.$executeRaw(Prisma.sql`
      UPDATE "CalendarLessons" c
         SET "roomId" = ${room},
             ${roomChangedWhen(room, Prisma.sql`${schedule}::uuid`)},
             "movedFromRoomId" = CASE WHEN v."newOriginRoom" THEN NULLIF(v."originRoomId", '')::uuid ELSE c."movedFromRoomId" END,
             "status" = CASE WHEN v."cause" IS NULL THEN c."status" ELSE 'CANCELLED'::"LessonStatus" END,
             "note" = CASE WHEN v."cause" IS NULL THEN c."note" ELSE v."note" END,
             "cancelCause" = CASE WHEN v."cause" IS NULL THEN c."cancelCause" ELSE v."cause"::"LessonCancelCause" END,
             "teachersWhenLeft" = CASE WHEN v."keeps" THEN ${kept}::jsonb ELSE c."teachersWhenLeft" END,
             "updatedAt" = ${stamp}::timestamptz
        FROM unnest(${ids}::uuid[], ${rooms}::text[], ${originRooms}::text[], ${causes}::text[], ${notes}::text[], ${chunk.map((row) => row.keeps)}::boolean[],
                    ${chunk.map((row) => row.newRoom)}::boolean[], ${chunk.map((row) => row.newOriginRoom)}::boolean[])
             AS v("id", "roomId", "originRoomId", "cause", "note", "keeps", "newRoom", "newOriginRoom")
       WHERE c."id" = ANY(${ids}::uuid[]) AND c."id" = v."id"
    `);
  }
}

/** The rows that the range's part of the year governs (partDayOf), as the arms of an OR in a Prisma read. */
function partDayBetween(range: { from: string; to: string }, today: string): Prisma.CalendarLessonWhereInput[] {
  const between = { gte: new Date(`${range.from}T00:00:00.000Z`), lte: new Date(`${range.to}T00:00:00.000Z`) };
  const day = new Date(`${today}T00:00:00.000Z`);
  return [
    { movedFromDate: null, date: between },
    { movedFromDate: between, AND: [{ movedFromDate: { gte: day } }] },
    { movedFromDate: { lt: day }, date: between },
  ];
}

export async function propagateTemplateChange(
  tx: PrismaClient,
  before: TemplateBefore,
  after: TemplateAfter,
  options: PropagateOptions,
): Promise<PropagateResult> {
  const { timezone, schoolId } = options;
  const publishing = options.mode === 'publish';
  const ahead = publishing ? options.ahead : undefined;
  // As reconcilableLessons asks: not begun by the clock of the moment, which a publication of minutes moves on while it carries.
  const readAt = ahead ? new Date() : null;
  // The school's day (schoolDayOf), by which the day a moved row was moved from has passed. Asked before the rows are read only where the read is cut by it, else of the rows read.
  let today = ahead ? await schoolDayFor(tx, ahead) : publishing && options.range ? await schoolDayOf(tx) : '';
  // 'publish': the rows of the part being published are those it governs (partDayOf): a lesson moved out of it is still its, one moved into it is its own part's while that day is ahead.
  const inRange = (row: { date: Date; movedFromDate?: Date | null }) => {
    if (!options.range) return true;
    const day = partDayOf(row, today).toISOString().slice(0, 10);
    return day >= options.range.from && day <= options.range.to;
  };
  const futureLessons = ahead
    ? ahead.filter((row) => row.reconcilable && row.startsAt > readAt! && inRange(row))
    : publishing
    ? await tx.calendarLesson.findMany({
        where: {
          ...reconcilableLessons(before.id),
          ...(options.range ? { OR: partDayBetween(options.range, today) } : {}),
        },
        select: {
          id: true,
          date: true,
          startsAt: true,
          endsAt: true,
          roomId: true,
          note: true,
          movedFromDate: true,
          movedFromStartsAt: true,
          movedFromEndsAt: true,
          movedFromRoomId: true,
          teachers: { select: { teacherId: true, role: true } },
          _count: { select: { lessonLogs: true } },
        },
      })
    : await tx.calendarLesson.findMany({
        where: reconcilableLessons(before.id),
        select: {
          id: true,
          date: true,
          roomId: true,
          movedFromDate: true,
          movedFromStartsAt: true,
          movedFromEndsAt: true,
          movedFromRoomId: true,
          ...(options.onlyDrift ? { startsAt: true, endsAt: true } : {}),
        },
      });

  const dayShift = after.dayOfWeek - before.dayOfWeek;
  const startHHMM = toHHMM(after.startTime);
  const endHHMM = toHHMM(after.endTime);
  let stale: string[] = [];
  let movedIds: string[] = [];
  const landedOn: string[] = [];
  const lostDayOperations: LostDayOperation[] = [];
  let moved = 0;
  let cancelled = 0;
  // Every row here has yet to begin (reconcilableLessons asks by instant),
  // so the only past a row can reach is the one this edit carries it into.
  const now = options.now ?? new Date();

  type PublishRow = {
    id: string;
    date: Date;
    startsAt: Date;
    endsAt: Date;
    roomId: string | null;
    note: string | null;
    teachers: { teacherId: string; role: string }[];
    _count: { lessonLogs: number };
  };
  // Every stale row's operation, kept or dropped once its notes are known (below).
  let staleOperations: LostDayOperation[] = [];
  const staleDay = new Map<string, string>();
  const markStale = (row: { id: string; date: Date }) => {
    stale.push(row.id);
    if (!publishing) {
      staleDay.set(row.id, row.date.toISOString().slice(0, 10));
      return;
    }
    const full = row as PublishRow;
    staleOperations.push({
      calendarLessonId: full.id,
      date: full.date.toISOString().slice(0, 10),
      substitute: full.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'),
      roomChanged: (before.roomId ?? null) !== full.roomId,
      note: full.note !== null && full.note !== '',
      lessonLog: full._count.lessonLogs > 0,
      pupilMove: false,
      absenceCover: false,
      coverRequest: false,
      dayMoved: false,
    });
  };

  // What the rows carry of their day, read once whatever it is asked for: the rows that compete for a day (what they weigh) and the rows that are taken (what the edit says they carried)
  // are partly the same rows, the ones NO TWIN takes, and a row already read is not read again.
  const carried = new Map<string, DayWork>();
  const carriedBy = async (ids: readonly string[]) => {
    const unread = ids.filter((id) => !carried.has(id));
    if (unread.length > 0) for (const [id, work] of await rowsCarry(tx, unread, before.roomId ?? null)) carried.set(id, work);
    return carried;
  };

  // What each row is to be (in memory, row by row, by the rules this loop has always applied), then the rows written together.
  let writes: RowWrite[] = [];
  // The rows moved for their date that the change leaves on their days and still writes: a room, a closure, a teacher (movedRowUnder).
  let stays: StayWrite[] = [];
  // A4b: rows that stay, already in the room the lesson takes now. Not written for their room, and not a new room any more.
  const ordinary: string[] = [];
  // 'publish': the teacher assignments the rows are to lose and to get, and, with `teachersOnly`, the rows that lose or get any.
  let teachers: TeacherWrites = { rewrite: [], create: [] };
  let taught: string[] = [];
  today ||= await schoolDayFor(tx, futureLessons as ReadonlyArray<{ movedFromDate?: Date | null }>);
  // F9: a row moved from a day that has passed, left with that day's teachers or room, follows from there (followsFrom).
  const passed = publishing && options.originOf ? (futureLessons as MarkedRow[] as Array<MarkedRow & { id: string }>).flatMap((row) => (row.movedFromDate && row.movedFromDate.toISOString().slice(0, 10) < today ? [{ id: row.id, movedFromDate: row.movedFromDate }] : [])) : [];
  const origins = passed.length > 0 ? await options.originOf!(passed) : null;
  const fromOf = (row: { id: string; teachers: ReadonlyArray<TeacherRow> }) => {
    const origin = origins?.get(row.id);
    return followsFrom(row.teachers, before, origin ? { teacherId: origin.teacherId ?? null, coTeacherId: origin.coTeacherId ?? null } : null);
  };
  // Who a day's decision keeps off each row (teacherFollow): read once for all the rows, and only where the change puts somebody on one.
  const keptAt = publishing && (putsSomebody(before, after) || origins !== null) ? await keptOffRows(tx, futureLessons.map((row) => row.id)) : null;
  const awayFrom = (rowId: string) => keptAt?.get(rowId) ?? NOBODY_AWAY;
  // The lesson as movedRowUnder reads it: where a row moved for its date is judged against.
  const place = {
    dayOfWeek: after.dayOfWeek,
    startTime: startHHMM,
    endTime: endHHMM,
    roomId: after.roomId,
    recurrence: after.recurrence,
    startDate: after.startDate,
    endDate: after.endDate,
  };
  /** 'publish': whether a teacher or a room closure meets a lesson held on `date` from `startsAt` to `endsAt` in `roomId`. */
  const closureOver = (date: string, startsAt: Date, endsAt: Date, roomId: string | null): 'teacher' | 'room' | null => {
    let closure: 'teacher' | 'room' | null = null;
    for (const entry of (options.landing?.closuresByDate.get(date) ?? []) as PublishClosure[]) {
      if (!coversTime(entry, date, startsAt, endsAt, timezone)) continue;
      if (entry.resourceType === 'TEACHER' && entry.userId !== null && (entry.userId === after.teacherId || entry.userId === (after.coTeacherId ?? null))) {
        closure = closure ?? 'teacher';
      }
      if (entry.resourceType === 'ROOM' && entry.roomId !== null && entry.roomId === roomId) {
        closure = closure ?? 'room';
      }
    }
    return closure;
  };
  const skipsDay = (date: string, startTime: Date, endTime: Date): boolean =>
    !!options.landing && !!after.studentGroupId && publishSkips({ studentGroupId: after.studentGroupId, startTime, endTime }, date, options.landing) !== null;
  for (const calendarLesson of futureLessons) {
    if (publishing && options.teachersOnly) {
      const follow = teacherFollow((calendarLesson as unknown as PublishRow).teachers, fromOf(calendarLesson as unknown as PublishRow), after, awayFrom(calendarLesson.id));
      if (!followsNothing(follow)) {
        addFollow(teachers, calendarLesson.id, follow);
        taught.push(calendarLesson.id);
      }
      continue;
    }
    const marked = calendarLesson as MarkedRow;
    // A row moved for its date (movedFromDate: another clock, or another day of the week) is somebody's decision for that date, and is not drift: a lock or a note
    // must not carry it back to the lesson's clock, or take it for a row that no longer stands (g551).
    if (options.onlyDrift && !publishing && marked.movedFromDate) continue;

    const verdict = movedRowUnder(marked, place, {
      timezone,
      now,
      roomLeft: before.roomId ?? null,
      today,
      originRoomLeft: origins?.get(calendarLesson.id)?.roomId,
      ...(publishing
        ? {
            noDay: (date: string) => skipsDay(date, after.startTime, after.endTime),
            // Never written into another segment: the week the lesson was moved from is that segment's.
            outside: (date: string) => !!options.range && (date < options.range.from || date > options.range.to),
          }
        : {}),
    });
    if (verdict?.kind === 'GONE') {
      markStale(calendarLesson);
      continue;
    }
    if (verdict?.kind === 'STAYS') {
      const row = calendarLesson as PublishRow & MarkedRow;
      if (verdict.roomId === after.roomId && after.roomId !== (before.roomId ?? null)) ordinary.push(row.id);
      const newRoom = verdict.roomId !== (row.roomId ?? null);
      const newOriginRoom = verdict.movedFromRoomId !== (row.movedFromRoomId ?? null);
      let closure: 'teacher' | 'room' | null = null;
      let taught = false;
      if (publishing) {
        // It is held on its own day and hours, which a publication asks as it asks any day it writes.
        const day = row.date.toISOString().slice(0, 10);
        if (skipsDay(day, timeOfDayInZone(row.startsAt, timezone), timeOfDayInZone(row.endsAt, timezone))) {
          markStale(row);
          continue;
        }
        closure = closureOver(day, row.startsAt, row.endsAt, verdict.roomId);
        const follow = teacherFollow(row.teachers, fromOf(row), after, awayFrom(row.id));
        taught = !followsNothing(follow);
        if (taught) addFollow(teachers, row.id, follow);
      } else {
        // writeTeachersOfEdit writes the lead on it, as on every row the edit moves.
        taught = after.teacherId !== before.teacherId;
      }
      if (newRoom || newOriginRoom || closure !== null || taught) {
        stays.push({
          id: row.id,
          roomId: verdict.roomId,
          movedFromRoomId: verdict.movedFromRoomId,
          newRoom,
          newOriginRoom,
          closure,
          keeps: closure !== null && !row.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'),
        });
        moved++;
        if (publishing) movedIds.push(row.id);
        if (closure !== null) cancelled++;
      }
      continue;
    }

    const newDate = new Date(calendarLesson.date);
    const fromString = calendarLesson.date.toISOString().slice(0, 10);
    const shift = publishing ? after.dayOfWeek - isoWeekday(fromString) : dayShift;
    newDate.setUTCDate(newDate.getUTCDate() + shift);
    // A row that comes back goes to its place in the week it was moved from, not in the week it stands in.
    if (verdict) newDate.setTime(Date.parse(`${verdict.date}T00:00:00.000Z`));
    const dateString = newDate.toISOString().slice(0, 10);

    // 'publish': never out of the segment being published (see the header).
    if (publishing && options.range && (dateString < options.range.from || dateString > options.range.to)) {
      markStale(calendarLesson);
      continue;
    }
    const startsAt = zonedTimeToUtc(dateString, startHHMM, timezone);
    const endsAt = zonedTimeToUtc(dateString, endHHMM, timezone);

    // Where the row would land is asked of standsAt, which says why a row
    // that cannot stand there is removed instead of moved (never into the
    // past; the template's own rule on that date).
    if (!standsAt(startsAt, newDate, after, now)) {
      markStale(calendarLesson);
      continue;
    }

    if (!publishing) {
      if (options.onlyDrift) {
        // The row agrees with the lesson: nothing to write, nothing to count.
        const row = calendarLesson as { startsAt?: Date; endsAt?: Date };
        if (row.startsAt?.getTime() === startsAt.getTime() && row.endsAt?.getTime() === endsAt.getTime()) continue;
      }
      writes.push({ id: calendarLesson.id, date: dateString, from: fromString, startsAt, endsAt, followsRoom: true, closure: null, keeps: false });
      moved++;
      continue;
    }

    // ---- 'publish': field-wise, and the landing date asked like a publish.
    const row = calendarLesson as unknown as PublishRow;
    // A row that comes back is in the room it had before the move, not in the one the move gave it.
    const room = verdict ? verdict.roomBefore : row.roomId;
    const origin = origins?.get(row.id);
    const followsRoom = room === (before.roomId ?? null) || (origin !== undefined && room === origin.roomId);
    let closure: 'teacher' | 'room' | null = null;
    if (options.landing && after.studentGroupId) {
      if (skipsDay(dateString, after.startTime, after.endTime)) {
        markStale(row);
        continue;
      }
      closure = closureOver(dateString, startsAt, endsAt, followsRoom ? after.roomId : room);
    }

    writes.push({ id: row.id, date: dateString, from: fromString, startsAt, endsAt, followsRoom, closure, keeps: closure !== null && !row.teachers.some((teacher) => teacher.role === 'SUBSTITUTE') });
    moved++;
    movedIds.push(row.id);
    if (closure !== null) cancelled++;

    addFollow(teachers, row.id, teacherFollow(row.teachers, fromOf(row), after, awayFrom(row.id)));
  }

  // The rows this call writes or takes, held in id order before any is written (holdLessonRows), and a row somebody removed since it was read, which is not held, is
  // left out of what is written, taken and counted. One statement, whatever the number of rows. Rows read ahead of time are held already, and none of them can have gone.
  // A co-teacher changed in Direkt is written on every row that stays, moved or not.
  const coChanged = coTeacherChanged(before, after);
  let gone = new Set<string>();
  if (!ahead) {
    const retaught = !publishing && coChanged ? futureLessons.map((row) => row.id) : taught;
    const touched = [...new Set([...writes.map((row) => row.id), ...stays.map((row) => row.id), ...ordinary, ...stale, ...retaught])];
    const held = touched.length > 0 ? await holdLessonRows(tx, touched) : new Set<string>();
    if (held.size < touched.length) {
      gone = new Set(touched.filter((id) => !held.has(id)));
      moved -= writes.filter((row) => gone.has(row.id)).length + stays.filter((row) => gone.has(row.id)).length;
      cancelled -= [...writes, ...stays].filter((row) => gone.has(row.id) && row.closure !== null).length;
      writes = writes.filter((row) => !gone.has(row.id));
      stays = stays.filter((row) => !gone.has(row.id));
      movedIds = movedIds.filter((id) => !gone.has(id));
      teachers = withoutRows(teachers, gone);
      taught = taught.filter((id) => !gone.has(id));
      stale = stale.filter((id) => !gone.has(id));
      staleOperations = staleOperations.filter((operation) => !gone.has(operation.calendarLessonId));
    }
  }
  moved += taught.length;
  movedIds.push(...taught);

  // NO TWIN (g637 MEDEL 1, roadmap 2026-12-06 ~13:15). A row that changes day must not land where the lesson already has a row that stays: the row that is not
  // reconcilable (cancelled, held, with a register, begun) and the one that does not move. A lesson changed Wednesday → Thursday leaves those on their Wednesday, the
  // Thursday of their weeks is laid (by the publication in Utkast, the next laying out in Direkt), and the lesson changed back carried that Thursday onto the Wednesday
  // where they stand: two rows of one lesson on one day and hour, in both modes, the double lesson the materialisation's idempotency set keeps out everywhere else.
  // The row that stays is the week's lesson (the cancellation stands, the register is what happened), so the row that would land beside it is taken instead, and
  // counted with the rows taken; in 'publish' it says what it carried (PUB_DAY_OPS_LOST), as every row the publication takes does. Two rows that would land on one
  // day (a week that already held two) keep the one that carries most of its day (a vikarie, a note, a room of its own, a lesson log ...: rowsCarry, two statements, asked only when two rows compete for a
  // day no row stays on), and of equals the one that stood earlier. Asked in one statement, and only when a row changes day.
  const landingDays = [...new Set(writes.filter((row) => row.date !== row.from).map((row) => row.date))];
  if (landingDays.length > 0) {
    const away = [...writes.filter((row) => row.date !== row.from).map((row) => row.id), ...stale];
    const taken = ahead
      ? takenDays(ahead, landingDays, away)
      : new Set(
          (
            // What the rows that stay take (takesOf): their own days, and the times those moved to another day stand at.
            await tx.$queryRaw<Array<{ date: string; at?: Date | null }>>(Prisma.sql`
              SELECT DISTINCT to_char("date", 'YYYY-MM-DD') AS "date", "at" FROM (
                SELECT COALESCE("movedFromDate", "date") AS "date",
                       CASE WHEN "movedFromDate" <> "date" AND "status" <> 'CANCELLED' THEN "startsAt" END AS "at"
                  FROM "CalendarLessons"
                 WHERE "masterLessonId" = ${before.id}::uuid AND NOT ("id" = ANY(${away}::uuid[]))
                   AND (COALESCE("movedFromDate", "date") = ANY(${landingDays}::date[]) OR "startsAt" = ANY(${writes.map((row) => row.startsAt.toISOString())}::timestamptz[]))
              ) AS "staying"
            `)
          ).flatMap((row) => (row.at ? [row.date, row.at.toISOString()] : [row.date])),
        );
    const arrivals = writes.filter((row) => row.date !== row.from);
    // Weighed only when rows compete for a day that no row stays on: one statement pair, and none for the edit that has no such week.
    const competing = new Map<string, string[]>();
    for (const row of arrivals) if (!taken.has(row.date)) competing.set(row.date, [...(competing.get(row.date) ?? []), row.id]);
    const rivals = [...competing.values()].filter((ids) => ids.length > 1).flat();
    if (rivals.length > 0) await carriedBy(rivals);
    const twins = twinsOf(
      arrivals.map((row) => ({ id: row.id, from: row.from, date: row.date, at: row.startsAt.toISOString(), weight: carried.has(row.id) ? weightOf(carried.get(row.id)!) : 0 })),
      taken,
    );
    if (twins.size > 0) {
      const read = new Map(futureLessons.map((row) => [row.id, row]));
      for (const id of twins) markStale(read.get(id)!);
      moved -= twins.size;
      cancelled -= writes.filter((row) => twins.has(row.id) && row.closure !== null).length;
      writes = writes.filter((row) => !twins.has(row.id));
      movedIds = movedIds.filter((id) => !twins.has(id));
      teachers = withoutRows(teachers, twins);
    }
  }
  // 'update': only a row that changes day can land on one an avbokning holds.
  if (!publishing) for (const row of writes) if (row.date !== row.from) landedOn.push(row.date);

  // The rows, in set statements (the number of statements does not depend on the number of rows).
  if (writes.length > 0) {
    await writeRows(tx, writes, publishing ? { kind: 'publish', roomId: after.roomId, kept: keptTeachersJson(after) } : { kind: 'update', roomId: after.roomId, keepRooms: options.onlyDrift === true });
  }
  if (stays.length > 0) await writeStayed(tx, stays, after.roomId, publishing ? keptTeachersJson(after) : null);
  if (ordinary.length > 0) {
    await tx.$executeRaw(Prisma.sql`
      UPDATE "CalendarLessons" SET "roomChangedFromId" = NULL, "updatedAt" = ${new Date().toISOString()}::timestamptz
       WHERE "id" = ANY(${ordinary}::uuid[]) AND "roomChangedFromId" IS NOT NULL AND "roomId" = ${after.roomId}::uuid
    `);
  }
  let leftOpen = 0;
  if (publishing) {
    if (options.teacherWrites) appendWrites(options.teacherWrites, teachers);
    else await writeCollectedTeachers(tx, schoolId, teachers);
  } else if (after.teacherId !== before.teacherId || coChanged) {
    // Keep the teacher assignments in sync with the template — except on a lesson a vikarie has been assigned to (writeTeachersOfEdit).
    const removed = new Set(stale);
    const written = new Set([...writes, ...stays].map((row) => row.id));
    const ids = coChanged ? futureLessons.map((row) => row.id).filter((id) => !removed.has(id) && !gone.has(id)) : [...written];
    if (ids.length > 0) {
      // Read with the rows held, so a decision made meanwhile is either read here or made after this has written.
      const keptOff = putsSomebody(before, after) ? await keptOffRows(tx, ids) : new Map();
      const taughtNow = await writeTeachersOfEdit(
        tx,
        schoolId,
        ids,
        after.teacherId !== before.teacherId ? { to: after.teacherId } : null,
        coChanged ? { to: coTeacherOf(after) ?? null } : null,
        after.teacherId !== null,
        keptOff,
      );
      moved += [...taughtNow.coChanged].filter((id) => !written.has(id)).length;
      leftOpen = taughtNow.leftOpen;
    }
  }

  // A note to the substitute counts as the lesson's log. The publisher never
  // reads one (no administrator does); app.substitute_noted_lessons says
  // which lessons have one, asked once, and only when rows are about to go.
  if (staleOperations.length > 0) {
    const ids = staleOperations.map((operation) => operation.calendarLessonId);
    const noted = await substituteNotedLessons(tx, ids);
    const also = await dayOperationsOf(tx, ids);
    // A lesson log is written without the lesson row's lock, so one may have come since rows read ahead of time were read: asked again of the rows that are about to go with it.
    const logged = ahead ? await tx.lessonLog.findMany({ where: { calendarLessonId: { in: ids } }, select: { calendarLessonId: true } }) : [];
    for (const row of logged) noted.add(row.calendarLessonId);
    for (const operation of staleOperations) {
      if (noted.has(operation.calendarLessonId)) operation.lessonLog = true;
      Object.assign(operation, also.get(operation.calendarLessonId) ?? {});
      if (carriesDayOperation(operation)) lostDayOperations.push(operation);
    }
  }

  // 'update' (Direkt): the rows that are taken carried what they carried, and the edit says it as the publication does (`removedWithDayWork`). 'publish' has the rows' own fields in the rows
  // it read (above); a Direkt edit read no more of a row than its id and day, so it reads them here, once the rows are held and nothing more is to be taken: rowsCarry, two statements,
  // and none for the rows NO TWIN weighed already. Only when a row is taken, so an edit that takes none sends nothing more.
  if (!publishing && stale.length > 0) {
    const work = await carriedBy(stale);
    for (const id of stale) {
      const row = work.get(id);
      if (!row) continue;
      const operation = { calendarLessonId: id, date: staleDay.get(id)!, ...row };
      if (carriesDayOperation(operation)) lostDayOperations.push(operation);
    }
  }

  // Deleting by id alone is safe: these ids come from the guarded query
  // above, so they are already future, SCHEDULED and attendance-free.
  if (stale.length > 0) {
    await tx.calendarLesson.deleteMany({ where: { id: { in: stale } } });
  }

  if (landedOn.length > 0 && options.academicYearId) {
    landedOn.sort();
    await reapplyActiveBatches(tx, schoolId, options.academicYearId, landedOn[0], landedOn[landedOn.length - 1], timezone);
  }

  return { moved, removed: stale.length, cancelled, movedIds, lostDayOperations, leftOpen };
}
