import type { PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { ruledWeeksOf } from '../common/placement-locks';
import { FillReads } from '../board-fill/fill-reads';
import { SwapReads } from '../swaps/swap-reads';
import { CURRENT } from '../year-rollover/projected-rosters';
import { ConflictReads } from './conflict-reads';
import { DAY_CAP_PASSED, dayCapBrought, dayCapOf, dayRulesOfItems, dayRuleWarningsOf, LESSON_ON_RAST, readCapDays, type DayRuleInput, type DayRuleWarning } from './day-rules-judge';
import { judgeLessons, type JudgeItem } from './lesson-judge';
import type { DayEntry } from './lunch-break-reads';

/*
 * RASTERNA OCH DAGSTAKET FOR THE JUDGE (day-rules-judge.ts): what an edit is told and what a proposal is refused.
 *
 * A proposal is refused a rast it lies on and a day past "Max lektioner per dag". A person's own change is told only what it brings in: a class that had the lesson on that day and takes no
 * more of a rast than it did is not told again, and every class the change does bring onto one is told. The day maximum counts the week as the change leaves it: the lesson itself gone from
 * where it stood, the ones beside it counted, and a lesson written from a förläggning counted once.
 */

const YEAR = '00000000-0000-4000-8000-000000000001';
const SCHOOL = '00000000-0000-4000-8000-0000000000aa';
const WORLD = { academicYearId: YEAR, schoolId: SCHOOL, basis: CURRENT, gradeNumbering: 'NIOARIG' as const };

const clock = (hours: number, minutes = 0): Date => new Date(Date.UTC(1970, 0, 1, hours, minutes));
const at = (hours: number, minutes = 0): number => hours * 60 + minutes;

/** 7A and 9A have a rast 10:00-10:20; 9A has none of the second kind. */
const SPANS = new Map<string, readonly [number, number]>([
  ['7A', [7, 7]],
  ['9A', [9, 9]],
]);
const rast = (min: number, max: number, from: [number, number], to: [number, number], name = 'Rasten') => ({ name, minGradeLevel: min, maxGradeLevel: max, dayOfWeek: null, startTime: clock(...from), endTime: clock(...to) });
const BOTH = [rast(7, 7, [10, 0], [10, 20]), rast(9, 9, [10, 0], [10, 20])];

const row = (id: string, group: string, from: number, to: number, over: Record<string, unknown> = {}) => ({
  id,
  studentGroupId: group,
  subjectId: 's',
  startTime: clock(Math.floor(from / 60), from % 60),
  endTime: clock(Math.floor(to / 60), to % 60),
  exemptFrom: [],
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isLocked: false,
  isGenerated: true,
  fromPlacement: false,
  extraGroups: [] as Array<{ studentGroupId: string }>,
  _count: { participants: 0 },
  ...over,
});

interface World {
  cap?: number | null;
  rasts?: unknown[];
  lessons?: Array<ReturnType<typeof row>>;
  /** Förläggningar, and the lessons written from them ('W'), as readLunchYear's one statement answers them. */
  placements?: Array<Record<string, unknown>>;
}

function world({ cap = null, rasts = [], lessons = [], placements = [] }: World = {}): TxMock {
  const tx = createTxMock();
  tx['rast']!['findMany']!.mockResolvedValue(rasts);
  tx['lunchSetting']!['findUnique']!.mockResolvedValue({ lunchEnabled: false, lunchStartTime: null, lunchEndTime: null, lunchMinutes: 30, maxLessonsPerDayPerGroup: cap });
  tx['masterLesson']!['findMany']!.mockResolvedValue(lessons);
  tx['studentGroup']!['findMany']!.mockResolvedValue(['7A', '9A'].map((id) => ({ id, name: id, gradeLevel: id === '7A' ? 7 : 9 })));
  tx.$queryRaw.mockResolvedValue(placements);
  return tx;
}

const item = (from: number, to: number, over: Partial<JudgeItem> & { day?: number; extra?: string[]; recurrence?: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS' } = {}): JudgeItem => {
  const { day = 1, extra, recurrence, ...rest } = over;
  return {
    lesson: { id: 'moving', studentGroupId: '7A', subjectId: 's' },
    candidate: { dayOfWeek: day, startMinutes: from, endMinutes: to, teacherId: null, roomId: null, ...(extra ? { extraGroupIds: extra } : {}), ...(recurrence ? { recurrence } : {}) },
    stands: null,
    ...rest,
  };
};
const stood = (from: number, to: number, day = 1, extra: string[] = []) => ({ dayOfWeek: day, startMinutes: from, endMinutes: to, teacherId: null, roomId: null, extraGroupIds: extra });

const ask = async (tx: TxMock, items: JudgeItem[], over: Partial<DayRuleInput> = {}) =>
  dayRulesOfItems({ tx: tx as unknown as PrismaClient, world: WORLD, items, indexes: items.map((_, index) => index), spansOf: () => SPANS, reads: new ConflictReads(), ...over });
const rastClasses = async (tx: TxMock, one: JudgeItem, over: Partial<DayRuleInput> = {}): Promise<unknown[]> => ((await ask(tx, [one], over)).get(0)?.rasts ?? []).map((params) => params['className']);

describe('the rasts', () => {
  const tx = () => world({ rasts: BOTH });

  it('tells a new lesson on a rast, naming the class, the day, the rast and the school\'s clock', async () => {
    const found = await ask(tx(), [item(at(9, 30), at(10, 30))]);
    expect(found.get(0)).toEqual({ rasts: [{ className: '7A', day: 1, rast: 'Rasten', start: '10:00', end: '10:20' }] });
  });

  it('asks nothing of a lesson that ends where the rast begins, or begins where it ends', async () => {
    expect(await ask(tx(), [item(at(9), at(10)), item(at(10, 20), at(11))])).toEqual(new Map());
  });

  it('tells every class the change brings onto a rast, and a proposal the first only, which is enough to refuse it', async () => {
    const both = item(at(9, 30), at(10, 30), { extra: ['9A'], stands: stood(at(8), at(9), 1, ['9A']) });
    expect(await rastClasses(tx(), both)).toEqual(['7A', '9A']);
    expect(await rastClasses(tx(), both, { proposal: true })).toEqual(['7A']);
  });

  it('tells only the class that is given to a lesson that lay on a rast already', async () => {
    const added = item(at(9, 30), at(10, 30), { extra: ['9A'], stands: stood(at(9, 30), at(10, 30)) });
    expect(await rastClasses(tx(), added)).toEqual(['9A']);
  });

  it('tells nothing to a class the lesson had been given to already, moved within the day onto less of the rast', async () => {
    const shorter = item(at(9, 30), at(10, 10), { extra: ['9A'], stands: stood(at(9, 30), at(10, 20), 1, ['9A']) });
    expect(await rastClasses(tx(), shorter)).toEqual([]);
  });

  it('tells nothing when the class given to it has no rast there: what the old class broke is not said again', async () => {
    const added = item(at(9, 30), at(10, 30), { extra: ['9A'], stands: stood(at(9, 30), at(10, 30)) });
    expect(await rastClasses(world({ rasts: [BOTH[0]] }), added)).toEqual([]);
  });

  it('tells nothing when the lesson stays on the rast and takes less of it, or the same, and tells when it takes more', async () => {
    const shorter = item(at(9, 30), at(10, 10), { stands: stood(at(9, 30), at(10, 20)) });
    const same = item(at(9), at(10, 30), { stands: stood(at(9, 30), at(10, 30)) });
    const longer = item(at(9, 30), at(10, 15), { stands: stood(at(9, 30), at(10, 10)) });
    expect(await rastClasses(tx(), shorter)).toEqual([]);
    expect(await rastClasses(tx(), same)).toEqual([]);
    expect(await rastClasses(tx(), longer)).toEqual(['7A']);
  });

  it('tells the second rast of a day the lesson is stretched onto, though it lay on the first', async () => {
    const two = world({ rasts: [BOTH[0], rast(7, 7, [11, 0], [11, 10], 'Andra rasten')] });
    const stretched = item(at(9, 30), at(11, 5), { stands: stood(at(9, 30), at(10, 30)) });
    expect((await ask(two, [stretched])).get(0)?.rasts?.map((params) => params['rast'])).toEqual(['Andra rasten']);
  });

  it('tells again on another day, though the hours are the same', async () => {
    const moved = item(at(9, 30), at(10, 30), { day: 2, stands: stood(at(9, 30), at(10, 30), 1) });
    expect(await rastClasses(tx(), moved)).toEqual(['7A']);
  });

  it('refuses a proposal the rast it lies on though the lesson lay there before', async () => {
    const same = item(at(9), at(10, 30), { stands: stood(at(9, 30), at(10, 30)) });
    expect(await rastClasses(tx(), same, { proposal: true })).toEqual(['7A']);
  });

  it('asks nothing when the hours and the classes stay: a new room is no new rast, not even for a proposal', async () => {
    const room = item(at(9, 30), at(10, 30), { stands: stood(at(9, 30), at(10, 30)) });
    expect(await rastClasses(tx(), room)).toEqual([]);
    expect(await rastClasses(tx(), room, { proposal: true })).toEqual([]);
  });
});

describe('the reading of the rasts in a request of the board', () => {
  it('is not made again by the judge where the board\'s snapshot has made it: the warming of the reads hands the rasts over', async () => {
    for (const reads of [new SwapReads([]), new FillReads([])]) {
      jest.spyOn(reads, 'groupsInPlay').mockResolvedValue([]);
      jest.spyOn(reads, 'halvesOfClasses').mockResolvedValue([]);
      jest.spyOn(reads, 'pupilsOf').mockResolvedValue({ home: [], teaching: [] });
      await reads.warm({} as PrismaClient, { schoolId: SCHOOL, rasts: BOTH, lessons: [], groups: [], basis: CURRENT } as never);
      const tx = world();
      const found = await ask(tx, [item(at(10, 0), at(10, 40))], { reads });
      expect(found.get(0)!.rasts!.map((params) => params['className'])).toEqual(['7A']);
      expect(tx['rast']!['findMany']).not.toHaveBeenCalled();
    }
  });
});

describe('"Max lektioner per dag"', () => {
  const two = [row('a', '7A', at(8), at(9)), row('b', '7A', at(9), at(10))];
  const dayCapOfItem = async (tx: TxMock, one: JudgeItem, over: Partial<DayRuleInput> = {}) => (await ask(tx, [one], over)).get(0)?.dayCap ?? [];

  it('tells a day brought past it, with the class, the day, the count and the maximum, and nothing under it', async () => {
    expect(await dayCapOfItem(world({ cap: 2, lessons: two }), item(at(11), at(12)))).toEqual([{ className: '7A', day: 1, count: 3, cap: 2 }]);
    expect(await dayCapOfItem(world({ cap: 3, lessons: two }), item(at(11), at(12)))).toEqual([]);
    expect(await dayCapOfItem(world({ cap: null, lessons: two }), item(at(11), at(12)))).toEqual([]);
  });

  it('counts the lesson that moves once, on the day it lands, and not where it stood', async () => {
    const moving = [...two, row('moving', '7A', at(11), at(12))];
    expect(await dayCapOfItem(world({ cap: 3, lessons: moving }), item(at(13), at(14), { stands: stood(at(11), at(12)) }))).toEqual([]);
  });

  it('does not count a lesson that leaves the day in the same change (excludeIds)', async () => {
    expect(await dayCapOfItem(world({ cap: 2, lessons: two }), item(at(11), at(12), { excludeIds: ['a'] }))).toEqual([]);
  });

  it('counts the lessons of the change that stand beside it, for its own class and for a class it is given to', async () => {
    const beside = (group: string, extra: string[] = []) =>
      ({ id: `x-${group}`, studentGroupId: group, extraGroups: extra.map((studentGroupId) => ({ studentGroupId })), recurrence: 'ALL_WEEKS', startDate: null, endDate: null }) as never;
    expect(await dayCapOfItem(world({ cap: 2 }), item(at(11), at(12), { alongside: [beside('7A'), beside('7A')] }))).toHaveLength(1);
    // A class it is given to: the lesson beside it is of another class but is also for that one.
    const given = item(at(11), at(12), { extra: ['9A'], alongside: [beside('other', ['9A']), beside('other', ['9A'])] });
    expect(await dayCapOfItem(world({ cap: 2 }), given)).toEqual([{ className: '9A', day: 1, count: 3, cap: 2 }]);
  });

  it('counts odd and even weeks apart, and a lesson that comes to the other weeks fills them', async () => {
    const halves = [row('a', '7A', at(8), at(9)), row('odd', '7A', at(9), at(10), { recurrence: 'ODD_WEEKS' })];
    const even = item(at(11), at(12), { recurrence: 'EVEN_WEEKS', stands: stood(at(11), at(12)) });
    const all = item(at(11), at(12), { recurrence: 'ALL_WEEKS', stands: stood(at(11), at(12)) });
    expect(await dayCapOfItem(world({ cap: 2, lessons: halves }), even)).toEqual([]);
    expect(await dayCapOfItem(world({ cap: 2, lessons: halves }), all)).toEqual([{ className: '7A', day: 1, count: 3, cap: 2 }]);
  });

  it('counts a lesson of a term on its last day too, and reads the läsår only when a lesson is dated', async () => {
    const day = new Date(Date.UTC(2026, 7, 31));
    const single = { startDate: day, endDate: day };
    const lessons = [row('a', '7A', at(8), at(9)), row('b', '7A', at(9), at(10), single)];
    const tx = world({ cap: 2, lessons });
    tx['academicYear']!['findUnique']!.mockResolvedValue({ startDate: new Date(Date.UTC(2026, 7, 17)), endDate: new Date(Date.UTC(2027, 5, 11)) });
    const landing = item(at(11), at(12));
    landing.candidate = { ...landing.candidate, ...single };
    expect(await dayCapOfItem(tx, landing)).toEqual([{ className: '7A', day: 1, count: 3, cap: 2 }]);
    expect(tx['academicYear']!['findUnique']).toHaveBeenCalledTimes(1);

    const undated = world({ cap: 2, lessons: two });
    await dayCapOfItem(undated, item(at(11), at(12)));
    expect(undated['academicYear']!['findUnique']).not.toHaveBeenCalled();
  });

  const writtenRow = (over: Record<string, unknown> = {}) => ({ kind: 'W', id: 'w', dayOfWeek: 1, startTime: clock(8), endTime: clock(9), recurrence: 'ALL_WEEKS', studentGroupId: '7A', subjectId: 's', startDate: null, endDate: null, low: 0, ...over });

  it('counts a förläggning, and the lesson written from it once: the two are one lesson of the day', async () => {
    const placement = { kind: 'P', id: 'p', dayOfWeek: 1, startTime: clock(8), minutes: 60, recurrence: 'ALL_WEEKS', studentGroupId: '7A', subjectId: 's', startDate: null, endDate: null };
    const written = row('w', '7A', at(8), at(9), { fromPlacement: true });
    const full = item(at(11), at(12));
    expect(await dayCapOfItem(world({ cap: 2, lessons: [row('b', '7A', at(9), at(10))], placements: [placement] }), full)).toHaveLength(1);
    expect(await dayCapOfItem(world({ cap: 2, lessons: [written], placements: [placement, writtenRow()] }), full)).toEqual([]);
  });

  it('counts a lesson left behind by a moved förläggning on its own day, and the förläggning on the row’s', async () => {
    const moved = { kind: 'P', id: 'p', dayOfWeek: 2, startTime: clock(10), minutes: 60, recurrence: 'ALL_WEEKS', studentGroupId: '7A', subjectId: 's', startDate: null, endDate: null };
    const lessonsOn: Record<number, Array<ReturnType<typeof row>>> = { 1: [row('w', '7A', at(8), at(9), { fromPlacement: true }), row('b', '7A', at(9), at(10))], 2: [row('c', '7A', at(8), at(9))] };
    const tx = world({ cap: 2, placements: [moved, writtenRow()] });
    tx['masterLesson']!['findMany']!.mockImplementation(async (args: { where: { dayOfWeek: number } }) => lessonsOn[args.where.dayOfWeek] ?? []);
    // Monday holds the lesson on the board, Tuesday the förläggning the next Generera lays there.
    expect(await dayCapOfItem(tx, item(at(11), at(12)))).toEqual([{ className: '7A', day: 1, count: 3, cap: 2 }]);
    expect(await dayCapOfItem(tx, item(at(11), at(12), { day: 2 }))).toEqual([{ className: '7A', day: 2, count: 3, cap: 2 }]);
  });

  it('does not count a written lesson of the same change beside its förläggning', async () => {
    // Two lessons of one day change places: one of them is written from the förläggning that stands there.
    const placement = { kind: 'P', id: 'p', dayOfWeek: 1, startTime: clock(8), minutes: 60, recurrence: 'ALL_WEEKS', studentGroupId: '7A', subjectId: 's', startDate: null, endDate: null };
    const tx = world({ cap: 2, lessons: [row('w', '7A', at(8), at(9), { fromPlacement: true }), row('b', '7A', at(9), at(10))], placements: [placement, writtenRow()] });
    const sibling = { id: 'w', studentGroupId: '7A', extraGroups: [], recurrence: 'ALL_WEEKS', startDate: null, endDate: null } as never;
    const swap = item(at(8), at(9), { lesson: { id: 'b', studentGroupId: '7A', subjectId: 's' }, stands: stood(at(9), at(10)), alongside: [sibling], excludeIds: ['w'] });
    expect(await dayCapOfItem(tx, swap)).toEqual([]);
  });

  it('adds nothing to a day when a lesson its förläggning is counted for is put back', async () => {
    const placement = { kind: 'P', id: 'p', dayOfWeek: 1, startTime: clock(8), minutes: 60, recurrence: 'ALL_WEEKS', studentGroupId: '7A', subjectId: 's', startDate: null, endDate: null };
    const world2 = () => world({ cap: 2, lessons: [row('b', '7A', at(9), at(10))], placements: [placement, writtenRow({ id: 'moving', low: 1 })] });
    expect(await dayCapOfItem(world2(), item(at(8), at(9)))).toEqual([]);
    // Another lesson lands on the same day and hour: it is one more.
    expect(await dayCapOfItem(world2(), item(at(8), at(9), { lesson: { id: 'other', studentGroupId: '7A', subjectId: 's' } }))).toHaveLength(1);
  });

  it('counts a förläggning of another subject as a lesson of its own, though the class, the hours and the weeks are the same, and a post’s written lesson once though its dates were changed', async () => {
    const autumn = { startDate: new Date(Date.UTC(2026, 7, 17)), endDate: new Date(Date.UTC(2026, 11, 18)) };
    const spring = { startDate: new Date(Date.UTC(2027, 0, 11)), endDate: new Date(Date.UTC(2027, 5, 11)) };
    const rowOf = (subjectId: string, window: { startDate: Date; endDate: Date }) => ({ kind: 'P', id: `p-${subjectId}`, dayOfWeek: 1, startTime: clock(8), minutes: 60, recurrence: 'ALL_WEEKS', studentGroupId: '7A', subjectId, ...window });
    const written = row('w', '7A', at(8), at(9), { fromPlacement: true, ...autumn });
    // How many the day holds in each week the rules are asked in.
    const read = async (placement: Record<string, unknown>): Promise<number[]> => {
      const entries = (await readCapDays(world({ cap: 2, lessons: [written], placements: [placement, writtenRow(autumn)] }) as unknown as PrismaClient, WORLD, [1], new ConflictReads())).get(1)!;
      return ruledWeeksOf(entries.flatMap((entry) => (entry.pair ? [entry.pair] : [])))().map((week) => entries.filter((entry) => !week.skips(entry.id)).length);
    };
    expect(await read(rowOf('s', autumn))).toEqual([1]);
    expect(await read(rowOf('other', autumn))).toEqual([2]);
    // A post is one class's one subject in a year: a row of its with other dates is the post's, moved on since the lesson was written. Each of the two weeks holds one of them.
    expect(await read(rowOf('s', spring))).toEqual([1, 1]);
  });

  it('reads the lessons of the weekday that are not parked', async () => {
    const tx = world({ cap: 2, lessons: two });
    await dayCapOfItem(tx, item(at(11), at(12)));
    expect(tx['masterLesson']!['findMany']!.mock.calls[0]![0]).toMatchObject({ where: { academicYearId: YEAR, dayOfWeek: 1, isParked: false } });
  });

  it('leaves it to the caller that counts it (capByCaller): no day is read', async () => {
    const tx = world({ cap: 2, lessons: two });
    expect(await dayCapOfItem(tx, item(at(11), at(12)), { capByCaller: true })).toEqual([]);
    expect(tx['masterLesson']!['findMany']).not.toHaveBeenCalled();
  });

  it('reads the setting once for the reads in hand', async () => {
    const tx = world({ cap: 2 });
    const reads = new ConflictReads();
    expect(await dayCapOf(tx as unknown as PrismaClient, SCHOOL, reads)).toBe(2);
    await dayCapOf(tx as unknown as PrismaClient, SCHOOL, reads);
    expect(tx['lunchSetting']!['findUnique']).toHaveBeenCalledTimes(1);
  });

  it('asks a change of many lessons of the finished week against the week as it stood: two that swap days fill none', async () => {
    const days = async (monday: Array<ReturnType<typeof row>>, tuesday: Array<ReturnType<typeof row>>) => {
      const tx = world({ cap: 2 });
      tx['masterLesson']!['findMany']!.mockImplementation(async (args: { where: { dayOfWeek: number } }) => (args.where.dayOfWeek === 1 ? monday : tuesday));
      return { tx, held: await readCapDays(tx as unknown as PrismaClient, WORLD, [1, 2], new ConflictReads()) };
    };
    const before = await days([row('a', '7A', at(8), at(9)), row('b', '7A', at(9), at(10))], [row('c', '7A', at(8), at(9))]);
    const swapped = await days([row('a', '7A', at(8), at(9)), row('c', '7A', at(9), at(10))], [row('b', '7A', at(8), at(9))]);
    const moved = await days([row('a', '7A', at(8), at(9)), row('b', '7A', at(9), at(10)), row('c', '7A', at(10), at(11))], []);
    const brought = (after: typeof before) => dayCapBrought(after.tx as unknown as PrismaClient, WORLD, new ConflictReads(), before.held, after.held, 2);
    expect(await brought(swapped)).toEqual([]);
    expect(await brought(moved)).toEqual([{ code: DAY_CAP_PASSED, params: { className: '7A', day: 1, count: 3, cap: 2 } }]);
  });
});

describe('the warnings of an edit', () => {
  const full = (className: string, day: number, count: number): DayRuleWarning => ({ code: DAY_CAP_PASSED, params: { className, day, count, cap: 2 } });
  const onRast = (className: string): DayRuleWarning => ({ code: LESSON_ON_RAST, params: { className, day: 1, rast: 'Rasten', start: '10:00', end: '10:20' } });

  it('says a day once, with its fullest count, and each rast once', () => {
    expect(dayRuleWarningsOf([{ dayRules: [full('7A', 1, 3), onRast('7A')] }, {}, { dayRules: [full('7A', 1, 4), onRast('7A'), onRast('9A'), full('7A', 2, 3)] }])).toEqual([
      full('7A', 1, 4),
      onRast('7A'),
      onRast('9A'),
      full('7A', 2, 3),
    ]);
    expect(dayRuleWarningsOf([{ dayRules: [full('7A', 1, 4)] }, { dayRules: [full('7A', 1, 3)] }])).toEqual([full('7A', 1, 4)]);
  });
});

describe('judgeLessons asks the day rules of what a change moves, and of nothing else', () => {
  const masters = { findConflicts: jest.fn(async () => []) };
  const rows = [row('a', '7A', at(8), at(9)), row('b', '7A', at(9), at(10))];
  const judged = async (one: JudgeItem, proposal = false) => {
    const tx = world({ cap: 2, lessons: rows });
    tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: '7A', name: '7A', gradeLevel: 7, halfOfId: null, replacesSubjectId: null, academicYearId: YEAR, kind: 'CLASS' }]);
    return (await judgeLessons(tx as unknown as PrismaClient, masters, WORLD, [one], proposal ? { proposal: true } : {}))[0]!;
  };
  const moved = item(at(11), at(12), { stands: stood(at(11), at(12), 2) });
  const locked = item(at(11), at(12), { stands: stood(at(11), at(12)), locks: true });

  it('tells a move that fills the day, and refuses a proposal of it', async () => {
    expect((await judged(moved)).dayRules).toEqual([{ code: DAY_CAP_PASSED, params: { className: '7A', day: 1, count: 3, cap: 2 } }]);
    expect((await judged(moved, true)).refusals.map((refusal) => refusal.reason)).toEqual(['DAY_CAP']);
  });

  it('asks nothing of a lock that moves nothing', async () => {
    const verdict = await judged(locked);
    expect(verdict.ok).toBe(true);
    expect(verdict.dayRules).toBeUndefined();
  });

  // Nothing moves, so the edit's own write says `locks` (changesWeeksInPlace, master-lessons.service.ts), which is what puts it among the board's.
  it('asks the day maximum of a lesson whose weeks alone change', async () => {
    const weeks = item(at(11), at(12), { recurrence: 'ALL_WEEKS', stands: { ...stood(at(11), at(12)), recurrence: 'EVEN_WEEKS' }, locks: true });
    expect((await judged(weeks)).dayRules).toEqual([{ code: DAY_CAP_PASSED, params: { className: '7A', day: 1, count: 3, cap: 2 } }]);
  });
});

describe('the weeks a change of many lessons is judged in', () => {
  const entry = (id: string, start: number, over: Partial<DayEntry> = {}): DayEntry => ({ id, groupIds: ['7A'], startMinutes: start, endMinutes: start + 60, startDate: null, endDate: null, recurrence: 'ALL_WEEKS', ...over });
  const pair = { lessonId: 'w', rowId: 'row:p', apart: false };
  const brought = (before: Array<[number, DayEntry[]]>, after: Array<[number, DayEntry[]]>) =>
    dayCapBrought(world() as unknown as PrismaClient, WORLD, new ConflictReads(), new Map(before), new Map(after), 1).then((found) => found.map((warning) => warning.params));

  it('counts a written lesson where it was moved to, its förläggning staying where it was', async () => {
    const found = await brought(
      [[1, [entry('w', at(8), { pair }), entry('row:p', at(8), { pair })]], [2, [entry('b', at(9))]]],
      [[1, [entry('row:p', at(8), { pair: { ...pair, apart: true } })]], [2, [entry('b', at(9)), entry('w', at(8), { pair: { ...pair, apart: true } })]]],
    );
    expect(found).toEqual([{ className: '7A', day: 2, count: 2, cap: 1 }]);
  });

  it('says nothing of a lesson moved back onto its förläggning', async () => {
    const away = { ...pair, apart: true };
    expect(
      await brought(
        [[1, [entry('row:p', at(8), { pair: away })]], [2, [entry('w', at(8), { pair: away })]]],
        [[1, [entry('w', at(8), { pair }), entry('row:p', at(8), { pair })]], [2, []]],
      ),
    ).toEqual([]);
  });
});
