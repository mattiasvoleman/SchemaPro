import type { TrayBrick } from '../board-tray/board-tray.service';
import { blockCardsOf, cardsAmong, type BlockFacts } from './block-cards';

/*
 * Which parallel blocks the fill can lay (E7c): only those that leave the generation nothing, since what is laid is locked and a partly locked block is refused.
 */

const brick = (postId: string, nth: number, over: Partial<TrayBrick> = {}): TrayBrick => ({
  postId,
  nth,
  partKey: `part-${postId}`,
  lessonId: null,
  studentGroupId: `g-${postId}`,
  subjectId: 's1',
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

const block = (over: Partial<BlockFacts> = {}): BlockFacts => ({ blockId: 'x', linked: false, placed: false, members: [{ postId: 'p2', shared: false }, { postId: 'p1', shared: false }], ...over });
const both = [brick('p1', 1), brick('p1', 2), brick('p2', 1), brick('p2', 2)];
const shape = (cards: ReturnType<typeof blockCardsOf>['cards']) => cards.map((card) => card.bricks.map((entry) => `${entry.postId}.${entry.nth}:${entry.minutes}`).join(' '));

describe('the cards of a block that can be laid', () => {
  it('makes one card for each lesson the posts lack, the posts in id order', () => {
    const { cards, left } = blockCardsOf([block()], both, new Set());
    expect(left.size).toBe(0);
    expect(shape(cards)).toEqual(['p1.1:60 p2.1:60', 'p1.2:60 p2.2:60']);
    expect(cards.every((card) => card.blockId === 'x')).toBe(true);
  });

  it('puts lessons of one length together, the longest first, whatever the tray numbered them', () => {
    const mixed = [brick('p1', 1, { minutes: 40 }), brick('p1', 2, { minutes: 80 }), brick('p2', 1, { minutes: 80 }), brick('p2', 2, { minutes: 40 })];
    expect(shape(blockCardsOf([block()], mixed, new Set()).cards)).toEqual(['p1.2:80 p2.1:80', 'p1.1:40 p2.2:40']);
  });

  it('says nothing of a block with no lesson to lay, whatever else is true of it', () => {
    const result = blockCardsOf([block({ linked: true, placed: true })], [], new Set(['p1']));
    expect(result.cards).toEqual([]);
    expect(result.left.size).toBe(0);
  });

  it.each([
    ['a block that takes or gives its times', block({ linked: true }), both, new Set<string>(), 'LINKED'],
    ['a block with förläggningar', block({ placed: true }), both, new Set<string>(), 'PLACED'],
    ['a post shared between teachers', block({ members: [{ postId: 'p1', shared: false }, { postId: 'p2', shared: true }] }), both, new Set<string>(), 'SHARED'],
    ['a lesson with no teacher', block(), [brick('p1', 1), brick('p2', 1, { teacherId: null })], new Set<string>(), 'NO_TEACHER'],
    ['a post with a lesson the generation would place again', block(), both, new Set(['p2']), 'OPEN_LESSON'],
    ['one post lacking more than the other', block(), [brick('p1', 1), brick('p1', 2), brick('p2', 1)], new Set<string>(), 'UNEVEN'],
    ['one post lacking nothing', block(), [brick('p1', 1)], new Set<string>(), 'UNEVEN'],
    ['the posts lacking other lengths', block(), [brick('p1', 1, { minutes: 40 }), brick('p2', 1, { minutes: 60 })], new Set<string>(), 'UNEVEN'],
  ] as const)('leaves %s, with the reason', (_what, facts, bricks, open, reason) => {
    const result = blockCardsOf([facts], bricks, open);
    expect(result.cards).toEqual([]);
    expect([...result.left]).toEqual([['x', reason]]);
  });

  it('sees that only the LAST post lacks other lessons than the first, with three posts', () => {
    const three = block({ members: [{ postId: 'p1', shared: false }, { postId: 'p2', shared: false }, { postId: 'p3', shared: false }] });
    const bricks = [brick('p1', 1), brick('p1', 2), brick('p2', 1), brick('p2', 2), brick('p3', 1), brick('p3', 2, { minutes: 40 })];
    const result = blockCardsOf([three], bricks, new Set());
    expect(result.cards).toEqual([]);
    expect([...result.left]).toEqual([['x', 'UNEVEN']]);
  });

  it('sees the lessons of the posts as other lengths when their sums are the same (40 + 80 beside 60 + 60)', () => {
    const bricks = [brick('p1', 1, { minutes: 40 }), brick('p1', 2, { minutes: 80 }), brick('p2', 1), brick('p2', 2)];
    expect([...blockCardsOf([block()], bricks, new Set()).left]).toEqual([['x', 'UNEVEN']]);
  });

  it('judges each block by itself, in id order', () => {
    const two = [block({ blockId: 'z', members: [{ postId: 'p3', shared: false }] }), block({ placed: true })];
    const result = blockCardsOf(two, [...both, brick('p3', 1, { blockId: 'z' })], new Set());
    expect([...result.left]).toEqual([['x', 'PLACED']]);
    expect(shape(result.cards)).toEqual(['p3.1:60']);
  });
});

describe('the cards among the bricks of a question (cardsAmong)', () => {
  const marked = [brick('p1', 1, { card: 0 }), brick('p2', 1, { card: 0 }), brick('p1', 2, { card: 1 }), brick('p2', 2, { card: 1 }), brick('p3', 1, { blockId: 'z', card: 2 }), brick('p4', 1, { blockId: null, cannotPlace: null })];

  it('gives the blocks whole among them, card by card', () => {
    expect(shape(cardsAmong(marked, marked))).toEqual(['p1.1:60 p2.1:60', 'p1.2:60 p2.2:60', 'p3.1:60']);
  });

  it('knows a block by its mark and not by its block id: the bricks of a block the fill leaves to Generera (no mark) are no cards and cut nothing', () => {
    const left = [brick('p5', 1, { blockId: 'w' }), brick('p6', 1, { blockId: 'w' })];
    expect(shape(cardsAmong([...marked, ...left], marked))).toEqual(['p1.1:60 p2.1:60', 'p1.2:60 p2.2:60', 'p3.1:60']);
    expect(shape(cardsAmong([...marked, ...left], [...marked, ...left]))).toEqual(['p1.1:60 p2.1:60', 'p1.2:60 p2.2:60', 'p3.1:60']);
  });

  it('gives none of a block with a card brick left out, even of its other cards', () => {
    const without = marked.filter((entry) => !(entry.postId === 'p2' && entry.nth === 2));
    expect(shape(cardsAmong(marked, without))).toEqual(['p3.1:60']);
  });
});
