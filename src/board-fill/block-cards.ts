import type { TrayBrick } from '../board-tray/board-tray.service';
import { keyOf } from './brick-key';

/*
 * WHICH PARALLEL BLOCKS THE FILL CAN LAY, AND THEIR CARDS (E7c). Pure.
 *
 * What the fill lays is locked, and the generation refuses a block with lessons locked or placed by hand while a post of it still has a lesson to place
 * (optimization/parallel-blocks.ts, BLOCK_PARTLY_LOCKED). So a block is taken only when nothing is left for the generation after its cards are laid: every post lacks
 * the same lessons, none has a lesson the generation would still replace, and nothing else of the block is the generation's to place.
 */

export interface BlockFacts {
  blockId: string;
  /** It takes another block's times, or another takes its (TeachingBlocks.sameTimesAsBlockId). */
  linked: boolean;
  /** It has förläggningar (TeachingBlockPlacements): lessons the generation places at those times. */
  placed: boolean;
  members: ReadonlyArray<{ postId: string; shared: boolean }>;
}

/**
 * Why a block with lessons to lay is left to the generation:
 *   LINKED      its times are another block's, or another block's are its;
 *   PLACED      it has förläggningar;
 *   SHARED      a post shares its lessons between teachers;
 *   NO_TEACHER  a lesson to lay has no teacher;
 *   OPEN_LESSON a post has a lesson the generation laid and nobody has taken over: the next Generera places it again;
 *   UNEVEN      the posts do not lack the same lessons, so there is no whole card to lay.
 */
export type BlockLeftReason = 'LINKED' | 'PLACED' | 'SHARED' | 'NO_TEACHER' | 'OPEN_LESSON' | 'UNEVEN';

/** One lesson of a block: a brick for each post. */
export interface BlockCard {
  blockId: string;
  bricks: TrayBrick[];
}

const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The cards of the blocks that can be laid, and for each block with a lesson to lay that cannot, why. `open` holds the posts with a lesson the generation would
 * replace (neither hand-made, locked, opened to a class nor filled with pupils: optimization/preserved-lessons.ts).
 */
export function blockCardsOf(blocks: readonly BlockFacts[], bricks: readonly TrayBrick[], open: ReadonlySet<string>): { cards: BlockCard[]; left: Map<string, BlockLeftReason> } {
  const bricksOfPost = new Map<string, TrayBrick[]>();
  for (const brick of bricks) bricksOfPost.set(brick.postId, [...(bricksOfPost.get(brick.postId) ?? []), brick]);
  const cards: BlockCard[] = [];
  const left = new Map<string, BlockLeftReason>();
  for (const block of [...blocks].sort((a, b) => order(a.blockId, b.blockId))) {
    const members = [...block.members].sort((a, b) => order(a.postId, b.postId));
    // The longest first, then the tray's own numbering: the k-th of one post sits with the k-th of the others.
    const lacking = members.map((member) => [...(bricksOfPost.get(member.postId) ?? [])].sort((a, b) => b.minutes - a.minutes || order(a.teacherId ?? '', b.teacherId ?? '') || a.nth - b.nth));
    if (lacking.every((list) => list.length === 0)) continue;
    const lengths = (list: readonly TrayBrick[]): string => list.map((brick) => brick.minutes).join();
    const reason: BlockLeftReason | null = block.linked
      ? 'LINKED'
      : block.placed
        ? 'PLACED'
        : members.some((member) => member.shared)
          ? 'SHARED'
          : lacking.some((list) => list.some((brick) => brick.teacherId === null))
            ? 'NO_TEACHER'
            : members.some((member) => open.has(member.postId))
              ? 'OPEN_LESSON'
              : lacking.some((list) => lengths(list) !== lengths(lacking[0]!))
                ? 'UNEVEN'
                : null;
    if (reason !== null) {
      left.set(block.blockId, reason);
      continue;
    }
    for (let at = 0; at < lacking[0]!.length; at += 1) cards.push({ blockId: block.blockId, bricks: lacking.map((list) => list[at]!) });
  }
  return { cards, left };
}

/**
 * The cards among the bricks a question or a Ta in is about, from the tray's marks (`card`): a block is laid whole, so one with a brick of a card that is not among them is
 * none of this one's. In the cards' order.
 */
export function cardsAmong(tray: readonly TrayBrick[], selected: readonly TrayBrick[]): BlockCard[] {
  const keys = new Set(selected.map(keyOf));
  const marked = tray.filter((brick) => brick.card !== undefined);
  const cut = new Set(marked.filter((brick) => !keys.has(keyOf(brick))).map((brick) => brick.blockId!));
  const cards = new Map<number, BlockCard>();
  for (const brick of marked) {
    if (cut.has(brick.blockId!)) continue;
    const card = cards.get(brick.card!) ?? { blockId: brick.blockId!, bricks: [] };
    card.bricks.push(brick);
    cards.set(brick.card!, card);
  }
  return [...cards].sort(([a], [b]) => a - b).map(([, card]) => card);
}
