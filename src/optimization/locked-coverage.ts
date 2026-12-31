import type { RecurrenceWindow } from '../calendar/lesson-recurrence';
import { isSharedInto } from '../common/lesson-posts';

/*
 * Which of a requirement's lessons the hand-placed ones already answer.
 *
 * The proxy subtracts every preserved lesson that covers a requirement's weeks
 * (coversDemand in optimization-proxy.service.ts) from what it asks the engine
 * to place. With one length per requirement that is a count: each covering
 * lock cancels one lesson, whatever its own length. With lektionslängder it is
 * a question of WHICH lesson — a locked 80 of idrott 1 × 80 + 1 × 40 leaves
 * the 40 to place, not the 80 — so the subtraction is over lengths:
 *
 *  1. Exact matches first. A locked 40 cancels a 40, and nothing a later rule
 *     decides can take that 40 away from it.
 *  2. Every other lock, longest first, cancels the NEAREST remaining length;
 *     on a tie, the SHORTER one. Nearest keeps the week's error as small as
 *     one lock allows, and it can go EITHER way: a locked 70 on 1 × 80 +
 *     1 × 40 cancels the 80 (10 away, not 30), so the week holds 70 + 40 =
 *     110 of 120 — exactly as a locked 45 on a uniform 3 × 60 already leaves
 *     the week 15 short today. Only the tie is decided toward over-delivery
 *     (a locked 60 on 80 + 40 cancels the 40: 140, not 100), the direction
 *     the proxy's coverage paragraph prefers to a lesson quietly missing. A
 *     lock whose length matches none of the requirement's is the
 *     administrator's own placement; the timetable shows its minutes.
 *  3. A lock beyond the demand cancels nothing; the remainder never goes below
 *     empty.
 *
 * For a uniform requirement every rule above reduces to today's: one length,
 * so each covering lock cancels one lesson whatever it lasts. The answer is
 * the remaining lengths, longest first.
 */
export function coverLockedLessons(
  lengths: readonly number[],
  lockedMinutes: readonly number[],
): number[] {
  const remaining = [...lengths].sort((a, b) => b - a);
  const unmatched: number[] = [];
  for (const minutes of lockedMinutes) {
    const at = remaining.indexOf(minutes);
    if (at >= 0) remaining.splice(at, 1);
    else unmatched.push(minutes);
  }
  for (const minutes of unmatched.sort((a, b) => b - a)) {
    if (remaining.length === 0) break;
    let best = 0;
    for (let i = 1; i < remaining.length; i += 1) {
      const distance = Math.abs(remaining[i]! - minutes);
      const bestDistance = Math.abs(remaining[best]! - minutes);
      // Longest first, so a later index is never longer: a tie moves to it.
      if (distance <= bestDistance) best = i;
    }
    remaining.splice(best, 1);
  }
  return remaining;
}

/** One lesson of a shared post and its teacher (src/common/lesson-shares.ts). */
export interface TaughtLesson {
  minutes: number;
  teacherId: string | null;
}

/**
 * Delade lektioner: which of a SHARED post's lessons the hand-placed ones
 * already answer, each with its teacher. Asked only of a post with shares —
 * every other post is coverLockedLessons above, call for call — because on a
 * shared post a locked lesson is somebody's: Bo's own locked 60 answers Bo's
 * 60, not Anna's, and the lesson left to place is then one of hers.
 *
 *  1. A lock taught by one of the post's teachers at one of that teacher's
 *     lengths cancels that lesson first.
 *  2. Every other lock — taught by somebody the post does not name, or at a
 *     length its teacher has none of — falls to the length rule above, exact
 *     match first and then the nearest (a tie toward the shorter), over the
 *     lessons still left; within a length the first in the post's order,
 *     the huvudlärare's before the shares', since a lesson the school placed
 *     by hand with another teacher is most likely one the lead would have had.
 *  3. A lock beyond the demand cancels nothing.
 *
 * The answer keeps the post's order: longest first, the lead's before each
 * share's within a length — lessonTeachersOf's, the engine's lessonTeacherIds.
 */
export function coverLockedSharedLessons(
  lessons: readonly TaughtLesson[],
  locked: readonly TaughtLesson[],
): TaughtLesson[] {
  const remaining = [...lessons];
  const unmatched: TaughtLesson[] = [];
  for (const lock of locked) {
    const at = remaining.findIndex((lesson) => lesson.minutes === lock.minutes && lesson.teacherId === lock.teacherId);
    if (at >= 0) remaining.splice(at, 1);
    else unmatched.push(lock);
  }
  const later: TaughtLesson[] = [];
  for (const lock of unmatched) {
    const at = remaining.findIndex((lesson) => lesson.minutes === lock.minutes);
    if (at >= 0) remaining.splice(at, 1);
    else later.push(lock);
  }
  for (const lock of later.sort((a, b) => b.minutes - a.minutes)) {
    if (remaining.length === 0) break;
    // The nearest length, a tie toward the shorter, as coverLockedLessons;
    // then that length's first lesson in the post's order.
    let best = remaining[0]!.minutes;
    for (const lesson of remaining) {
      const distance = Math.abs(lesson.minutes - lock.minutes);
      const bestDistance = Math.abs(best - lock.minutes);
      if (distance < bestDistance || (distance === bestDistance && lesson.minutes < best)) best = lesson.minutes;
    }
    remaining.splice(
      remaining.findIndex((lesson) => lesson.minutes === best),
      1,
    );
  }
  return remaining;
}

/**
 * How much of the weekly demand is already placed by hand.
 *
 * Only a lesson that is there for every week the requirement is can cancel
 * one of its lessons a week. The engine places each lesson of a requirement
 * once, for every week the requirement runs, so whatever is subtracted here
 * is subtracted from all of them alike — there is no way to say "one lesson,
 * but only on odd ones". That leaves only the
 * choice of which way to be wrong, and the two directions are not
 * symmetric.
 *
 * Counting a lesson that is absent for part of the requirement
 * under-delivers, invisibly: lessonsPerWeek 2 with one locked odd-week
 * lesson sends 1 to the solver, and the class quietly gets one lesson on
 * even weeks for the rest of the year while the timplan says two. Nothing
 * on any screen says so. Not counting it over-delivers: an extra lesson on
 * odd weeks, sitting on the timetable in front of the administrator, who
 * can unlock or remove it. That costs packing room and not correctness —
 * the preserved lesson is forwarded as a fixed placement either way, so its
 * slot stays blocked in every week, and what the engine adds carries the
 * requirement's own window.
 *
 * So this test is a covering test, and everything it cannot be sure of
 * falls on the visible side: equal recurrence, and a date window enclosing
 * the requirement's. Equal rather than covering recurrences on purpose —
 * an ALL_WEEKS lesson does cover an ODD_WEEKS requirement, and counting it
 * would buy one lesson of packing room in exchange for a second comparison
 * that has to stay right forever. Equality also keeps a recurrence added to
 * the enum later on the safe side without this line being touched: two
 * lessons with the same recurrence run the same weeks whatever it is, and
 * anything unequal is simply not counted. calendar/lesson-recurrence.ts
 * reads a missing recurrence as ALL_WEEKS because there the wrong guess
 * would drop half a school's lessons; here the wrong guess would hide them,
 * so an absent column on either side counts for nothing.
 */
export function lockCoversDemand(lesson: RecurrenceWindow, requirement: RecurrenceWindow): boolean {
  if (!lesson.recurrence || !requirement.recurrence) return false;
  if (lesson.recurrence !== requirement.recurrence) return false;

  // Both columns are `@db.Date`, so both sides arrive at midnight UTC and
  // compare as plain instants. A null bound is the open one — "from the
  // start of the year", "until it ends" — so it encloses whatever the
  // requirement asks for, while a bound on the lesson and none on the
  // requirement encloses nothing: the requirement outlives the lesson.
  if (
    lesson.startDate &&
    (!requirement.startDate || lesson.startDate > requirement.startDate)
  ) {
    return false;
  }
  if (
    lesson.endDate &&
    (!requirement.endDate || lesson.endDate < requirement.endDate)
  ) {
    return false;
  }
  return true;
}

/**
 * What coveringLessons calls two lessons of one kind: the same length and the same teacher. One function for the tray, the week of förläggningar and Generera, which read
 * the lessons in different orders and have to say the same (g566b: two copies of this text could part, and no test of either caller would have said so).
 */
export const lessonKindOf = (minutes: number, teacherId: string | null): string => `${minutes}|${teacherId ?? ''}`;

/**
 * A lesson cut from a week is two lessons that are one (E6-2, lesson-split.service.ts): their weeks follow on from each other (the first ends the day before
 * the second begins), and between them they run every week the lesson ran. Each half alone does not enclose the post's weeks (lockCoversDemand), so the post
 * read as if its lock had gone: the week of förläggningar and the tray said "one more to place", and Generera sent the lesson to the engine again beside the
 * two halves it keeps, so a class got one lesson a week more than its timplan says, every week.
 *
 * What answers the post is a lesson that encloses its weeks alone, as before, and one lesson (the first) for each chain of lessons of the same recurrence
 * whose windows follow on from each other and together enclose them. A chain that does not enclose them counts for nothing, as one lesson that does not always
 * has: a gap is a week the class has no lesson.
 *
 * THE LENGTHS MAY DIFFER. A lesson is cut to be changed from a week, and its length is one of the things a school changes (60 minutes, 40 from January). A lock
 * answers one of the post's lessons whatever its length (coverLockedLessons: the nearest), so a chain does too, with the first half's length: counted as no lock
 * at all, a half of another length would have been a whole lesson more, every week. The shorter half's missing minutes are the timplan's to say (it counts each
 * half's own weeks), not this. The chains whose halves are all of one kind (`kindOf`: the length and the teacher) are found first and the mixed ones after
 * them, so that two lessons cut at the same week keep each its own halves; and when a half leads nowhere the next is tried. The answer does not depend on the
 * order the lessons are read in: the tray, the week of förläggningar and Generera read them in different orders, and have to say the same. The teacher is the
 * first half's: a post taught by one teacher takes none into account, and a shared post that changes teacher from a week is judged by the half that begins first.
 */
export function coveringLessons<T extends RecurrenceWindow>(
  lessons: readonly T[],
  requirement: RecurrenceWindow,
  kindOf: (lesson: T) => string,
): T[] {
  return coveringGroups(lessons, requirement, kindOf).map((group) => group[0]!);
}

/**
 * coveringLessons with the lessons each answer is made of: a lesson that encloses the post's weeks alone is a group of one, and a chain of halves is the group of its halves, the first
 * half first (the one coveringLessons answers with). Håll resten needs the halves: a half held while the other is let go would be a lesson that runs only part of the year (held-lessons.ts).
 * In coveringLessons' order: the lessons that stand alone, then the chains.
 */
export function coveringGroups<T extends RecurrenceWindow>(
  lessons: readonly T[],
  requirement: RecurrenceWindow,
  kindOf: (lesson: T) => string,
): T[][] {
  const DAY = 86_400_000;
  const alone = lessons.filter((lesson) => lockCoversDemand(lesson, requirement));
  // Only a lesson of the post's own recurrence can be part of a chain that covers it (lockCoversDemand compares them). From the earliest first day, and then
  // by everything that tells two lessons apart here, so that lessons that are equal in it are the only ones whose order is the caller's.
  const from = (lesson: T): number => lesson.startDate?.getTime() ?? -Infinity;
  const until = (lesson: T): number => lesson.endDate?.getTime() ?? Infinity;
  const inOrder = (a: T, b: T): number => {
    if (from(a) !== from(b)) return from(a) < from(b) ? -1 : 1;
    if (until(a) !== until(b)) return until(a) < until(b) ? -1 : 1;
    return kindOf(a) < kindOf(b) ? -1 : kindOf(a) > kindOf(b) ? 1 : 0;
  };
  // A window that ends before it begins runs no week (POST and PATCH refuse it now, and a row stored before that may still hold one), so it is no half of anything. Left in, it
  // could be followed by itself or by a ring of such lessons, and the search below would not end: "every step begins later than the one before" holds only for windows that run.
  const runsAWeek = (lesson: T): boolean => !(lesson.startDate && lesson.endDate && lesson.endDate < lesson.startDate);
  const rest = lessons
    .filter((lesson) => lesson.recurrence && lesson.recurrence === requirement.recurrence && !alone.includes(lesson) && runsAWeek(lesson))
    .sort(inOrder);
  const used = new Set<T>();
  // The halves the search has found lead nowhere in this pass. `used` only grows, so what led nowhere still leads nowhere; and what is asked of a half does not depend on which first half
  // the search came from (every first half that is tried begins no later than the post). Each is tried once and not once for every path that reaches it: n halves to a week
  // cut at k weeks were n to the k-1 paths when the chain stops short of the post (ten lessons cut at six weeks: two seconds; at eight: minutes).
  let dead = new Set<T>();
  /** The chain that goes on from `last` to the end of the post's weeks, through lessons no other chain has, or null. Every step begins later than the one before (a window that runs: runsAWeek), so it ends. */
  const chainFrom = (first: T, last: T, chain: readonly T[], oneKind: boolean): readonly T[] | null => {
    if (lockCoversDemand({ recurrence: first.recurrence, startDate: first.startDate, endDate: last.endDate }, requirement)) return chain;
    const end = last.endDate;
    if (!end) {
      dead.add(last);
      return null;
    }
    const follows = rest.filter((other) => !used.has(other) && other.startDate?.getTime() === end.getTime() + DAY);
    const same = follows.filter((other) => kindOf(other) === kindOf(last));
    for (const next of oneKind ? same : [...same, ...follows.filter((other) => kindOf(other) !== kindOf(last))]) {
      if (dead.has(next)) continue;
      const found = chainFrom(first, next, [...chain, next], oneKind);
      if (found) return found;
    }
    dead.add(last);
    return null;
  };
  const joined: T[][] = [];
  for (const oneKind of [true, false]) {
    dead = new Set<T>();
    for (const first of rest) {
      // A chain that begins after the post's first week does not enclose it, however it goes on.
      if (used.has(first) || (first.startDate && (!requirement.startDate || first.startDate > requirement.startDate))) continue;
      const chain = chainFrom(first, first, [first], oneKind);
      if (!chain) continue;
      for (const lesson of chain) used.add(lesson);
      joined.push([...chain]);
    }
  }
  return [...alone.map((lesson) => [lesson]), ...joined];
}

/**
 * Samläsning: the lessons looked for under a post that may HOLD IT BACK — its own class's, and another class's only where it answers the post (coveringGroups:
 * the weeks and periods; the length and, on a shared post, the teacher only decide which of the post's lessons it answers, so it answers one all the same). A
 * lesson of another class that answers nothing of the post (odd weeks, part of the year) is no locked day of its ämnesfördelning and no laid lesson of its
 * block: held against them it stopped a run that went before, and the sentence named only the post, under which that class does not see the lesson.
 */
export function answeringOrOwn<T extends RecurrenceWindow & { studentGroupId: string }>(
  lessons: readonly T[],
  post: RecurrenceWindow & { studentGroupId: string },
  kindOf: (lesson: T) => string,
): T[] {
  const answered = new Set(coveringGroups(lessons, post, kindOf).flat());
  return lessons.filter((lesson) => !isSharedInto(lesson, post) || answered.has(lesson));
}
