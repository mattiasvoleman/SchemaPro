import type { TimetableBand, TimetableLesson } from "@/components/schedule/timetable-grid";
import type {
  PlacementRecurrence,
  PlacementRefusalReason,
  ClassWarning,
  PlacementWarning,
  RequirementPlacement,
} from "@/lib/requirement-placements";

/*
 * Förlägg i veckan: the year's förläggningar as the gateway's board answers
 * them (GET /teaching-requirements/placements/board), and the pure part of the
 * page that shows them — the filters, the figures and the cards of the grid.
 *
 * THE GATEWAY COUNTS, THE PAGE SHOWS. What a post has left is Generera's own
 * count, made on the server (optimization/post-demand.ts), so the figure here
 * is the figure Generera sends and nothing in this file re-derives it. What a
 * row's verdict is, is the judge's (placement-judge.ts). This file only sums,
 * filters and draws.
 *
 * No person is named by the gateway: a teacher is an id, and its name is the
 * page's, from the list of people it already reads. Dates are written by
 * Intl in the reader's language, never by useFormatter (the page tests mock
 * next-intl with useLocale and useTranslations only).
 */

/** Why none of a post's lessons can be placed. */
export type PostCannotPlace = "BLOCK";
/** Why none of a part's lessons can be placed. */
export type PartCannotPlace = "NO_TEACHER";

/** The judge's verdict on one row; `reason` and `params` only when it does not hold. */
export interface BoardVerdict {
  ok: boolean;
  reason?: PlacementRefusalReason;
  params?: Record<string, string | number>;
}

/** One förläggning of the year with its verdict, and when its post's list was last saved. */
export interface BoardPlacement extends RequirementPlacement {
  changedAt: string;
  verdict: BoardVerdict;
}

/** One (teacher, length) of a post's lessons, and what answers each of them. */
export interface BoardPart {
  teacherId: string | null;
  minutes: number;
  count: number;
  /** Answered by a lesson Generera keeps. */
  locked: number;
  /** Answered by a förläggning. */
  placed: number;
  /** Still to place: what Generera asks the engine for. */
  left: number;
  cannotPlace: PartCannotPlace | null;
}

export interface BoardPost {
  id: string;
  studentGroupId: string;
  subjectId: string;
  teacherId: string | null;
  /** The medlärare, in the room for every lesson of the post. */
  coTeacherId: string | null;
  recurrence: PlacementRecurrence;
  startDate: string | null;
  endDate: string | null;
  /**
   * The pupils' own minutes before and after a lesson of the post (ombyte, dusch), which the gateway's clash rule holds the
   * class's other lessons out of and the mirror therefore must (placement-mirror.ts). Absent from an older gateway: none.
   */
  minutesBefore?: number;
  minutesAfter?: number;
  cannotPlace: PostCannotPlace | null;
  parts: BoardPart[];
  /** The key of the post's rows as the gateway holds them: sent back as `baseKey` by a write made on top of them. */
  rowsKey: string;
}

/** A lesson the next Generera keeps, which the rows are held against. Ids only. */
export interface BoardKept {
  id: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  studentGroupId: string;
  extraGroupIds: string[];
  subjectId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  roomId: string | null;
  recurrence: PlacementRecurrence;
  startDate: string | null;
  endDate: string | null;
  locked: boolean;
  generated: boolean;
}

/**
 * GET /teaching-requirements/placements/latest: what the last Generera laid and nobody has taken over, which the next one
 * replaces. A lesson in the shape of a kept one, read when "Visa senaste schemat" is turned on.
 */
export interface LatestSchedule {
  academicYearId: string;
  lessons: BoardKept[];
}

/** A meal the school placed by hand: the only meals a row is held to. */
export interface BoardMeal {
  id: string;
  studentGroupId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  startDate: string | null;
  endDate: string | null;
}

/** Why none of a block's lessons can be placed: the gateway's BP409 rules that are about the block and not about a lesson. */
export type BoardBlockCannotPlace = "FOLLOWER" | "EMPTY" | "SHARES";

/** The judge's verdict on one member's row of a block's lesson. */
export interface BoardBlockVerdict extends BoardVerdict {
  requirementId: string;
}

/** One lesson of a parallel block: a day, a start and a length that every post of the block sits, and the rooms the posts chose for it. */
export interface BoardBlockRow {
  id: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  minutes: number;
  recurrence: PlacementRecurrence;
  /** The posts that chose a room of their own for the lesson; a post not named has its room chosen by the engine. */
  rooms: { requirementId: string; roomId: string; roomName: string }[];
  /** When the block's list was last saved: every save replaces the whole list. */
  changedAt: string;
  /** One per member, the ones that hold as well. */
  verdicts: BoardBlockVerdict[];
}

/** A parallel block of the year with the lessons the school has placed on it. */
export interface BoardBlock {
  id: string;
  name: string;
  /** The block's posts, in id order. */
  memberIds: string[];
  /** The block's lesson lengths, longest first, one per lesson. */
  lengths: number[];
  /** The block's weeks, which every lesson of it runs; null with no member. */
  recurrence: PlacementRecurrence | null;
  /** The block whose times this one takes: it is placed through that block. */
  followsBlockId: string | null;
  cannotPlace: BoardBlockCannotPlace | null;
  /** In (day, start) order, as the gateway keeps them. */
  rows: BoardBlockRow[];
  /** The key of `rows` as the gateway holds them: sent back as `baseKey` by a write made on top of them. */
  rowsKey: string;
}

/** One hold of another school on a teacher or a room of this one: drawn as a band in the week for a teacher or a room that is picked. */
export interface BoardHold {
  kind: "TEACHER_BUSY" | "ROOM_LENT" | "ROOM_BORROWED";
  resourceKind: "TEACHER" | "ROOM";
  /** This school's own teacher or room. */
  resourceId: string;
  dayOfWeek: number;
  /** HH:MM. */
  startTime: string;
  endTime: string;
  /** The other schools by name. */
  schools: string[];
}

export interface PlacementBoard {
  academicYearId: string;
  /** What the grundschema holds of the förläggningar, as Generera last wrote it; absent from a gateway before A3. */
  timetable?: { placedLessons: number; writtenAt: string | null };
  placements: BoardPlacement[];
  posts: BoardPost[];
  kept: BoardKept[];
  meals: BoardMeal[];
  /** The year's parallel blocks, placed or not. An older gateway has no such field: the page reads that as no blocks. */
  blocks: BoardBlock[];
  /** What the fixed week says of each row, a post's or a block's lesson's, by the row's id in this same answer. An older gateway has none. */
  warnings?: PlacementWarning[];
  /** What the week says of a class and a weekday with no row to sit on: the class's own hours leave it nowhere to eat. An older gateway has none. */
  classWarnings?: ClassWarning[];
  /** The other schools' hold on this school's teachers and rooms. An older gateway has none. */
  holds?: BoardHold[];
}

/** The figures of a post, summed over its parts. */
export function totalsOf(post: Pick<BoardPost, "parts">): { count: number; locked: number; placed: number; left: number } {
  return post.parts.reduce(
    (sum, part) => ({
      count: sum.count + part.count,
      locked: sum.locked + part.locked,
      placed: sum.placed + part.placed,
      left: sum.left + part.left,
    }),
    { count: 0, locked: 0, placed: 0, left: 0 },
  );
}

/** The year's figures: rows, the ones that no longer hold, and the lessons still to place. */
export function summaryOf(board: Pick<PlacementBoard, "placements" | "posts">): {
  rows: number;
  failing: number;
  placed: number;
  left: number;
} {
  const totals = board.posts.map(totalsOf);
  return {
    rows: board.placements.length,
    failing: board.placements.filter((row) => !row.verdict.ok).length,
    placed: totals.reduce((sum, total) => sum + total.placed, 0),
    left: totals.reduce((sum, total) => sum + total.left, 0),
  };
}

/** What the page filters by; an empty list is "all", as the grundschema's pickers have it. */
export interface BoardFilters {
  groups: readonly string[];
  teachers: readonly string[];
  rooms: readonly string[];
}

export const NO_FILTERS: BoardFilters = { groups: [], teachers: [], rooms: [] };

export const isFiltered = (filters: BoardFilters): boolean =>
  filters.groups.length > 0 || filters.teachers.length > 0 || filters.rooms.length > 0;

export interface VisibleBoard {
  posts: BoardPost[];
  placements: BoardPlacement[];
  kept: BoardKept[];
  meals: BoardMeal[];
}

/** Whose lesson a row is: its own teacher on a shared post, else the post's. */
export const teacherOfPlacement = (row: Pick<BoardPlacement, "teacherId">, post: Pick<BoardPost, "teacherId"> | undefined): string | null =>
  row.teacherId ?? post?.teacherId ?? null;

const picks = (list: readonly string[], id: string | null): boolean => list.length === 0 || (id !== null && list.includes(id));

/**
 * The lessons of the grundschema that the filters pick: a lesson belongs to its class and the classes it also has, to its teacher or
 * medlärare and to its room. The lessons Generera keeps, and the latest schedule behind the week, are picked the same way.
 */
export const lessonsOfFilters = (lessons: readonly BoardKept[], filters: BoardFilters): BoardKept[] =>
  lessons.filter(
    (lesson) =>
      (filters.groups.length === 0 || [lesson.studentGroupId, ...lesson.extraGroupIds].some((id) => filters.groups.includes(id))) &&
      (filters.teachers.length === 0 || picks(filters.teachers, lesson.teacherId) || picks(filters.teachers, lesson.coTeacherId)) &&
      picks(filters.rooms, lesson.roomId),
  );

/**
 * The board narrowed by class, teacher and room. A row belongs to its post's
 * class, to its lesson's teacher and to its room; a kept lesson to its class
 * and the classes it also has, its teacher or medlärare and its room. The
 * meals are the classes' and are shown only for a class that is picked
 * (the page draws them as bands, and a band for every class is a wall). A post
 * is shown when its class and a teacher of it are picked, and — when a room is
 * picked — when one of its rows stands in it. A row with no room (the engine
 * chooses it at every Generera) stands in no room: it is shown while no room is
 * picked, and matches none that is.
 */
export function visibleBoard(board: PlacementBoard, filters: BoardFilters): VisibleBoard {
  const postById = new Map(board.posts.map((post) => [post.id, post]));
  const placements = board.placements.filter((row) => {
    const post = postById.get(row.requirementId);
    return (
      picks(filters.groups, post?.studentGroupId ?? null) &&
      picks(filters.teachers, teacherOfPlacement(row, post)) &&
      picks(filters.rooms, row.roomId)
    );
  });
  const roomed = new Set(placements.map((row) => row.requirementId));
  const posts = board.posts.filter(
    (post) =>
      picks(filters.groups, post.studentGroupId) &&
      (filters.teachers.length === 0 ||
        [post.teacherId, ...post.parts.map((part) => part.teacherId)].some((id) => picks(filters.teachers, id))) &&
      (filters.rooms.length === 0 || roomed.has(post.id)),
  );
  const kept = lessonsOfFilters(board.kept, filters);
  const meals = filters.groups.length === 0 ? [] : board.meals.filter((meal) => filters.groups.includes(meal.studentGroupId));
  return { posts, placements, kept, meals };
}

/** The names a card is written from; each is the page's own lookup, so no name is the gateway's. */
export interface CardNames {
  subject: (id: string) => { name: string; color: string | null | undefined } | undefined;
  group: (id: string) => string | undefined;
  /** "A. Ek". */
  teacher: (id: string | null) => string | undefined;
  room: (id: string | null) => string | undefined;
  /** Where a förläggning's room stands when it has none: "Motorn väljer sal". */
  noRoom: string;
  /** The grid's short note for the weeks a lesson runs ("udda", "period"), or null for every week. */
  weeks: (lesson: { recurrence: PlacementRecurrence; startDate: string | null; endDate: string | null }) => string | null;
  color: (subjectId: string, color: string | null | undefined) => string;
  /** The note on a lesson Generera keeps: "i grundschemat". */
  keptNote: string;
}

/**
 * A förläggning's card is named by the lesson (placement-rows.ts: its post, its
 * teacher, its length and its place), not by its row's id: every save gives the
 * rows new ids, and a card that held one would be another card after the very
 * save that moved it.
 */
export const placementCardId = (key: string): string => `placement:${key}`;
export const keptCardId = (id: string): string => `kept:${id}`;

const minutesOfClockText = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/**
 * The förläggningar as cards: a red ring on one that no longer holds, no padlock.
 * `keys` is each row's key (placement-rows.ts keyByRowId), which the card is named by.
 */
export function placementCards(
  rows: readonly BoardPlacement[],
  posts: ReadonlyMap<string, BoardPost>,
  names: CardNames,
  keys: ReadonlyMap<string, string>,
): TimetableLesson[] {
  return rows.map((row) => {
    const post = posts.get(row.requirementId);
    const subject = post ? names.subject(post.subjectId) : undefined;
    const teacher = names.teacher(teacherOfPlacement(row, post));
    const note = names.weeks({
      recurrence: row.recurrence,
      startDate: post?.startDate ?? null,
      endDate: post?.endDate ?? null,
    });
    return {
      id: placementCardId(keys.get(row.id) ?? row.id),
      dayOfWeek: row.dayOfWeek,
      startMinutes: minutesOfClockText(row.startTime),
      endMinutes: minutesOfClockText(row.endTime),
      title: subject?.name ?? "",
      subtitle: [post ? names.group(post.studentGroupId) : undefined, teacher].filter(Boolean).join(" · "),
      room: row.roomName ?? names.noRoom,
      color: names.color(post?.subjectId ?? "", subject?.color),
      conflicted: !row.verdict.ok,
      ...(note ? { recurrenceNote: note } : {}),
    };
  });
}

/** The lessons Generera keeps as cards: a padlock and the note "i grundschemat". */
export function keptCards(lessons: readonly BoardKept[], names: CardNames): TimetableLesson[] {
  return lessons.map((lesson) => {
    const subject = names.subject(lesson.subjectId);
    const classes = [lesson.studentGroupId, ...lesson.extraGroupIds].map((id) => names.group(id)).filter(Boolean).join(" + ");
    const note = names.weeks(lesson);
    return {
      id: keptCardId(lesson.id),
      dayOfWeek: lesson.dayOfWeek,
      startMinutes: minutesOfClockText(lesson.startTime),
      endMinutes: minutesOfClockText(lesson.endTime),
      title: subject?.name ?? "",
      subtitle: [classes, names.teacher(lesson.teacherId)].filter(Boolean).join(" · "),
      room: names.room(lesson.roomId),
      color: names.color(lesson.subjectId, subject?.color),
      locked: true,
      recurrenceNote: [names.keptNote, note].filter(Boolean).join(" · "),
    };
  });
}

/** A meal the school placed by hand, as a band behind the cards. */
export function mealBands(meals: readonly BoardMeal[], label: (meal: BoardMeal) => string): TimetableBand[] {
  return meals.map((meal) => ({
    id: `meal:${meal.id}`,
    dayOfWeek: meal.dayOfWeek,
    startMinutes: minutesOfClockText(meal.startTime),
    endMinutes: minutesOfClockText(meal.endTime),
    label: label(meal),
    handPlaced: true,
  }));
}

/** A förläggning's day is 08:00 to 18:00 (placement-fit.ts): the grid is told to draw to it (dayEndMinutes). */
export const DAY_END_MINUTES = 18 * 60;

/** When a list was saved, as a reader says it: "13 nov. 14:05", in the school's zone. */
export function savedAt(instant: string, locale: string): string {
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Stockholm",
  }).format(new Date(instant));
}

/** A day of the läsår as a school reads it: "24 aug. 2026". Read in UTC, as it was written. */
export function weekDay(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00.000Z`));
}
