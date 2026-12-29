import { layoutDay } from "@/lib/day-lanes";

/*
 * WHERE THE FÖRLÄGGNINGAR'S CARDS STAND BESIDE THE LESSONS OF A DAY (L2e). A card and a lesson at the same time never cover one another, and a lesson gets narrower only where a card is at its time and
 * takes of its room: a card stands in a lane that no lesson of its hours is in, at that lane's full width, and where every lane is taken it halves the last one. A day without cards is laid as ever.
 */

/** A part of a day's column, as shares of its width. `clear`: the minute a lesson above is drawn down to in that part, where it reaches past the card's start. */
export type GridLanes = ReadonlyMap<string, { left: number; width: number; clear?: number }>;

interface Span {
  startMinutes: number;
  endMinutes: number;
}

/** Shares are quotients of small numbers: two that meet may differ in the last bit. */
const EPSILON = 1e-9;

/** `shortest`: the minutes of the grid's least card of a lesson; a shorter lesson (not a duty, which is drawn at its own length) is drawn that long, and past its end. */
export function layBeside<L extends Span & { lane: number; laneCount: number; duty?: boolean | undefined }, C extends Span & { id: string }>(lessons: readonly L[], cards: readonly C[], shortest = 0): [L[], GridLanes] {
  const lanes = new Map<string, { left: number; width: number; clear?: number }>();
  const count = lessons[0]?.laneCount ?? 1;
  const halved = new Set<L>();
  // Cards that overlap one another, directly or through a third, share one part of the column.
  const sorted = [...cards].sort((a, b) => a.startMinutes - b.startMinutes || a.endMinutes - b.endMinutes);
  for (let first = 0; first < sorted.length; ) {
    let next = first + 1;
    let until = sorted[first]!.endMinutes;
    while (next < sorted.length && sorted[next]!.startMinutes < until) until = Math.max(until, sorted[next++]!.endMinutes);
    const together = sorted.slice(first, next);
    const there = lessons.filter((lesson) => lesson.startMinutes < until && together[0]!.startMinutes < lesson.endMinutes);
    const taken = new Set(there.map((lesson) => lesson.lane));
    // The widest run of lanes none of those lessons is in.
    let from = 0;
    let free = 0;
    for (let lane = 0, run = 0; lane < count; lane++) {
      run = taken.has(lane) ? 0 : run + 1;
      if (run > free) {
        free = run;
        from = lane + 1 - run;
      }
    }
    if (free === 0) for (const lesson of there) if (lesson.lane === count - 1) halved.add(lesson);
    const left = free === 0 ? (count - 0.5) / count : from / count;
    const width = free === 0 ? 0.5 / count : free / count;
    for (const card of layoutDay(together)) lanes.set(card.id, { left: left + (width * card.lane) / card.laneCount, width: width / card.laneCount });
    first = next;
  }
  // A halved lesson keeps its place and takes half its lane: the same share said in twice as many lanes.
  const laid = lessons.map((lesson) => (halved.has(lesson) ? { ...lesson, lane: lesson.lane * 2, laneCount: lesson.laneCount * 2 } : lesson));
  // Lessons are drawn over the cards. One in a card's part ends by the card's start, but a short one is drawn past its end: the card starts where that drawing stops, so that its link stays in sight.
  for (const card of cards) {
    const at = lanes.get(card.id)!;
    let clear = card.startMinutes;
    for (const lesson of laid) {
      const beside = lesson.lane / lesson.laneCount >= at.left + at.width - EPSILON || at.left >= (lesson.lane + 1) / lesson.laneCount - EPSILON;
      if (beside || lesson.startMinutes > card.startMinutes) continue;
      clear = Math.max(clear, lesson.startMinutes + Math.max(lesson.endMinutes - lesson.startMinutes, lesson.duty ? 0 : shortest));
    }
    if (clear > card.startMinutes) lanes.set(card.id, { ...at, clear });
  }
  return [laid, lanes];
}
