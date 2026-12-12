import type { PrismaClient } from '@prisma/client';
import type { TrayBrick } from '../board-tray/board-tray.service';
import { generatedMastersWhere } from '../optimization/preserved-lessons';
import { readBlockCards } from './read-block-cards';

/*
 * What block-cards.ts asks of the database (E7c): the year's blocks that the bricks are of, and the posts that have a lesson Generera would lay again. The arithmetic of which blocks can be laid is
 * block-cards.spec.ts's; this holds the two reads (their where-clauses) and the way their rows become facts, with a transaction that answers what it is asked and records it.
 */

const YEAR = 'y1';
const brick = (postId: string, nth: number, over: Partial<TrayBrick> = {}): TrayBrick => ({
  postId,
  nth,
  partKey: `part-${postId}`,
  lessonId: null,
  studentGroupId: `g-${postId}`,
  subjectId: `s-${postId}`,
  teacherId: `t-${postId}`,
  coTeacherId: null,
  minutes: 60,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  blockId: 'x',
  cannotPlace: 'BLOCK',
  possibleTimes: null,
  ...over,
});
const both = [brick('p1', 1), brick('p2', 1)];

interface Row {
  id?: string;
  sameTimesAsBlockId?: string | null;
  sameTimes?: Array<{ id: string }>;
  placements?: Array<{ id: string }>;
  shares?: Array<{ id: string }>;
  open?: Array<{ studentGroupId: string; subjectId: string }>;
}
function txOf(row: Row = {}) {
  const post = (id: string, shares: Array<{ id: string }> = []) => ({ id, studentGroupId: `g-${id}`, subjectId: `s-${id}`, shares });
  const block = {
    id: row.id ?? 'x',
    sameTimesAsBlockId: row.sameTimesAsBlockId ?? null,
    sameTimes: row.sameTimes ?? [],
    placements: row.placements ?? [],
    requirements: [post('p1'), post('p2', row.shares)],
  };
  const tx = { teachingBlock: { findMany: jest.fn().mockResolvedValue([block]) }, masterLesson: { findMany: jest.fn().mockResolvedValue(row.open ?? []) } };
  return { tx, client: tx as unknown as PrismaClient };
}

describe('readBlockCards', () => {
  it('reads nothing when no brick is a block\'s', async () => {
    const { tx, client } = txOf();
    expect(await readBlockCards(client, YEAR, [brick('p9', 1, { blockId: null, cannotPlace: null })])).toEqual([]);
    expect(tx.teachingBlock.findMany).not.toHaveBeenCalled();
    expect(tx.masterLesson.findMany).not.toHaveBeenCalled();
  });

  it('asks for the blocks the bricks are of, in the year, and gives a card for each lesson of an ordinary block', async () => {
    const { tx, client } = txOf();
    const cards = await readBlockCards(client, YEAR, [...both, brick('p1', 2), brick('p2', 2)]);
    expect(tx.teachingBlock.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['x'] }, academicYearId: YEAR } }));
    expect(cards.map((card) => card.bricks.map((entry) => `${entry.postId}.${entry.nth}`).join(' '))).toEqual(['p1.1 p2.1', 'p1.2 p2.2']);
  });

  it.each([
    ['follows another block', { sameTimesAsBlockId: 'other' }],
    ['is followed by another block', { sameTimes: [{ id: 'follower' }] }],
    ['has a förläggning', { placements: [{ id: 'row' }] }],
    ['has a post that shares its lessons', { shares: [{ id: 'share' }] }],
  ] as Array<[string, Row]>)('leaves a block that %s to Generera', async (_what, row) => {
    const { client } = txOf(row);
    expect(await readBlockCards(client, YEAR, both)).toEqual([]);
  });

  it('asks which lessons Generera would lay again as the complement of what it keeps (`generatedMastersWhere`: in the year, not parked, not written from a förläggning), and only of the groups of the blocks\' posts', async () => {
    const { tx, client } = txOf();
    await readBlockCards(client, YEAR, both);
    expect(tx.masterLesson.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { ...generatedMastersWhere(YEAR), studentGroupId: { in: ['g-p1', 'g-p2'] } } }));
  });

  it('leaves a block with a post that has such a lesson, by its class and subject together, and not for the same subject in another class', async () => {
    const open = { studentGroupId: 'g-p2', subjectId: 's-p2' };
    expect(await readBlockCards(txOf({ open: [open] }).client, YEAR, both)).toEqual([]);
    expect((await readBlockCards(txOf({ open: [{ studentGroupId: 'other-class', subjectId: 's-p2' }] }).client, YEAR, both)).length).toBe(1);
    expect((await readBlockCards(txOf({ open: [{ studentGroupId: 'g-p2', subjectId: 'other-subject' }] }).client, YEAR, both)).length).toBe(1);
  });
});
