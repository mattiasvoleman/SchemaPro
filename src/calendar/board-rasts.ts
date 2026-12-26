import { SLOT_MINUTES } from '../common/solver-grid';
import { rastsForSpan, type RastRow } from './rasts-for-span';

/*
 * RASTERNA, AS THE BOARD'S RULE: the minutes a group may not be taught in on a weekday.
 *
 * Generera holds a rast hard: a lesson's start domain loses every start that would put the lesson on one (optimization-engine/app/solver/rasts.py,
 * blocks_for and forbidden_starts). The board's proposals (the fill, Gör plats, the swaps, Möjliga tider, Ta in) hold it the same way, and a person's
 * own change that lays a lesson on one is told. This is the engine's reading and nothing else:
 *
 *   - which rows bind is rastsForSpan's (matching by overlap of years, a weekday row shadowing only the every-day rows it overlaps);
 *   - a rast RESERVES, so it takes the whole slot it touches: its start is rounded down to the grid and its end up (the grid starts at 08:00, a
 *     multiple of the slot, so rounding the clock is rounding from the day's start);
 *   - overlap is half-open: a lesson may end at the minute a rast begins and begin at the minute it ends.
 *
 * The blocks are not merged: a lesson overlaps the union exactly when it overlaps one of them.
 *
 * PURE. The engine's year span is the group's (its pupils' home classes, in NIOARIG), which the caller has.
 */

export interface RastBlock {
  start: number;
  end: number;
  /** What the school calls the rast, and its own clock (not rounded): said in a sentence about it. */
  name: string;
  from: string;
  to: string;
}

const minutesOf = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();
const clockOf = (time: Date): string => time.toISOString().slice(11, 16);

export function rastBlocksOf(rasts: readonly RastRow[], years: { min: number; max: number }, dayOfWeek: number): RastBlock[] {
  return rastsForSpan([...rasts], years, dayOfWeek).map((rast) => ({
    start: Math.floor(minutesOf(rast.startTime) / SLOT_MINUTES) * SLOT_MINUTES,
    end: Math.ceil(minutesOf(rast.endTime) / SLOT_MINUTES) * SLOT_MINUTES,
    name: rast.name,
    from: clockOf(rast.startTime),
    to: clockOf(rast.endTime),
  }));
}

/** The first block a lesson of [start, end) lies on, or null. */
export function rastHit(blocks: readonly RastBlock[], start: number, end: number): RastBlock | null {
  return blocks.find((block) => start < block.end && block.start < end) ?? null;
}

interface Hours {
  startMinutes: number;
  endMinutes: number;
}

const minutesOnBlock = (block: RastBlock, { startMinutes, endMinutes }: Hours): number => Math.max(0, Math.min(endMinutes, block.end) - Math.max(startMinutes, block.start));

/**
 * The first block a lesson at `now` lies on more than it did `before` (the same class's lesson on the same day; null: the lesson is new there), or null. What a person's own change is told
 * is what it brings in: a lesson that stood on a rast already and takes no more of it says nothing new. A proposal is refused any block it lies on (rastHit).
 */
export function rastTaken(blocks: readonly RastBlock[], now: Hours, before: Hours | null): RastBlock | null {
  return blocks.find((block) => minutesOnBlock(block, now) > (before ? minutesOnBlock(block, before) : 0)) ?? null;
}
