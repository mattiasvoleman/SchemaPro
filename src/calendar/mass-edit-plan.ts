/*
 * E5b, FLERA PÅ EN GÅNG: THE ORDER A SELECTION IS WRITTEN IN, AND WHAT IS LEFT WHEN NO ORDER GOES.
 *
 * A change of many lessons is written lesson by lesson through the hand edit's own write, each judged against the timetable as it then stands (the lessons before it
 * written, the lessons after it not). That is right for what does not move in time (a lock, a room, a teacher, a lesson set aside), and for a lesson moved on its
 * own. For a SET moved together it has one trap: a lesson that moves into the place another lesson of the set leaves meets that lesson if it is written first, and a
 * move that is fine as a whole is refused as a part. So the order is made, not left to the list: a lesson whose new place overlaps the old place of another lesson
 * of the set is tried after that one (shift a day by an hour and every lesson goes after the one that stood in its way), and so is a lesson that stays where it is and
 * takes a room or a teacher another lesson of the set holds there and lets go of (each lesson of a row takes the next one's room). What an order does not settle (two
 * lessons that want each other's place, a lesson that stands in the way of one that stands in the way of it) is tried again, after the others, in the passes there are.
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
  /**
   * The resources the lesson holds now and the ones the change would have it hold (`room:<id>`, `teacher:<id>`; a co-teacher is a teacher). A lesson that stays
   * in its place and takes a room or a teacher another lesson of the set holds at that time waits for it to let go, as a lesson that moves into a place waits for
   * the one that stands there: without them a chain of rooms (each lesson takes the next one's) is written in the order the list gave, and what the judge refuses
   * on the way is cut off by the last pass. Left out: no resource is named, as before.
   */
  holds?: { from: readonly string[]; to: readonly string[] };
}

const overlaps = (a: PlannedSlot, b: PlannedSlot): boolean => a.dayOfWeek === b.dayOfWeek && a.startMinutes < b.endMinutes && b.startMinutes < a.endMinutes;

/** Whether `item` takes a resource that `other` holds in the place `item` stands in and lets go of (by moving in time or by changing that resource). */
function takesWhatLeaves(item: PlannedItem, other: PlannedItem): boolean {
  if (item.to !== null || !item.holds || !other.holds || !overlaps(item.from, other.from)) return false;
  const taken = item.holds.to.filter((resource) => !item.holds!.from.includes(resource));
  return taken.some((resource) => other.holds!.from.includes(resource) && (other.to !== null || !other.holds!.to.includes(resource)));
}

/**
 * Whether a lesson that was refused could be let through now that `wentThrough` has been written since its last try. What refuses a lesson to a place is a lesson that stands in
 * the way, and a lesson that stands in the way is a lesson of the set that is gone from there when it has moved: so only a lesson that went through from a place that overlaps the
 * place this one asks for (the place it stands in, when it changes a room or a teacher and not the time) can have made room. The second pass tries those and not every lesson
 * that was refused: a request in which most lessons clash (a teacher who is busy for all of them) would otherwise pay for every refusal twice, and a refusal is the dearest try
 * there is (it names the other lesson, its class and its time).
 */
export function couldHaveMadeRoom(item: PlannedItem, wentThrough: readonly PlannedItem[]): boolean {
  const asks = item.to ?? item.from;
  return wentThrough.some((other) => overlaps(asks, other.from));
}

/** Whether `item` is to be written after `other`: it moves into the place `other` leaves, or takes what `other` lets go of where they both stand. */
const waitsFor = (item: PlannedItem, other: PlannedItem): boolean => (item.to !== null ? overlaps(item.to, other.from) : takesWhatLeaves(item, other));

/**
 * The lessons of a set that WAIT FOR EACH OTHER (g535 L-6): each of them is to be written after another of them (A takes the teacher B has and B takes the one A has; A moves
 * into B's place and B into A's), so that whichever goes first meets the other and no order of writes lets any of them through. Asked of the lessons that were REFUSED, and only
 * of them: a lesson that waits for one that went through is no ring, and a lesson that waits for a ring without being in it is not in it either. Found as the lessons that
 * reach each other by the relation the order is made by (a lesson reaches the lessons it waits for, and those they wait for).
 */
export function ringOf<T extends PlannedItem>(items: readonly T[]): Set<string> {
  const n = items.length;
  const reach: boolean[][] = items.map((item, i) => items.map((other, j) => i !== j && waitsFor(item, other)));
  for (let k = 0; k < n; k += 1) {
    for (let i = 0; i < n; i += 1) {
      if (!reach[i]![k]) continue;
      for (let j = 0; j < n; j += 1) if (reach[k]![j]) reach[i]![j] = true;
    }
  }
  const ring = new Set<string>();
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (reach[i]![j] && reach[j]![i]) {
        ring.add(items[i]!.lessonId);
        ring.add(items[j]!.lessonId);
      }
    }
  }
  return ring;
}

/**
 * The items in the order to try them in: every item after the items whose old place its new place overlaps, otherwise as given (a stable topological order).
 * Items that wait for each other in a ring keep the order they were given in, after everything that could be placed.
 */
export function orderOf<T extends PlannedItem>(items: readonly T[]): T[] {
  const waits = items.map((item, index) => items.flatMap((other, otherIndex) => (otherIndex !== index && waitsFor(item, other) ? [otherIndex] : [])));
  const done = new Set<number>();
  const ordered: T[] = [];
  while (done.size < items.length) {
    // The first item (in the given order) none of whose predecessors is still to come.
    let next = items.findIndex((_, index) => !done.has(index) && waits[index]!.every((other) => done.has(other)));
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
  /** Whether a lesson that was refused is tried again, given what went through since its last try (all of it, as one list). Left out: every lesson refused is tried again. */
  tryAgain?: (item: T, refusal: F, wentThroughSince: readonly T[]) => boolean,
): Promise<MassEditOutcome<T, R, F>> {
  const applied: Array<{ item: T; result: R }> = [];
  let waiting: T[] = [...ordered];
  const lastRefusal = new Map<string, F>();
  /** How many had gone through when each lesson was last tried. */
  const triedAfter = new Map<string, number>();
  for (let pass = 1; pass <= maxPasses && waiting.length > 0; pass += 1) {
    const stillWaiting: T[] = [];
    let wentThrough = false;
    for (const item of waiting) {
      if (pass > 1 && tryAgain && !tryAgain(item, lastRefusal.get(item.lessonId)!, applied.slice(triedAfter.get(item.lessonId) ?? 0).map((entry) => entry.item))) {
        stillWaiting.push(item);
        continue;
      }
      triedAfter.set(item.lessonId, applied.length);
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
