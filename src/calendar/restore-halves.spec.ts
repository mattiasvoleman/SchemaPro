import { chainsOfHalves, joinHalvesTheVersionHolds, runsTheVersionHolds, type YearTemplate } from './restore-halves';
import { templateKey } from './restore-calendar';
import { createTxMock } from '../../test/utils/prisma-mock';

const lesson = (over: Partial<YearTemplate> = {}): YearTemplate => ({
  id: 'a',
  subjectId: 's',
  studentGroupId: 'g',
  teacherId: 't',
  coTeacherId: null,
  roomId: 'r',
  dayOfWeek: 1,
  startTime: '09:00',
  endTime: '10:00',
  isParked: false,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  extraGroupIds: [],
  studentIds: [],
  ...over,
});

describe('chainsOfHalves (E6-2, g566)', () => {
  it('finds two lessons that are equal in everything but the weeks and follow on from each other', () => {
    const first = lesson({ id: 'a', endDate: '2026-10-04' });
    const second = lesson({ id: 'b', startDate: '2026-10-05' });
    expect(chainsOfHalves([second, first]).map((chain) => chain.map((half) => half.id))).toEqual([['a', 'b']]);
  });

  it('follows three, keeps two chains apart, and leaves a lesson that stands alone', () => {
    const chain = (g: string) => [
      lesson({ id: `${g}1`, studentGroupId: g, endDate: '2026-10-04' }),
      lesson({ id: `${g}2`, studentGroupId: g, startDate: '2026-10-05', endDate: '2026-12-20' }),
      lesson({ id: `${g}3`, studentGroupId: g, startDate: '2026-12-21' }),
    ];
    const chains = chainsOfHalves([...chain('x'), ...chain('y'), lesson({ id: 'alone', studentGroupId: 'z' })]);
    expect(chains.map((c) => c.map((h) => h.id)).sort()).toEqual([['x1', 'x2', 'x3'], ['y1', 'y2', 'y3']]);
  });

  it('does not join across a gap, a teacher, a room, a clock, a parity or the tray', () => {
    const first = lesson({ id: 'a', endDate: '2026-10-04' });
    for (const over of [{ startDate: '2026-10-12' }, { startDate: '2026-10-05', teacherId: 'u' }, { startDate: '2026-10-05', roomId: 'q' }, { startDate: '2026-10-05', endTime: '10:30' }, { startDate: '2026-10-05', recurrence: 'ODD_WEEKS' as const }, { startDate: '2026-10-05', isParked: true }]) {
      expect(chainsOfHalves([first, lesson({ id: 'b', ...over })])).toEqual([]);
    }
  });
});

describe('runsTheVersionHolds: a part of a chain is joined as well (g566, the coordinator)', () => {
  const a = () => lesson({ id: 'a', endDate: '2026-10-04' });
  const b = () => lesson({ id: 'b', startDate: '2026-10-05', endDate: '2026-12-20' });
  const c = () => lesson({ id: 'c', startDate: '2026-12-21' });
  const ids = (runs: YearTemplate[][]) => runs.map((run) => run.map((half) => half.id));

  it('joins the two that were one when the version was saved between the two cuts, and leaves the half the version holds', () => {
    // Cut once, saved (A and B+C), and B+C cut again.
    expect(ids(runsTheVersionHolds([c(), b(), a()], [lesson({ id: 'v1', endDate: '2026-10-04' }), lesson({ id: 'v2', startDate: '2026-10-05' })]))).toEqual([['b', 'c']]);
    // And the other way round: A+B is one in the version, and C stands.
    expect(ids(runsTheVersionHolds([a(), b(), c()], [lesson({ id: 'v1', endDate: '2026-12-20' }), lesson({ id: 'v2', startDate: '2026-12-21' })]))).toEqual([['a', 'b']]);
  });

  it('joins the longest part the version holds, and two parts of one chain', () => {
    const d = lesson({ id: 'd', startDate: '2026-12-21', endDate: '2027-02-28' });
    const e = lesson({ id: 'e', startDate: '2027-03-01' });
    expect(ids(runsTheVersionHolds([a(), b(), c()], [lesson({ id: 'v' })]))).toEqual([['a', 'b', 'c']]);
    expect(ids(runsTheVersionHolds([a(), b(), d, e], [lesson({ id: 'v1', endDate: '2026-12-20' }), lesson({ id: 'v2', startDate: '2026-12-21' })]))).toEqual([['a', 'b'], ['d', 'e']]);
  });

  it('lets each lesson of the version answer for one run only', () => {
    // Two lessons that are equal, both cut at the same week; the version holds one of them.
    const twice = [a(), lesson({ ...c(), id: 'c1', startDate: '2026-10-05' }), lesson({ ...a(), id: 'a2' }), lesson({ id: 'c2', startDate: '2026-10-05' })];
    expect(runsTheVersionHolds(twice, [lesson({ id: 'v' })])).toHaveLength(1);
    expect(runsTheVersionHolds(twice, [lesson({ id: 'v1' }), lesson({ id: 'v2' })])).toHaveLength(2);
  });

  it('joins the longest part first when the version holds two parts that begin at the same lesson (g566b)', () => {
    const whole = lesson({ id: 'w' });
    const toB = lesson({ id: 'ab', endDate: '2026-12-20' });
    expect(ids(runsTheVersionHolds([a(), b(), c()], [toB, whole]))).toEqual([['a', 'b', 'c']]);
  });

  it('joins nothing for a lesson the version does not hold, though the year has a whole lesson just like the halves\' (g566b: the year\'s own lesson is no credit for the version)', () => {
    const alike = lesson({ id: 'alike' });
    expect(runsTheVersionHolds([a(), b(), c(), alike], [lesson({ id: 'other', teacherId: 'someone else' })])).toEqual([]);
    // Nor for the parts of the halves, when another lesson of the year is just like that part.
    const alikeAb = lesson({ id: 'alike-ab', endDate: '2026-12-20' });
    expect(runsTheVersionHolds([a(), b(), c(), alikeAb], [lesson({ id: 'other', teacherId: 'someone else' })])).toEqual([]);
  });

  it('joins nothing for a lesson the year has as the version holds it: the whole beside its halves, or the halves themselves', () => {
    expect(runsTheVersionHolds([a(), lesson({ id: 'rest', startDate: '2026-10-05' }), lesson({ id: 'whole' })], [lesson({ id: 'v' })])).toEqual([]);
    expect(runsTheVersionHolds([a(), b(), c()], [a(), b(), c()])).toEqual([]);
  });
});

describe('joinHalvesTheVersionHolds', () => {
  const halves = () => [lesson({ id: 'a', endDate: '2026-10-04' }), lesson({ id: 'b', startDate: '2026-10-05', endDate: '2026-12-20' }), lesson({ id: 'c', startDate: '2026-12-21' })];

  it('joins a chain the version holds as ONE lesson: rows to the first, its end set, the others deleted after their rows have left', async () => {
    const tx = createTxMock();
    const wanted = lesson({ id: 'v' });
    const { current, joined } = await joinHalvesTheVersionHolds(tx as never, halves(), [wanted]);
    expect(joined).toBe(2);
    expect(current.map((l) => [l.id, l.startDate, l.endDate])).toEqual([['a', null, null]]);
    expect(tx.masterLesson.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'a' }, data: { endDate: null } }));
    expect(tx.masterLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['b', 'c'] } } });
    const order = [...tx.$queryRaw.mock.invocationCallOrder, ...tx.$executeRaw.mock.invocationCallOrder, ...tx.masterLesson.deleteMany.mock.invocationCallOrder];
    expect(Math.max(...tx.$executeRaw.mock.invocationCallOrder)).toBeLessThan(tx.masterLesson.deleteMany.mock.invocationCallOrder[0]!);
    expect(order.length).toBeGreaterThan(3);
  });

  it('stamps the rows it moves with a time of the API\'s, never the database\'s (the feed reads its version from it)', async () => {
    const tx = createTxMock();
    const before = Date.now();
    await joinHalvesTheVersionHolds(tx as never, halves(), [lesson({ id: 'v' })]);
    const update = tx.$executeRaw.mock.calls
      .map(([sql]) => sql as unknown as { strings?: readonly string[]; values: readonly unknown[] })
      .find((sql) => sql.strings?.join('').includes('UPDATE "CalendarLessons"'))!;
    expect(update.strings!.join('?')).not.toContain('now()');
    const stamp = update.values.find((value): value is Date => value instanceof Date)!;
    expect(stamp.getTime()).toBeGreaterThanOrEqual(before);
    expect(stamp.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('moves the later halves\' rows to the first, and holds them first (g566b): the statement names the first and the later halves, and the hold comes before it', async () => {
    const tx = createTxMock();
    await joinHalvesTheVersionHolds(tx as never, halves(), [lesson({ id: 'v' })]);
    const sqlOf = (call: unknown[]) => call[0] as { strings?: readonly string[]; values?: readonly unknown[] };
    const move = tx.$executeRaw.mock.calls.map(sqlOf).find((sql) => (sql.strings ?? []).join('').includes('UPDATE "CalendarLessons"'))!;
    expect(move.values).toEqual(expect.arrayContaining(['a', ['b', 'c']]));
    const hold = tx.$queryRaw.mock.calls.map(sqlOf).find((sql) => (sql.strings ?? []).join('').includes('FOR UPDATE OF c'))!;
    expect(hold.values).toEqual([['b', 'c']]);
    const holdAt = tx.$queryRaw.mock.invocationCallOrder[tx.$queryRaw.mock.calls.map(sqlOf).indexOf(hold)]!;
    const moveAt = tx.$executeRaw.mock.invocationCallOrder[tx.$executeRaw.mock.calls.map(sqlOf).indexOf(move)]!;
    expect(holdAt).toBeLessThan(moveAt);
  });

  it('joins a part of a chain and gives the pairing the lessons as they stand after', async () => {
    const tx = createTxMock();
    const { current, joined } = await joinHalvesTheVersionHolds(tx as never, halves(), [lesson({ id: 'v1', endDate: '2026-10-04' }), lesson({ id: 'v2', startDate: '2026-10-05' })]);
    expect(joined).toBe(1);
    expect(current.map((l) => [l.id, l.startDate, l.endDate])).toEqual([['a', null, '2026-10-04'], ['b', '2026-10-05', null]]);
    expect(tx.masterLesson.deleteMany).toHaveBeenCalledTimes(1);
    expect(tx.masterLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['c'] } } });
  });

  it('joins nothing when the version holds the halves, or a lesson that is not their whole', async () => {
    const tx = createTxMock();
    expect((await joinHalvesTheVersionHolds(tx as never, halves(), halves())).joined).toBe(0);
    expect((await joinHalvesTheVersionHolds(tx as never, halves(), [lesson({ id: 'v', teacherId: 'someone else' })])).joined).toBe(0);
    expect((await joinHalvesTheVersionHolds(tx as never, halves(), [lesson({ id: 'v', endDate: '2027-01-01' })])).joined).toBe(0);
    expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
    expect(templateKey(lesson())).toEqual(templateKey(lesson({ id: 'other' })));
  });
});
