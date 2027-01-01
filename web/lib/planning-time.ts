import { creditLunch, DEFAULT_MINIMUM_GAP_MINUTES, type LunchWindow } from "@/lib/gaps";
import type { SupervisionShift } from "@/lib/supervision";
import type { AvailabilityConstraint, MasterLesson, TeacherDuty } from "@/lib/types";
import { isoWeek, timeToMinutes } from "@/lib/utils";

/*
 * PLANERINGSTID OCH RASTER per lärare (G3): what one week of the grundschema leaves in a teacher's day. A report: nothing here judges or stops.
 *
 * ONE WEEK, NOT THE YEAR. A lesson of one period and a lesson of another are never in the same week, and laid on top of each other they make a day that nobody has.
 * So the week is chosen, and its number says odd or even.
 *
 * WORK is a lesson, a rastvakt and an uppdrag's fixed time (mentorstid, arbetslagsmöte). The day runs from the first of it to the last. A closed time
 * (an UNAVAILABLE rule) fills a hole and never bounds the day, as in the håltimmar.
 *
 * AN UPPDRAG'S TIME is held by a closed time, and known to be work through its uppdrag, on the dates the uppdrag runs. Outside them it is a closed time like
 * any other.
 *
 * THE RAST IS READ FROM WORK ALONE. A closed time with no uppdrag may be a meeting or time away, and the schedule does not say which; counting it as work would
 * flag days that may well have a rast. So a flagged day is one the schedule itself shows to be long.
 */

export const SHORT_HOLE_FROM_MINUTES = DEFAULT_MINIMUM_GAP_MINUTES;
/** A hole under this is too short to plan in, and no rast. */
export const SHORT_HOLE_UNDER_MINUTES = 30;
export const RAST_MINUTES = 30;
/** Arbetstidslagen 15 §: rasts are placed so that nobody works more than five hours in a row. */
export const STRETCH_LIMIT_MINUTES = 5 * 60;

export type PlanningLesson = Pick<MasterLesson, "teacherId" | "coTeacherId" | "dayOfWeek" | "startTime" | "endTime" | "startDate" | "endDate"> &
  Partial<Pick<MasterLesson, "recurrence" | "isParked">>;

export type PlanningShift = Pick<SupervisionShift, "userId" | "dayOfWeek" | "startTime" | "endTime" | "validFrom" | "validTo" | "inactiveFrom">;

export type PlanningDuty = Pick<TeacherDuty, "userId" | "slots" | "validFrom" | "validTo">;

export interface PlanningInputs {
  lessons: readonly PlanningLesson[];
  shifts: readonly PlanningShift[];
  duties: readonly PlanningDuty[];
  constraints: readonly AvailabilityConstraint[];
  lunch: LunchWindow | null;
  /** The Monday of the week that is read, YYYY-MM-DD. */
  monday: string;
  teacherIds: readonly string[];
  /** The läsår's first and last date, YYYY-MM-DD: nothing runs outside it. */
  within?: { from: string; to: string };
}

export interface TeacherDay {
  /** ISO weekday, 1-7. */
  day: number;
  /** The longest unbroken stretch inside the day with no work and no closed time, the meal taken where it spoils least. */
  longestBlock: number;
  /** Håltimmar (holes of 15 minutes or more, lunch deducted) that are under half an hour. */
  shortHoles: number;
  /** The longest stretch of work with no opening of RAST_MINUTES. */
  longestStretch: number;
}

export interface TeacherWeek {
  teacherId: string;
  /** The days with work, Monday first. */
  days: TeacherDay[];
  shortHoles: number;
  daysOverLimit: number;
}

interface Span {
  start: number;
  end: number;
}

const span = (entry: { startTime: string; endTime: string }): Span => ({ start: timeToMinutes(entry.startTime), end: timeToMinutes(entry.endTime) });

function merged(spans: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const next of [...spans].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const last = out[out.length - 1];
    if (last && next.start <= last.end) last.end = Math.max(last.end, next.end);
    else out.push({ ...next });
  }
  return out;
}

/** The parts of [from, to] that no span of `occupied` (merged) covers. */
function freeWithin(occupied: readonly Span[], from: number, to: number): Span[] {
  const holes: Span[] = [];
  let at = from;
  for (const taken of occupied) {
    if (taken.end <= at) continue;
    if (taken.start >= to) break;
    if (taken.start > at) holes.push({ start: at, end: taken.start });
    at = taken.end;
  }
  if (at < to) holes.push({ start: at, end: to });
  return holes;
}

/** The longest unbroken piece of the day's holes once the meal is eaten, in whichever hole and at whichever end of it costs least. */
function longestBlockOf(holes: readonly Span[], lunch: LunchWindow | null): number {
  const lengths = holes.map((hole) => hole.end - hole.start);
  const longest = Math.max(0, ...lengths);
  if (!lunch || lunch.minutes === 0) return longest;
  let best: number | null = null;
  holes.forEach((hole, index) => {
    const from = Math.max(hole.start, lunch.startMinutes);
    const to = Math.min(hole.end, lunch.endMinutes);
    if (to - from < lunch.minutes) return;
    const others = Math.max(0, ...lengths.filter((_, other) => other !== index));
    for (const meal of [from, to - lunch.minutes]) {
      const left = Math.max(others, meal - hole.start, hole.end - meal - lunch.minutes);
      best = best === null ? left : Math.max(best, left);
    }
  });
  // No hole holds the whole meal: it is eaten in what the window has, as the håltimmar deduct it, so that a short lunch is not read as time to plan in.
  return best ?? Math.max(0, ...creditLunch([...holes], lunch).map((hole) => hole.idleMinutes));
}

function longestStretchOf(work: readonly Span[]): number {
  let from = work[0]!.start;
  let to = work[0]!.end;
  let longest = to - from;
  for (const next of work.slice(1)) {
    if (next.start - to >= RAST_MINUTES) from = next.start;
    to = next.end;
    longest = Math.max(longest, to - from);
  }
  return longest;
}

/** The date of the week's weekday, YYYY-MM-DD. */
function dateOf(monday: string, day: number): string {
  const [year, month, date] = monday.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, date! + day - 1)).toISOString().slice(0, 10);
}

export function planningWeek(inputs: PlanningInputs): TeacherWeek[] {
  const [year, month, date] = inputs.monday.split("-").map(Number);
  const odd = isoWeek(new Date(year!, month! - 1, date!)) % 2 === 1;
  const wanted = new Set(inputs.teacherIds);
  const work = new Map<string, Span[]>();
  const closed = new Map<string, Span[]>();
  const add = (into: Map<string, Span[]>, teacherId: string | null | undefined, day: number, entry: Span) => {
    if (!teacherId || !wanted.has(teacherId)) return;
    const key = `${teacherId}|${day}`;
    const list = into.get(key);
    if (list) list.push(entry);
    else into.set(key, [entry]);
  };

  const outside = (on: string) => inputs.within !== undefined && (on < inputs.within.from || on > inputs.within.to);
  for (const lesson of inputs.lessons) {
    const on = dateOf(inputs.monday, lesson.dayOfWeek);
    const weeks = lesson.recurrence ?? "ALL_WEEKS";
    if (outside(on) || lesson.isParked || (weeks !== "ALL_WEEKS" && (weeks === "ODD_WEEKS") !== odd)) continue;
    // A saved version may hold a full timestamp where the grid holds a date.
    if ((lesson.startDate && lesson.startDate.slice(0, 10) > on) || (lesson.endDate && lesson.endDate.slice(0, 10) < on)) continue;
    add(work, lesson.teacherId, lesson.dayOfWeek, span(lesson));
    add(work, lesson.coTeacherId, lesson.dayOfWeek, span(lesson));
  }
  for (const shift of inputs.shifts) {
    const on = dateOf(inputs.monday, shift.dayOfWeek);
    if (outside(on) || (shift.validFrom && shift.validFrom > on) || (shift.validTo && shift.validTo < on) || (shift.inactiveFrom && shift.inactiveFrom <= on)) continue;
    add(work, shift.userId, shift.dayOfWeek, span(shift));
  }
  for (const duty of inputs.duties) {
    for (const slot of duty.slots) {
      const on = dateOf(inputs.monday, slot.dayOfWeek);
      if (outside(on) || (duty.validFrom && duty.validFrom > on) || (duty.validTo && duty.validTo < on)) continue;
      add(work, duty.userId, slot.dayOfWeek, span(slot));
    }
  }
  for (const rule of inputs.constraints) {
    // A one-off date acts when the calendar is published, not on the week of the grundschema.
    if (rule.type !== "UNAVAILABLE" || rule.resourceType !== "TEACHER" || rule.date !== null) continue;
    for (let day = 1; day <= 7; day += 1) if (rule.dayOfWeek === null || rule.dayOfWeek === day) add(closed, rule.userId, day, span(rule));
  }

  return inputs.teacherIds.flatMap((teacherId) => {
    const days: TeacherDay[] = [];
    for (let day = 1; day <= 7; day += 1) {
      const worked = merged(work.get(`${teacherId}|${day}`) ?? []);
      if (worked.length === 0) continue;
      const occupied = merged([...worked, ...(closed.get(`${teacherId}|${day}`) ?? [])]);
      const holes = freeWithin(occupied, worked[0]!.start, worked[worked.length - 1]!.end);
      days.push({
        day,
        longestBlock: longestBlockOf(holes, inputs.lunch),
        shortHoles: creditLunch(holes, inputs.lunch).filter((hole) => hole.idleMinutes >= SHORT_HOLE_FROM_MINUTES && hole.idleMinutes < SHORT_HOLE_UNDER_MINUTES).length,
        longestStretch: longestStretchOf(worked),
      });
    }
    if (days.length === 0) return [];
    return [
      {
        teacherId,
        days,
        shortHoles: days.reduce((sum, day) => sum + day.shortHoles, 0),
        daysOverLimit: days.filter((day) => day.longestStretch > STRETCH_LIMIT_MINUTES).length,
      },
    ];
  });
}
