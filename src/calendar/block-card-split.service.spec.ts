import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { PrismaService } from '../database/prisma.service';
import { requireDirectReachAnswered } from '../publication/direct-reach';
import { BlockCardSplitService } from './block-card-split.service';
import { readLessonBlock } from './block-lessons';
import * as holds from './hold-lesson-rows';
import { BLOCK_SPLIT_CAP, BLOCK_SPLIT_PERIOD_CAP } from './dto/block-card-split.dto';
import type { LessonSplitService } from './lesson-split.service';
import type { MasterLessonsService } from './master-lessons.service';
import { massEditTimeoutMs } from './mass-edit.service';

jest.mock('./block-lessons', () => ({ ...jest.requireActual<object>('./block-lessons'), readLessonBlock: jest.fn() }));
jest.mock('../publication/direct-reach', () => ({ ...jest.requireActual<object>('../publication/direct-reach'), requireDirectReachAnswered: jest.fn() }));

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const YEAR = '22222222-2222-4222-8222-222222222222';
const BLOCK = 'block-1';
const OTHER_BLOCK = 'block-2';
const user = testUser();

const at = (clock: string) => new Date(`1970-01-01T${clock}:00.000Z`);
const lesson = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n),
  academicYearId: YEAR,
  studentGroupId: `group-${n}`,
  subjectId: `subject-${n}`,
  dayOfWeek: 2,
  startTime: at('08:00'),
  endTime: at('09:00'),
  recurrence: 'ALL_WEEKS',
  startDate: null as Date | null,
  endDate: null as Date | null,
  isParked: false,
  isGenerated: true,
  exemptFrom: [] as string[],
  ...over,
});
type Lesson = ReturnType<typeof lesson>;
const post = (n: number, blockId: string | null = BLOCK) => ({ studentGroupId: `group-${n}`, subjectId: `subject-${n}`, blockId });
const body = (lessons: number[], over: Record<string, unknown> = {}) => ({ lessonIds: lessons.map(id), from: '2026-11-02', dayOfWeek: 5, startTime: '09:00', endTime: '10:00', ...over });
const part = (n: number) => id(100 + n);
const later = (n: number) => id(200 + n);

describe('BlockCardSplitService', () => {
  let tx: TxMock;
  let splitIn: jest.Mock;
  let mergeIn: jest.Mock;
  let announce: jest.Mock;
  let move: jest.Mock;
  let hold: jest.Mock;
  let lockBlockIn: jest.Mock;
  let service: BlockCardSplitService;
  let prisma: ReturnType<typeof createPrismaMock>;
  let calls: string[];
  /** The lessons of the world, and those of a block on the same times standing at the card's day and clock. */
  let card: Lesson[];
  let there: Lesson[];

  const world = (lessons: Lesson[], others: Lesson[] = []) => {
    card = lessons;
    there = others;
  };

  beforeEach(() => {
    jest.mocked(requireDirectReachAnswered).mockReset();
    jest.mocked(readLessonBlock).mockReset().mockResolvedValue({ blockId: BLOCK, name: 'Språkval', otherPosts: 1, siblings: [] });
    calls = [];
    card = [lesson(1), lesson(2)];
    there = [];
    tx = createTxMock();
    tx['masterLesson']!['findMany'] = jest.fn(async (args: { where: { id?: { in: string[] }; isParked?: boolean } }) => {
      // The other block's lessons are asked for as they stand placed: a lesson on the tray is none of its card.
      return args.where.id ? card.filter((row) => args.where.id!.in.includes(row.id)) : there.filter((row) => args.where.isParked !== false || !row.isParked);
    });
    tx['masterLesson']!['updateMany'] = jest.fn(async () => {
      calls.push('flags');
      return { count: 1 };
    });
    tx['teachingRequirement']!['findMany'] = jest.fn(async (args: { where: { blockId?: string } }) =>
      args.where.blockId === OTHER_BLOCK ? there.map((row) => post(Number(row.id.slice(-2)), OTHER_BLOCK)) : card.map((row) => post(Number(row.id.slice(-2)))),
    );
    tx['teachingBlock']!['findUnique'] = jest.fn(async () => ({ sameTimesAsBlockId: null, sameTimes: there.length > 0 ? [{ id: OTHER_BLOCK }] : [] }));
    splitIn = jest.fn(async (_tx: unknown, lessonId: string) => {
      const n = Number(lessonId.slice(-2));
      calls.push(`cut ${n}`);
      return { before: { id: lessonId }, middle: { id: part(n) }, after: null };
    });
    mergeIn = jest.fn(async () => {
      calls.push('merge');
      return {};
    });
    announce = jest.fn();
    move = jest.fn(async (_tx: unknown, dto: { lessonIds: string[] }, _user: unknown, _told: unknown, reach: { total: number }) => {
      calls.push(`move ${dto.lessonIds.length}`);
      reach.total += 3;
      return { lessons: dto.lessonIds.map((lessonId) => ({ id: lessonId })), propagatedLessons: 2, removedCalendarLessons: 1, removedWithDayWork: 0, warnings: [], joined: [], followed: [], lockedLessonIds: [dto.lessonIds[0]!] };
    });
    hold = jest.fn(async () => {
      calls.push('hold');
    });
    lockBlockIn = jest.fn(async () => {
      calls.push('unlock');
      return {};
    });
    prisma = createPrismaMock(tx);
    service = new BlockCardSplitService(
      prisma as unknown as PrismaService,
      { splitIn, mergeIn, announce } as unknown as LessonSplitService,
      { moveBlockCardIn: move, holdBlockCard: hold, lockBlockIn } as unknown as MasterLessonsService,
    );
  });

  const refusal = async (work: Promise<unknown>) => {
    const error = (await work.then(
      () => null,
      (e: unknown) => e,
    )) as { getStatus(): number; getResponse(): { code?: string } } | null;
    return error ? [error.getStatus(), error.getResponse().code] : null;
  };

  it('cuts every lesson of the card as a card, moves the parts as one card move, asks the school once and answers the Ångra', async () => {
    const result = await service.split(body([1, 2]), user);
    expect(calls).toEqual(['hold', 'cut 1', 'cut 2', 'move 2']);
    expect(splitIn).toHaveBeenCalledWith(tx, id(1), { from: '2026-11-02' }, user, true, true);
    expect(move).toHaveBeenCalledWith(tx, { lessonIds: [part(1), part(2)], dayOfWeek: 5, startTime: '09:00', endTime: '10:00', follow: [] }, user, undefined, { total: 3 });
    expect(requireDirectReachAnswered).toHaveBeenCalledTimes(1);
    expect(requireDirectReachAnswered).toHaveBeenCalledWith(tx, { academicYearId: YEAR, mode: 'DIRECT', reached: 3 });
    expect(announce).toHaveBeenCalledWith(tx, user.schoolId, [id(1), part(1), id(2), part(2)]);
    expect(result).toMatchObject({ propagatedLessons: 2, removedCalendarLessons: 1, lockedByMove: true, lockedLessonIds: [part(1)] });
    expect(result.undo).toEqual({
      blockId: BLOCK,
      dayOfWeek: 2,
      startTime: '08:00',
      endTime: '09:00',
      moved: { dayOfWeek: 5, startTime: '09:00', endTime: '10:00' },
      cards: [{ lessonIds: [part(1), part(2)] }],
      unlock: [part(1)],
      halves: [
        { keepId: id(1), partIds: [part(1)], isGenerated: true, exemptFrom: [] },
        { keepId: id(2), partIds: [part(2)], isGenerated: true, exemptFrom: [] },
      ],
    });
  });

  it('writes the weeks of a period and leaves the calendar alone when asked to, and says what the lessons were', async () => {
    world([lesson(1, { isGenerated: false, exemptFrom: ['FRAME', 'NONSENSE'] }), lesson(2)]);
    splitIn.mockImplementation(async (_tx: unknown, lessonId: string) => {
      const n = Number(lessonId.slice(-2));
      return { before: { id: lessonId }, middle: { id: part(n) }, after: { id: later(n) } };
    });
    move.mockImplementation(async () => ({ lessons: [], propagatedLessons: 0, removedCalendarLessons: 0, removedWithDayWork: 0, warnings: [], joined: [{ id: id(9), isGenerated: true }], followed: [], lockedLessonIds: [] }));
    const result = await service.split(body([1, 2], { to: '2026-12-07', propagate: false }), user);
    expect(splitIn).toHaveBeenCalledWith(tx, id(1), { from: '2026-11-02', to: '2026-12-07' }, user, true, true);
    expect(move.mock.calls[0]![1]).toMatchObject({ propagate: false });
    expect(result.lockedByMove).toBeUndefined();
    expect(result.undo).toMatchObject({ propagate: false, cards: [{ lessonIds: [part(1), part(2)], leave: [{ id: id(9), isGenerated: true }] }] });
    expect(result.undo.halves[0]).toEqual({ keepId: id(1), partIds: [part(1), later(1)], isGenerated: false, exemptFrom: ['FRAME'] });
  });

  it('takes the card of a block on the same times along, cut and moved apart, and leaves one that does not reach the week', async () => {
    world([lesson(1), lesson(2)], [lesson(3), lesson(4)]);
    const both = await service.split(body([1, 2]), user);
    expect(calls).toEqual(['hold', 'cut 1', 'cut 2', 'cut 3', 'cut 4', 'move 2', 'move 2']);
    expect(requireDirectReachAnswered).toHaveBeenCalledWith(tx, expect.objectContaining({ reached: 6 }));
    expect(both.undo.cards).toEqual([{ lessonIds: [part(1), part(2)] }, { lessonIds: [part(3), part(4)] }]);
    expect(both.undo.halves).toHaveLength(4);

    calls = [];
    splitIn.mockImplementation(async (_tx: unknown, lessonId: string) => {
      const n = Number(lessonId.slice(-2));
      if (n > 2) throw new BadRequestException({ code: n === 3 ? 'SPLIT_NOTHING_FROM' : 'SPLIT_NOTHING_IN_PERIOD', message: 'inget' });
      return { before: null, middle: { id: lessonId }, after: null };
    });
    const own = await service.split(body([1, 2]), user);
    expect(calls).toEqual(['hold', 'move 2']);
    expect(own.undo.cards).toHaveLength(1);
    expect(own.undo.halves).toEqual([
      { keepId: id(1), partIds: [], isGenerated: true, exemptFrom: [] },
      { keepId: id(2), partIds: [], isGenerated: true, exemptFrom: [] },
    ]);
  });

  it('leaves a card of the other block that does not stand whole there', async () => {
    world([lesson(1), lesson(2)], [lesson(3), lesson(4, { endDate: new Date('2026-12-20T00:00:00.000Z') })]);
    await service.split(body([1, 2]), user);
    expect(calls).toEqual(['hold', 'cut 1', 'cut 2', 'move 2']);
  });

  it('leaves a card of the other block where it stands when one of its lessons is on the tray', async () => {
    world([lesson(1), lesson(2)], [lesson(3), lesson(4, { isParked: true })]);
    await service.split(body([1, 2]), user);
    expect(calls).toEqual(['hold', 'cut 1', 'cut 2', 'move 2']);
  });

  it('ends the request for any other refusal of the other card\'s cut, and for the card\'s own', async () => {
    world([lesson(1), lesson(2)], [lesson(3), lesson(4)]);
    splitIn.mockImplementation(async (_tx: unknown, lessonId: string) => {
      const n = Number(lessonId.slice(-2));
      if (n > 2) throw new BadRequestException({ code: 'SPLIT_INVALID_DATE', message: 'nej' });
      return { before: null, middle: { id: lessonId }, after: null };
    });
    expect(await refusal(service.split(body([1, 2]), user))).toEqual([400, 'SPLIT_INVALID_DATE']);
    expect(move).not.toHaveBeenCalled();
    splitIn.mockRejectedValue(new BadRequestException({ code: 'SPLIT_NOTHING_FROM', message: 'nej' }));
    expect(await refusal(service.split(body([1, 2]), user))).toEqual([400, 'SPLIT_NOTHING_FROM']);
  });

  it('is stale for a lesson that is gone, parked, standing elsewhere, or for a lesson of the card left out', async () => {
    expect(await refusal(service.split(body([1, 2, 3]), user))).toEqual([409, 'BLOCK_CARD_STALE']);
    world([lesson(1), lesson(2, { isParked: true })]);
    expect(await refusal(service.split(body([1, 2]), user))).toEqual([409, 'BLOCK_CARD_STALE']);
    world([lesson(1), lesson(2, { dayOfWeek: 3 })]);
    expect(await refusal(service.split(body([1, 2]), user))).toEqual([409, 'BLOCK_CARD_STALE']);
    world([lesson(1), lesson(2)]);
    jest.mocked(readLessonBlock).mockResolvedValue({ blockId: BLOCK, name: 'Språkval', otherPosts: 2, siblings: [{ id: id(3), dayOfWeek: 2, startTime: '08:00', endTime: '09:00', recurrence: 'ALL_WEEKS', startDate: null, endDate: null } as never] });
    expect(await refusal(service.split(body([1, 2]), user))).toEqual([409, 'BLOCK_CARD_STALE']);
    expect(splitIn).not.toHaveBeenCalled();
  });

  it('is no card for lessons of two years, of no block, or two of one post', async () => {
    world([lesson(1), lesson(2, { academicYearId: id(99) })]);
    expect(await refusal(service.split(body([1, 2]), user))).toEqual([400, 'NOT_A_BLOCK_CARD']);
    world([lesson(1), lesson(2)]);
    tx['teachingRequirement']!['findMany'] = jest.fn(async () => [post(1, null), post(2, null)]);
    expect(await refusal(service.split(body([1, 2]), user))).toEqual([400, 'NOT_A_BLOCK_CARD']);
    tx['teachingRequirement']!['findMany'] = jest.fn(async () => [post(1)]);
    expect(await refusal(service.split(body([1, 2]), user))).toEqual([400, 'NOT_A_BLOCK_CARD']);
    world([lesson(1), lesson(2, { studentGroupId: 'group-1', subjectId: 'subject-1' })]);
    expect(await refusal(service.split(body([1, 2]), user))).toEqual([400, 'NOT_A_BLOCK_CARD']);
    expect(splitIn).not.toHaveBeenCalled();
  });

  it('refuses a card with more lessons than are cut in one go, the other block\'s counted in', async () => {
    const half = BLOCK_SPLIT_CAP / 2 + 1;
    world(
      Array.from({ length: half }, (_, index) => lesson(index + 1)),
      Array.from({ length: half }, (_, index) => lesson(index + 11)),
    );
    expect(await refusal(service.split(body(card.map((_, index) => index + 1)), user))).toEqual([400, 'BLOCK_SPLIT_TOO_BIG']);
    expect(splitIn).not.toHaveBeenCalled();
  });

  it('refuses a card whose lessons are cut into parts that run different weeks (a lov of one årskurs), and writes nothing', async () => {
    world([lesson(1), lesson(2)]);
    splitIn.mockImplementation(async (_tx: unknown, lessonId: string) => {
      const n = Number(lessonId.slice(-2));
      calls.push(`cut ${n}`);
      // The first lesson had weeks before the week to cut off; the second had only lov there and stands whole.
      return { before: n === 1 ? { id: lessonId } : null, middle: { id: n === 1 ? part(n) : lessonId, recurrence: 'ALL_WEEKS', startDate: n === 1 ? '2026-11-02' : null, endDate: null }, after: null };
    });
    expect(await refusal(service.split(body([1, 2]), user))).toEqual([409, 'BLOCK_SPLIT_WEEKS_DIFFER']);
    expect(move).not.toHaveBeenCalled();
  });

  it('holds a card in a period to fewer lessons than a week alone, because its Ångra costs more statements', async () => {
    expect(BLOCK_SPLIT_PERIOD_CAP).toBeLessThan(BLOCK_SPLIT_CAP);
    const size = BLOCK_SPLIT_PERIOD_CAP + 1;
    world(Array.from({ length: size }, (_, index) => lesson(index + 1)));
    const ids = card.map((_, index) => index + 1);
    expect(await refusal(service.split(body(ids, { to: '2026-11-16' }), user))).toEqual([400, 'BLOCK_SPLIT_TOO_BIG']);
    expect(splitIn).not.toHaveBeenCalled();
    await expect(service.split(body(ids), user)).resolves.toBeDefined();
    expect(splitIn).toHaveBeenCalledTimes(size);
    // At the period's cap it goes.
    splitIn.mockClear();
    world(Array.from({ length: BLOCK_SPLIT_PERIOD_CAP }, (_, index) => lesson(index + 1)));
    await expect(service.split(body(card.map((_, index) => index + 1), { to: '2026-11-16' }), user)).resolves.toBeDefined();
  });

  const undo = (over: Record<string, unknown> = {}) => ({
    blockId: id(50),
    dayOfWeek: 2,
    startTime: '08:00',
    endTime: '09:00',
    moved: { dayOfWeek: 5, startTime: '09:00', endTime: '10:00' },
    cards: [{ lessonIds: [part(1), part(2)], leave: [{ id: id(9), isGenerated: true }] }],
    unlock: [id(1), part(1)],
    halves: [
      { keepId: id(1), partIds: [part(1), later(1)], isGenerated: true, exemptFrom: [] },
      { keepId: id(2), partIds: [part(2)], isGenerated: true, exemptFrom: [] },
    ],
    ...over,
  });

  /** The lessons as the split of `undo()` left them: the parts where it put them, the halves they are put back into where they were. */
  const asSplit = (): Lesson[] => [
    lesson(1),
    lesson(2),
    ...[part(1), part(2)].map((partId, index) => lesson(index + 1, { id: partId, dayOfWeek: 5, startTime: at('09:00'), endTime: at('10:00') })),
    lesson(1, { id: later(1) }),
  ];

  it('moves the cards back, unlocks, says the owner and the exemptions alike on both halves, and puts them together in order', async () => {
    card = asSplit();
    const result = await service.merge(undo(), user);
    expect(calls).toEqual(['hold', 'move 2', 'unlock', 'flags', 'merge', 'merge', 'merge']);
    expect(move).toHaveBeenCalledWith(tx, { lessonIds: [part(1), part(2)], dayOfWeek: 2, startTime: '08:00', endTime: '09:00', follow: [], leave: [{ id: id(9), isGenerated: true }] }, user, undefined, { total: 3 });
    expect(lockBlockIn).toHaveBeenCalledWith(tx, { blockId: id(50), isLocked: false, lessonIds: [id(1), part(1)] }, user);
    expect(tx['masterLesson']!['updateMany']).toHaveBeenCalledWith({ where: { id: { in: [id(1), part(1), later(1), id(2), part(2)] } }, data: { isGenerated: true, exemptFrom: [] } });
    expect(mergeIn.mock.calls.map((call) => call[1])).toEqual([
      { firstId: id(1), secondId: part(1) },
      { firstId: id(1), secondId: later(1) },
      { firstId: id(2), secondId: part(2) },
    ]);
    expect(requireDirectReachAnswered).toHaveBeenCalledWith(tx, { academicYearId: YEAR, mode: 'DIRECT', reached: 3 });
    expect(result).toEqual({ lessonIds: [id(1), id(2)], propagatedLessons: 2, removedCalendarLessons: 1, warnings: [] });
  });

  // The way back is a change like any other (MEDEL 2, g789): what the cards' moves were told is answered, a class's missing break once a class and a day whatever card was told of it.
  it('answers what the cards\' way back was told, each once, and the break once a class and a day', async () => {
    card = asSplit();
    const lunch = (over: Record<string, string | number> = {}) => ({ code: 'LUNCH_BREAK_TAKEN', params: { noBreak: 1, className: '7A', day: 1, ...over } });
    const block = { code: 'BLOCK_SPLIT', params: { block: 'Språkval' } };
    move.mockImplementation(async (_tx: unknown, dto: { lessonIds: string[] }, _user: unknown, _told: unknown, reach: { total: number }) => {
      reach.total += 3;
      const warnings = dto.lessonIds.length === 2 ? [lunch({ dated: 1, periodFrom: '2096-01-09', periodTo: '2096-06-10' }), block] : [lunch({ dated: 1, periodFrom: '2095-08-15', periodTo: '2095-10-28' }), block];
      return { lessons: dto.lessonIds.map((lessonId) => ({ id: lessonId })), propagatedLessons: 0, removedCalendarLessons: 0, removedWithDayWork: 0, warnings, joined: [], followed: [], lockedLessonIds: [] };
    });
    const two = undo({ unlock: [], cards: [{ lessonIds: [part(1), part(2)] }, { lessonIds: [part(2)] }] });
    const result = await service.merge(two, user);
    expect(result.warnings).toEqual([block, lunch({ dated: 1, periodFrom: '2095-08-15', periodTo: '2096-06-10', periodMany: 1 })]);
  });

  // The merge writes the rows of every half it puts together, and of every part it moves back: all of them are held before the first is written (g576 L-1; g692 L-5: a hold of
  // the parts alone met no test).
  it('holds the published rows of every part moved back and every half put together, before the cards are moved', async () => {
    card = asSplit();
    const held = jest.spyOn(holds, 'holdRowsOfLessons');
    await service.merge(undo(), user);
    expect(held).toHaveBeenCalledTimes(1);
    expect(held.mock.calls[0]!.slice(0, 2)).toEqual([tx, 'DIRECT']);
    expect([...new Set(held.mock.calls[0]![2])].sort()).toEqual([id(1), id(2), part(1), part(2), later(1)].sort());
    expect(held.mock.invocationCallOrder[0]!).toBeLessThan(move.mock.invocationCallOrder[0]!);
    held.mockRestore();
  });

  it('unlocks nothing when the move locked nothing, and writes each owner apart', async () => {
    card = asSplit();
    await service.merge(undo({ unlock: [], propagate: false, cards: [{ lessonIds: [part(1), part(2)] }], halves: [{ keepId: part(1), partIds: [], isGenerated: true, exemptFrom: ['LUNCH', 'FRAME'] }, { keepId: id(2), partIds: [part(2)], isGenerated: false, exemptFrom: [] }] }), user);
    expect(lockBlockIn).not.toHaveBeenCalled();
    expect(move.mock.calls[0]![1]).toMatchObject({ propagate: false });
    expect(move.mock.calls[0]![1]).not.toHaveProperty('leave');
    expect(tx['masterLesson']!['updateMany']).toHaveBeenCalledTimes(2);
    expect(mergeIn).toHaveBeenCalledTimes(1);
  });

  it('refuses an Ångra that names a lesson no card moves back', async () => {
    expect(await refusal(service.merge(undo({ halves: [{ keepId: id(7), partIds: [], isGenerated: true, exemptFrom: [] }] }), user))).toEqual([400, 'REQUEST_NOT_VALID']);
    expect(hold).not.toHaveBeenCalled();
  });

  it.each([
    ['a part somebody moved to another day', () => asSplit().map((row) => (row.id === part(2) ? { ...row, dayOfWeek: 3 } : row))],
    ['a part somebody moved to another time', () => asSplit().map((row) => (row.id === part(1) ? { ...row, startTime: at('10:00'), endTime: at('11:00') } : row))],
    ['a part somebody gave another length', () => asSplit().map((row) => (row.id === part(1) ? { ...row, endTime: at('10:30') } : row))],
    ['a part that is gone', () => asSplit().filter((row) => row.id !== part(2))],
    ['the half a part is put back into, gone', () => asSplit().filter((row) => row.id !== id(1))],
    ['the half after the period, gone', () => asSplit().filter((row) => row.id !== later(1))],
    ['nothing of it left (the Ångra said twice)', () => []],
  ])('refuses an Ångra after %s, with a code and before anything is written (g686 F5)', async (_what, world) => {
    card = world();
    expect(await refusal(service.merge(undo(), user))).toEqual([409, 'BLOCK_SPLIT_CHANGED']);
    expect(move).not.toHaveBeenCalled();
    expect(lockBlockIn).not.toHaveBeenCalled();
    expect(mergeIn).not.toHaveBeenCalled();
    expect(tx['masterLesson']!['updateMany']).not.toHaveBeenCalled();
  });

  it('takes the lock off the lessons the move locked that are still there: another card\'s lesson deleted since is no reason to keep the card moved', async () => {
    card = asSplit();
    await service.merge(undo({ unlock: [id(1), id(8), part(1)] }), user);
    expect(lockBlockIn).toHaveBeenCalledWith(tx, { blockId: id(50), isLocked: false, lessonIds: [id(1), part(1)] }, user);
  });

  it('gives a card\'s cuts and moves the mass change\'s time, and says a run that ran out with its own 409 (g686 F4, F6)', async () => {
    await service.split(body([1, 2]), user);
    expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function), { timeoutMs: massEditTimeoutMs() });
    hold.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Transaction already closed: A query cannot be executed on an expired transaction.', { code: 'P2028', clientVersion: 'x' }));
    const error = await service.split(body([1, 2]), user).catch((e: unknown) => e);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'BLOCK_SPLIT_TIMED_OUT', params: { seconds: massEditTimeoutMs() / 1000 } });
    // A transaction that never started is the server's to say, not a card that took too long.
    const never = new Prisma.PrismaClientKnownRequestError('Transaction API error: Unable to start a transaction in the given time.', { code: 'P2028', clientVersion: 'x' });
    hold.mockRejectedValue(never);
    await expect(service.split(body([1, 2]), user)).rejects.toBe(never);
  });

  it('answers a deadlock with another writer as a write conflict', async () => {
    hold.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('deadlock detected', { code: 'P2034', clientVersion: 'x' }));
    expect(await refusal(service.split(body([1, 2]), user))).toEqual([409, 'WRITE_CONFLICT']);
    hold.mockRejectedValue(new Error('something else'));
    await expect(service.split(body([1, 2]), user)).rejects.toThrow('something else');
  });
});
