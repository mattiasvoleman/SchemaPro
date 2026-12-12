import type { PrismaClient } from '@prisma/client';
import type { TrayBrick } from '../board-tray/board-tray.service';
import { PRESERVED_FROM_REGENERATION } from '../optimization/preserved-lessons';
import { blockCardsOf, type BlockCard, type BlockFacts } from './block-cards';

/*
 * What block-cards.ts asks of the database (E7c): the cards of the year's blocks that can be laid, which the tray marks on their bricks. Read only when a brick is a block's, so
 * that a school with none reads nothing more.
 */
export async function readBlockCards(tx: PrismaClient, academicYearId: string, bricks: readonly TrayBrick[]): Promise<BlockCard[]> {
  const ofBlocks = bricks.filter((brick) => brick.blockId !== null);
  if (ofBlocks.length === 0) return [];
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
  // The posts with a lesson the generation would place again (neither hand-made, locked, opened to a class nor filled with pupils). Only of the groups the blocks' posts are of: this is read with every
  // read of the tray (a lay of one brick, a Ta in, the board), and the year's whole timetable is thousands of rows that none of the blocks asks about.
  // NOT `generatedMastersWhere`: that one also leaves out the lessons Generera wrote from a förläggning (`fromPlacement`), which the week of förläggningar draws as its cards. Here they count as open on
  // purpose: a block whose förläggning was taken away, and whose lessons are still the ones Generera wrote from it, has lessons the next Generera replaces, and a card laid beside them is the
  // OPEN_LESSON the header of block-cards.ts keeps a block out for (g698 L-5: measured, a block of that kind is laid with `generatedMastersWhere` and left with this where).
  const memberGroups = [...new Set(blocks.flatMap((block) => block.requirements.map((post) => post.studentGroupId)))];
  const open = await tx.masterLesson.findMany({
    where: { academicYearId, isParked: false, studentGroupId: { in: memberGroups }, NOT: { OR: PRESERVED_FROM_REGENERATION } },
    select: { studentGroupId: true, subjectId: true },
  });
  const openKeys = new Set(open.map((lesson) => `${lesson.studentGroupId}:${lesson.subjectId}`));
  const facts: BlockFacts[] = blocks.map((block) => ({
    blockId: block.id,
    linked: block.sameTimesAsBlockId !== null || block.sameTimes.length > 0,
    placed: block.placements.length > 0,
    members: block.requirements.map((post) => ({ postId: post.id, shared: post.shares.length > 0 })),
  }));
  const openPosts = new Set(blocks.flatMap((block) => block.requirements.filter((post) => openKeys.has(`${post.studentGroupId}:${post.subjectId}`)).map((post) => post.id)));
  return blockCardsOf(facts, ofBlocks, openPosts).cards;
}
