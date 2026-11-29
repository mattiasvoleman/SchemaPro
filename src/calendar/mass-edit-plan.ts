/*
 * E5b, FLERA PÅ EN GÅNG: THE ORDER A SELECTION IS WRITTEN IN, AND WHAT IS LEFT WHEN NO ORDER GOES.
 *
 * A change of many lessons is written lesson by lesson through the hand edit's own write, each judged against the timetable as it then stands (the lessons before it
 * written, the lessons after it not). That is right for what does not move in time (a lock, a room, a teacher, a lesson set aside), and for a lesson moved on its
 * own. For a SET moved together it has one trap: a lesson that moves into the place another lesson of the set leaves meets that lesson if it is written first, and a
 * move that is fine as a whole is refused as a part. So the order is made, not left to the list: a lesson whose new place overlaps the old place of another lesson
 * of the set is tried after that one (shift a day by an hour and every lesson goes after the one that stood in its way), and what an order does not settle (two lessons
 * that want each other's place, a lesson that stands in the way of one that stands in the way of it) is tried again, after the others, as long as a try goes that did not.
 *
 * What no order lets through is refused, with the reason the judge gave it on its last try; the caller says what to do with those (cancel the lot, or set them aside).
 * The loop holds no rule of its own: `attempt` is the whole judgement, and a lesson it refuses leaves the timetable as it was.
 */

export interface PlannedSlot {
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
}

/** A lesson of the set, with where it stands and where the change would put it (null: it does not move in time). */
export interface PlannedItem {
  lessonId: string;
  from: PlannedSlot;
  to: PlannedSlot | null;
}

const overlaps = (a: PlannedSlot, b: PlannedSlot): boolean => a.dayOfWeek === b.dayOfWeek && a.startMinutes < b.endMinutes && b.startMinutes < a.endMinutes;

/**
 * The items in the order to try them in: every item after the items whose old place its new place overlaps, otherwise as given (a stable topological order).
 * Items that wait for each other in a ring keep the order they were given in, after everything that could be placed.
 */
export function orderOf<T extends PlannedItem>(items: readonly T[]): T[] {
  const waitsFor = items.map((item, index) =>
    item.to === null ? [] : items.flatMap((other, otherIndex) => (otherIndex !== index && overlaps(item.to!, other.from) ? [otherIndex] : [])),
  );
  const done = new Set<number>();
  const ordered: T[] = [];
  while (done.size < items.length) {
    // The first item (in the given order) none of whose predecessors is still to come.
    let next = items.findIndex((_, index) => !done.has(index) && waitsFor[index]!.every((other) => done.has(other)));
    // A ring: the first that is left, as given.
    if (next === -1) next = items.findIndex((_, index) => !done.has(index));
    done.add(next);
    ordered.push(items[next]!);
  }
  return ordered;
}

export type Attempt<R, F> = { kind: 'APPLIED'; result: R } | { kind: 'REFUSED'; refusal: F };

/**
 * Passes over the items: the first writes them in the order made, and a second tries again what was refused when the first wrote something that may have made room (a
 * pass that writes nothing ends the loop). Against every small world the ORDER settles everything the best order could (mass-edit-plan.spec.ts) and the second pass is
 * never what saves a lesson; it is there for the rules of the real judge that the model has none of, and is paid for in one more try of each lesson that was refused.
 */
export const MASS_EDIT_MAX_PASSES = 2;

export interface MassEditOutcome<T, R, F> {
  /** In the order they were written: the order an undo takes them back in, reversed. */
  applied: Array<{ item: T; result: R }>;
  /** In the order they were tried in, with what the last try of each was refused for. */
  refused: Array<{ item: T; refusal: F }>;
}

/**
 * Tries the items in order, then what was refused again for as long as a try goes that did not, and never more than `maxPasses` passes. `attempt` writes the
 * item when it goes and leaves the timetable as it was when it does not.
 */
export async function writeUntilStill<T extends { lessonId: string }, R, F>(
  ordered: readonly T[],
  attempt: (item: T) => Promise<Attempt<R, F>>,
  maxPasses: number = MASS_EDIT_MAX_PASSES,
): Promise<MassEditOutcome<T, R, F>> {
  const applied: Array<{ item: T; result: R }> = [];
  let waiting: T[] = [...ordered];
  const lastRefusal = new Map<string, F>();
  for (let pass = 1; pass <= maxPasses && waiting.length > 0; pass += 1) {
    const stillWaiting: T[] = [];
    let wentThrough = false;
    for (const item of waiting) {
      const tried = await attempt(item);
      if (tried.kind === 'APPLIED') {
        applied.push({ item, result: tried.result });
        lastRefusal.delete(item.lessonId);
        wentThrough = true;
      } else {
        lastRefusal.set(item.lessonId, tried.refusal);
        stillWaiting.push(item);
      }
    }
    waiting = stillWaiting;
    if (!wentThrough) break;
  }
  const refused = waiting.map((item) => ({ item, refusal: lastRefusal.get(item.lessonId)! }));
  return { applied, refused };
}
