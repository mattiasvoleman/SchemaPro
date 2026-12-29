/*
 * TWO COPIES, ONE TEXT: web/lib/fill-rounds.ts (the dialog) and src/board-fill/fill-rounds.ts (the gateway and the measurement). The order a school's bricks are taken in is
 * the same wherever it is taken (F1), but the web is built from web/ alone and the API's image from src/ alone, so neither can import the other. Change both:
 * src/board-fill/fill-order.spec.ts falls while they differ.
 */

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

/** What the rounds read of a brick. The tray's own bricks have it all, on both sides (TrayBrick), and come back as what they were. */
export interface RoundBrick {
  studentGroupId: string;
  blockId: string | null;
  /** The card the fill lays a brick of a parallel block in; absent on a brick it cannot lay as one, and on every brick of no block. */
  card?: number;
}

type Groups = ReadonlyMap<string, { name: string; gradeLevel?: number | null }>;

export interface GradeSpan {
  min: number;
  max: number;
}

/** The years a group's pupils are in: what the gateway sent with the tray (a teaching group's members' classes), or the group's own year from a gateway that sends none. */
export function spanOfGroup(sent: GradeSpan | null | undefined, own: number | null | undefined): GradeSpan | null {
  if (sent !== undefined) return sent;
  return own === null || own === undefined ? null : { min: own, max: own };
}

/** Whether a fill of the year asks the group, as the gateway's GRADE does: its pupils' years hold the year. */
export function holdsYear(span: GradeSpan | null | undefined, year: number): boolean {
  return span !== null && span !== undefined && span.min <= year && year <= span.max;
}

/** The groups a parallel block's cards join, as one unit each (a block is never split between rounds: the gateway lays it whole or not at all). */
function unitsOf(bricks: readonly RoundBrick[]): Map<string, string> {
  const root = new Map<string, string>();
  const find = (id: string): string => {
    const parent = root.get(id) ?? id;
    return parent === id ? id : find(parent);
  };
  const first = new Map<string, string>();
  for (const brick of bricks) {
    if (brick.card === undefined || brick.blockId === null) continue;
    const other = first.get(brick.blockId);
    if (other === undefined) first.set(brick.blockId, brick.studentGroupId);
    else root.set(find(brick.studentGroupId), find(other));
  }
  return new Map(bricks.map((brick) => [brick.studentGroupId, find(brick.studentGroupId)]));
}

/**
 * The rounds of these bricks: year by year, the highest first, classes in name order, never two years in one round, at most `cap` bricks a round. The groups of a
 * parallel block's cards go as one, in the year of the highest of them.
 */
export function planRounds(bricks: readonly RoundBrick[], groupById: Groups, cap: number): FillRound[] {
  const unit = unitsOf(bricks);
  const counts = new Map<string, number>();
  const groupsOf = new Map<string, Set<string>>();
  for (const brick of bricks) {
    const key = unit.get(brick.studentGroupId)!;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    groupsOf.set(key, (groupsOf.get(key) ?? new Set()).add(brick.studentGroupId));
  }
  const gradeOf = (id: string): number | null => groupById.get(id)?.gradeLevel ?? null;
  const nameOf = (id: string): string => groupById.get(id)?.name ?? "";
  const inOrder = (a: string, b: string): number => (gradeOf(b) ?? -Infinity) - (gradeOf(a) ?? -Infinity) || nameOf(a).localeCompare(nameOf(b), "sv") || a.localeCompare(b);
  // A unit stands where the first of its groups would: its year is that group's, the highest of the unit's.
  const units = [...counts.keys()].map((key) => ({ key, groupIds: [...groupsOf.get(key)!].sort(inOrder) })).sort((a, b) => inOrder(a.groupIds[0]!, b.groupIds[0]!));
  const rounds: FillRound[] = [];
  /** Whether the last round may take another class: not one that is a part of a unit too big for a round. */
  let open = false;
  for (const { key, groupIds } of units) {
    const grade = gradeOf(groupIds[0]!);
    let rest = counts.get(key)!;
    const last = rounds.at(-1);
    if (open && last && last.grade === grade && last.count + rest <= cap) {
      last.groupIds.push(...groupIds);
      last.count += rest;
      continue;
    }
    // A unit with more bricks than a round holds takes rounds of its own.
    open = rest <= cap;
    for (; rest > 0; rest -= cap) rounds.push({ grade, groupIds: [...groupIds], count: Math.min(cap, rest) });
  }
  return rounds;
}

/**
 * The bricks a round asks now: those of its classes that can be laid, never more than a proposal holds. A class over the cap has rounds of its own, and each goes on
 * past the `passed` first of what is left of it, which earlier rounds asked and could not lay.
 */
export function bricksOfRound<B extends RoundBrick>(round: FillRound, bricks: readonly B[], cap: number, passed = 0): B[] {
  const groups = new Set(round.groupIds);
  const own = bricks.filter((brick) => groups.has(brick.studentGroupId));
  const cards = own.filter((brick) => brick.card !== undefined);
  // The cards' bricks first, a block's together: a unit over the cap then has its first blocks whole in its first round, and the rest follow.
  const blocks = [...new Set(cards.map((brick) => brick.blockId))];
  const ordered = [...blocks.flatMap((id) => cards.filter((brick) => brick.blockId === id)), ...own.filter((brick) => brick.card === undefined)];
  // A block the cap would cut is left for the next round (a part of one is laid nowhere), unless it alone is over the cap (g698 L-2).
  let end = Math.min(passed + cap, ordered.length);
  const next = ordered[end];
  if (next?.card !== undefined) {
    let start = end;
    while (start > passed && ordered[start - 1]!.blockId === next.blockId) start -= 1;
    if (start > passed) end = start;
  }
  return ordered.slice(passed, end);
}
