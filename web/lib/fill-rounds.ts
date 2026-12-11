import type { TrayBrick } from "@/lib/board-tray";

/*
 * PÅFYLLNINGEN ÖVER MER ÄN ETT FÖRSLAG (E7c): a proposal, and the Ta in of it, hold at most FILL_MAX_BRICKS bricks, and a school with groups has more than that in one
 * year. The whole school and a year are therefore filled in rounds: each round a proposal, a version and a Ta in of its own, taken one year at a time with the
 * highest first (M10 laid 639 of 724 so, against 636 lowest first, with the changeover time counted).
 *
 * A round is a set of classes and groups, not of bricks: the bricks are numbered by their place among a post's bricks, and a Ta in renumbers what is left, while a
 * class keeps its id. What a round asks is read from the tray as it stands when it is asked.
 */

export interface FillRound {
  /** The year of the round's classes; null for groups with no year of their own, which come last. */
  grade: number | null;
  groupIds: string[];
  /** How many bricks the round had to lay when it was planned. */
  count: number;
}

type Groups = ReadonlyMap<string, { name: string; gradeLevel?: number | null }>;

/** The rounds of these bricks: year by year, the highest first, classes in name order, never two years in one round, at most `cap` bricks a round. */
export function planRounds(bricks: readonly TrayBrick[], groupById: Groups, cap: number): FillRound[] {
  const counts = new Map<string, number>();
  for (const brick of bricks) counts.set(brick.studentGroupId, (counts.get(brick.studentGroupId) ?? 0) + 1);
  const gradeOf = (id: string): number | null => groupById.get(id)?.gradeLevel ?? null;
  const nameOf = (id: string): string => groupById.get(id)?.name ?? "";
  const groups = [...counts.keys()].sort((a, b) => (gradeOf(b) ?? -Infinity) - (gradeOf(a) ?? -Infinity) || nameOf(a).localeCompare(nameOf(b), "sv") || a.localeCompare(b));
  const rounds: FillRound[] = [];
  /** Whether the last round may take another class: not one that is a part of a class too big for a round. */
  let open = false;
  for (const id of groups) {
    const grade = gradeOf(id);
    let rest = counts.get(id)!;
    const last = rounds.at(-1);
    if (open && last && last.grade === grade && last.count + rest <= cap) {
      last.groupIds.push(id);
      last.count += rest;
      continue;
    }
    // A class with more bricks than a round holds takes rounds of its own.
    open = rest <= cap;
    for (; rest > 0; rest -= cap) rounds.push({ grade, groupIds: [id], count: Math.min(cap, rest) });
  }
  return rounds;
}

/**
 * The bricks a round asks now: those of its classes that can be laid, never more than a proposal holds. A class over the cap has rounds of its own, and each goes on
 * past the `passed` first of what is left of it, which earlier rounds asked and could not lay.
 */
export function bricksOfRound(round: FillRound, bricks: readonly TrayBrick[], cap: number, passed = 0): TrayBrick[] {
  const groups = new Set(round.groupIds);
  return bricks.filter((brick) => groups.has(brick.studentGroupId)).slice(passed, passed + cap);
}
