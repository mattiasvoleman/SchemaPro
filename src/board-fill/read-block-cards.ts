import type { PrismaClient } from '@prisma/client';
import type { TrayBrick } from '../board-tray/board-tray.service';
import { PRESERVED_FROM_REGENERATION } from '../optimization/preserved-lessons';
import { blockCardsOf, type BlockCard, type BlockFacts } from './block-cards';
import { keyOf } from './brick-key';

/*
 * What block-cards.ts asks of the database (E7c), and the cards of the blocks that are whole among the bricks a question or a Ta in is about. Read only when one of those
 * bricks is a block's, so that a school with none reads nothing more.
 */
export async function readBlockCards(tx: PrismaClient, academicYearId: string, tray: readonly TrayBrick[], selected: readonly TrayBrick[]): Promise<BlockCard[]> {
  if (!selected.some((brick) => brick.blockId !== null)) return [];
  const ofBlocks = tray.filter((brick) => brick.blockId !== null);
  const blocks = await tx.teachingBlock.findMany({
    where: { id: { in: [...new Set(ofBlocks.map((brick) => brick.blockId!))] }, academicYearId },
    select: {
      id: true,
      sameTimesAsBlockId: true,
      sameTimes: { select: { id: true } },
      placements: { select: { id: true }, take: 1 },
      requirements: { select: { id: true, studentGroupId: true, subjectId: true, shares: { select: { id: true }, take: 1 } } },
    },
  });
  // The posts with a lesson the generation would place again (neither hand-made, locked, opened to a class nor filled with pupils).
  const open = await tx.masterLesson.findMany({ where: { academicYearId, isParked: false, NOT: { OR: PRESERVED_FROM_REGENERATION } }, select: { studentGroupId: true, subjectId: true } });
  const openKeys = new Set(open.map((lesson) => `${lesson.studentGroupId}:${lesson.subjectId}`));
  const facts: BlockFacts[] = blocks.map((block) => ({
    blockId: block.id,
    linked: block.sameTimesAsBlockId !== null || block.sameTimes.length > 0,
    placed: block.placements.length > 0,
    members: block.requirements.map((post) => ({ postId: post.id, shared: post.shares.length > 0 })),
  }));
  const openPosts = new Set(blocks.flatMap((block) => block.requirements.filter((post) => openKeys.has(`${post.studentGroupId}:${post.subjectId}`)).map((post) => post.id)));
  const { cards } = blockCardsOf(facts, ofBlocks, openPosts);
  // A block is laid whole: one with a card that is not all among the bricks asked about is none of this question's.
  const keys = new Set(selected.map(keyOf));
  const cut = new Set(cards.filter((card) => card.bricks.some((brick) => !keys.has(keyOf(brick)))).map((card) => card.blockId));
  return cards.filter((card) => !cut.has(card.blockId));
}
