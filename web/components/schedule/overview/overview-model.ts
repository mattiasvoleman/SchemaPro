import { teacherIdsOf, toPlacement } from "@/lib/conflicts";
import { layoutDay } from "@/lib/day-lanes";
import type { MasterLesson } from "@/lib/types";
import type { TimetableLesson } from "@/components/schedule/timetable-grid";

/*
 * ÖVERSIKTEN (E8): one row for each class, teacher or room, the week across, and in each day the lessons as blocks laid out by their time. Pure, so that what a row says is
 * provable without a browser and the component only draws it.
 *
 * A lesson stands in every row it concerns: a class's, and the other classes of a lesson more than one has; a teacher's, and the co-teacher's; the room's. What a block says is
 * what the rows of that kind do not already say (a class's row says the teacher and the room, a teacher's the class and the room, a room's the class and the teacher).
 */

export type OverviewPer = "group" | "teacher" | "room";

/** The weekdays the overview draws: Monday to Friday, and the whole week for a school that has a lesson on a Saturday or a Sunday, as the board's grid does (its columns are seven then). */
export const OVERVIEW_DAYS = [1, 2, 3, 4, 5] as const;
const FULL_WEEK = [1, 2, 3, 4, 5, 6, 7] as const;

/** The row of the lessons that have no teacher, or no room. */
export const NO_RESOURCE = "__none__";

export interface OverviewBar {
  id: string;
  day: number;
  start: number;
  end: number;
  /** The lane in the row's day, and how many lanes the row's day has: lessons that overlap in one row (a teacher who is in two places, a class that is split) are stacked. */
  lane: number;
  lanes: number;
  /** What a narrow block can say: "Mat", "IOH". */
  abbr: string;
  title: string;
  /** What the row does not already say. */
  detail: string;
  /** The words for a reader who cannot see the block: the day, the time, the lesson, what stands with it, and the marks. */
  label: string;
  color: string;
  locked: boolean;
  conflicted: boolean;
  /** Everything that is drawn of the block, so that a row is drawn again only when the sentence changes. */
  sig: string;
}

export interface OverviewRow {
  key: string;
  label: string;
  bars: OverviewBar[];
  /** The most lanes any day of the row has: the row is that many blocks high. */
  lanes: number;
  /** A lesson of the row stands against a rule. */
  clash: boolean;
}

export interface OverviewWords {
  /** The day's name by ISO weekday, 1 = Monday. */
  day: (day: number) => string;
  locked: string;
  clash: string;
  noTeacher: string;
  noRoom: string;
}

export interface OverviewNames {
  group: (id: string) => string | undefined;
  /** The short name a block says beside its subject ("K. Ek"). */
  teacher: (id: string) => string | undefined;
  room: (id: string) => string | undefined;
  /**
   * How a teacher's row is headed, and so in what order the rows come: the surname first, as the school's own list of staff is read ("Ek, Karin"), and the whole given name, so that
   * two teachers who are "K. Ek" are two rows that can be told apart. Absent: `teacher`.
   */
  teacherRow?: (id: string) => string | undefined;
}

export interface OverviewModel {
  /** The days the overview has a column for: one of two constants, so that a row is told its days by identity. */
  days: readonly number[];
  rows: OverviewRow[];
  /** The minutes the day segments span, whole hours. */
  start: number;
  end: number;
}

const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** "Mat" for Matematik, "IOH" for Idrott och hälsa: what a block a few pixels wide can say of its subject. */
export function abbreviate(title: string): string {
  const words = title.trim().split(/[\s/·-]+/u).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0]!.slice(0, 3).replace(/^./u, (letter) => letter.toLocaleUpperCase());
  return words
    .slice(0, 3)
    .map((word) => word[0]!.toLocaleUpperCase())
    .join("");
}

/** A block's order within a row, and the distance between two blocks of the week for the arrow keys: the day, then the start. */
export const weekTime = (bar: Pick<OverviewBar, "day" | "start">): number => bar.day * 1440 + bar.start;

export function buildOverview(input: {
  lessons: readonly MasterLesson[];
  /** The grid's own card for a lesson: its subject, its colour and its marks, said as the board says them. */
  toGrid: (lesson: MasterLesson) => TimetableLesson;
  per: OverviewPer;
  names: OverviewNames;
  words: OverviewWords;
}): OverviewModel {
  const { lessons, toGrid, per, names, words } = input;
  const keysOf = (lesson: MasterLesson): string[] => {
    if (per === "group") return [lesson.studentGroupId, ...lesson.extraGroupIds];
    if (per === "teacher") {
      const teachers = teacherIdsOf(toPlacement(lesson));
      return teachers.length === 0 ? [NO_RESOURCE] : teachers;
    }
    return [lesson.roomId ?? NO_RESOURCE];
  };
  const labelOf = (key: string): string =>
    key === NO_RESOURCE ? (per === "teacher" ? words.noTeacher : words.noRoom) : (per === "group" ? names.group(key) : per === "teacher" ? (names.teacherRow ?? names.teacher)(key) : names.room(key)) ?? "?";
  /** What a block says beside its subject: what its row does not. */
  const detailOf = (lesson: MasterLesson): string => {
    const groups = [lesson.studentGroupId, ...lesson.extraGroupIds].map((id) => names.group(id)).filter(Boolean).join(" + ");
    const teachers = teacherIdsOf(toPlacement(lesson)).map((id) => names.teacher(id)).filter(Boolean).join(", ");
    const room = lesson.roomId ? names.room(lesson.roomId) : undefined;
    return (per === "group" ? [teachers, room] : per === "teacher" ? [groups, room] : [groups, teachers]).filter(Boolean).join(" · ");
  };

  const byRow = new Map<string, Array<{ lesson: MasterLesson; card: TimetableLesson }>>();
  let min = Infinity;
  let max = -Infinity;
  const days: readonly number[] = lessons.some((lesson) => lesson.dayOfWeek > 5 && lesson.dayOfWeek <= 7) ? FULL_WEEK : OVERVIEW_DAYS;
  for (const lesson of lessons) {
    if (!days.includes(lesson.dayOfWeek)) continue;
    const card = toGrid(lesson);
    min = Math.min(min, card.startMinutes);
    max = Math.max(max, card.endMinutes);
    for (const key of new Set(keysOf(lesson))) {
      const list = byRow.get(key);
      if (list) list.push({ lesson, card });
      else byRow.set(key, [{ lesson, card }]);
    }
  }
  const start = Number.isFinite(min) ? Math.max(0, Math.floor(min / 60) * 60) : 8 * 60;
  const end = Number.isFinite(max) ? Math.max(start + 4 * 60, Math.ceil(max / 60) * 60) : 16 * 60;

  const rows: OverviewRow[] = [...byRow.entries()]
    .sort(([a], [b]) => (a === NO_RESOURCE ? 1 : b === NO_RESOURCE ? -1 : labelOf(a).localeCompare(labelOf(b), "sv", { numeric: true })))
    .map(([key, entries]) => {
      const days = new Map<number, typeof entries>();
      for (const entry of entries) days.set(entry.card.dayOfWeek, [...(days.get(entry.card.dayOfWeek) ?? []), entry]);
      const bars: OverviewBar[] = [];
      for (const [day, list] of days) {
        for (const placed of layoutDay(list.map((entry) => ({ ...entry, startMinutes: entry.card.startMinutes, endMinutes: entry.card.endMinutes })))) {
          const { lesson, card } = placed;
          const detail = detailOf(lesson);
          const marks = [card.recurrenceNote, card.locked ? words.locked : null, card.conflicted ? [words.clash, card.conflictNote].filter(Boolean).join(": ") : null, card.markLabel ?? card.mark]
            .filter(Boolean)
            .join(", ");
          const label = [`${words.day(day)} ${clock(card.startMinutes)}–${clock(card.endMinutes)}`, card.title, detail, marks].filter(Boolean).join(", ");
          bars.push({
            id: lesson.id,
            day,
            start: card.startMinutes,
            end: card.endMinutes,
            lane: placed.lane,
            lanes: placed.laneCount,
            abbr: abbreviate(card.title),
            title: card.title,
            detail,
            label,
            color: card.color,
            locked: Boolean(card.locked),
            conflicted: Boolean(card.conflicted),
            sig: [lesson.id, day, card.startMinutes, card.endMinutes, placed.lane, placed.laneCount, card.color, label].join("\u0001"),
          });
        }
      }
      bars.sort((a, b) => weekTime(a) - weekTime(b) || a.end - b.end || (a.id < b.id ? -1 : 1));
      return { key, label: labelOf(key), bars, lanes: bars.reduce((most, bar) => Math.max(most, bar.lanes), 1), clash: bars.some((bar) => bar.conflicted) };
    });

  return { days, rows, start, end };
}

export type OverviewKey = "left" | "right" | "up" | "down" | "home" | "end" | "pageUp" | "pageDown" | "top" | "bottom";

/** How many rows PageUp and PageDown move. */
export const PAGE_ROWS = 8;

/**
 * Where a key takes the focus: along the row (the blocks in the order of the week), to the block of the row above or below that is nearest in the week (the same time a day
 * later is nearer than the same day an hour on), to the ends of the row and of the grid. null where the key goes nowhere. The rows are the whole grid, mounted or not: the
 * component mounts the row it is sent to.
 */
export function moveFocus(rows: readonly OverviewRow[], from: { row: number; index: number }, key: OverviewKey): { row: number; index: number } | null {
  const row = rows[from.row];
  if (!row) return null;
  const nearest = (to: number): { row: number; index: number } | null => {
    const target = rows[to];
    const here = row.bars[from.index];
    if (!target || target.bars.length === 0 || !here) return null;
    let best = 0;
    let bestDistance = Infinity;
    target.bars.forEach((bar, index) => {
      const distance = Math.abs(weekTime(bar) - weekTime(here));
      if (distance < bestDistance) {
        best = index;
        bestDistance = distance;
      }
    });
    return { row: to, index: best };
  };
  const clampRow = (to: number) => Math.max(0, Math.min(rows.length - 1, to));
  switch (key) {
    case "right":
      return from.index + 1 < row.bars.length ? { row: from.row, index: from.index + 1 } : null;
    case "left":
      return from.index > 0 ? { row: from.row, index: from.index - 1 } : null;
    case "down":
      return from.row + 1 < rows.length ? nearest(from.row + 1) : null;
    case "up":
      return from.row > 0 ? nearest(from.row - 1) : null;
    case "pageDown":
      return clampRow(from.row + PAGE_ROWS) === from.row ? null : nearest(clampRow(from.row + PAGE_ROWS));
    case "pageUp":
      return clampRow(from.row - PAGE_ROWS) === from.row ? null : nearest(clampRow(from.row - PAGE_ROWS));
    case "home":
      return from.index === 0 ? null : { row: from.row, index: 0 };
    case "end":
      return from.index === row.bars.length - 1 ? null : { row: from.row, index: row.bars.length - 1 };
    case "top":
      return from.row === 0 && from.index === 0 ? null : { row: 0, index: 0 };
    case "bottom": {
      const last = rows.length - 1;
      const index = (rows[last]?.bars.length ?? 1) - 1;
      return from.row === last && from.index === index ? null : { row: last, index };
    }
  }
}
