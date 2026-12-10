import type { GradeSpan } from "@/lib/grade-span";
import { timeToMinutes } from "@/lib/utils";

/**
 * A ramtid: the hours one stage of the school may be taught in.
 *
 * Mirrors the row in FrameTimes and the engine's `FrameTime`. Clock strings
 * are HH:MM:SS as PostgREST returns them.
 */
export interface FrameTime {
  id: string;
  minGradeLevel: number;
  maxGradeLevel: number;
  /** ISO weekday 1-7, or null for every teaching day. */
  dayOfWeek: number | null;
  startTime: string;
  endTime: string;
  /**
   * Minutes a body needs between two lessons of this stage.
   *
   * Composes as MAX over matching frames, which is the opposite of the window's
   * intersection: a window is a bound and several narrow it, a corridor is a
   * floor and the widest wins.
   *
   * Optional on the way IN because rows written before the column existed carry
   * no value in a fixture, and because every reader here treats absent and zero
   * the same: no corridor. The database column is NOT NULL DEFAULT 0.
   */
  changeoverMinutes?: number;
}

/** The engine's grid in minutes (`SLOT_MINUTES`): a corridor is kept in whole slots, rounded up. */
const CORRIDOR_GRID_MINUTES = 5;

/** Every year there is: the span of a lesson whose class is not named, which takes the widest corridor any frame writes. */
export const EVERY_YEAR: GradeSpan = { min: Number.NEGATIVE_INFINITY, max: Number.POSITIVE_INFINITY };

/**
 * VÄXLINGSTIDEN: the minutes a lesson of these years needs after it before the next lesson of its teacher or its pupils (a room has none: the engine pads no room).
 * The widest `changeoverMinutes` of the frames whose years touch the span, on any weekday, in whole slots; no span (years unknown) or no
 * frames, none. The gateway's `corridorOfSpan` (src/swaps/changeover.ts) and the engine's `changeover_slots`.
 */
export function corridorOf(frames: readonly FrameTime[] | undefined, span: GradeSpan | undefined): number {
  if (!span) return 0;
  let widest = 0;
  for (const frame of frames ?? []) {
    if (span.max < frame.minGradeLevel || span.min > frame.maxGradeLevel) continue;
    widest = Math.max(widest, frame.changeoverMinutes ?? 0);
  }
  return Math.ceil(widest / CORRIDOR_GRID_MINUTES) * CORRIDOR_GRID_MINUTES;
}

/** The minutes a group may be taught in on one day. */
export interface FrameWindow {
  startMinutes: number;
  endMinutes: number;
}

/**
 * The window a group is bound by on one weekday, or null if the day is closed.
 *
 * MATCHING IS OVERLAP AND EVERY MATCH APPLIES, so the answer is the
 * INTERSECTION of the frames the group's years touch. Three consequences worth
 * stating, because each is a decision and not an accident:
 *
 *   A weekday frame and an every-day frame both match that weekday, so both
 *   apply. "08:00-15:00 always, 08:00-13:00 on Friday" therefore means the
 *   obvious thing with no precedence rule to remember.
 *
 *   A group straddling two stages — years 6-7 where the school has 4-6 and 7-9
 *   frames — gets the tighter of the two. The alternative puts its year-6
 *   pupils in a classroom during an afternoon their own stage has closed; this
 *   one costs the timetable some room, which is the survivable error.
 *
 *   A group whose years are unknown matches nothing and keeps the whole day.
 *   Overlap has no answer against nothing, and answering yes would sweep every
 *   yearless group into a frame written for one stage.
 *
 * `undefined` for the frames — the query still in flight — is not the same as
 * an empty list and must not be: an empty list is a school with no frames,
 * where every day is open, and treating "not loaded yet" as that is how a
 * warning silently fails to appear. Callers pass the array only once they have
 * it; see how conflicts.ts skips the whole check when it is absent.
 *
 * The engine computes the same thing in optimization-engine/app/solver/frames.py.
 * The two must agree, or the grid flags what the solver allows and vice versa.
 */
export function frameWindow(
  frames: FrameTime[],
  span: GradeSpan | undefined,
  dayOfWeek: number,
): FrameWindow | null {
  if (!span) return { startMinutes: 0, endMinutes: 24 * 60 };

  let startMinutes = 0;
  let endMinutes = 24 * 60;

  for (const frame of frames) {
    if (frame.dayOfWeek !== null && frame.dayOfWeek !== dayOfWeek) continue;
    if (span.max < frame.minGradeLevel || span.min > frame.maxGradeLevel) continue;
    startMinutes = Math.max(startMinutes, timeToMinutes(frame.startTime));
    endMinutes = Math.min(endMinutes, timeToMinutes(frame.endTime));
  }

  return endMinutes > startMinutes ? { startMinutes, endMinutes } : null;
}

/**
 * Whether a placement falls outside the frames of every group attending it.
 *
 * ANY group is enough. A lesson shared by 6A and 7A has to sit inside both
 * their frames, because the pupils of both are in the room — so the lesson is
 * flagged as soon as one of them is outside its own. Requiring all of them to
 * be outside would let a lesson at 16:00 pass because the year-7 half may be
 * there, while the year-6 half sits in a lesson their school closed.
 *
 * A group with no known years is not evidence either way and is skipped, which
 * is the same silence frameWindow keeps for it.
 */
export function breaksFrame(
  frames: FrameTime[],
  groupIds: string[],
  gradeSpanOf: Map<string, GradeSpan> | undefined,
  dayOfWeek: number,
  startMinutes: number,
  endMinutes: number,
): boolean {
  if (frames.length === 0) return false;

  return groupIds.some((groupId) => {
    const span = gradeSpanOf?.get(groupId);
    if (!span) return false;
    const window = frameWindow(frames, span, dayOfWeek);
    return (
      window === null ||
      startMinutes < window.startMinutes ||
      endMinutes > window.endMinutes
    );
  });
}
