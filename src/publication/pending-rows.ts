import { zonedTimeToUtc } from '../common/utils/time';
import { runsOn } from '../calendar/lesson-recurrence';
import { isoWeekday, parseUtcDate, timeToString } from '../calendar/publish-days';
import type { PublishedMaster } from './published-grundschema';

/**
 * WHICH OF THE RECORDED ROWS A MASTER ADOPTS, which stay and which go (E9, the pure half of draft-publish.ts, settlePendingRemovals).
 *
 * A lesson the draft deleted has its published rows recorded for the publication that follows (PublicationPendingRemovals); a regeneration makes every lesson again under
 * a new id, so a big school records every upcoming row. What is decided here is decided in memory, from the rows as one read answered for them and the masters as the
 * draft has them, with no statement of its own: the writes are set statements in draft-publish.ts. The matching goes by an index of (subject, class, weekday), so that a
 * row is compared with the few masters that could be its lesson and not with all of them.
 */

/** What a recorded row is, and what hangs on it that the decision needs. */
export interface PendingRow {
  calendarLessonId: string;
  masterLessonId: string;
  /** `YYYY-MM-DD`. */
  date: string;
  startsAt: Date;
  endsAt: Date;
  /** Where the lesson stood before it was first moved for its date (CalendarLessons.movedFrom*, moved-from.ts): the row's day and clock are the move's. */
  movedFromDate?: string | null;
  movedFromStart?: Date | null;
  movedFromEnd?: Date | null;
  subjectId: string;
  studentGroupId: string;
  status: string;
  roomId: string | null;
  noted: boolean;
  /** The row's own copy of who else attends it (materialise writes it from the template). */
  extraGroupIds: string[];
  /**
   * The named pupils of the copy. A pupil moved onto the row for the day (D7) is a row of this table too, owned by the move (moveId) and not the lesson's: it is no
   * part of who the lesson is for, and a row that has one is the same lesson all the same, or the vikarie and the move would go with it. The reader leaves them out.
   */
  pupilIds: string[];
  substitute: boolean;
  attended: boolean;
  logged: boolean;
}

/** A row the publication may not take: cancelled, begun, or with attendance (the one rule, propagate-template.ts reconcilableRowsSql). */
export const mayBeTaken = (row: PendingRow, now: Date): boolean => row.status === 'SCHEDULED' && row.startsAt > now && !row.attended;

/**
 * A row whose copy of who attends it may be written to follow the lesson: upcoming, planned OR cancelled, without attendance (lesson-audience.ts, rewritableRowsSql, g551). A
 * cancelled row is not what happened: it is the lesson's row for its day all the same, and the day it is reinstated it must say who the lesson is for. A row that has begun or has
 * attendance says what happened and is never written.
 */
export const mayBeRewritten = (row: PendingRow, now: Date): boolean => (row.status === 'SCHEDULED' || row.status === 'CANCELLED') && row.startsAt > now && !row.attended;

/** The day a row is a lesson of: a row that may not be taken and that was moved for its date is the lesson of the day it was moved from. */
const standsOn = (row: PendingRow, now: Date): string => (!mayBeTaken(row, now) && row.movedFromDate ? row.movedFromDate : row.date);

const setKey = (ids: readonly string[]): string => [...new Set(ids)].sort().join(',');

export interface PendingMatch {
  /** The masters each recorded row could be an instance of, by the row's id: the exact ones, or, for a row that may not be taken, the ones of another audience. */
  candidates: Map<string, PublishedMaster[]>;
  /** The rows matched only by their time and place, not by their audience, that say what happened (begun, with attendance): they stay with the participants they have (PUB_ROWS_KEPT). */
  keptIds: Set<string>;
  /** The rows matched only by their time and place that are upcoming, cancelled and without attendance: adopted, and given the participants of the lesson (E9, beslutet ~22:10), still cancelled. */
  rewriteIds: Set<string>;
  /**
   * The day each row's candidates are instances on, by the row's id: the day a row that may not be taken was moved FROM, and the day it stands on for every other row, or, for a row
   * the lesson was made again for on the time it was moved TO (g627 L-2), its own day. The claim of a master and a day is made on it. Every row has one: `matchPendingRows` sets it
   * for all of them, and the decision reads nothing else (g636 L-4: a fallback to the row's own reading that no match ever reached was dropped, so that it is not a branch no test can see).
   */
  stands: Map<string, string>;
  /**
   * The rows moved for their date whose candidates are the lessons on the time they were moved TO: a row that may not be taken when nothing stands on the time it was moved from (g627 L-2),
   * and a planned pass that is not carried to the lesson it came from (nothing stands there, or that time has begun and a lesson stands where it went). The claim they make on a lesson
   * and a day yields to a claim made by a row that stands there on its own, on the time it was moved from or has: a row moved into the time another row was moved out of does not take that
   * row's adoption from it. Among these a planned pass goes before a row that may not be taken, so the claims are of three ranks (claimed). A match built by hand may leave it out: none of
   * the rows is then one of these.
   */
  viaNewTime?: Set<string>;
  /** The planned passes moved for their date whose lesson still stands where they were moved from, by the row's id. A match built by hand may leave it out. */
  moved?: Map<string, MovedPass>;
  /** The masters any row could be an instance of, or be laid over by: the ones whose rows are asked about before anything is written. */
  masterIds: string[];
}

/** What a planned pass moved for its date is carried past: the lessons the grundschema would lay where it went. */
export interface MovedPass {
  /** The day the row stands on, where it was moved to. */
  on: string;
  /** The lessons of one of the row's classes that stand over the row there, but for its own lesson at that very time: each is laid on top of it unless it has a row of its own that week. */
  over: string[];
  /** The one that stands exactly there, with the row's subject and audience, in the week the row was moved from: it takes the row itself, when it is the only one in the way. */
  there: PublishedMaster | null;
}

/** A row the calendar has of one of the masters asked about, that is not itself being decided: the week it is a lesson of, and where it stands. */
export interface StandingRow {
  masterLessonId: string;
  /** The Monday of the week of the day it was moved from, or stands on. */
  week: string;
  startsAt: Date;
  endsAt: Date;
  status: string;
}

/** The week of a date, by its Monday: a master has one instance a week, and a row of it, wherever it was moved, is that week's. */
const weekOf = (date: string): string => new Date(parseUtcDate(date).getTime() - (isoWeekday(date) - 1) * 86_400_000).toISOString().slice(0, 10);

/**
 * Adoption is for the SAME lesson made again, and a lesson whose other classes or named pupils changed is another one (E9, g543 L-6): the calendar row carries its own
 * copy of them (CalendarLessonGroups, CalendarLessonStudents), which nothing rewrites, so a row adopted by a master that has another set kept the old audience: the class
 * the lesson was given never saw it, and the class it was taken from still did. It is not adopted, and is taken like any row nobody adopts (PUB_DAY_OPS_LOST says what
 * went with it), and materialise lays the lesson out with the copy it should have. Direkt's restore draws the same line (restore-calendar.ts, lessonKey).
 *
 * NO TWIN (E9, g549 L-2, and the decision ~22:10): a row that may not be taken and stands on the very time of the lesson made again, with another audience, is the lesson's
 * row for that day, and is adopted by the master that is the lesson now: left alone as an orphan it was laid a second row beside it, on the same time for the same class, and
 * the pupils saw both a cancelled and an ordinary lesson. What it carries then depends on what it is. An upcoming CANCELLED row without attendance (a cancellation is the day's
 * decision, nothing was held) is still cancelled and is given the lesson's participants, so that the day it is reinstated it says who the lesson is for. A row that has begun
 * or has attendance shows what happened and who was there: it keeps the participants it has, and the publication says so (PUB_ROWS_KEPT).
 */
export function matchPendingRows(rows: readonly PendingRow[], masters: readonly PublishedMaster[], timezone: string, now: Date): PendingMatch {
  const byPlace = new Map<string, Array<{ master: PublishedMaster; groups: string; pupils: string; start: string; end: string }>>();
  const byClass = new Map<string, Array<{ master: PublishedMaster; start: string; end: string }>>();
  /** The lessons of a half class, by the class it is a half of; and the class of each half a lesson is for. */
  const byWhole = new Map<string, Array<{ master: PublishedMaster; start: string; end: string }>>();
  const wholeOf = new Map<string, string>();
  for (const master of masters) {
    if (master.isParked) continue;
    const place = `${master.subjectId}|${master.studentGroupId}|${master.dayOfWeek}`;
    const entry = {
      master,
      groups: setKey(master.extraGroups.map((item) => item.studentGroupId)),
      pupils: setKey(master.participants.map((item) => item.studentId)),
      start: timeToString(master.startTime),
      end: timeToString(master.endTime),
    };
    const list = byPlace.get(place);
    if (list) list.push(entry);
    else byPlace.set(place, [entry]);
    for (const classId of [master.studentGroupId, ...master.extraGroups.map((item) => item.studentGroupId)]) {
      const key = `${classId}|${master.dayOfWeek}`;
      const held = byClass.get(key);
      if (held) held.push(entry);
      else byClass.set(key, [entry]);
    }
    const whole = master.studentGroup?.halfOfId;
    if (whole) {
      wholeOf.set(master.studentGroupId, whole);
      const key = `${whole}|${master.dayOfWeek}`;
      const held = byWhole.get(key);
      if (held) held.push(entry);
      else byWhole.set(key, [entry]);
    }
  }
  // The instant of a clock on a date, asked once for each (a school has a few hundred dates and a few dozen clocks).
  const instants = new Map<string, number>();
  const instantOf = (date: string, clock: string): number => {
    const key = `${date}|${clock}`;
    let value = instants.get(key);
    if (value === undefined) {
      value = zonedTimeToUtc(date, clock, timezone).getTime();
      instants.set(key, value);
    }
    return value;
  };
  const dates = new Map<string, { weekday: number; day: Date }>();
  const dateOf = (date: string) => {
    let value = dates.get(date);
    if (value === undefined) {
      value = { weekday: isoWeekday(date), day: parseUtcDate(date) };
      dates.set(date, value);
    }
    return value;
  };
  /** The masters that stand on `date` between `start` and `end` (instants), with this audience (or any, when `withAudience` is false). */
  const standingOn = (row: PendingRow, withAudience: boolean, date: string, start: number, end: number): PublishedMaster[] => {
    const groups = withAudience ? setKey(row.extraGroupIds) : '';
    const pupils = withAudience ? setKey(row.pupilIds) : '';
    const { weekday, day } = dateOf(date);
    const found: PublishedMaster[] = [];
    for (const entry of byPlace.get(`${row.subjectId}|${row.studentGroupId}|${weekday}`) ?? []) {
      if (withAudience && (entry.groups !== groups || entry.pupils !== pupils)) continue;
      if (instantOf(date, entry.start) !== start || instantOf(date, entry.end) !== end) continue;
      if (runsOn(entry.master, day)) found.push(entry.master);
    }
    return found;
  };
  // A row that may not be taken and that was moved for its date is the lesson's row for the day and time it was moved FROM (g561 L-1): there stands the lesson made again, and
  // matched on what it was moved to it was left, and a second row laid beside it. A planned pass ahead is matched there too, by its own rule (movedPass, below).
  const wasMoved = (row: PendingRow): boolean => !mayBeTaken(row, now) && !!row.movedFromStart && !!row.movedFromEnd;
  /** Where the row's lesson stands for the day: the day and time it was moved from, for a row that was moved; the row's own for every other. */
  const onOldTime = (row: PendingRow, withAudience: boolean): { found: PublishedMaster[]; date: string } => {
    const home = standsOn(row, now);
    const moved = wasMoved(row);
    return { found: standingOn(row, withAudience, home, (moved ? row.movedFromStart! : row.startsAt).getTime(), (moved ? row.movedFromEnd! : row.endsAt).getTime()), date: home };
  };
  /** The day and time the row was moved TO, which is where it stands now (g627 L-2). */
  const onNewTime = (row: PendingRow, withAudience: boolean): { found: PublishedMaster[]; date: string } => ({
    found: standingOn(row, withAudience, row.date, row.startsAt.getTime(), row.endsAt.getTime()),
    date: row.date,
  });

  /**
   * The lessons of one of the row's classes that stand over it, on the day and time it stands at: the class's own, those of its halves, and, for a half, those of the class it is a half of.
   * Two halves of one class share no pupils. A half is known by its own lessons (`halfOfId` of a lesson's class), so one that is only ever an extra class is not; nor is who is in a
   * teaching group (a language choice), which no lesson says.
   */
  const standingOver = (row: PendingRow): string[] => {
    const { weekday, day } = dateOf(row.date);
    const found = new Set<string>();
    for (const classId of [row.studentGroupId, ...row.extraGroupIds]) {
      const whole = wholeOf.get(classId);
      for (const entry of [...(byClass.get(`${classId}|${weekday}`) ?? []), ...(byWhole.get(`${classId}|${weekday}`) ?? []), ...(whole ? (byClass.get(`${whole}|${weekday}`) ?? []) : [])]) {
        if (instantOf(row.date, entry.start) < row.endsAt.getTime() && instantOf(row.date, entry.end) > row.startsAt.getTime() && runsOn(entry.master, day)) found.add(entry.master.id);
      }
    }
    return [...found];
  };

  /** The row was moved for its date and stands somewhere else than where it was before. */
  const isAway = (row: PendingRow): boolean =>
    !!row.movedFromDate && !!row.movedFromStart && !!row.movedFromEnd && (row.movedFromStart.getTime() !== row.startsAt.getTime() || row.movedFromEnd.getTime() !== row.endsAt.getTime());

  /**
   * A PLANNED PASS FOLLOWS ITS LESSON (E9, "Ett flyttat pass följer med när lektionen gjorts om"). A row the publication may take, moved for its date while a lesson of the class
   * still stands where it was moved FROM, is that lesson's row, as a cancelled or a held one already was (g561 L-1): it is matched there, and keeps where it was moved to with its
   * vikarie, room, note and moved pupils. Only with the same audience; with another it is taken. What the grundschema would lay where it went is weighed in decidePendingRows.
   * Where nothing stands where it came from, it is matched where it stands, as any row. So is one whose old time has begun and that a lesson takes where it went. Matched so, it
   * claims the lesson as the second choice (viaNewTime): of two passes that changed places, the one that follows its lesson keeps it, and they do not take each other out.
   */
  const movedPass = (row: PendingRow): { found: PublishedMaster[]; date: string; pass: MovedPass } | null => {
    if (!mayBeTaken(row, now) || !isAway(row)) return null;
    const home = row.movedFromDate!;
    const [start, end] = [row.movedFromStart!.getTime(), row.movedFromEnd!.getTime()];
    if (standingOn(row, false, home, start, end).length === 0) return null;
    if (row.movedFromStart! <= now && onOldTime(row, true).found.length > 0) return null;
    const there = onNewTime(row, true).found;
    const found = standingOn(row, true, home, start, end);
    // Its own lesson standing exactly there lays nothing on it: a row held on another day takes that very time (takesOf, moved-from.ts), as a visit from another week does.
    const own = new Set(found.filter((master) => there.includes(master)).map((master) => master.id));
    return {
      found,
      date: home,
      pass: { on: row.date, over: standingOver(row).filter((id) => !own.has(id)), there: there.length === 1 && weekOf(row.date) === weekOf(home) ? there[0]! : null },
    };
  };

  const keptIds = new Set<string>();
  const rewriteIds = new Set<string>();
  const candidates = new Map<string, PublishedMaster[]>();
  const stands = new Map<string, string>();
  const viaNewTime = new Set<string>();
  const moved = new Map<string, MovedPass>();
  for (const row of rows) {
    const followed = movedPass(row);
    if (followed) moved.set(row.calendarLessonId, followed.pass);
    const exact = followed ?? onOldTime(row, true);
    let chosen: { found: PublishedMaster[]; date: string } = exact;
    let isLoose = false;
    // A planned pass moved away that is matched where it stands claims as the second choice, as a row g627 L-2 matches on its new time does (viaNewTime).
    let second = !followed && mayBeTaken(row, now) && isAway(row);
    if (exact.found.length === 0 && !mayBeTaken(row, now)) {
      const loose = onOldTime(row, false);
      chosen = loose;
      isLoose = true;
      // Nothing stands on the time the row was moved FROM, of any audience, and the lesson may have been changed to the time the row was moved TO (g627 L-2): the row is that
      // lesson's row for its own day, and not a row left beside a new one on the same time. Only when nothing at all stands on the old time, so that a lesson that stays where it was
      // keeps the row (g561 L-1) whatever audience it has, and another lesson of the class on the new time is no second candidate for it.
      if (loose.found.length === 0 && wasMoved(row)) {
        const exactNew = onNewTime(row, true);
        if (exactNew.found.length > 0) {
          chosen = exactNew;
          isLoose = false;
          second = true;
        } else {
          chosen = onNewTime(row, false);
          second = true;
        }
      }
    }
    if (isLoose && chosen.found.length > 0) (mayBeRewritten(row, now) ? rewriteIds : keptIds).add(row.calendarLessonId);
    candidates.set(row.calendarLessonId, chosen.found);
    stands.set(row.calendarLessonId, chosen.found.length > 0 ? chosen.date : standsOn(row, now));
    if (second && chosen.found.length > 0) viaNewTime.add(row.calendarLessonId);
  }
  const masterIds = [...new Set([...[...candidates.values()].flat().map((master) => master.id), ...[...moved.values()].flatMap((pass) => pass.over)])];
  return { candidates, keptIds, rewriteIds, stands, viaNewTime, moved, masterIds };
}

export interface PendingDecision {
  /** The rows a master adopts: relinked to it, keeping their status, teachers, room and note. */
  adopt: Array<{ calendarLessonId: string; masterLessonId: string; date: string; kept: boolean; rewrite: boolean }>;
  /** The rows whose record is released: adopted ones, and the ones that may not be taken and nobody adopts (left as orphans: DIRECT's history rule). */
  release: string[];
  /** The rows nobody adopts and the publication may take. */
  remove: PendingRow[];
  /** The deleted masters whose published rows were not all adopted: their classes are told. */
  changedMasterIds: Set<string>;
  /** The adopted rows that are from now on the ordinary pass of the lesson that stands where they went (MovedPass.there): their movedFrom* mark is taken off. */
  home: string[];
}

/** The rows a master takes, with its id, by the claims as they stand. */
function claimed(
  rows: readonly PendingRow[],
  candidates: PendingMatch['candidates'],
  stands: PendingMatch['stands'],
  viaNewTime: ReadonlySet<string> | undefined,
  taken: ReadonlySet<string>,
  now: Date,
): Map<string, string> {
  // Three ranks of claim on a lesson and a day. Each yields to the ranks before it, and adopts only when it is the only one of its rank to claim them. First a row that stands on the lesson
  // on its own time (or the time it was moved from). Then, moved to the time of a lesson with nothing standing on the time it came from, a planned pass; and last a row that may not be taken
  // moved there likewise (g627 L-2): a cancelled pass moved into the same time as a planned one does not take it out, nor is it taken out by it.
  const rank = (row: PendingRow): number => (!viaNewTime?.has(row.calendarLessonId) ? 0 : mayBeTaken(row, now) ? 1 : 2);
  const claims = [new Map<string, number>(), new Map<string, number>(), new Map<string, number>()];
  for (const row of rows) {
    const found = candidates.get(row.calendarLessonId)!;
    if (found.length !== 1) continue;
    const key = `${found[0]!.id}:${stands.get(row.calendarLessonId)!}`;
    const into = claims[rank(row)]!;
    into.set(key, (into.get(key) ?? 0) + 1);
  }
  const adopting = new Map<string, string>();
  for (const row of rows) {
    const found = candidates.get(row.calendarLessonId)!;
    if (found.length !== 1) continue;
    const key = `${found[0]!.id}:${stands.get(row.calendarLessonId)!}`;
    const own = rank(row);
    const alone = claims[own]!.get(key) === 1 && !claims.slice(0, own).some((earlier) => earlier.has(key));
    if (alone && !taken.has(key)) adopting.set(row.calendarLessonId, found[0]!.id);
  }
  return adopting;
}

/** What giveWay reads of the calendar for the moved passes: the rows that are lessons of these weeks, and the rows that stand on these days. */
export function movedAsks(match: PendingMatch): { days: string[]; weeks: string[] } {
  const days = new Set<string>();
  const weeks = new Set<string>();
  for (const [id, pass] of match.moved ?? []) {
    days.add(pass.on);
    weeks.add(weekOf(pass.on));
    weeks.add(weekOf(match.stands.get(id)!));
  }
  return { days: [...days], weeks: [...weeks] };
}

/**
 * NOTHING OF ITS CLASSES IS LAID OVER A PASS THAT FOLLOWS ITS LESSON, AND IT IS LEFT OVER NOTHING OF THEIRS (a grundschema that collides with itself aside).
 * A moved pass keeps where it went, so its lesson takes it only when each lesson of its classes that stands there has a row of its own that week, in the calendar (`standing`) or
 * among the ones being adopted, and that row is somewhere else (two passes that changed places hold each other's). A lesson with no row would be laid on top of the pass; one whose
 * row stands on the pass's time, not cancelled, is under it already. And the lesson the pass came from must not have another row of the week it came from. When the lesson standing
 * exactly where it went is the only one in the way, in that same week, that one takes the row, as before (the school made a lesson where the pass had gone). Otherwise the row is
 * taken and the lesson laid again where it was. A pass yields the same way to a row that was never moved and stands on the lesson it came from, or the two claims would cancel out and
 * both rows be taken. Each change takes a pass's claim off the lesson it came from, for good (the switch to the lesson where it went puts one on that), so asking again until nothing
 * changes ends after at most one change for each pass.
 */
function giveWay(
  rows: readonly PendingRow[],
  moved: ReadonlyMap<string, MovedPass>,
  candidates: PendingMatch['candidates'],
  stands: PendingMatch['stands'],
  adopting: ReadonlyMap<string, string>,
  standing: readonly StandingRow[],
): boolean {
  /** `<master id>:<Monday>` of the rows the calendar has, and with them the ones being adopted: the weeks a master's lesson is not laid again in. */
  const stood = new Set(standing.map((row) => `${row.masterLessonId}:${row.week}`));
  const held = new Set(stood);
  /** Where the rows of each master stand that are not cancelled: the lesson is being given there. */
  const given = new Map<string, Array<{ id?: string; startsAt: Date; endsAt: Date }>>();
  const give = (master: string, row: { id?: string; startsAt: Date; endsAt: Date }) => {
    const list = given.get(master);
    if (list) list.push(row);
    else given.set(master, [row]);
  };
  for (const row of standing) if (row.status !== 'CANCELLED') give(row.masterLessonId, row);
  /** `<master id>:<day>` claimed by a row that was never moved. */
  const own = new Set<string>();
  for (const row of rows) {
    const found = candidates.get(row.calendarLessonId)!;
    if (!row.movedFromDate && found.length === 1) own.add(`${found[0]!.id}:${stands.get(row.calendarLessonId)!}`);
  }
  const passes = new Map<string, PendingRow>();
  for (const row of rows) {
    if (moved.has(row.calendarLessonId)) passes.set(row.calendarLessonId, row);
    const master = adopting.get(row.calendarLessonId);
    if (master === undefined) continue;
    held.add(`${master}:${weekOf(row.movedFromDate ?? row.date)}`);
    if (row.status !== 'CANCELLED') give(master, { id: row.calendarLessonId, startsAt: row.startsAt, endsAt: row.endsAt });
  }
  let changed = false;
  for (const [id, pass] of moved) {
    const found = candidates.get(id)!;
    if (found.length !== 1 || found[0] === pass.there) continue;
    const row = passes.get(id)!;
    const clear = (master: string): boolean =>
      held.has(`${master}:${weekOf(pass.on)}`) && !(given.get(master) ?? []).some((other) => other.id !== id && other.startsAt < row.endsAt && other.endsAt > row.startsAt);
    const over = pass.over.filter((master) => !clear(master));
    if (over.length === 0 && !stood.has(`${found[0]!.id}:${weekOf(stands.get(id)!)}`) && !own.has(`${found[0]!.id}:${stands.get(id)!}`)) continue;
    // Not one with a row of the week: the pass would compete with it for the day, and both would go.
    const there = pass.there && over.length === 1 && over[0] === pass.there.id && !held.has(`${pass.there.id}:${weekOf(pass.on)}`) ? pass.there : null;
    candidates.set(id, there ? [there] : []);
    if (there) stands.set(id, pass.on);
    changed = true;
  }
  return changed;
}

/**
 * A recorded row whose (date, start, end, subject, class) is exactly one instance the current masters would materialise, and that instance claimed by no other recorded
 * row and not there already (`taken`: the master and date of every row the calendar has), is adopted. Nothing else is. `taken` is `<master id>:<date>`. A moved pass asks
 * `standing` too, what the calendar holds of these masters beside the rows being decided (giveWay).
 */
export function decidePendingRows(rows: readonly PendingRow[], match: PendingMatch, taken: ReadonlySet<string>, now: Date, standing: readonly StandingRow[] = []): PendingDecision {
  const candidates = new Map(match.candidates);
  const stands = new Map(match.stands);
  let adopting = claimed(rows, candidates, stands, match.viaNewTime, taken, now);
  while (match.moved?.size && giveWay(rows, match.moved, candidates, stands, adopting, standing)) adopting = claimed(rows, candidates, stands, match.viaNewTime, taken, now);
  const decision: PendingDecision = { adopt: [], release: [], remove: [], changedMasterIds: new Set(), home: [] };
  for (const row of rows) {
    const master = adopting.get(row.calendarLessonId);
    if (master !== undefined) {
      decision.adopt.push({
        calendarLessonId: row.calendarLessonId,
        masterLessonId: master,
        date: row.date,
        kept: match.keptIds.has(row.calendarLessonId),
        rewrite: match.rewriteIds.has(row.calendarLessonId),
      });
      decision.release.push(row.calendarLessonId);
      if (master === match.moved?.get(row.calendarLessonId)?.there?.id) decision.home.push(row.calendarLessonId);
      continue;
    }
    decision.changedMasterIds.add(row.masterLessonId);
    if (!mayBeTaken(row, now)) {
      decision.release.push(row.calendarLessonId);
      continue;
    }
    decision.remove.push(row);
  }
  return decision;
}
