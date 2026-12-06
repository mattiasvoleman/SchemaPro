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
  /** Where the lesson stood before a klasslärare moved it (a published OCCASION_MOVE, the first one's date and snapshot): the row's day and clock are the move's. */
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

/** The day a row is a lesson of: a row that may not be taken and that a klasslärare moved is the lesson of the day it was moved from. */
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
   * the lesson was made again for on the time it was moved TO (g627 L-2), its own day. The claim of a master and a day is made on it. A match built by hand may leave it out:
   * the row's own reading (`standsOn`) is then the day.
   */
  stands?: Map<string, string>;
  /** The masters any row could be an instance of: the ones whose dates are asked about before anything is written. */
  masterIds: string[];
}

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
  const instanceOf = (row: PendingRow, withAudience: boolean): { found: PublishedMaster[]; date: string } => {
    const groups = withAudience ? setKey(row.extraGroupIds) : '';
    const pupils = withAudience ? setKey(row.pupilIds) : '';
    /** The masters that stand on `date` between `start` and `end` (instants), with this audience. */
    const standingOn = (date: string, start: number, end: number): PublishedMaster[] => {
      const { weekday, day } = dateOf(date);
      const found: PublishedMaster[] = [];
      for (const entry of byPlace.get(`${row.subjectId}|${row.studentGroupId}|${weekday}`) ?? []) {
        if (withAudience && (entry.groups !== groups || entry.pupils !== pupils)) continue;
        if (instantOf(date, entry.start) !== start || instantOf(date, entry.end) !== end) continue;
        if (runsOn(entry.master, day)) found.push(entry.master);
      }
      return found;
    };
    // A row that may not be taken and that a klasslärare moved is the lesson's row for the day and time it was moved FROM (g561 L-1): there stands the lesson made again, and
    // matched on what it was moved to it was left, and a second row laid beside it. A row that may be taken is taken and laid again, as before (PUB_DAY_OPS_LOST).
    const moved = !mayBeTaken(row, now) && row.movedFromStart && row.movedFromEnd;
    const home = standsOn(row, now);
    const first = standingOn(home, (moved ? row.movedFromStart! : row.startsAt).getTime(), (moved ? row.movedFromEnd! : row.endsAt).getTime());
    if (first.length > 0 || !moved) return { found: first, date: home };
    // Nothing stands where it was moved from, and the lesson may have been changed to the time the klasslärare moved the occasion to (g627 L-2): the row is that lesson's row for its
    // own day, and not a row left beside a new one on the same time. Only when nothing stands on the old time, so that a lesson that stays where it was keeps the row (g561 L-1) and
    // another lesson of the class on the new time is no second candidate for it. (A row moved and moved back asks the same twice and finds the same.)
    const second = standingOn(row.date, row.startsAt.getTime(), row.endsAt.getTime());
    return second.length > 0 ? { found: second, date: row.date } : { found: first, date: home };
  };

  const keptIds = new Set<string>();
  const rewriteIds = new Set<string>();
  const candidates = new Map<string, PublishedMaster[]>();
  const stands = new Map<string, string>();
  for (const row of rows) {
    const exact = instanceOf(row, true);
    if (exact.found.length === 0 && !mayBeTaken(row, now)) {
      const loose = instanceOf(row, false);
      if (loose.found.length > 0) (mayBeRewritten(row, now) ? rewriteIds : keptIds).add(row.calendarLessonId);
      candidates.set(row.calendarLessonId, loose.found);
      stands.set(row.calendarLessonId, loose.date);
    } else {
      candidates.set(row.calendarLessonId, exact.found);
      stands.set(row.calendarLessonId, exact.date);
    }
  }
  return { candidates, keptIds, rewriteIds, stands, masterIds: [...new Set([...candidates.values()].flat().map((master) => master.id))] };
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
}

/**
 * A recorded row whose (date, start, end, subject, class) is exactly one instance the current masters would materialise, and that instance claimed by no other recorded
 * row and not there already (`taken`: the master and date of every row the calendar has), is adopted. Nothing else is. `taken` is `<master id>:<date>`.
 */
export function decidePendingRows(rows: readonly PendingRow[], match: PendingMatch, taken: ReadonlySet<string>, now: Date): PendingDecision {
  const claims = new Map<string, number>();
  for (const row of rows) {
    const found = match.candidates.get(row.calendarLessonId)!;
    if (found.length !== 1) continue;
    const key = `${found[0]!.id}:${match.stands?.get(row.calendarLessonId) ?? standsOn(row, now)}`;
    claims.set(key, (claims.get(key) ?? 0) + 1);
  }
  const decision: PendingDecision = { adopt: [], release: [], remove: [], changedMasterIds: new Set() };
  for (const row of rows) {
    const found = match.candidates.get(row.calendarLessonId)!;
    const key = found.length === 1 ? `${found[0]!.id}:${match.stands?.get(row.calendarLessonId) ?? standsOn(row, now)}` : null;
    if (key !== null && claims.get(key) === 1 && !taken.has(key)) {
      decision.adopt.push({
        calendarLessonId: row.calendarLessonId,
        masterLessonId: found[0]!.id,
        date: row.date,
        kept: match.keptIds.has(row.calendarLessonId),
        rewrite: match.rewriteIds.has(row.calendarLessonId),
      });
      decision.release.push(row.calendarLessonId);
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
