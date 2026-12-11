/*
 * VÄXLINGSTIDEN (F1): the minutes a body needs between two lessons, which the engine keeps and the board did not.
 *
 * A frame (`FrameTimes`) says, besides the hours a stage may be taught in, `changeoverMinutes`: "minutes a body needs between two lessons"
 * (the engine's `FrameTime`, optimization-engine/app/solver/frames.py `changeover_slots`). The gateway sends it, and the engine keeps it for
 * EVERY lesson it lays: a lesson's interval is the lesson and the changeover after it, for its teacher and for its pupils alike, and two
 * intervals of one teacher or one pupil may not overlap. A ROOM HAS NONE: the engine pads no room ("a room needs no time to become itself again",
 * scheduler_solver.py, the room arm of a fixed lesson, and the cumulative is not padded either: two lessons back to back in one room are OPTIMAL as pins). The board's clash rule (SwapContext, the judge, the web's grid) held lessons
 * apart only when they overlapped, so a week laid on the board put lessons back to back, against the school's own rule, and was published so.
 * The engine refuses such a week when it is asked to keep it as PINS (`pinnedLessons`: *Fråga motorn* holds the engine's own lessons so); lessons
 * that are LOCKED (`fixedLessons`, which a laid brick is) it does not compare with each other, only keeps its own new lessons clear of.
 *
 * THE RULE, as the engine states it:
 *   - a lesson's CORRIDOR is the MAX of `changeoverMinutes` over the frames whose years overlap the years of the lesson's group, on any day
 *     (`frames.py`: "a changeover is a FLOOR, so several compose to the widest"), rounded UP to the engine's grid of five minutes
 *     (`SLOT_MINUTES`: seven minutes is two slots, ten). A group whose years are unknown matches no frame and has none.
 *   - the lesson occupies `[start, end + corridor)` for its teacher (its room: `[start, end)`); for its pupils `[start - before, end + after + corridor)`, the
 *     corridor ADDED to the pupils' own minutes after (the engine: "a school that declares both a corridor and twenty minutes of shower
 *     has asked for both and gets their sum").
 *   - the corridor is the lesson's OWN: lesson A before lesson B needs `B.start >= A.end + corridor(A)`, and B before A needs
 *     `A.start >= B.end + corridor(B)`; two stages with different corridors are held to the earlier lesson's.
 *
 * THE DAY'S EDGE: the engine also keeps every margin inside its own day (a lesson may not have ombyte before 08:00, or dusch and corridor after 18:00): `marginPastTheDay` below. A frame that
 * ends before the day's edge is the lesson's limit as it was; the margins may run past a frame, never past the day.
 */
import { DAY_END_MINUTES, DAY_START_MINUTES } from '../common/solver-grid';

/** The only fields of a frame the corridor reads: its years (NIOARIG, as every school-wide span is stated) and its minutes. */
export interface CorridorFrame {
  min: number;
  max: number;
  changeover?: number;
}

/** The engine's grid, in minutes (`SLOT_MINUTES`, optimization-engine/app/config.py). */
export const CORRIDOR_GRID_MINUTES = 5;

/** A corridor as the engine keeps it: rounded UP to whole slots. */
export function roundedCorridor(minutes: number): number {
  return minutes <= 0 ? 0 : Math.ceil(minutes / CORRIDOR_GRID_MINUTES) * CORRIDOR_GRID_MINUTES;
}

/**
 * The corridor of a stage: the widest `changeover` over the frames whose years touch `span`. No span (the group's years are unknown) is no
 * frame and no corridor, as in the engine.
 */
export function corridorOfSpan(frames: readonly CorridorFrame[], span: readonly [number, number] | null | undefined): number {
  if (!span) return 0;
  let widest = 0;
  for (const frame of frames) {
    if (frame.changeover === undefined || frame.changeover <= widest) continue;
    if (span[1] < frame.min || span[0] > frame.max) continue;
    widest = frame.changeover;
  }
  return roundedCorridor(widest);
}

/**
 * The widest corridor any frame has: the bound for a lesson whose years are not known where the question is asked. It is never narrower than
 * the lesson's own, so a rule that holds to it is never milder than the engine's (and stricter only for a school whose stages have different corridors).
 */
export function widestCorridor(frames: readonly CorridorFrame[]): number {
  let widest = 0;
  for (const frame of frames) if ((frame.changeover ?? 0) > widest) widest = frame.changeover ?? 0;
  return roundedCorridor(widest);
}

/**
 * How many minutes of a lesson's MARGINS cross the engine's day (SCHEDULE_DAY_START_MINUTES to SCHEDULE_DAY_END_MINUTES, 08:00 to 18:00): the pupils' minutes before it (ombyte), or their
 * minutes after it (dusch) and the corridor after those; 0 when none do. The engine lays no lesson so and refuses a pinned one (PLACED_LESSON_MARGINS_PAST_THE_DAY): a day's slots are its own,
 * and a margin past the edge would be in another day's. The lesson itself standing outside the day is another rule and not this one. `before` and `after` are rounded up to the grid as the
 * engine rounds them, and `corridor` is the rounded one (corridorOfSpan).
 */
export function marginPastTheDay(slot: { startMinutes: number; endMinutes: number }, own: { before: number; after: number; corridor: number }): number {
  const lead = roundedCorridor(own.before);
  if (lead > 0 && slot.startMinutes - lead < DAY_START_MINUTES) return lead;
  const tail = roundedCorridor(own.after) + own.corridor;
  return tail > 0 && slot.endMinutes + tail > DAY_END_MINUTES ? tail : 0;
}

/** Whether a lesson stands near enough to the day's edges that a margin could cross one: the pupils' minutes are at most 60 before and after, and so is the corridor. */
export const nearTheDaysEdge = (slot: { startMinutes: number; endMinutes: number }): boolean => slot.startMinutes - 60 < DAY_START_MINUTES || slot.endMinutes + 120 > DAY_END_MINUTES;
