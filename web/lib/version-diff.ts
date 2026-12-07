import type { LessonRecurrence } from "@/lib/types";

/*
 * JÄMFÖRELSEN AV TVÅ SCHEMAN (E9): what one grundschema says that another does not, with a lesson that has moved shown as one that has moved.
 *
 * A version is a snapshot with no lesson ids (a restore lays every lesson again under a new one), except the band between the halves of a cut lesson (`id` and `splitOfId`, E6-2b del 3), which only
 * the reading of a cut below uses, so "the same lesson" is read off what a lesson IS:
 * its subject, its class, who teaches it, which weeks it runs, who else is in it. Two lessons that agree on all of that and stand at another day or clock
 * are one lesson that moved, and the diff says so in one line; a lesson that stands where it stood but has another teacher or room is one that changed.
 * What is left on either side is a lesson that is not on the other: added or removed. Pure, so that the dialog (lazy) and its tests read the same rule.
 */

/** What either side of a comparison says of a lesson: a snapshot (VersionLesson) and the grid on screen (MasterLesson) both have it. */
export interface DiffLesson {
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId?: string | null;
  roomId: string | null;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  /** On the tray: a lesson that occupies nothing, whose day and clock are only a memory. Absent is false (a snapshot from before the tray). */
  isParked?: boolean;
  recurrence?: LessonRecurrence;
  startDate?: string | null;
  endDate?: string | null;
  extraGroupIds?: string[];
  studentIds?: string[];
  /** A restore writes the lock and the exemptions too: a lesson that stands the same but is locked on one side only is not the same on both. Absent is not locked and none. */
  isLocked?: boolean;
  exemptFrom?: readonly string[];
  /** Who laid the lesson: Generera (true) or somebody by hand (false), which decides whether the next run keeps it. A restore writes it (g518 L-9). Absent is by hand. */
  isGenerated?: boolean;
  /** Generera wrote the lesson from a förläggning on its timplanspost, and writes it again. A restore writes it (g518 L-9). Absent is false. */
  fromPlacement?: boolean;
  /**
   * A version carries a lesson's own id when the lesson is in a band (VersionLesson.id) and, on a lesson that was cut from another, the id of the one it was cut from (`splitOfId`).
   * They are labels inside one version, followed on one side only, and neither decides what a lesson IS: two versions of one year give the same id to a lesson that stood through both (it is the year's row),
   * and that means nothing to the comparison. The grid on screen has its own `id` (MasterLesson.id,
   * the year's) and never a `splitOfId`, so it never says a lesson is a half; a version saved before the band was carried has neither: a cut then reads as one lesson shortened and another added, as it always did.
   */
  id?: string;
  splitOfId?: string | null;
}

/** What of a lesson that stands where it stood has changed. */
export type Aspect = "teacher" | "coTeacher" | "room" | "weeks" | "groups" | "pupils" | "locked" | "exempt" | "owner" | "placement";

export type DiffEntry<L extends DiffLesson = DiffLesson> =
  /** The same lesson at another day or clock, or on the tray or off it; `room` says whether the room is another one too. */
  | { kind: "moved"; from: L; to: L; room: boolean }
  /** The same lesson in the same place, with another teacher, room, weeks, class or pupils. */
  | { kind: "changed"; from: L; to: L; aspects: Aspect[] }
  | { kind: "added"; to: L }
  | { kind: "removed"; from: L }
  /** A lesson that `from` has whole and `to` has cut into halves (the band says they are halves of it): the first half first, in the order of their weeks. */
  | { kind: "split"; from: L; to: L[] }
  /** Halves that `from` has and `to` has put together again as one lesson. */
  | { kind: "merged"; from: L[]; to: L };

/** `HH:MM`, whether the clock came with seconds (PostgREST) or without. */
const clock = (time: string): string => time.slice(0, 5);

/** The first ten characters, and null for an absent or empty value: the way a restore reads a date. */
const day = (value: string | null | undefined): string => (value ? value.slice(0, 10) : "");

const sorted = (ids: readonly string[] | undefined): string => [...(ids ?? [])].sort().join(",");

/** Where a lesson stands. On the tray the day and the clock are a memory and not a place. */
export const placeOf = (lesson: DiffLesson): string => (lesson.isParked ? "tray" : `${lesson.dayOfWeek}|${clock(lesson.startTime)}|${clock(lesson.endTime)}`);

/** Which weeks it runs: absent is every week, as a restore reads it. */
const weeksOf = (lesson: DiffLesson): string => `${lesson.recurrence ?? "ALL_WEEKS"}|${day(lesson.startDate)}|${day(lesson.endDate)}`;

/** What the lesson is, whatever room and place it has. */
const whatOf = (lesson: DiffLesson): string =>
  [lesson.subjectId, lesson.studentGroupId, lesson.teacherId ?? "", lesson.coTeacherId ?? "", weeksOf(lesson), sorted(lesson.extraGroupIds), sorted(lesson.studentIds)].join("#");

/** Everything a restore writes: every field a version carries (src/calendar/schedule-versions.service.ts, VersionLesson). */
const wholeOf = (lesson: DiffLesson): string =>
  `${whatOf(lesson)}#${lesson.roomId ?? ""}#${placeOf(lesson)}#${lesson.isLocked ? "locked" : ""}#${sorted(lesson.exemptFrom)}#${lesson.isGenerated ? "generated" : ""}#${lesson.fromPlacement ? "placed" : ""}`;

/** The lessons' own order, so that two runs over the same schedules pair the same lessons: by place, then by what they are. */
const inOrder = <L extends DiffLesson>(lessons: L[]): L[] => [...lessons].sort((a, b) => (placeOf(a) + whatOf(a)).localeCompare(placeOf(b) + whatOf(b)));

/** How many lessons stand in each exact way. */
function counted(lessons: readonly DiffLesson[]): Map<string, number> {
  const stands = new Map<string, number>();
  for (const lesson of lessons) stands.set(wholeOf(lesson), (stands.get(wholeOf(lesson)) ?? 0) + 1);
  return stands;
}

/** The lessons of `side` that the other side has no identical lesson for, counted: two lessons that are alike are two, and one of them gone is one removed. */
function unmatched<L extends DiffLesson>(side: L[], other: readonly DiffLesson[]): L[] {
  const left = counted(other);
  return side.filter((lesson) => {
    const key = wholeOf(lesson);
    const n = left.get(key) ?? 0;
    if (n > 0) left.set(key, n - 1);
    return n === 0;
  });
}

/**
 * Which lesson of `right` each lesson of `left` is, as many pairs as there can be. Two lessons may be paired when they are the same lesson at another place
 * (`whatOf`) or stand in the same place as the same subject and class (`placeOf`, something else changed). A greedy pass over one kind of pair and then the
 * other pairs lessons that a better choice would have kept apart: with Mon and Tue of one lesson on one side, and the Monday one with another teacher and a
 * Wednesday one on the other, taking "Monday to Wednesday" first leaves "Tuesday removed" and "Monday with the new teacher added", a move that did not
 * happen and a line too many. So a lesson that finds its partner taken asks the holder to take another (an augmenting path, per subject and class, where a
 * group is a handful of lessons), and the pairs that come out are as many as the lessons allow. Each lesson prefers, in this order: the same lesson in the
 * same place (another room), the same lesson elsewhere (moved), the same place with something else changed; and a free partner before one that is taken.
 */
function pairUp<L extends DiffLesson>(left: L[], right: L[]): Map<L, L> {
  // What a lesson is and where it stands, read once: a school with one subject in one class a hundred times over asks for them a million times otherwise.
  const keys = new Map<L, { what: string; place: string; group: string }>();
  for (const lesson of [...left, ...right]) keys.set(lesson, { what: whatOf(lesson), place: placeOf(lesson), group: `${lesson.subjectId}#${lesson.studentGroupId}` });
  const byWhat = new Map<string, L[]>();
  const byPlace = new Map<string, L[]>();
  for (const lesson of right) {
    const key = keys.get(lesson)!;
    byWhat.set(key.what, [...(byWhat.get(key.what) ?? []), lesson]);
    byPlace.set(`${key.group}|${key.place}`, [...(byPlace.get(`${key.group}|${key.place}`) ?? []), lesson]);
  }
  const partnerOf = new Map<L, L>();
  const holderOf = new Map<L, L>();
  const candidates = (lesson: L): L[] => {
    const key = keys.get(lesson)!;
    const same = byWhat.get(key.what) ?? [];
    return [
      ...same.filter((other) => keys.get(other)!.place === key.place),
      ...same.filter((other) => keys.get(other)!.place !== key.place),
      ...(byPlace.get(`${key.group}|${key.place}`) ?? []).filter((other) => keys.get(other)!.what !== key.what),
    ];
  };
  const hold = (lesson: L, other: L) => {
    holderOf.set(other, lesson);
    partnerOf.set(lesson, other);
  };
  const find = (lesson: L, tried: Set<L>): boolean => {
    const options = candidates(lesson);
    const free = options.find((other) => !holderOf.has(other));
    if (free) {
      hold(lesson, free);
      return true;
    }
    for (const other of options) {
      if (tried.has(other)) continue;
      tried.add(other);
      if (find(holderOf.get(other)!, tried)) {
        hold(lesson, other);
        return true;
      }
    }
    return false;
  };
  for (const lesson of left) find(lesson, new Set());
  return partnerOf;
}

/** What two lessons of one place differ in, apart from where they stand. */
export const aspectsOf = (from: DiffLesson, to: DiffLesson): Aspect[] => {
  const found: Aspect[] = [];
  if ((from.teacherId ?? "") !== (to.teacherId ?? "")) found.push("teacher");
  if ((from.coTeacherId ?? "") !== (to.coTeacherId ?? "")) found.push("coTeacher");
  if ((from.roomId ?? "") !== (to.roomId ?? "")) found.push("room");
  if (weeksOf(from) !== weeksOf(to)) found.push("weeks");
  if (sorted(from.extraGroupIds) !== sorted(to.extraGroupIds)) found.push("groups");
  if (sorted(from.studentIds) !== sorted(to.studentIds)) found.push("pupils");
  if (Boolean(from.isLocked) !== Boolean(to.isLocked)) found.push("locked");
  if (sorted(from.exemptFrom) !== sorted(to.exemptFrom)) found.push("exempt");
  if (Boolean(from.isGenerated) !== Boolean(to.isGenerated)) found.push("owner");
  if (Boolean(from.fromPlacement) !== Boolean(to.fromPlacement)) found.push("placement");
  return found;
};

/**
 * What `to` says that `from` does not. Lessons that stand the same on both sides are not in it. The rest are paired as far as they can be (`pairUp`: the most
 * pairs there can be, and a lesson is in one entry only), and a pair is
 *   1. the same lesson (what it is) at another place: `moved` (and `room` when its room is another too), or in the same place with only another room: `changed`;
 *   2. the same class and subject in the same place with something else changed: `changed`, with what.
 * What is not paired is `removed` (only in `from`) and `added` (only in `to`).
 */
export function diffLessons<L extends DiffLesson>(from: readonly L[], to: readonly L[]): DiffEntry<L>[] {
  const unmatchedFrom = inOrder(unmatched([...from], to));
  const unmatchedTo = inOrder(unmatched([...to], from));
  // A cut is found among what is left of each side BEFORE the pairing, so that which half the pairing would have taken for the whole (it takes the first that fits: by teacher id, say) decides nothing.
  const splits = cutsOf(unmatchedFrom, unmatchedTo);
  const afterSplits = { from: unmatchedFrom.filter((lesson) => !splits.some((cut) => cut.whole === lesson)), to: unmatchedTo.filter((lesson) => !splits.some((cut) => cut.halves.includes(lesson))) };
  const joins = cutsOf(afterSplits.to, afterSplits.from);
  const onlyFrom = afterSplits.from.filter((lesson) => !joins.some((cut) => cut.halves.includes(lesson)));
  const onlyTo = afterSplits.to.filter((lesson) => !joins.some((cut) => cut.whole === lesson));
  const partnerOf = pairUp(onlyFrom, onlyTo);
  const sameLesson: DiffEntry<L>[] = [];
  const inPlace: DiffEntry<L>[] = [];
  const paired = new Set<L>();
  for (const a of onlyFrom) {
    const b = partnerOf.get(a);
    if (!b) continue;
    paired.add(b);
    if (whatOf(a) !== whatOf(b)) inPlace.push({ kind: "changed", from: a, to: b, aspects: aspectsOf(a, b) });
    else sameLesson.push(placeOf(a) !== placeOf(b) ? { kind: "moved", from: a, to: b, room: (a.roomId ?? "") !== (b.roomId ?? "") } : { kind: "changed", from: a, to: b, aspects: aspectsOf(a, b) });
  }
  const removed = onlyFrom.filter((lesson) => !partnerOf.has(lesson));
  const added = onlyTo.filter((lesson) => !paired.has(lesson));
  const cuts: DiffEntry<L>[] = [
    ...splits.map((cut): DiffEntry<L> => ({ kind: "split", from: cut.whole, to: cut.halves })),
    ...joins.map((cut): DiffEntry<L> => ({ kind: "merged", from: cut.halves, to: cut.whole })),
  ];
  return [...sameLesson, ...inPlace, ...cuts, ...removed.map((lesson): DiffEntry<L> => ({ kind: "removed", from: lesson })), ...added.map((lesson): DiffEntry<L> => ({ kind: "added", to: lesson }))];
}

/** The first day a lesson runs, as a string to order by: a lesson with none begins with the year. */
const beginsOn = (lesson: DiffLesson): string => day(lesson.startDate);

/** The day after a day (`YYYY-MM-DD`), or null for a value that is no date: the first day of the half that follows a half ending on it. */
const dayAfter = (value: string): string | null => {
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isNaN(time) ? null : new Date(time + 86_400_000).toISOString().slice(0, 10);
};

/**
 * The cuts among `parts` of a lesson that `wholes` has whole (E6-2b del 3): the lessons whose band leads to one lesson (a half cut from it, and a half cut from that, of its class and subject), and
 * a lesson of `wholes` that is that first half with the weeks of all of them. A cut is one entry that says it is a cut, and not a lesson shortened and another added. What the halves are, it
 * says in what a restore reads (restore-halves.ts): they follow on day by day in ONE parity, from the first day of the whole to its last, so that nothing in the weeks is left to be told
 * (a half that runs another parity, a gap, or weeks past the whole's, is a change of weeks as well and reads as one: changed and added). The first half is the whole in everything but its weeks (the
 * later halves may be anything, and the entry says what), so that a first half with another teacher is a change and a new lesson, as it was. A band is followed on one side only: the ids are
 * labels inside a version. Halves cut from a lesson that is not among the parts (it stands the same on both sides) are halves of one lesson as well: see `chains`.
 */
function cutsOf<L extends DiffLesson>(wholes: readonly L[], parts: readonly L[]): { whole: L; halves: L[] }[] {
  if (!parts.some((part) => part.splitOfId)) return [];
  const byId = new Map<string, L>();
  for (const part of parts) if (part.id) byId.set(part.id, part);
  /** The lesson a half was cut from, when it stands among the parts and has the half's class and subject. */
  const parentOf = (part: L): L | undefined => {
    const parent = part.splitOfId ? byId.get(part.splitOfId) : undefined;
    return parent && parent !== part && parent.subjectId === part.subjectId && parent.studentGroupId === part.studentGroupId ? parent : undefined;
  };
  /** The lesson the bands lead to; none for a ring of bands (no lesson is the first). */
  const rootOf = (part: L): L | null => {
    const seen = new Set<L>();
    for (let at: L = part; !seen.has(at); ) {
      seen.add(at);
      const up = parentOf(at);
      if (!up) return at;
      at = up;
    }
    return null;
  };
  /**
   * The lessons that are halves of one lesson, by the root the bands lead to. A root that was cut from a lesson that is not among the parts (it is the same on both sides, and so left out of
   * them) is not alone: the lessons cut from that lesson, of its class and subject, are halves of one lesson too (a lesson cut in three at once has two halves cut from the first, and when only
   * those two are put together, or told apart, the first stands the same on both sides and the bands of the two lead to it and to nothing else).
   */
  const chains = new Map<L | string, L[]>();
  for (const part of parts) {
    const root = rootOf(part);
    if (!root) continue;
    const key = root.splitOfId && !byId.has(root.splitOfId) ? `${root.splitOfId}|${root.subjectId}|${root.studentGroupId}` : root;
    chains.set(key, [...(chains.get(key) ?? []), part]);
  }
  const taken = new Set<L>();
  const cuts: { whole: L; halves: L[] }[] = [];
  for (const [key, chain] of chains) {
    if (chain.length < 2) continue;
    const halves = [...chain].sort((a, b) => beginsOn(a).localeCompare(beginsOn(b)));
    // The first half is the root the bands lead to; among lessons cut from one that is not here it is the one that begins first.
    const root = typeof key === "string" ? halves[0]! : key;
    const last = halves[halves.length - 1]!;
    const parity = root.recurrence ?? "ALL_WEEKS";
    const follows = halves.every((half, index) => (half.recurrence ?? "ALL_WEEKS") === parity && (index === 0 || dayAfter(day(halves[index - 1]!.endDate)) === day(half.startDate)));
    if (halves[0] !== root || !follows) continue;
    const whole = wholes.find(
      (lesson) =>
        !taken.has(lesson) &&
        lesson.subjectId === root.subjectId &&
        lesson.studentGroupId === root.studentGroupId &&
        (lesson.recurrence ?? "ALL_WEEKS") === parity &&
        day(lesson.startDate) === day(root.startDate) &&
        day(lesson.endDate) === day(last.endDate) &&
        placeOf(lesson) === placeOf(root) &&
        aspectsOf(lesson, root).every((aspect) => aspect === "weeks"),
    );
    if (!whole) continue;
    taken.add(whole);
    cuts.push({ whole, halves });
  }
  return cuts;
}

/** How many entries of each kind. */
export function countsOf(entries: readonly DiffEntry[]): Record<DiffEntry["kind"], number> {
  const counts = { moved: 0, split: 0, merged: 0, changed: 0, added: 0, removed: 0 };
  for (const entry of entries) counts[entry.kind] += 1;
  return counts;
}

/** The class an entry is about: the lesson's own, on whichever side it stands. */
export const classOf = (entry: DiffEntry): string =>
  (entry.kind === "removed" ? entry.from : entry.kind === "split" ? entry.to[0]! : entry.to).studentGroupId;

/** The order the kinds are read in within a class: what moved, what changed, what came, what went. */
export const KIND_ORDER: ReadonlyArray<DiffEntry["kind"]> = ["moved", "split", "merged", "changed", "added", "removed"];
