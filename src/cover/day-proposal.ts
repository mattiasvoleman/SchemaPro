import { isFeasible, type CoverTarget, type PersonDay, type PersonLesson } from './cover-rules';
import type { RankReason } from './cover-rank';

/**
 * "FÖRDELA DAGEN": one proposal for every open lesson of a day, which the
 * admin reviews, unticks and applies in one transaction.
 *
 * GREEDY, IN THE GATEWAY, NO ENGINE CHANGE. A day has tens of open lessons
 * and tens of candidates; every hard rule is monotone (cover-rules.ts), so any
 * subset of a valid proposal is valid and the admin can untick freely. A
 * CP-SAT model would need an engine endpoint, a contract change and a deploy
 * of a solver that does not redeploy on merge, for a problem this solves well
 * and a person reviews anyway.
 *
 *   1. every lesson's feasible candidates, against the day as it is;
 *   2. lessons in order of fewest feasible candidates, then start, then id
 *      (most constrained first);
 *   3. each takes the best-scoring candidate still feasible against the
 *      EVOLVING day: a pick becomes a lesson of theirs, so the next pick
 *      re-checks overlap, lunch and rest, and their week counter goes up by
 *      one, which lowers their next score;
 *   4. a lesson left with nobody tries ONE augmenting swap: a candidate c who
 *      would be feasible here if their earlier pick L′ went to another
 *      feasible c′ — accepted only if both remain feasible;
 *   5. what is left is NO_FEASIBLE_CANDIDATE (nobody could ever) or CONSUMED
 *      (somebody could, but was given another lesson).
 *
 * FÖRTUR FOR WHO ALREADY HAS THE GROUP. A group is better served by one
 * vikarie through the week than by a new one each time, so in step 3 whoever
 * stands as vikarie on other lessons of the same group that week (written, or
 * picked here) goes first, whatever the score, whoever is away. Never past a
 * better behörighet for the lesson, nor past a tier (a pool the school uses
 * last stays last), and not for who has asked to be free then, would go over
 * their target with it, may be out with their class at an activity or cannot
 * make it between the buildings: they stand where their score puts them. Of
 * several, the one with the most of the group's lessons, then the ranking.
 * Step 4 asks for the moved lesson in the same order. It can still take from
 * somebody a lesson that gave them the förtur on another, which then stands
 * without its ground: rare, and nothing is written wrong.
 *
 * A WEEK'S GROUPS ARE COUNTED AHEAD. The förtur binds a group to whoever gets
 * its first lesson, and a day alone weighs only that one: filling the gaps of
 * a day then gives one person most of the classes, which they keep all week.
 * So in a proposal for a week (`later` given) the ranking's week counter also
 * counts, for each candidate, the lessons not yet given out, today's and the
 * later days', of the groups they already have a lesson of: each lesson once,
 * the ones they stand on and the lesson at hand not among them. Only the order
 * is moved by it: the reasons of a row say the counter as it is. As a lesson is
 * given out, it does not move it to a lesser behörighet than would have had it,
 * nor past a wish, the target, an activity or the walk between sites: the first
 * by the counter as it is sets what whoever passes them must have, and among
 * those the counter with the lessons to come decides. That holds for each
 * choice, not for the proposal as a whole: somebody else taking one lesson can
 * leave the behörig one busy at another. "Fördela dagen" reads no later day and
 * is not moved.
 *
 * Deterministic: every tie breaks by id, so the same input is the same
 * proposal.
 *
 * PAIRS, NOT LESSONS. The board's unit is the (absence, lesson) pair: a
 * co-taught lesson whose two teachers are both away is two pairs of one
 * lesson. Everything here is keyed by the pair, and a person already given
 * one pair of a lesson is never feasible for another pair of it — the hard
 * rules skip the lesson's own id when they look for an overlap, so without
 * this the second pair would name the same person and the apply would fail
 * on SUBSTITUTE_ON_LESSON.
 *
 * "FÖRDELA VECKAN" is this, once per day in date order, with the picks of the
 * days before standing as lessons of theirs (`already`): they count in the
 * rest over the night, the teaching days of a week and the ranking's counters,
 * and no swap moves them. What a day does not see, the rows still to come, is
 * given to it as `later`.
 */

export interface ProposalLesson {
  lessonId: string;
  absenceId: string;
  /** The lesson's group: the förtur is counted per group, whoever is away. */
  studentGroupId: string;
  target: CoverTarget;
  /** Who may be asked at all (active teachers, the excluded left out). */
  candidates: readonly string[];
}

export interface ProposalDeps {
  day(userId: string): PersonDay | undefined;
  /** The lessons given to them on earlier days of the same proposal, which is written as one; none for a day alone. */
  already?(userId: string): readonly PersonLesson[];
  /** Lessons they may still say yes to (a question is out to them): lessons of theirs to the hard rules, and to nothing the ranking reads. */
  busy?(userId: string): readonly PersonLesson[];
  /** The lessons of the group that `userId` stands on as vikarie that week outside this day's picks: written, or picked on an earlier day. */
  held?(studentGroupId: string, userId: string): Iterable<string>;
  /** The open rows of the days after this one, in a proposal that decides them too; not given for a day alone. Given, the week counter counts ahead. */
  later?: readonly { lessonId: string; studentGroupId: string }[];
  /**
   * The score of `userId` for `lesson`, given the lessons already given to
   * them in this proposal (`picked`): their presence and counter move. `ahead`
   * are lessons still to come that the week counter counts as well.
   */
  score(
    lesson: ProposalLesson,
    userId: string,
    picked: readonly PersonLesson[],
    ahead?: number,
  ): { score: number; reasons: RankReason[]; week: number; tier?: number; level?: number };
}

export interface ProposalItem {
  lessonId: string;
  absenceId: string;
  userId: string;
  score: number;
  reasons: RankReason[];
}

export interface ProposalUnassigned {
  lessonId: string;
  absenceId: string;
  why: 'NO_FEASIBLE_CANDIDATE' | 'CONSUMED';
}

export interface DayProposal {
  items: ProposalItem[];
  unassigned: ProposalUnassigned[];
}

const asPick = (lesson: ProposalLesson): PersonLesson => ({
  id: lesson.target.id,
  date: lesson.target.date,
  start: lesson.target.start,
  end: lesson.target.end,
  status: 'SCHEDULED',
  studentGroupId: '',
  subjectId: '',
  roomId: lesson.target.roomId ?? null,
});

/** What the ranking says of somebody who gets no förtur: a wish to be free then, a target the lesson would take them over, maybe out with their class, or not there in time. */
const NO_FORTUR: ReadonlySet<RankReason['code']> = new Set(['PREFERS_FREE', 'FREE_DAY_WISH', 'OVER_TARGET', 'AT_EVENT', 'TRAVEL_TOO_SHORT']);
const refused = (reasons: readonly RankReason[]) => reasons.some((reason) => NO_FORTUR.has(reason.code));

/**
 * `reasons` with how many of the group's other lessons the person has that week. First, so that it is among the reasons a proposal's row shows; after them
 * when one of them says why no förtur was given, which has to be seen.
 */
export function withGroupCount(reasons: readonly RankReason[], count: number): RankReason[] {
  const rest = reasons.filter((reason) => reason.code !== 'HAS_GROUP_LESSONS');
  if (count === 0) return rest;
  const counted: RankReason = { code: 'HAS_GROUP_LESSONS', params: { count }, points: 0 };
  // Why no förtur was given goes first, then the count: a row shows its first three.
  const why = rest.filter((reason) => NO_FORTUR.has(reason.code));
  return [...why, counted, ...rest.filter((reason) => !NO_FORTUR.has(reason.code))];
}

/** The pair's key: a lesson with two absent teachers is two pairs. */
const keyOf = (lesson: { lessonId: string; absenceId: string }): string => `${lesson.lessonId}:${lesson.absenceId}`;

export function proposeDay(lessons: readonly ProposalLesson[], deps: ProposalDeps): DayProposal {
  const picks = new Map<string, ProposalLesson[]>();
  const alreadyOf = (userId: string) => deps.already?.(userId) ?? [];
  const pickedOf = (userId: string) => [...alreadyOf(userId), ...(picks.get(userId) ?? []).map(asPick)];
  /** Feasible against `picked`; never a second pair of a lesson this person already has. */
  const feasible = (lesson: ProposalLesson, userId: string, picked: readonly PersonLesson[]) => {
    const theirs = [...picked, ...(deps.busy?.(userId) ?? [])];
    if (theirs.some((pick) => pick.id === lesson.target.id)) return false;
    const day = deps.day(userId);
    return day !== undefined && isFeasible(day, lesson.target, theirs);
  };

  // The day as it is: with the days before it, as it would be had they been written.
  const initial = new Map(
    lessons.map((lesson) => [keyOf(lesson), lesson.candidates.filter((userId) => feasible(lesson, userId, alreadyOf(userId))).length]),
  );
  const order = [...lessons].sort(
    (a, b) =>
      initial.get(keyOf(a))! - initial.get(keyOf(b))! ||
      a.target.start - b.target.start ||
      a.lessonId.localeCompare(b.lessonId) ||
      a.absenceId.localeCompare(b.absenceId),
  );

  const assigned = new Map<string, string>();
  const unassigned: ProposalUnassigned[] = [];

  for (const lesson of order) {
    const best = preferred(lesson)[0];
    if (best) {
      give(best.userId, lesson);
      continue;
    }
    if (repair(lesson)) continue;
    unassigned.push({
      lessonId: lesson.lessonId,
      absenceId: lesson.absenceId,
      why: initial.get(keyOf(lesson))! === 0 ? 'NO_FEASIBLE_CANDIDATE' : 'CONSUMED',
    });
  }

  /** How many of the group's lessons besides this one `userId` has: outside the proposal, and picked in it. */
  function holds(lesson: ProposalLesson, userId: string): number {
    const ids = new Set(deps.held?.(lesson.studentGroupId, userId) ?? []);
    for (const entry of picks.get(userId) ?? []) if (entry.studentGroupId === lesson.studentGroupId) ids.add(entry.lessonId);
    ids.delete(lesson.lessonId);
    return ids.size;
  }

  /** The lessons not yet given out, per group, those of `without` not among them; empty for a day alone, which counts nothing ahead. */
  function stillOpen(...without: string[]): Map<string, Set<string>> {
    const open = new Map<string, Set<string>>();
    if (!deps.later) return open;
    const passed = new Set(unassigned.map(keyOf));
    const today = lessons.filter((row) => !assigned.has(keyOf(row)) && !passed.has(keyOf(row)));
    for (const row of [...today, ...deps.later]) {
      if (!without.includes(row.lessonId)) open.set(row.studentGroupId, (open.get(row.studentGroupId) ?? new Set<string>()).add(row.lessonId));
    }
    return open;
  }

  /** Of `open`, how many are of a group `userId` already has a lesson of: outside the proposal, or picked in it. */
  function aheadOf(open: ReadonlyMap<string, ReadonlySet<string>>, userId: string): number {
    let count = 0;
    for (const [studentGroupId, ids] of open) {
      // The ones they are on already are in their counter, and they cannot have them twice.
      const theirs = new Set(deps.held?.(studentGroupId, userId) ?? []);
      for (const entry of picks.get(userId) ?? []) if (entry.studentGroupId === studentGroupId) theirs.add(entry.lessonId);
      if (theirs.size > 0) count += [...ids].filter((id) => !theirs.has(id)).length;
    }
    return count;
  }

  /**
   * Who can take the lesson against the evolving day: the förtur first if there is one, then the ranking's own order with the lessons to come counted, except that
   * the first is never of a lesser behörighet than the ranking's first without them, nor has a reason against them that theirs has not. In step 4, `rescued` is the lesson the move makes room for.
   */
  function preferred(lesson: ProposalLesson, rescued?: ProposalLesson) {
    const open = stillOpen(lesson.lessonId, ...(rescued ? [rescued.lessonId] : []));
    const options = [...lesson.candidates]
      .sort()
      .filter((userId) => feasible(lesson, userId, pickedOf(userId)))
      .map((userId) => {
        const picked = pickedOf(userId);
        const ahead = aheadOf(open, userId);
        const counted = deps.score(lesson, userId, picked, ahead);
        return { userId, ...counted, asItIs: ahead > 0 ? deps.score(lesson, userId, picked) : counted };
      });
    // The ranking's own order: tier (a pool the school uses last), score, fewer covers this week, id.
    const ranked = (by: (option: (typeof options)[number]) => { score: number; week: number; tier?: number }) =>
      [...options].sort((a, b) => (by(a).tier ?? 0) - (by(b).tier ?? 0) || by(b).score - by(a).score || by(a).week - by(b).week || a.userId.localeCompare(b.userId));
    const counted = ranked((option) => option);
    const first = counted.filter((option) => (option.tier ?? 0) === (counted[0]?.tier ?? 0));
    const best = Math.max(0, ...first.map((option) => option.level ?? 0));
    const keeper = first
      .filter((option) => (option.level ?? 0) === best && !refused(option.reasons) && holds(lesson, option.userId) > 0)
      // A stable sort: equals stay in the ranking's order.
      .sort((a, b) => holds(lesson, b.userId) - holds(lesson, a.userId))[0];
    if (keeper) return [keeper, ...counted.filter((option) => option !== keeper)];
    // Who would have had it with nothing counted ahead: nobody of a lesser behörighet passes them for what is still to come. Nor does a later tier: both orders are by tier first.
    const plain = ranked((option) => option.asItIs)[0];
    // Nor does a wish, a target, an activity or the walk between sites give way to what is still to come: where theirs stands free of those, so must whoever passes them.
    const head = counted.find((option) => (option.level ?? 0) >= (plain?.level ?? 0) && (refused(plain!.reasons) || !refused(option.reasons)));
    return head ? [head, ...counted.filter((option) => option !== head)] : counted;
  }

  function give(userId: string, lesson: ProposalLesson): void {
    picks.set(userId, [...(picks.get(userId) ?? []), lesson]);
    assigned.set(keyOf(lesson), userId);
  }

  function take(userId: string, lesson: ProposalLesson): void {
    picks.set(
      userId,
      (picks.get(userId) ?? []).filter((entry) => keyOf(entry) !== keyOf(lesson)),
    );
    assigned.delete(keyOf(lesson));
  }

  function repair(lesson: ProposalLesson): boolean {
    for (const c of [...lesson.candidates].sort()) {
      for (const earlier of [...(picks.get(c) ?? [])].sort((a, b) => keyOf(a).localeCompare(keyOf(b)))) {
        const without = [...alreadyOf(c), ...(picks.get(c) ?? []).filter((entry) => keyOf(entry) !== keyOf(earlier)).map(asPick)];
        if (!feasible(lesson, c, without)) continue;
        for (const { userId: other } of preferred(earlier, lesson)) {
          if (other === c) continue;
          // The swap, then both checked against the state after it.
          take(c, earlier);
          give(other, earlier);
          give(c, lesson);
          const cOk = feasible(lesson, c, pickedOf(c).filter((pick) => pick.id !== lesson.target.id));
          const otherOk = feasible(earlier, other, pickedOf(other).filter((pick) => pick.id !== earlier.target.id));
          if (cOk && otherOk) return true;
          take(c, lesson);
          take(other, earlier);
          give(c, earlier);
        }
      }
    }
    return false;
  }

  const items: ProposalItem[] = [];
  for (const lesson of lessons) {
    const userId = assigned.get(keyOf(lesson));
    if (!userId) continue;
    const others = pickedOf(userId).filter((pick) => pick.id !== lesson.target.id);
    const scored = deps.score(lesson, userId, others);
    items.push({ lessonId: lesson.lessonId, absenceId: lesson.absenceId, userId, score: scored.score, reasons: withGroupCount(scored.reasons, holds(lesson, userId)) });
  }
  items.sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
  unassigned.sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
  return { items, unassigned };
}
