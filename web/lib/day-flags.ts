import type { GradeSpan } from "@/lib/grade-span";
import { rastsFor, type Rast } from "@/lib/rasts";
import { timeToMinutes } from "@/lib/utils";

/*
 * WHAT A CLASS'S DAY HOLDS AGAINST IT: more lessons than the school's Max lektioner per dag, and lessons on a rast of its years. Said in the day's heading of the class's own week, so that a
 * day that already breaks the rule is seen where the lessons are moved. The gateway asks the same of a change and of a publication (src/calendar/board-day-cap.ts, board-rasts.ts).
 *
 * A lesson counts for the group it stands on (its own, or one it is also given to). Odd and even weeks are two weeks, and lessons with dates are counted on the dates they overlap.
 */

export interface FlaggedLesson {
  studentGroupId: string;
  extraGroupIds?: readonly string[];
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  recurrence: "ALL_WEEKS" | "ODD_WEEKS" | "EVEN_WEEKS";
  startDate: string | null;
  endDate: string | null;
  isParked?: boolean;
}

export interface DayFlag {
  /** The lessons of the fullest week's day, when they are more than the maximum; null otherwise. */
  over: number | null;
  /** How many of the day's lessons lie on a rast. */
  onRast: number;
}

/** The rasts take whole five minutes, rounded outward, as Generera and the board do. */
const STEP = 5;

function fullest(lessons: readonly FlaggedLesson[]): number {
  // Dated lessons overlap at most where one of them begins; null stands for the time before any begins.
  const dates = [null, ...lessons.map((lesson) => lesson.startDate)];
  let most = 0;
  for (const date of dates) {
    for (const skipped of ["ODD_WEEKS", "EVEN_WEEKS"] as const) {
      const count = lessons.filter(
        (lesson) =>
          lesson.recurrence !== skipped &&
          (date === null ? lesson.startDate === null : (lesson.startDate === null || lesson.startDate <= date) && (lesson.endDate === null || lesson.endDate >= date)),
      ).length;
      most = Math.max(most, count);
    }
  }
  return most;
}

/** The days of one group's week that break one of the two, by ISO weekday; a day that breaks neither is not there. */
export function dayFlags(lessons: readonly FlaggedLesson[], groupId: string, rasts: Rast[], span: GradeSpan | undefined, cap: number | null): Map<number, DayFlag> {
  const flags = new Map<number, DayFlag>();
  const own = lessons.filter((lesson) => !lesson.isParked && (lesson.studentGroupId === groupId || lesson.extraGroupIds?.includes(groupId)));
  for (const day of [1, 2, 3, 4, 5]) {
    const ofDay = own.filter((lesson) => lesson.dayOfWeek === day);
    const blocks = rastsFor(rasts, span, day).map((rast) => [Math.floor(timeToMinutes(rast.startTime) / STEP) * STEP, Math.ceil(timeToMinutes(rast.endTime) / STEP) * STEP] as const);
    const onRast = ofDay.filter((lesson) => blocks.some(([from, to]) => timeToMinutes(lesson.startTime) < to && from < timeToMinutes(lesson.endTime))).length;
    const count = cap === null || ofDay.length <= cap ? 0 : fullest(ofDay);
    const over = cap !== null && count > cap ? count : null;
    if (over !== null || onRast > 0) flags.set(day, { over, onRast });
  }
  return flags;
}
