"use client";

import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslations } from "next-intl";
import { Asterisk, Check, Lock, TriangleAlert, X } from "lucide-react";
import type { GridLanes, layBeside } from "@/lib/card-lanes";
import { layoutDay } from "@/lib/day-lanes";
import { useLazyModule } from "@/lib/use-lazy-module";
import type { LessonCommand } from "./board-keys";
import { cn } from "@/lib/utils";

export interface TimetableLesson {
  id: string;
  /** ISO weekday, 1 = Monday … 7 = Sunday. */
  dayOfWeek: number;
  /** Minutes since midnight. */
  startMinutes: number;
  endMinutes: number;
  title: string;
  subtitle?: string;
  room?: string;
  color: string;
  cancelled?: boolean;
  /** Pinned: survives regeneration; shown with a lock badge. */
  locked?: boolean;
  /** Existing clash detected by the client conflict engine. */
  conflicted?: boolean;
  /**
   * What the clash is, in words: the reasons as the page's krocklista and a refused save say them ("Läraren har Kemi 8B onsdag
   * 14:10–15:10 …"). The ring and the triangle are a drawing, and a screen reader is told nothing by a drawing, so the card's name
   * carries "Krock" and these words, and the hover has them. Absent while the words are on their way (they are made by a module
   * the page fetches when there is a clash), and then the card says only "Krock".
   */
  conflictNote?: string;
  /**
   * Short note about which weeks the lesson runs ("udda", "jämna", "period").
   *
   * A weekly grid cannot show it any other way: a lesson that runs every other
   * week, or stops in October, occupies the same rectangle as one that runs
   * all year, and without a mark the grid quietly claims more than is true.
   */
  recurrenceNote?: string;
  /** Label of a collaborator currently editing this lesson (soft lock). */
  remoteEditor?: string;
  /**
   * How much of the class in view sits here, as "2/4" — partial lessons only.
   *
   * A class is not one body: while 4ma1 runs, half of 4.1 is taught and the
   * other half is somewhere else. The grid draws a lesson as one rectangle
   * either way, so without this mark a half-class lesson claims the whole
   * class the same way an every-other-week lesson claims every week — which is
   * the argument recurrenceNote above already won.
   *
   * Deliberately NOT a lane of its own: layoutDay applies one laneCount per
   * whole day, so a lane for these would narrow every card on the day.
   */
  share?: string;
  /** What `share` means, spelled out for a reader who cannot see the badge. */
  shareLabel?: string;
  /**
   * A MARK on the card, in words: the place for one that says why the lesson stands as it does (E1b, "Undantag med flit": a lesson
   * put on the lunch or outside the frame time on purpose). Drawn in the card's corner, among the badges, as a word and not only a
   * colour; `markLabel` is what a screen reader is told in its place ("Undantag: ramtiden"), and is read after the lesson's name.
   * Nothing is drawn, and the card is what it was, when there is none. The slot is where; what a mark looks like is the one that
   * sets it, and the grid is told nothing but the words, so that a card is drawn again only when the words change.
   */
  mark?: string;
  markLabel?: string;
  /**
   * Changes that are said on the card's line and not in its corner (a pupil's week: "Bytt lektion", "Självstudier"). The grid
   * draws nothing from this: a card with room for its heading alone draws no line, so the list under a person's week says them
   * (week-schedule.tsx), and so does the printed sheet.
   */
  lineMarks?: string[];
  /**
   * The card of a block of lessons (Block i schemat): one card for the whole block, whose lock, parking and removal are its dialog's
   * and not a lesson's. The board's keys name it by the block and answer L, P and Delete by opening that dialog, and say so.
   */
  blockCard?: boolean;
  /**
   * The minutes the PUPILS are occupied outside this lesson, already worded by
   * the page — ombyte before idrotten, dusch and ombyte after it.
   *
   * IN THE HOVER TEXT ONLY, and the rectangle is deliberately left alone. The
   * block is sized by the clock, and the extra time is not teaching: folding it
   * into startMinutes/endMinutes would draw a 60-minute lesson as 90 and make
   * every timetable read longer than the school teaches. But a rule that
   * refuses the next slot while showing nothing at all is a grid that looks
   * broken, so the reason is one hover away — the same trade the time itself
   * makes, which the axis is too coarse to show either.
   */
  pupilTimeNote?: string;
  /**
   * A duty beside the lessons — a rastvaktspass in a teacher's own week
   * (Rastvakt i vardagen): drawn as a block that opens nothing (no button,
   * no pointer), and left out of the length the grid is measured for, so a
   * fifteen-minute pass does not double the height of a week of lessons.
   *
   * A STRIP, not a lesson's box. A pass is 15–20 minutes, which at the
   * grid's scale is one line: a box held to a lesson's 28 px minimum drew
   * only its title, hid the place and whose it is that day in the screen
   * reader's text (a div, so no tooltip reached it by touch or keyboard),
   * and reached into the lesson that starts as the rast ends — the lanes are
   * shared by the minute, not by the pixel. So a duty is its own length, and
   * what it says is one visible line: the subtitle (its caller puts first
   * what a narrow column must keep), then the room. The title is not on the
   * line — the edge in the duty's colour says what it is, and a phone's
   * column has no room for a word every strip repeats — but the screen
   * reader hears it first, and the hover text and the paper carry it.
   */
  duty?: boolean;
  /**
   * A duty that is not the reader's that day — handed to a vikarie, or left
   * without one while they are away: drawn with a dashed outline and
   * untinted, as nothing to stand at, without the strike-through a cancelled
   * lesson has. An outline and not a border: it takes no height from a
   * ten-minute strip, and the edge stays solid in the duty's colour.
   */
  relieved?: boolean;
}

export interface LessonChange {
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  /**
   * The room the lesson goes to with the move, when it is not the one it has (a numbered time the gateway offered "in another room",
   * board-keys.tsx). Absent: the lesson keeps its room, as every drag does.
   */
  roomId?: string | null;
}

interface TimetableGridProps {
  lessons: TimetableLesson[];
  /** Optional dates rendered under each day header (index 0 = Monday). */
  dates?: Date[];
  /** By ISO weekday: what the day holds against it (lib/day-flags.ts), said under the day's name; on a phone, under the day's buttons for the day shown. */
  dayNotes?: ReadonlyMap<number, string>;
  onLessonClick?: (lesson: TimetableLesson) => void;
  /**
   * Enables drag-to-move, drag-to-resize and empty-slot clicks: the
   * grundschema's writes (master lessons, lunch sittings), so an editable
   * grid's columns and grips take no pointer from a profile that does not
   * write them (data-writes-inert, components/admin/area-refusal.tsx).
   */
  editable?: boolean;
  /** Called after a valid drag-move or resize is dropped. */
  onLessonChange?: (id: string, change: LessonChange) => void;
  /** Live validity check during drag: return false to show the ghost red. */
  validateChange?: (id: string, change: LessonChange) => boolean;
  /** Called when a drag ends on an invalid slot (e.g. to offer suggestions). */
  onInvalidDrop?: (id: string, change: LessonChange) => void;
  /**
   * Called when a drag ends OUTSIDE the grid, with where the pointer let go.
   *
   * The grid does not know what is out there — the page does — so it reports
   * the point and commits nothing. `locate` clamps every position into a day
   * column, which is right for a drag that wanders past the edge and wrong for
   * one that is meant to leave; this is how the two are told apart.
   */
  onDropOutside?: (id: string, point: { clientX: number; clientY: number }) => void;
  /** Lessons rendered with a selection outline (bulk editing). */
  selectedIds?: ReadonlySet<string>;
  /** Shift+click toggles selection instead of opening the editor. */
  onToggleSelect?: (id: string) => void;
  /** Marks the lessons given, or all that the view shows when none are: the day's name in the board's header and Ctrl+A on it (E5b). Absent: neither marks. */
  onSelectMany?: (ids?: readonly string[], toggle?: boolean) => void;
  /** Click on an empty slot (create-lesson affordance). */
  onSlotClick?: (dayOfWeek: number, startMinutes: number) => void;
  /**
   * The day the grid draws at least to, in minutes since midnight (18 * 60 for
   * Förlägg i veckan, whose day is 08:00 to 18:00). The grid ends at the hour of
   * its last lesson and shows 08–16 when it holds none, which is the grundschema's
   * week and leaves nothing to drag a lesson into at 17:00. Absent, the grid is
   * what it always was. A grid that holds nothing to focus is itself focusable, so
   * that a scrolling box with no lesson in it is still reachable (axe,
   * scrollable-region-focusable).
   */
  dayEndMinutes?: number;
  /**
   * Stripes drawn behind the lessons — the lunch each class was given.
   *
   * Not lessons, and not passed as lessons: layoutDay applies ONE laneCount to
   * a whole day, so folding a band into `lessons` would halve the width of
   * every lesson beside it. They are also not clickable and must never be: see
   * the `pointer-events-none` on the element below.
   */
  bands?: TimetableBand[];
  /**
   * Drawn in each day's column behind the lessons and the hour lines, and inert: a layer the caller lays down (the week of
   * förläggningar's latest schedule). It is given the day, the minute the column starts at and the height of a minute, and is
   * not lessons: layoutDay would give every lesson beside it a lane of its own.
   */
  behind?: (day: number, scale: { startMinutes: number; pxPerMinute: number }, lanes?: GridLanes) => React.ReactNode;
  /**
   * What stands beside the lessons without being one (the förläggningar's cards, L2e), and how it is laid beside them (lib/card-lanes.ts, handed in so that only the board carries it). The grid
   * draws nothing for them: `behind` is given their parts of the day's column.
   */
  occupants?: ReadonlyArray<{ id: string; dayOfWeek: number; startMinutes: number; endMinutes: number }>;
  layOccupants?: typeof layBeside;
  /** A movable band dropped at a new day and start (drag, or the arrow keys). */
  onBandMove?: (id: string, dayOfWeek: number, startMinutes: number) => void;
  /** A removable band's × pressed, or Delete on its grip. */
  onBandRemove?: (id: string) => void;
  /**
   * This grid is the board of the grundschema (an editable grid only): the arrow keys move FOCUS, and a lesson is first taken up
   * (Space) and then moved with a marker and put down (Enter), in a module the grid fetches when it is editable (board-keys.tsx),
   * which also draws the line that says what happened; and under 768 px one day is shown at a time, with nothing to drag, a
   * lesson being opened by a tap. Until the module has come the arrows do nothing, so nothing is moved by a slip. Absent, the
   * grid is what it always was: the arrows move the lesson at once (Förlägg i veckan, which has its own tests).
   */
  board?: boolean;
  /** Lock, park and remove from the keyboard (the board only): the page's own writes. */
  onLessonCommand?: (id: string, command: LessonCommand) => void;
  /**
   * This grid is a second one, drawn beside the board for the lesson the page is following (E8, "vyn bredvid": the lesson's class, teacher and room): the same grid with the
   * same writes, in a column of about 480 px where the board's own floor of 720 px would make it scroll sideways. Nothing else differs, so a lesson moved here is moved as it is
   * on the board. A number is the day a phone opens it on (one day is drawn there, and the lesson that is followed is on one), where the board's own opens on today.
   */
  companion?: boolean | number;
  className?: string;
}

type TimetableGridInnerProps = TimetableGridProps & {
  handleRef: React.ForwardedRef<TimetableGridHandle>;
};

/** Minutes since midnight as "13:05". */
function clockOf(minutes: number): string {
  const hour = Math.floor(minutes / 60);
  const minute = Math.floor(minutes % 60);
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** A stripe across one day, drawn behind the lessons. */
export interface TimetableBand {
  id: string;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  label: string;
  /** Can be dragged to another time — a meal this screen may move. */
  movable?: boolean;
  /** The grip's name where nothing drags (a phone): a tap picks the band up and a tap on a time puts it there (g464 M-6). Defaults to `moveLabel`. */
  pickLabel?: string;
  /** What is said while the band is picked up: what the next tap does. */
  pickHint?: string;
  /** Placed by hand, and a run keeps it where it is: drawn with a padlock. */
  handPlaced?: boolean;
  /** The grip's accessible name. Defaults to the label. */
  moveLabel?: string;
  /** Present only when the band can be removed — a meal placed by hand. */
  removeLabel?: string;
}

interface PositionedLesson extends TimetableLesson {
  lane: number;
  laneCount: number;
}

const DAY_KEYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
/*
 * HOW TALL A MINUTE IS, and why it is not a constant.
 *
 * It was 1.1 px, which suits a school of hour-long lessons and cuts a
 * 40-minute one in half: 40 x 1.1 = 44 px, less 12 px of padding, leaves
 * exactly two 16 px rows — the title and the group — and the room begins at
 * pixel 32 and is clipped mid-glyph. That is not an edge case anywhere: a
 * school can have half its week in 40-minute lessons.
 *
 * So the grid is measured against the lessons it actually draws, and a school
 * of hour-long lessons keeps the compact grid it has (60 / 60 = 1.0, below the
 * base). It reads the MOST COMMON length rather than the shortest: one
 * 20-minute pass among forties should not double the height of everybody's
 * day, and what does not fit its box is handled by the box instead — see
 * `linesThatFit` below.
 *
 * The scale can only change when a committed edit shifts which length is most
 * common; a drag draws a ghost and leaves `lessons` alone, so the grid never
 * rescales under the pointer.
 */
const BASE_PX_PER_MINUTE = 1.1;
/*
 * The ceiling stops a short pass from stretching the day past what a screen
 * holds. A 15-minute lesson would ask for 4 px per minute — a 10-hour day
 * 2,400 px tall — and it is the compact layout's job to fit it, not the
 * grid's.
 */
const MAX_PX_PER_MINUTE = 2.2;
/** One row of `text-xs`: 12 px on a 16 px line. */
const LINE_PX = 16;
/** `p-1.5`, top and bottom. */
const BLOCK_PADDING_PX = 12;
/**
 * Title, group-and-teacher, room. The recurrence note is a fourth row and is
 * deliberately not counted: it is present on a handful of lessons, and sizing
 * every school's grid for it would cost 16 px a lesson to spare a merge.
 */
const LINES_A_LESSON_WANTS = 3;
const TIME_AXIS_PX = 56; // 3.5rem
const DRAG_SNAP_MINUTES = 5;
const SLOT_CLICK_SNAP_MINUTES = 15;
const DRAG_THRESHOLD_PX = 5;
const MIN_DURATION_MINUTES = 15;
/** The least height a lesson's card is drawn with, so that its name can be read: a shorter lesson is drawn past its end. */
const LESSON_MIN_PX = 28;
const RESIZE_HANDLE_PX = 8;

/**
 * What a parent may ask of the grid imperatively.
 *
 * One method, for one reason: a lesson on the tray is not among `lessons`, so
 * nothing on the grid can start its drag. The tray starts it here, and from
 * then on the grid's own move/up machinery carries it exactly as it would a
 * lesson that began on the grid.
 */
export interface TimetableGridHandle {
  beginExternalDrag: (
    lesson: TimetableLesson,
    pointer: { pointerId: number; clientX: number; clientY: number },
  ) => void;
}

interface DragState {
  pointerId: number;
  lessonId: string;
  mode: "move" | "resize";
  /**
   * Began off the grid. The origin is then a remembered slot rather than a
   * place the lesson is, so a drop ON that slot is still a change — the lesson
   * is arriving, not staying.
   */
  external?: boolean;
  /** Minutes between pointer and lesson start at drag begin (move mode). */
  grabOffsetMinutes: number;
  origin: TimetableLesson;
  startClientX: number;
  startClientY: number;
  moved: boolean;
}

interface GhostState {
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  valid: boolean;
  /** The room the board paints the square free in, when it is not the lesson's own (possible-layer.tsx makes the ghost valid then). */
  roomId?: string | null;
}

function snap(minutes: number, step: number): number {
  return Math.round(minutes / step) * step;
}

/**
 * A callback that never changes identity and always calls the latest one given.
 *
 * What lets a card be memoised: the page hands the grid new arrow functions at
 * every render, and a card that took them as props would be drawn again for
 * each one. Called only from events, after the commit that wrote the ref.
 */
function useStable<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  useLayoutEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}

/** A value outside React's state that components read and that tells them when it changed. */
interface Cell<T> {
  get: () => T;
  set: (next: T) => void;
  subscribe: (listener: () => void) => () => void;
}

function createCell<T>(initial: T): Cell<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Under 768 px (Tailwind's md): the board shows one day. False where there is no window to ask, as on the server. */
const NARROW = "(max-width: 767px)";
function useNarrow(on: boolean): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (!on || typeof window.matchMedia !== "function") return () => undefined;
      const query = window.matchMedia(NARROW);
      query.addEventListener("change", notify);
      return () => query.removeEventListener("change", notify);
    },
    () => on && typeof window.matchMedia === "function" && window.matchMedia(NARROW).matches,
    () => false,
  );
}

interface LessonCardProps {
  lesson: PositionedLesson;
  dayStartMinutes: number;
  pxPerMinute: number;
  editable: boolean;
  /** A pointer drags the card (an editable grid that is not a phone's): else a tap or a click opens it. */
  drags: boolean;
  /** The page gave the grid an onLessonClick: a card is something to press. */
  hasClick: boolean;
  selected: boolean;
  isDragSource: boolean;
  /** The one card in the tab order on the board (the arrows move it); absent where every card is a stop. */
  tabIndex?: number;
  /** The day's name, "Måndag": what a screen reader hears before the time. */
  dayName: string;
  cancelledLabel: string;
  selectedLabel: string;
  /** What a clash is called, for a reader who cannot see the triangle ("Krock"). */
  clashLabel: string;
  onOpen: (id: string) => void;
  onPointerDown: (event: React.PointerEvent, id: string) => void;
  onKeyDown: (event: React.KeyboardEvent, id: string) => void;
}

/** The most lanes a day can have for a card to carry the mark as its word: a card of more is too narrow for it (see the mark in LessonCard). */
const MARK_WORD_LANES = 2;

/**
 * Two cards are the same when every prop is and the lesson holds the same
 * facts. The lesson object itself is new at every layout (layoutDay spreads a
 * copy of each), so identity would say "different" for every card of the week
 * after any one lesson changed, which is the 800 cards drawn again for one.
 */
function sameCard(before: LessonCardProps, after: LessonCardProps): boolean {
  for (const key of Object.keys(after) as Array<keyof LessonCardProps>) {
    if (key === "lesson") continue;
    if (before[key] !== after[key]) return false;
  }
  const was = before.lesson as unknown as Record<string, unknown>;
  const now = after.lesson as unknown as Record<string, unknown>;
  const keys = Object.keys(now);
  if (keys.length !== Object.keys(was).length) return false;
  return keys.every((key) => was[key] === now[key]);
}

/**
 * One lesson, memoised. A pointer that moves over a grid of 800 of them
 * changes only the ghost, and the ghost is not in their props.
 */
const LessonCard = memo(function LessonCard({
  lesson,
  dayStartMinutes,
  pxPerMinute,
  editable,
  drags,
  hasClick,
  selected,
  isDragSource,
  tabIndex,
  dayName,
  cancelledLabel,
  selectedLabel,
  clashLabel,
  onOpen,
  onPointerDown,
  onKeyDown,
}: LessonCardProps) {
  const top = (lesson.startMinutes - dayStartMinutes) * pxPerMinute;
  const length = (lesson.endMinutes - lesson.startMinutes) * pxPerMinute;
  // A duty is its own length, never into the next box (see `duty`).
  const height = lesson.duty ? length : Math.max(LESSON_MIN_PX, length);
  /*
   * WHAT THE BOX CAN HOLD, and what to do when it holds less
   * than the lesson has to say.
   *
   * The grid is measured for the school's usual lesson, so a
   * shorter one still arrives here with more rows than room —
   * and the rows used to be drawn anyway and clipped by
   * `overflow-hidden`, which cuts the last one through the
   * middle of its letters. A half-letter is not information;
   * it reads as a rendering fault.
   *
   * So the facts collapse onto one line before they are cut,
   * and below two lines only the title survives. The full text
   * is on the block's `title` either way — see below — so
   * nothing is ever only half-said.
   */
  const facts = [
    lesson.subtitle,
    lesson.room,
    lesson.recurrenceNote,
  ].filter((fact): fact is string => Boolean(fact));
  const linesThatFit = Math.max(
    1,
    Math.floor((height - BLOCK_PADDING_PX) / LINE_PX),
  );
  const stacked = 1 + facts.length <= linesThatFit;
  const widthPct = 100 / lesson.laneCount;
  // Muted ink on the subject's tint measured 4.1–4.4:1; the
  // foreground at 80 % keeps the step below the title and
  // clears AA on any tint. A cancelled lesson has no tint.
  const factInk = lesson.cancelled ? "text-muted-foreground" : "text-foreground/80";
  // A duty opens nothing: a block, not a button (see `duty`).
  const Block = lesson.duty ? "div" : "button";
  const opens = !drags && !lesson.duty && hasClick;
  return (
    <Block
      key={lesson.id}
      {...(lesson.duty ? {} : { type: "button" as const })}
      data-lesson-id={lesson.id}
      tabIndex={lesson.duty ? undefined : tabIndex}
      onClick={
        // In editable mode clicks are resolved on pointerup
        // (drag vs click); otherwise plain click-to-open.
        opens ? () => onOpen(lesson.id) : undefined
      }
      onPointerDown={
        drags ? (event) => onPointerDown(event, lesson.id) : undefined
      }
      onKeyDown={
        editable
          ? (event) => onKeyDown(event, lesson.id)
          : undefined
      }
      /*
       * The whole of it, one hover away.
       *
       * A block is a rectangle sized by the clock, so there is
       * always a lesson somewhere that does not fit in it —
       * and until this there was no way to read what had been
       * left out without opening the editor. The time is here
       * too, which the grid shows nowhere else: the axis is
       * hourly, and a 40-minute lesson starts between its
       * lines.
       */
      title={[
        `${clockOf(lesson.startMinutes)}-${clockOf(lesson.endMinutes)}`,
        lesson.title,
        ...facts,
        // NOT in `facts`, which is also what the block prints
        // when it has room. A fourth line inside the rectangle
        // would change what fits and push a real subject or a
        // period badge out for a note about time that is not
        // the lesson's; and the block's geometry stays the
        // teaching time either way. See pupilTimeNote.
        lesson.pupilTimeNote,
        // The words of a clash are on the hover as they are in the name: a clash that can only be told by a ring is not told.
        lesson.conflicted ? [clashLabel, lesson.conflictNote].filter(Boolean).join(": ") : undefined,
        // The words of a mark likewise: the hover of the whole card says what the mark is about, and not only the hover of its small corner.
        lesson.markLabel,
      ]
        .filter((fact): fact is string => Boolean(fact))
        .join(" · ")}
      className={cn(
        "absolute overflow-hidden rounded-md border-l-4 text-left text-xs shadow-sm transition-shadow",
        lesson.duty ? "flex items-center px-1.5 py-0" : "p-1.5",
        lesson.relieved && "shadow-none outline-dashed outline-1 -outline-offset-1 outline-muted-foreground",
        (hasClick || editable) && !lesson.duty
          ? "cursor-pointer hover:shadow-md"
          : "cursor-default",
        // A finger on a card that drags must not scroll the page; on a phone nothing drags, and it may. A grid that is only read
        // (a teacher's or a pupil's week, 720 px wide in a box that scrolls sideways) has no say in the finger: pan-y there would
        // stop a swipe that starts on a card from scrolling the week sideways, and from zooming.
        drags ? "touch-none" : editable && "touch-pan-y",
        /*
         * A cancelled lesson keeps full-strength text: struck
         * through, untinted, its edge dashed. Faded to 45 % it
         * measured 1.7:1, and what was cancelled is exactly
         * what a pupil has to be able to read.
         */
        lesson.cancelled && "border border-dashed border-l-4 line-through",
        // The destructive token rather than a raw red: one
        // colour for "this clashes" across the app, and one
        // that holds 3:1 against the card in both themes.
        lesson.conflicted && "ring-2 ring-destructive",
        /*
         * THE FOREGROUND COLOUR, not a blue one.
         *
         * A block is tinted with its subject's colour at a
         * tenth of an opacity, so every one of them is pale —
         * against which the foreground reads, and a mid-blue
         * outline reads on a green lesson and disappears on a
         * blue one. Which half of the timetable a selection is
         * visible on should not depend on the subject.
         *
         * `outline` and not `ring`: the red clash mark above
         * is a ring, and the two would be the same CSS
         * property fighting over one lesson.
         */
        selected && "outline outline-2 outline-offset-1 outline-foreground",
        isDragSource && "opacity-40",
      )}
      style={{
        top: `${top}px`,
        height: `${height}px`,
        left: `calc(${lesson.lane * widthPct}% + 3px)`,
        width: `calc(${widthPct}% - 6px)`,
        // A duty sits on the rast's band (its time is a rast's), whose label
        // would read through a tint: the card underneath, the tint on top.
        ...(lesson.duty
          ? {
              backgroundColor: "hsl(var(--card))",
              backgroundImage: lesson.relieved
                ? undefined
                : `linear-gradient(${lesson.color}1a, ${lesson.color}1a)`,
            }
          : { backgroundColor: lesson.cancelled ? "transparent" : `${lesson.color}1a` }),
        borderLeftColor: lesson.color,
      }}
    >
      {/*
        When, and whether at all, for a screen reader: the eye
        reads the day off the column, the time off the axis
        and a cancellation off the strike-through, and without
        this Monday's Svenska 7A and Wednesday's cancelled one
        had the same name.
      */}
      <span className="sr-only">
        {dayName} {clockOf(lesson.startMinutes)}–{clockOf(lesson.endMinutes)},{" "}
        {lesson.cancelled ? `${cancelledLabel}, ` : null}
      </span>
      {lesson.duty ? (
        // One line the eye reads as the screen reader does.
        <div
          className={cn(
            "truncate text-[11px] leading-none",
            lesson.relieved ? "text-muted-foreground" : "font-medium text-foreground",
          )}
        >
          <span className="sr-only">{lesson.title} · </span>
          {facts.join(" · ")}
        </div>
      ) : (
        <>
      <div className="flex items-start justify-between gap-1">
        {/*
          The subject's colour is the edge and the tint, never
          the ink: a school picks any colour, and green on its
          own tint measured 2.95:1.
        */}
        <div className={cn("truncate font-semibold", lesson.cancelled ? "text-muted-foreground" : "text-foreground")}>
          {lesson.title}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {selected ? (
            // Beside the outline rather than instead of it: an
            // icon is independent of colour and contrast, and
            // it settles one block on its own without holding
            // it up against its neighbours.
            <span className="rounded bg-foreground px-0.5 text-background">
              <Check className="size-3" />
              <span className="sr-only">{selectedLabel}</span>
            </span>
          ) : null}
          {lesson.share ? (
            <span
              title={lesson.shareLabel}
              className="rounded bg-foreground/10 px-1 text-[9px] font-semibold tabular-nums text-foreground"
            >
              {lesson.share}
              <span className="sr-only">
                {lesson.shareLabel ? ` ${lesson.shareLabel}` : ""}
              </span>
            </span>
          ) : null}
          {lesson.remoteEditor ? (
            <span
              title={lesson.remoteEditor}
              className="rounded bg-warning/25 px-1 text-[9px] font-semibold text-foreground"
            >
              {lesson.remoteEditor}
            </span>
          ) : null}
          {lesson.mark && lesson.laneCount > MARK_WORD_LANES ? (
            // THREE LANES OR MORE: the word is 62-67 px with its border (measured, 9 px bold capitals), and a card of three lanes at 1280 px is
            // 54 px wide, 38 of them inside its edge and padding. A shrink-0 word there takes the lesson's own name first and is cut by the card
            // after ("UNDAN"): a sign, then, and the word and its sentence stay for the reader who is told and for the hover. A width that
            // asks for it (1024-1279 px with the sidebar: two lanes already) is for a measure of the column and not a count of lanes.
            <span data-lesson-mark title={lesson.markLabel} className="rounded border border-foreground/40 px-0.5 text-foreground">
              <Asterisk className="size-3" />
              <span className="sr-only">{lesson.markLabel?.includes(lesson.mark) ? lesson.markLabel : `${lesson.mark}${lesson.markLabel ? ` ${lesson.markLabel}` : ""}`}</span>
            </span>
          ) : lesson.mark ? (
            <span
              data-lesson-mark
              title={lesson.markLabel}
              className="rounded border border-foreground/40 px-1 text-[9px] font-semibold uppercase tracking-wide text-foreground"
            >
              {/* The sentence has the word in it ("Undantag: ..."; a block card's "Franska: Undantag: ..."): it is read once (g487 L-3). */}
              <span aria-hidden={lesson.markLabel?.includes(lesson.mark) || undefined}>{lesson.mark}</span>
              <span className="sr-only">{lesson.markLabel ? ` ${lesson.markLabel}` : ""}</span>
            </span>
          ) : null}
          {lesson.conflicted ? (
            <TriangleAlert className="size-3 text-destructive" />
          ) : null}
          {lesson.locked ? (
            <Lock className="size-3 text-muted-foreground" />
          ) : null}
        </div>
      </div>
      {stacked ? (
        <>
          {lesson.subtitle ? (
            <div className={cn("truncate", factInk)}>
              {lesson.subtitle}
            </div>
          ) : null}
          {lesson.room ? (
            <div className={cn("truncate", factInk)}>{lesson.room}</div>
          ) : null}
          {lesson.recurrenceNote ? (
            <div className={cn("truncate font-medium uppercase tracking-wide text-[9px]", factInk)}>
              {lesson.recurrenceNote}
            </div>
          ) : null}
        </>
      ) : linesThatFit >= 2 && facts.length > 0 ? (
        <div className={cn("truncate", factInk)}>
          {facts.join(" · ")}
        </div>
      ) : facts.length > 0 ? (
        // Nowhere to draw them, but a reader who is listening
        // rather than looking is not short of pixels. The
        // sighted reader has the same text on the tooltip.
        <span className="sr-only">{facts.join(" · ")}</span>
      ) : null}
        </>
      )}
      {lesson.conflicted && !lesson.duty ? (
        // After what the lesson is, so that the name reads "Matematik 7A … Krock: Läraren har …" and not a sentence before the subject.
        <span className="sr-only">
          {" "}
          {clashLabel}
          {lesson.conflictNote ? `: ${lesson.conflictNote}` : ""}
        </span>
      ) : null}
      {drags ? (
        <div className="absolute inset-x-0 bottom-0 h-2 cursor-ns-resize" />
      ) : null}
    </Block>
  );
}, sameCard);

/**
 * The drag's ghost for one day's column, in a cell of its own.
 *
 * It was state of the grid: every pointer move that changed the ghost drew
 * the grid again, and with it every card. Here it is the one component that
 * hears of it, and only the column the ghost is in (or has just left).
 */
function DragGhost({
  cell,
  day,
  dayStartMinutes,
  pxPerMinute,
}: {
  cell: Cell<GhostState | null>;
  day: number;
  dayStartMinutes: number;
  pxPerMinute: number;
}) {
  const ghost = useSyncExternalStore(
    cell.subscribe,
    () => {
      const current = cell.get();
      return current && current.dayOfWeek === day ? current : null;
    },
    () => null,
  );
  if (!ghost) return null;
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0.5 z-10 rounded-md border-2 border-dashed px-1.5 py-1 text-[11px] font-medium tabular-nums",
        // The edge carries the verdict (success 3.88 / 6.87,
        // destructive 4.8 / 4.59 against the card) and the
        // time label stays in the foreground: the success
        // token as small text is under 4.5:1 in light.
        ghost.valid
          ? "border-success bg-success/15 text-foreground"
          : "border-destructive bg-destructive/15 text-foreground",
      )}
      style={{
        top: `${(ghost.startMinutes - dayStartMinutes) * pxPerMinute}px`,
        height: `${Math.max(20, (ghost.endMinutes - ghost.startMinutes) * pxPerMinute)}px`,
      }}
    >
      {clockOf(ghost.startMinutes)}
      {"–"}
      {clockOf(ghost.endMinutes)}
    </div>
  );
}

export const TimetableGrid = forwardRef<TimetableGridHandle, TimetableGridProps>(
  function TimetableGrid(props, ref) {
    return <TimetableGridInner {...props} handleRef={ref} />;
  },
);

function TimetableGridInner({
  lessons,
  dates,
  dayNotes,
  onLessonClick,
  editable = false,
  onLessonChange,
  validateChange,
  onInvalidDrop,
  onDropOutside,
  handleRef,
  selectedIds,
  onToggleSelect,
  onSelectMany,
  onSlotClick,
  dayEndMinutes: drawnToMinutes,
  onBandMove,
  onBandRemove,
  bands,
  behind,
  occupants,
  layOccupants,
  board: boardProp,
  companion,
  onLessonCommand,
  className,
}: TimetableGridInnerProps) {
  const t = useTranslations("common");
  const tDays = useTranslations("days");
  const tStatus = useTranslations("lessonStatus");
  const bodyRef = useRef<HTMLDivElement>(null);
  /*
   * The lesson an arrow key just moved, so focus can follow it. A move to
   * another day lands in another column, React mounts a new button there,
   * and focus fell to <body>: the keyboard user was thrown out of the grid
   * after every move. Followed only while focus is lost, and for ten
   * seconds — a move the gateway refused never arrives, and an old one must
   * not pull focus back later.
   */
  const refocusRef = useRef<{ id: string; until: number } | null>(null);
  useEffect(() => {
    const pending = refocusRef.current;
    if (!pending) return;
    if (Date.now() > pending.until) {
      refocusRef.current = null;
      return;
    }
    const button = bodyRef.current?.querySelector<HTMLElement>(`[data-lesson-id="${CSS.escape(pending.id)}"]`);
    if (!button || button === document.activeElement) return;
    if (document.activeElement === null || document.activeElement === document.body) {
      button.focus();
      refocusRef.current = null;
    }
  });
  const dragRef = useRef<DragState | null>(null);
  /*
   * The ghost is a cell outside React's state, read by <DragGhost> and by the
   * drop below (which needs the last position synchronously, and a side effect
   * inside a setState updater would run twice under StrictMode). It used to be
   * state of this component, and every pointer move that changed it drew the
   * grid again — all the cards of it.
   */
  const [ghostCell] = useState(() => createCell<GhostState | null>(null));
  /*
   * The board: the layer that does its keyboard is fetched when a writer opens the page, and the two things it needs of this
   * component are the card that is in the tab order and the card that is in hand.
   */
  const wantsBoard = editable && boardProp === true;
  // A layer that does not come (a dropped connection) leaves the grid as it was before the board: the arrows move the lesson, a
  // finger drags, and the week is drawn whole. Without it a phone would have no way to choose a day, and a keyboard no way to move.
  const [keysFailed, setKeysFailed] = useState(false);
  const board = wantsBoard && !keysFailed;
  const narrow = useNarrow(board);
  const [chosenDay, setChosenDay] = useState<number | null>(typeof companion === "number" ? companion : null);
  const keys = useLazyModule(() => import("./board-keys"), () => setKeysFailed(true), wantsBoard);
  const [roving, setRoving] = useState<string | null>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  /*
   * E3, "Se": while a lesson is in hand (taken up, or a pointer dragging it) the board paints where it can stand, behind the lessons
   * (possible-layer.tsx, fetched with the first lesson taken and not before). The board of the grundschema only: Förlägg i veckan's
   * grid has its own ghosts and no such judge.
   */
  const holding = board && editable ? (draggingId ?? pickedId) : null;
  const possible = useLazyModule(() => import("./possible-layer"), undefined, holding !== null);
  /*
   * A meal being dragged, in state of its own beside the lessons'. Not folded
   * into DragState: a band is not a lesson — no validateChange, no tray, no
   * resize, a length that is the school's and not the grid's — and sharing that
   * machinery would thread "is this a band?" through every branch of it. The
   * ghost lives in a ref as well as state for the reason the lesson ghost does:
   * the pointerup handler must read the last position synchronously, and a
   * side effect inside a setState updater runs twice under StrictMode.
   */
  const bandDragRef = useRef<{
    id: string;
    pointerId: number;
    grabOffsetMinutes: number;
    duration: number;
    originDay: number;
    originStart: number;
    startClientX: number;
    startClientY: number;
    moved: boolean;
  } | null>(null);
  const bandGhostRef = useRef<{
    dayOfWeek: number;
    startMinutes: number;
    endMinutes: number;
  } | null>(null);
  const [bandGhost, setBandGhost] = useState<{
    id: string;
    dayOfWeek: number;
    startMinutes: number;
    endMinutes: number;
  } | null>(null);
  const [bandDraggingId, setBandDraggingId] = useState<string | null>(null);
  /** The meal picked up with a tap, where nothing drags (a phone): the next tap on a time puts it there. */
  const [pickedBandId, setPickedBandId] = useState<string | null>(null);

  const includeWeekend = lessons.some((lesson) => lesson.dayOfWeek > 5) || !!occupants?.some((entry) => entry.dayOfWeek > 5);
  const dayCount = includeWeekend ? 7 : 5;
  /*
   * The days that are drawn: all of them, or on a phone the one the person chose (today's, until they choose). A day is a column
   * of its own either way, so nothing below is told apart but how many there are and which.
   */
  const shownDay = narrow ? Math.min(dayCount, chosenDay ?? (new Date().getDay() || 7)) : null;
  const days = useMemo(
    () => (shownDay ? [shownDay] : Array.from({ length: dayCount }, (_, i) => i + 1)),
    [shownDay, dayCount],
  );
  /** A pointer drags a lesson, a meal or the edge of a lesson; on a phone it does not, and a tap opens the lesson. */
  const drags = editable && !narrow;
  /* A meal is moved without a drag by two taps (g464 M-6): the grip, then the time, on any day the day buttons show. A wider screen, or a band that is gone, lets the pick go. */
  const pickedBand = !drags && editable && onBandMove ? ((bands ?? []).find((band) => band.movable && band.id === pickedBandId) ?? null) : null;
  // The pick is let go when it no longer stands: a wider screen, another class's meals, a meal that is gone. (Masked only, it came back with the next narrow screen.)
  useEffect(() => {
    if (pickedBandId !== null && pickedBand === null) setPickedBandId(null);
  }, [pickedBandId, pickedBand]);
  /** The board itself: its days' buttons and its times are where a picked meal can be taken and put. */
  const boardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pickedBandId === null) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPickedBandId(null);
    };
    // A tap outside the board, or on a lesson (which opens it), lets the pick go: a phone has no Escape (g760 F2).
    const elsewhere = (event: MouseEvent) => {
      const target = event.target as Element;
      if (!boardRef.current?.contains(target) || target.closest("[data-lesson-id]")) setPickedBandId(null);
    };
    window.addEventListener("keydown", escape);
    document.addEventListener("click", elsewhere, true);
    return () => {
      window.removeEventListener("keydown", escape);
      document.removeEventListener("click", elsewhere, true);
    };
  }, [pickedBandId]);

  const { startHour, endHour } = useMemo(() => {
    // The bands count towards the bounds. A lunch at 07:30 or 16:30 drawn on a
    // grid derived from the lessons alone would be clipped off the edge — and
    // silently, since a band has no other affordance to notice its absence by.
    const starts = [
      ...lessons.map((l) => l.startMinutes),
      ...(bands ?? []).map((b) => b.startMinutes),
      ...(occupants ?? []).map((b) => b.startMinutes),
    ];
    const ends = [
      ...lessons.map((l) => l.endMinutes),
      ...(bands ?? []).map((b) => b.endMinutes),
      ...(occupants ?? []).map((b) => b.endMinutes),
    ];
    const drawnTo = Math.ceil((drawnToMinutes ?? 0) / 60);
    if (starts.length === 0) return { startHour: 8, endHour: Math.max(16, drawnTo) };
    return {
      startHour: Math.min(8, Math.floor(Math.min(...starts) / 60)),
      endHour: Math.max(16, drawnTo, Math.ceil(Math.max(...ends) / 60)),
    };
  }, [lessons, bands, occupants, drawnToMinutes]);

  /** The most common lesson length, which is what the grid is measured for. */
  const pxPerMinute = useMemo(() => {
    const counts = new Map<number, number>();
    for (const lesson of lessons) {
      if (lesson.duty) continue;
      const minutes = lesson.endMinutes - lesson.startMinutes;
      if (minutes > 0) counts.set(minutes, (counts.get(minutes) ?? 0) + 1);
    }
    if (counts.size === 0) return BASE_PX_PER_MINUTE;
    // Ties go to the SHORTER length, which is the one at risk of being cut.
    const typical = [...counts.entries()].reduce((best, entry) =>
      entry[1] > best[1] || (entry[1] === best[1] && entry[0] < best[0]) ? entry : best,
    )[0];
    const wanted = (BLOCK_PADDING_PX + LINES_A_LESSON_WANTS * LINE_PX) / typical;
    return Math.min(MAX_PX_PER_MINUTE, Math.max(BASE_PX_PER_MINUTE, wanted));
  }, [lessons]);

  const totalMinutes = (endHour - startHour) * 60;
  const gridHeight = totalMinutes * pxPerMinute;
  const dayStartMinutes = startHour * 60;
  const dayEndMinutes = endHour * 60;

  const [byDay, lanesByDay] = useMemo(() => {
    const map = new Map<number, PositionedLesson[]>();
    const lanes = new Map<number, GridLanes>();
    for (let day = 1; day <= dayCount; day++) {
      let laid = layoutDay(lessons.filter((lesson) => lesson.dayOfWeek === day));
      const theirs = occupants?.filter((entry) => entry.dayOfWeek === day);
      if (theirs?.length && layOccupants) {
        const [beside, parts] = layOccupants(laid, theirs, LESSON_MIN_PX / pxPerMinute);
        laid = beside;
        lanes.set(day, parts);
      }
      map.set(day, laid);
    }
    return [map, lanes] as const;
  }, [lessons, occupants, layOccupants, dayCount, pxPerMinute]);

  const lessonById = useMemo(
    () => new Map(lessons.map((lesson) => [lesson.id, lesson])),
    [lessons],
  );

  /** Converts a pointer event to grid coordinates (day + minute). */
  const locate = useCallback(
    (clientX: number, clientY: number): { day: number; minute: number } | null => {
      const body = bodyRef.current;
      if (!body) return null;
      const rect = body.getBoundingClientRect();
      const x = clientX - rect.left - TIME_AXIS_PX;
      const y = clientY - rect.top;
      const dayWidth = (rect.width - TIME_AXIS_PX) / days.length;
      if (dayWidth <= 0) return null;
      const day = days[Math.min(days.length - 1, Math.max(0, Math.floor(x / dayWidth)))]!;
      const minute = dayStartMinutes + y / pxPerMinute;
      return { day, minute };
    },
    [days, dayStartMinutes, pxPerMinute],
  );

  const updateGhost = useCallback(
    (next: GhostState | null) => {
      ghostCell.set(next);
    },
    [ghostCell],
  );

  const endDrag = useCallback(
    (commit: boolean, point?: { clientX: number; clientY: number }) => {
      const drag = dragRef.current;
      const currentGhost = ghostCell.get();
      dragRef.current = null;
      setDraggingId(null);
      updateGhost(null);

      if (!drag || !drag.moved) return;
      if (!commit) return;

      // Let go outside the grid: hand the point to the page and commit nothing.
      // Checked before the ghost, because `locate` clamps into a column and
      // the ghost therefore always looks like a valid drop somewhere.
      if (point && onDropOutside && bodyRef.current) {
        const rect = bodyRef.current.getBoundingClientRect();
        const outside =
          point.clientX < rect.left ||
          point.clientX > rect.right ||
          point.clientY < rect.top ||
          point.clientY > rect.bottom;
        if (outside) {
          onDropOutside(drag.lessonId, point);
          return;
        }
      }

      if (!currentGhost) return;
      if (!currentGhost.valid) {
        if (onInvalidDrop) {
          onInvalidDrop(drag.lessonId, {
            dayOfWeek: currentGhost.dayOfWeek,
            startMinutes: currentGhost.startMinutes,
            endMinutes: currentGhost.endMinutes,
          });
        }
        return;
      }

      const changed =
        drag.external === true ||
        currentGhost.dayOfWeek !== drag.origin.dayOfWeek ||
        currentGhost.startMinutes !== drag.origin.startMinutes ||
        currentGhost.endMinutes !== drag.origin.endMinutes;
      if (changed && onLessonChange) {
        onLessonChange(drag.lessonId, {
          dayOfWeek: currentGhost.dayOfWeek,
          startMinutes: currentGhost.startMinutes,
          endMinutes: currentGhost.endMinutes,
          ...(currentGhost.roomId !== undefined && { roomId: currentGhost.roomId }),
        });
      }
    },
    [onLessonChange, onInvalidDrop, onDropOutside, updateGhost, ghostCell],
  );

  useImperativeHandle(
    handleRef,
    () => ({
      beginExternalDrag: (lesson, pointer) => {
        if (!editable) return;
        dragRef.current = {
          pointerId: pointer.pointerId,
          lessonId: lesson.id,
          mode: "move",
          // The grab is at the lesson's start: a card on the tray has no
          // position on the clock for the pointer to be offset from.
          grabOffsetMinutes: 0,
          origin: lesson,
          startClientX: pointer.clientX,
          startClientY: pointer.clientY,
          // Past the threshold from the first pixel. The tray card is already
          // in hand; asking it to travel five pixels before the ghost appears
          // would make the grid look dead until it did.
          moved: true,
          external: true,
        };
        setDraggingId(lesson.id);
      },
    }),
    [editable],
  );

  useEffect(() => {
    if (!draggingId) return;

    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;

      if (!drag.moved) {
        const dx = Math.abs(event.clientX - drag.startClientX);
        const dy = Math.abs(event.clientY - drag.startClientY);
        if (dx + dy < DRAG_THRESHOLD_PX) return;
        drag.moved = true;
      }

      const located = locate(event.clientX, event.clientY);
      if (!located) return;

      const duration = drag.origin.endMinutes - drag.origin.startMinutes;
      let next: GhostState;

      if (drag.mode === "move") {
        let start = snap(located.minute - drag.grabOffsetMinutes, DRAG_SNAP_MINUTES);
        start = Math.max(dayStartMinutes, Math.min(start, dayEndMinutes - duration));
        next = {
          dayOfWeek: located.day,
          startMinutes: start,
          endMinutes: start + duration,
          valid: true,
        };
      } else {
        let end = snap(located.minute, DRAG_SNAP_MINUTES);
        end = Math.max(
          drag.origin.startMinutes + MIN_DURATION_MINUTES,
          Math.min(end, dayEndMinutes),
        );
        next = {
          dayOfWeek: drag.origin.dayOfWeek,
          startMinutes: drag.origin.startMinutes,
          endMinutes: end,
          valid: true,
        };
      }

      // A pointer moves a pixel at a time and the ghost a step of five minutes:
      // most moves land on the square it is already on, and the verdict on that
      // square is the one it has (the page's check reads the same lessons until a
      // drop), so there is nothing to ask and nothing to draw.
      const held = ghostCell.get();
      if (
        held &&
        held.dayOfWeek === next.dayOfWeek &&
        held.startMinutes === next.startMinutes &&
        held.endMinutes === next.endMinutes
      ) {
        return;
      }
      if (validateChange) {
        next.valid = validateChange(drag.lessonId, {
          dayOfWeek: next.dayOfWeek,
          startMinutes: next.startMinutes,
          endMinutes: next.endMinutes,
        });
      }
      updateGhost(next);
    };

    const onUp = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      const wasClick = !drag.moved;
      const lesson = lessonById.get(drag.lessonId);
      endDrag(true, { clientX: event.clientX, clientY: event.clientY });
      if (wasClick && lesson) {
        if (event.shiftKey && onToggleSelect) onToggleSelect(lesson.id);
        else if (onLessonClick) onLessonClick(lesson);
      }
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") endDrag(false);
    };

    // The system took the pointer (a gesture, a palm, a call): no pointerup follows, and a drag that waits for one stays on screen with no Escape on a touch screen: a tablet's grid, and the drag of a lesson from the tray, which every width has (a phone's grid has no drag of its own, mr-7).
    const onCancel = (event: PointerEvent) => {
      if (event.pointerId === dragRef.current?.pointerId) endDrag(false);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
    };
  }, [
    draggingId,
    locate,
    lessonById,
    onLessonClick,
    onToggleSelect,
    endDrag,
    updateGhost,
    validateChange,
    dayStartMinutes,
    dayEndMinutes,
    ghostCell,
  ]);

  useEffect(() => {
    if (!bandDraggingId) return;

    const clear = () => {
      bandDragRef.current = null;
      bandGhostRef.current = null;
      setBandDraggingId(null);
      setBandGhost(null);
    };

    const onMove = (event: PointerEvent) => {
      const drag = bandDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.moved) {
        const dx = Math.abs(event.clientX - drag.startClientX);
        const dy = Math.abs(event.clientY - drag.startClientY);
        if (dx + dy < DRAG_THRESHOLD_PX) return;
        drag.moved = true;
      }
      const located = locate(event.clientX, event.clientY);
      if (!located) return;
      let start = snap(located.minute - drag.grabOffsetMinutes, DRAG_SNAP_MINUTES);
      start = Math.max(dayStartMinutes, Math.min(start, dayEndMinutes - drag.duration));
      const next = {
        dayOfWeek: located.day,
        startMinutes: start,
        endMinutes: start + drag.duration,
      };
      bandGhostRef.current = next;
      setBandGhost({ id: drag.id, ...next });
    };

    const onUp = (event: PointerEvent) => {
      const drag = bandDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      const ghost = bandGhostRef.current;
      clear();
      if (
        drag.moved &&
        ghost &&
        onBandMove &&
        (ghost.dayOfWeek !== drag.originDay || ghost.startMinutes !== drag.originStart)
      ) {
        onBandMove(drag.id, ghost.dayOfWeek, ghost.startMinutes);
      }
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") clear();
    };

    const onCancel = (event: PointerEvent) => {
      if (event.pointerId === bandDragRef.current?.pointerId) clear();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
    };
  }, [bandDraggingId, locate, dayStartMinutes, dayEndMinutes, onBandMove]);

  const startBandDrag = (event: React.PointerEvent, band: TimetableBand) => {
    if (!drags || !onBandMove || event.button !== 0) return;
    event.preventDefault();
    // The column behind the band creates a lesson on a click. This press is
    // the meal's, and must not become that.
    event.stopPropagation();
    const located = locate(event.clientX, event.clientY);
    bandDragRef.current = {
      id: band.id,
      pointerId: event.pointerId,
      grabOffsetMinutes: located ? located.minute - band.startMinutes : 0,
      duration: band.endMinutes - band.startMinutes,
      originDay: band.dayOfWeek,
      originStart: band.startMinutes,
      startClientX: event.clientX,
      startClientY: event.clientY,
      moved: false,
    };
    setBandDraggingId(band.id);
  };

  /** Keyboard parity with a lesson: arrows move it, Delete removes a hand-placed one. */
  const handleBandKey = (event: React.KeyboardEvent, band: TimetableBand) => {
    if (!editable) return;
    if (
      (event.key === "Delete" || event.key === "Backspace") &&
      band.removeLabel &&
      onBandRemove
    ) {
      event.preventDefault();
      onBandRemove(band.id);
      return;
    }
    if (!onBandMove) return;
    const duration = band.endMinutes - band.startMinutes;
    let day = band.dayOfWeek;
    let start = band.startMinutes;
    if (event.key === "ArrowUp") start -= SLOT_CLICK_SNAP_MINUTES;
    else if (event.key === "ArrowDown") start += SLOT_CLICK_SNAP_MINUTES;
    else if (event.key === "ArrowLeft") day -= 1;
    else if (event.key === "ArrowRight") day += 1;
    else return;
    event.preventDefault();
    day = Math.max(1, Math.min(dayCount, day));
    start = Math.max(dayStartMinutes, Math.min(start, dayEndMinutes - duration));
    if (day !== band.dayOfWeek || start !== band.startMinutes) {
      onBandMove(band.id, day, start);
    }
  };

  const startDrag = (event: React.PointerEvent, lesson: TimetableLesson) => {
    if (!drags || event.button !== 0) return;
    event.preventDefault();

    const target = event.currentTarget as HTMLElement;
    const rect = target.getBoundingClientRect();
    const nearBottom = rect.bottom - event.clientY <= RESIZE_HANDLE_PX;

    const located = locate(event.clientX, event.clientY);
    dragRef.current = {
      pointerId: event.pointerId,
      lessonId: lesson.id,
      mode: nearBottom ? "resize" : "move",
      grabOffsetMinutes: located ? located.minute - lesson.startMinutes : 0,
      origin: lesson,
      startClientX: event.clientX,
      startClientY: event.clientY,
      moved: false,
    };
    setDraggingId(lesson.id);
  };

  /**
   * Keyboard editing (a11y-parity with drag & drop): arrows move the focused
   * lesson by 15 min (Up/Down) or one day (Left/Right); Enter opens the
   * editor. Moves are validated before being applied.
   */
  const handleLessonKeyOn = (event: React.KeyboardEvent, lesson: TimetableLesson) => {
    // On the board a plain Space takes a lesson up (board-keys.tsx), and the arrows are focus: what is left here is open and select.
    if (board && (event.key === " ") !== event.shiftKey && event.key !== "Enter") return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (event.shiftKey && onToggleSelect) onToggleSelect(lesson.id);
      else if (onLessonClick) onLessonClick(lesson);
      return;
    }
    if (!onLessonChange || board) return;

    const duration = lesson.endMinutes - lesson.startMinutes;
    let day = lesson.dayOfWeek;
    let start = lesson.startMinutes;
    if (event.key === "ArrowUp") start -= SLOT_CLICK_SNAP_MINUTES;
    else if (event.key === "ArrowDown") start += SLOT_CLICK_SNAP_MINUTES;
    else if (event.key === "ArrowLeft") day -= 1;
    else if (event.key === "ArrowRight") day += 1;
    else return;

    event.preventDefault();
    day = Math.min(dayCount, Math.max(1, day));
    start = Math.max(dayStartMinutes, Math.min(start, dayEndMinutes - duration));
    const change: LessonChange = {
      dayOfWeek: day,
      startMinutes: start,
      endMinutes: start + duration,
    };
    if (
      change.dayOfWeek === lesson.dayOfWeek &&
      change.startMinutes === lesson.startMinutes
    ) {
      return;
    }
    if (validateChange && !validateChange(lesson.id, change)) {
      onInvalidDrop?.(lesson.id, change);
      return;
    }
    refocusRef.current = { id: lesson.id, until: Date.now() + 10_000 };
    onLessonChange(lesson.id, change);
  };

  const handleSlotClick = (event: React.MouseEvent, day: number) => {
    if (!editable || (!onSlotClick && !pickedBand)) return;
    // Only clicks on the column background (not on a lesson) create slots.
    if (event.target !== event.currentTarget) return;
    const located = locate(event.clientX, event.clientY);
    if (!located) return;
    const minute = Math.max(
      dayStartMinutes,
      Math.min(
        dayEndMinutes - MIN_DURATION_MINUTES,
        Math.floor(located.minute / SLOT_CLICK_SNAP_MINUTES) * SLOT_CLICK_SNAP_MINUTES,
      ),
    );
    if (pickedBand) {
      // The picked meal goes where the tap was, and no lesson is made of it.
      const start = Math.min(minute, dayEndMinutes - (pickedBand.endMinutes - pickedBand.startMinutes));
      setPickedBandId(null);
      if (day !== pickedBand.dayOfWeek || start !== pickedBand.startMinutes) onBandMove!(pickedBand.id, day, start);
      return;
    }
    onSlotClick!(day, minute);
  };

  /*
   * What a card is given, and all of it stable: the lesson is looked up when the
   * event comes, from the grid's own list, so the card holds an id and never a
   * callback that changes with the page's render. The caller still gets its own
   * object, as before: `lane` and `laneCount` are layout state of this render.
   */
  const openLesson = useStable((id: string) => {
    const lesson = lessonById.get(id);
    if (lesson) onLessonClick?.(lesson);
  });
  const startLessonDrag = useStable((event: React.PointerEvent, id: string) => {
    const lesson = lessonById.get(id);
    if (lesson) startDrag(event, lesson);
  });
  const handleLessonKey = useStable((event: React.KeyboardEvent, id: string) => {
    const lesson = lessonById.get(id);
    if (lesson) handleLessonKeyOn(event, lesson);
  });
  const hasClick = Boolean(onLessonClick);
  const cancelledLabel = tStatus("CANCELLED");
  const selectedLabel = t("selected");
  const clashLabel = useTranslations("boardKeys")("clash");
  const dayNames = useMemo(
    () => Array.from({ length: 8 }, (_, day) => (day === 0 ? "" : tDays(String(day)))),
    [tDays],
  );

  /*
   * The one card of the board in the tab order: the one last focused, or the first of the week. A week of 800 cards is not 800 tab
   * stops, and the arrows go the rest of the way.
   */
  let rovingTarget: string | undefined;
  if (board) {
    const inView = (lesson: TimetableLesson) => !lesson.duty && (!shownDay || lesson.dayOfWeek === shownDay);
    const kept = roving ? lessonById.get(roving) : undefined;
    rovingTarget = kept && inView(kept) ? kept.id : lessons.find(inView)?.id;
  }

  const hours: number[] = [];
  for (let h = startHour; h <= endHour; h++) hours.push(h);

  return (
    <>
    {/* Where nothing drags, what the next tap does with the meal that is picked up. The region is there before the words, so that a screen reader says them. */}
    {!drags && editable && onBandMove && bands?.some((band) => band.movable) ? (
      <p role="status" className={pickedBand ? "fixed inset-x-2 bottom-2 z-40 rounded-md border bg-background p-2 text-sm shadow-md" : "sr-only"}>
        {pickedBand?.pickHint ?? ""}
      </p>
    ) : null}
    <div
      ref={boardRef}
      data-lesson-grid
      tabIndex={drawnToMinutes !== undefined && !lessons.some((lesson) => !lesson.duty) ? 0 : undefined}
      className={cn(
        "overflow-x-auto rounded-lg border bg-card",
        (draggingId || bandDraggingId) && "select-none",
        className,
      )}
    >
      <div className={narrow ? undefined : companion ? "min-w-[476px]" : "min-w-[716px]"}>
        {/* Header row: the days, or on a phone the buttons that choose one */}
        {narrow ? (
          keys ? (
            <keys.DayTabs lessons={lessons} dayCount={dayCount} shown={shownDay} onChoose={setChosenDay} notes={dayNotes} />
          ) : (
            <div className="min-h-11 border-b" />
          )
        ) : (
        <div
          className="grid border-b"
          style={{ gridTemplateColumns: `3.5rem repeat(${dayCount}, 1fr)` }}
        >
          <div />
          {Array.from({ length: dayCount }, (_, i) => {
            const date = dates?.[i];
            const isToday =
              date !== undefined && date.toDateString() === new Date().toDateString();
            return (
              <div
                key={i}
                className={cn(
                  "border-l px-2 py-2.5 text-center",
                  isToday && "bg-accent/60",
                )}
              >
                {/* Today's label in the accent's own ink: muted on the accent
                    tint measured 4.42:1, under AA for text this small. */}
                <div
                  className={cn(
                    "text-xs font-semibold uppercase tracking-wide",
                    isToday ? "text-accent-foreground" : "text-muted-foreground",
                  )}
                >
                  {keys && onSelectMany ? (
                    <keys.DayName day={i + 1} name={t(DAY_KEYS[i] as string)} lessons={lessons} selectedIds={selectedIds} onSelectMany={onSelectMany} />
                  ) : (
                    t(DAY_KEYS[i] as string)
                  )}
                </div>
                {date ? (
                  <div
                    className={cn(
                      "text-sm font-medium",
                      isToday && "text-accent-foreground",
                    )}
                  >
                    {date.getDate()}/{date.getMonth() + 1}
                  </div>
                ) : null}
                {dayNotes?.get(i + 1) ? <p className="mt-0.5 text-[11px] font-medium leading-tight text-warning-foreground dark:text-warning">{dayNotes.get(i + 1)}</p> : null}
              </div>
            );
          })}
        </div>
        )}

        {narrow && shownDay && dayNotes?.get(shownDay) ? <p className="border-b px-2 py-1 text-xs font-medium text-warning-foreground dark:text-warning">{dayNotes.get(shownDay)}</p> : null}

        {/* Body */}
        <div
          ref={bodyRef}
          className="relative grid"
          style={{
            gridTemplateColumns: `3.5rem repeat(${days.length}, 1fr)`,
            height: `${gridHeight}px`,
          }}
        >
          {/* Time axis */}
          <div className="relative">
            {hours.slice(0, -1).map((hour) => (
              <div
                key={hour}
                className="absolute right-2 -translate-y-1/2 text-[11px] tabular-nums text-muted-foreground"
                style={{ top: `${(hour - startHour) * 60 * pxPerMinute}px` }}
              >
                {hour !== startHour ? `${String(hour).padStart(2, "0")}:00` : ""}
              </div>
            ))}
          </div>

          {/* Day columns */}
          {days.map((day) => {
            const dayLessons = byDay.get(day) ?? [];
            return (
              <div
                key={day}
                className="relative border-l"
                onClick={(event) => handleSlotClick(event, day)}
                data-writes-inert={editable ? "SCHEMALAGGNING DRIFT" : undefined}
              >
                {/*
                  The bands, behind everything and inert.

                  `pointer-events-none` is load-bearing, not cosmetic:
                  handleSlotClick only fires when `event.target ===
                  event.currentTarget`, so a band that swallowed pointer events
                  would silently kill empty-slot lesson creation across its whole
                  stripe — on exactly the hours a school is most likely to click.
                */}
                {(bands ?? [])
                  .filter((band) => band.dayOfWeek === day)
                  .map((band) => (
                    <div
                      key={band.id}
                      className={cn(
                        // The warning token's amber, as before, but the label
                        // in the foreground: amber text on an amber tint was
                        // a pair to tune per theme, and foreground reads on
                        // the pale tint in both.
                        "pointer-events-none absolute inset-x-0 z-0 flex items-start justify-end border-y border-warning/30 bg-warning/10 px-1 py-0.5 text-[10px] leading-none text-foreground",
                        bandDraggingId === band.id && "opacity-40",
                      )}
                      style={{
                        top: `${(band.startMinutes - startHour * 60) * pxPerMinute}px`,
                        height: `${Math.max(
                          12,
                          (band.endMinutes - band.startMinutes) * pxPerMinute,
                        )}px`,
                      }}
                    >
                      {/*
                        A meal this screen may move gets a GRIP, and only the grip
                        takes the pointer. The stripe itself stays inert for the
                        reason given above — it spans the whole column, and a
                        stripe that swallowed clicks would kill lesson creation
                        across it. A handle the size of its label does not.
                      */}
                      {band.movable && editable && onBandMove ? (
                        <span className="pointer-events-auto flex items-center gap-0.5">
                          <button
                            type="button"
                            aria-label={(!drags && band.pickLabel) || (band.moveLabel ?? band.label)}
                            title={(!drags && band.pickLabel) || (band.moveLabel ?? band.label)}
                            aria-pressed={drags ? undefined : pickedBandId === band.id}
                            onPointerDown={(event) => startBandDrag(event, band)}
                            onClick={drags ? undefined : () => setPickedBandId((current) => (current === band.id ? null : band.id))}
                            onKeyDown={(event) => handleBandKey(event, band)}
                            data-writes-inert="SCHEMALAGGNING"
                            // The focus outline in the ring colour (6.18 / 4.37
                            // against the card): the amber it had measured
                            // about 3:1, and the warning token 2.1:1 in light.
                            className={cn(
                              // 24 px high, the least a target may be (WCAG 2.5.8): the grip and the cross stand side by side, so no spacing saves them.
                              "flex min-h-6 items-center gap-0.5 rounded px-1.5 hover:bg-warning/20 focus-visible:outline-2 focus-visible:outline-ring",
                              drags && "cursor-grab active:cursor-grabbing",
                              !drags && pickedBandId === band.id && "bg-warning/30 ring-2 ring-ring",
                            )}
                          >
                            {band.handPlaced ? <Lock aria-hidden className="size-2.5" /> : null}
                            {band.label}
                          </button>
                          {band.removeLabel && onBandRemove ? (
                            <button
                              type="button"
                              aria-label={band.removeLabel}
                              title={band.removeLabel}
                              onClick={() => onBandRemove(band.id)}
                              data-writes="SCHEMALAGGNING"
                              className="grid size-6 place-items-center rounded hover:bg-warning/20 focus-visible:outline-2 focus-visible:outline-ring"
                            >
                              <X aria-hidden className="size-2.5" />
                            </button>
                          ) : null}
                        </span>
                      ) : (
                        band.label
                      )}
                    </div>
                  ))}
                {bandGhost && bandGhost.dayOfWeek === day ? (
                  <div
                    data-testid="band-ghost"
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0 z-20 border-2 border-dotted border-warning bg-warning/20"
                    style={{
                      top: `${(bandGhost.startMinutes - startHour * 60) * pxPerMinute}px`,
                      height: `${Math.max(
                        12,
                        (bandGhost.endMinutes - bandGhost.startMinutes) * pxPerMinute,
                      )}px`,
                    }}
                  />
                ) : null}

                {behind?.(day, { startMinutes: startHour * 60, pxPerMinute }, lanesByDay.get(day))}
                {possible && holding ? <possible.PossibleDay day={day} scale={{ startMinutes: startHour * 60, pxPerMinute }} /> : null}

                {/* Hour lines */}
                {hours.slice(1, -1).map((hour) => (
                  <div
                    key={hour}
                    className="pointer-events-none absolute inset-x-0 border-t border-border/60"
                    style={{ top: `${(hour - startHour) * 60 * pxPerMinute}px` }}
                  />
                ))}

                {dayLessons.map((lesson) => (
                  <LessonCard
                    key={lesson.id}
                    lesson={lesson}
                    dayStartMinutes={dayStartMinutes}
                    pxPerMinute={pxPerMinute}
                    editable={editable}
                    drags={drags}
                    hasClick={hasClick}
                    selected={selectedIds?.has(lesson.id) ?? false}
                    isDragSource={draggingId === lesson.id || pickedId === lesson.id}
                    tabIndex={board ? (rovingTarget === lesson.id ? 0 : -1) : undefined}
                    dayName={dayNames[lesson.dayOfWeek] ?? ""}
                    cancelledLabel={cancelledLabel}
                    selectedLabel={selectedLabel}
                    clashLabel={clashLabel}
                    onOpen={openLesson}
                    onPointerDown={startLessonDrag}
                    onKeyDown={handleLessonKey}
                  />
                ))}

                {/* Drag ghost: a component of its own, so a pointer move draws no card */}
                <DragGhost
                  cell={ghostCell}
                  day={day}
                  dayStartMinutes={dayStartMinutes}
                  pxPerMinute={pxPerMinute}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
    {board && keys ? (
      <keys.BoardKeys
        lessons={lessons}
        bodyRef={bodyRef}
        ghost={ghostCell}
        dayCount={dayCount}
        shownDay={shownDay}
        showDay={setChosenDay}
        dayStartMinutes={dayStartMinutes}
        dayEndMinutes={dayEndMinutes}
        validateChange={validateChange}
        onLessonChange={onLessonChange}
        onInvalidDrop={onInvalidDrop}
        onLessonCommand={onLessonCommand}
        onSelectMany={onSelectMany}
        setRoving={setRoving}
        setPicked={setPickedId}
        followFocus={(id) => {
          refocusRef.current = { id, until: Date.now() + 10_000 };
        }}
      />
    ) : null}
    {possible && holding ? <possible.PossibleHold lessonId={holding} ghost={ghostCell} /> : null}
    {possible && holding && !narrow ? <possible.PossibleList /> : null}
    </>
  );
}
