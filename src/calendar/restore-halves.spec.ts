import {
  bandedRunsTheVersionHolds,
  chainsOfHalves,
  cutBandedHalves,
  cutRunsTheVersionHolds,
  halvesToMove,
  joinBandedHalves,
  joinHalvesTheVersionHolds,
  pairChains,
  recutRunsTheVersionHolds,
  runsTheVersionHolds,
  runsToJoin,
  type VersionTemplate,
  type YearTemplate,
} from './restore-halves';
import * as restoreCalendar from './restore-calendar';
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

/** The statements a fake transaction was sent through $executeRaw, as their text (the placeholders as ?) and their values. */
const executed = (tx: ReturnType<typeof createTxMock>) =>
  tx.$executeRaw.mock.calls.map(([query]) => {
    const sql = query as unknown as { strings?: readonly string[]; values: readonly unknown[] };
    return { text: (sql.strings ?? []).join('?'), values: sql.values };
  });
/** A fake transaction that answers a write of the lessons' ends with the number of lessons it names, as the database does, so that a restore that joined fewer than it meant to (g659 F6) is told. */
const armed = () => {
  const tx = createTxMock();
  tx.$executeRaw.mockImplementation(async (query?: { strings?: readonly string[]; values: readonly unknown[] }) =>
    (query?.strings ?? []).join('?').includes('SET "endDate"') ? ((query!.values.find(Array.isArray) as unknown[] | undefined)?.length ?? 0) : 0,
  );
  return tx;
};
const bandStatements = (tx: ReturnType<typeof createTxMock>) => executed(tx).filter((statement) => statement.text.includes('"MasterLessons"') && statement.text.includes('"splitOfId"'));
const endStatements = (tx: ReturnType<typeof createTxMock>) => executed(tx).filter((statement) => statement.text.includes('SET "endDate"'));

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
    const tx = armed();
    const wanted = lesson({ id: 'v' });
    const { current, joined } = await joinHalvesTheVersionHolds(tx as never, halves(), [wanted]);
    expect(joined).toBe(2);
    expect(current.map((l) => [l.id, l.startDate, l.endDate])).toEqual([['a', null, null]]);
    // The end of the first is set in one statement: the lesson and the end it takes (the last half's: none).
    expect(endStatements(tx).map((statement) => statement.values.filter(Array.isArray))).toEqual([[['a'], [null]]]);
    expect(tx.masterLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['b', 'c'] } } });
    const order = [...tx.$queryRaw.mock.invocationCallOrder, ...tx.$executeRaw.mock.invocationCallOrder, ...tx.masterLesson.deleteMany.mock.invocationCallOrder];
    expect(Math.max(...tx.$executeRaw.mock.invocationCallOrder)).toBeLessThan(tx.masterLesson.deleteMany.mock.invocationCallOrder[0]!);
    expect(order.length).toBeGreaterThan(3);
  });

  it('has the lessons cut from a half that goes cut from the first in the list it returns, and none cut from itself: the first\'s own band to a half that goes is none (g659b F8)', async () => {
    const tx = armed();
    const chain = [lesson({ id: 'a', endDate: '2026-10-04', splitOfId: 'b' }), lesson({ id: 'b', startDate: '2026-10-05', endDate: '2026-12-20' }), lesson({ id: 'c', startDate: '2026-12-21', splitOfId: 'b' })];
    // The year has a lesson cut from the half that goes (c, from b), and the first itself is cut from that half (a reverse band, which no flow makes but the table allows).
    const { current } = await joinHalvesTheVersionHolds(tx as never, chain, [lesson({ id: 'v', endDate: '2026-12-20' })]);
    expect(current.map((l) => [l.id, l.splitOfId ?? null])).toEqual([['a', null], ['c', 'a']]);
  });

  it('stamps the rows it moves with a time of the API\'s, never the database\'s (the feed reads its version from it)', async () => {
    const tx = armed();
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
    const tx = armed();
    await joinHalvesTheVersionHolds(tx as never, halves(), [lesson({ id: 'v' })]);
    const sqlOf = (call: unknown[]) => call[0] as { strings?: readonly string[]; values?: readonly unknown[] };
    const move = tx.$executeRaw.mock.calls.map(sqlOf).find((sql) => (sql.strings ?? []).join('').includes('UPDATE "CalendarLessons"'))!;
    // One statement for every run: the later halves and the first each of them goes to.
    expect(move.values).toEqual(expect.arrayContaining([['b', 'c'], ['a', 'a']]));
    const hold = tx.$queryRaw.mock.calls.map(sqlOf).find((sql) => (sql.strings ?? []).join('').includes('FOR UPDATE OF c'))!;
    expect(hold.values).toEqual([['b', 'c']]);
    const holdAt = tx.$queryRaw.mock.invocationCallOrder[tx.$queryRaw.mock.calls.map(sqlOf).indexOf(hold)]!;
    const moveAt = tx.$executeRaw.mock.invocationCallOrder[tx.$executeRaw.mock.calls.map(sqlOf).indexOf(move)]!;
    expect(holdAt).toBeLessThan(moveAt);
  });

  it('joins a part of a chain and gives the pairing the lessons as they stand after', async () => {
    const tx = armed();
    const { current, joined } = await joinHalvesTheVersionHolds(tx as never, halves(), [lesson({ id: 'v1', endDate: '2026-10-04' }), lesson({ id: 'v2', startDate: '2026-10-05' })]);
    expect(joined).toBe(1);
    expect(current.map((l) => [l.id, l.startDate, l.endDate])).toEqual([['a', null, '2026-10-04'], ['b', '2026-10-05', null]]);
    expect(tx.masterLesson.deleteMany).toHaveBeenCalledTimes(1);
    expect(tx.masterLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['c'] } } });
    // Nothing is cut from the half that goes: no statement asks the table for the halves cut from it.
    expect(bandStatements(tx)).toEqual([]);
  });

  it('gives the halves cut from a half that goes to the first, in the table and in the list it returns (g659): the omsnitt that follows reads the chain by the band', async () => {
    const tx = armed();
    const chain = [
      lesson({ id: 'a', endDate: '2026-10-04' }),
      lesson({ id: 'b', startDate: '2026-10-05', endDate: '2026-12-20', splitOfId: 'a' }),
      lesson({ id: 'c', startDate: '2026-12-21', endDate: '2027-02-14', splitOfId: 'b' }),
      lesson({ id: 'd', startDate: '2027-02-15', splitOfId: 'c' }),
    ];
    // The version holds b and c as ONE lesson, and a and d as they are: c goes into b, and d, cut from c, is cut from b now (the table lets go of a band to a deleted lesson: SET NULL).
    const version = [lesson({ id: 'v1', endDate: '2026-10-04' }), lesson({ id: 'v2', startDate: '2026-10-05', endDate: '2027-02-14' }), lesson({ id: 'v3', startDate: '2027-02-15' })];
    const { current } = await joinHalvesTheVersionHolds(tx as never, chain, version);
    expect(current.map((l) => [l.id, l.splitOfId ?? null])).toEqual([['a', null], ['b', 'a'], ['d', 'b']]);
    // One statement: the halves that go and the first each of them goes to; before the deletion, which would let go of the band (SET NULL).
    expect(bandStatements(tx).map((statement) => statement.values.filter(Array.isArray))).toEqual([[['c'], ['b'], ['c']]]);
    expect(Math.min(...tx.$executeRaw.mock.invocationCallOrder)).toBeLessThan(tx.masterLesson.deleteMany.mock.invocationCallOrder[0]!);
    expect(tx.$executeRaw.mock.invocationCallOrder[tx.$executeRaw.mock.calls.findIndex(([query]) => ((query as { strings?: readonly string[] }).strings ?? []).join('').includes('"splitOfId"'))]).toBeLessThan(tx.masterLesson.deleteMany.mock.invocationCallOrder[0]!);
  });

  it('gives the halves cut from EACH half that goes to the first when the run has more than two halves (g659b): in the table and in the list', async () => {
    const tx = armed();
    const chain = [
      lesson({ id: 'a', endDate: '2026-10-04' }),
      lesson({ id: 'b', startDate: '2026-10-05', endDate: '2026-12-20', splitOfId: 'a' }),
      lesson({ id: 'c', startDate: '2026-12-21', endDate: '2027-02-14', splitOfId: 'b' }),
      lesson({ id: 'd', startDate: '2027-02-15', endDate: '2027-04-04', splitOfId: 'c' }),
      lesson({ id: 'e', startDate: '2027-04-05', splitOfId: 'd' }),
    ];
    // The version holds b, c and d as ONE lesson (a and e as they are): c and d go into b, and e, cut from d, is cut from b now. Only the half cut from the LAST half that goes is not the half after the first.
    const version = [lesson({ id: 'v1', endDate: '2026-10-04' }), lesson({ id: 'v2', startDate: '2026-10-05', endDate: '2027-04-04' }), lesson({ id: 'v3', startDate: '2027-04-05' })];
    const { current } = await joinHalvesTheVersionHolds(tx as never, chain, version);
    expect(current.map((l) => [l.id, l.splitOfId ?? null])).toEqual([['a', null], ['b', 'a'], ['e', 'b']]);
    expect(bandStatements(tx).map((statement) => statement.values.filter(Array.isArray))).toEqual([[['c', 'd'], ['b', 'b'], ['c', 'd']]]);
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

describe('halves that differ, found by the band (E6-2b)', () => {
  const first = (over: Partial<YearTemplate> = {}) => lesson({ id: 'a', endDate: '2026-10-04', ...over });
  const second = (over: Partial<YearTemplate> = {}) => lesson({ id: 'b', startDate: '2026-10-05', splitOfId: 'a', ...over });
  const third = (over: Partial<YearTemplate> = {}) => lesson({ id: 'c', startDate: '2026-12-21', splitOfId: 'a', teacherId: 'u', ...over });
  const whole = (over: Partial<YearTemplate> = {}) => lesson({ id: 'v', ...over });
  const ids = (runs: ReturnType<typeof bandedRunsTheVersionHolds>) => runs.map((run) => [run.first.id, ...run.later.map((half) => half.id)]);

  it('joins halves that differ in a teacher, a room or an hour when the version holds the lesson they make together', () => {
    for (const over of [{ teacherId: 'u' }, { roomId: 'q' }, { startTime: '10:00', endTime: '11:00' }, { dayOfWeek: 2 }]) {
      expect(ids(bandedRunsTheVersionHolds([first(), second(over)], [whole()]))).toEqual([['a', 'b']]);
    }
  });

  it('follows a chain, two halves cut from one lesson that follow on from each other, to the longest run the version holds', () => {
    const current = [first(), second({ endDate: '2026-12-20' }), third()];
    expect(ids(bandedRunsTheVersionHolds(current, [whole()]))).toEqual([['a', 'b', 'c']]);
    expect(ids(bandedRunsTheVersionHolds(current, [whole({ id: 'v1', endDate: '2026-12-20' }), whole({ id: 'v2', startDate: '2026-12-21' })]))).toEqual([['a', 'b']]);
  });

  it('follows a half that was cut from a half', () => {
    const current = [first(), second({ endDate: '2026-12-20' }), third({ splitOfId: 'b' })];
    expect(ids(bandedRunsTheVersionHolds(current, [whole()]))).toEqual([['a', 'b', 'c']]);
  });

  it('joins nothing without a band, when the version does not hold the whole, or when the year already has the whole', () => {
    expect(bandedRunsTheVersionHolds([first(), second({ splitOfId: null, teacherId: 'u' })], [whole()])).toEqual([]);
    expect(bandedRunsTheVersionHolds([first(), second({ teacherId: 'u' })], [whole({ endDate: '2026-12-20' })])).toEqual([]);
    expect(bandedRunsTheVersionHolds([first(), second({ teacherId: 'u' }), lesson({ id: 'twin' })], [whole()])).toEqual([]);
  });

  it('starts no run from a first half that is parked, though the halves after it are not (g634 m04)', () => {
    expect(bandedRunsTheVersionHolds([first({ isParked: true }), second({ teacherId: 'u' })], [whole()])).toEqual([]);
    expect(ids(bandedRunsTheVersionHolds([first({ isParked: false }), second({ teacherId: 'u' })], [whole()]))).toEqual([['a', 'b']]);
  });

  it('joins no half of another class, subject, audience or parity, no half that is parked, and none across a gap', () => {
    for (const over of [{ studentGroupId: 'x' }, { subjectId: 'x' }, { extraGroupIds: ['x'] }, { studentIds: ['x'] }, { recurrence: 'ODD_WEEKS' as const }, { isParked: true }, { startDate: '2026-10-12' }]) {
      expect(bandedRunsTheVersionHolds([first(), second(over)], [whole()])).toEqual([]);
    }
  });

  it('tells two lessons of one class and subject (the same pupils, the same weeks) apart by their place, whatever order the version lists them in', () => {
    const monday = () => whole({ id: 'v-mon' });
    const wednesday = () => whole({ id: 'v-wed', dayOfWeek: 3, startTime: '10:00', endTime: '11:00' });
    // One of the two lessons is cut and its later half has another teacher; the other stands beside it, whole.
    const bystander = lesson({ id: 'c', dayOfWeek: 3, startTime: '10:00', endTime: '11:00' });
    for (const version of [[monday(), wednesday()], [wednesday(), monday()]]) {
      const [run] = bandedRunsTheVersionHolds([first(), second({ teacherId: 'u' }), bystander], version);
      expect([run!.first.id, run!.whole.dayOfWeek]).toEqual(['a', 1]);
    }
    // Both are cut: each run is given the lesson of its own place.
    const cutWednesday = [lesson({ id: 'c', dayOfWeek: 3, startTime: '10:00', endTime: '11:00', endDate: '2026-10-04' }), lesson({ id: 'd', dayOfWeek: 3, startTime: '10:00', endTime: '11:00', startDate: '2026-10-05', splitOfId: 'c', teacherId: 'u' })];
    for (const version of [[monday(), wednesday()], [wednesday(), monday()]]) {
      const runs = bandedRunsTheVersionHolds([first(), second({ teacherId: 'u' }), ...cutWednesday], version);
      expect(runs.map((run) => [run.first.id, run.whole.dayOfWeek]).sort()).toEqual([['a', 1], ['c', 3]]);
    }
  });

  it('moves the rows of the later halves that differ from the lesson the version holds, and of no other', () => {
    const runs = bandedRunsTheVersionHolds([first(), second({ endDate: '2026-12-20', teacherId: 'u' }), third({ teacherId: 't' })], [whole()]);
    expect(halvesToMove(runs).map((half) => half.id)).toEqual(['b']);
  });

  it('holds the rows it gives to the first half FOR NO KEY UPDATE, so that a register saved on one of them is not kept waiting for the restore (g634 F4)', async () => {
    const tx = armed();
    const runs = bandedRunsTheVersionHolds([first(), second()], [whole()]);
    // The later half is equal to the lesson the version holds but for its weeks: no row is moved as another lesson, and the rows are only held and given to the first half.
    expect(halvesToMove(runs)).toEqual([]);
    await joinBandedHalves(tx as never, [first(), second()], runs, { schoolId: 's', academicYearId: 'y', timezone: 'Europe/Stockholm', now: new Date('2026-12-01T09:00:00.000Z') });
    const text = (call: unknown[]) => ((call[0] as { strings?: readonly string[] }).strings ?? []).join('');
    const holds = tx.$queryRaw.mock.calls.map(text).filter((sql) => sql.includes('"CalendarLessons"'));
    expect(holds).toHaveLength(1);
    expect(holds[0]).toMatch(/ORDER BY c\."id" FOR NO KEY UPDATE OF c$/);
  });

  it('joins in Utkast without touching a row: the later halves are deleted, the first has the last one\'s end, the halves cut from a half that goes are the first\'s', async () => {
    const tx = armed();
    const runs = bandedRunsTheVersionHolds([first(), second({ teacherId: 'u' })], [whole()]);
    const joined = await joinBandedHalves(tx as never, [first(), second({ teacherId: 'u' }), lesson({ id: 'later', startDate: '2027-01-01', splitOfId: 'b' })], runs);
    // The exemptions are said to be kept (a setting of the transaction); no row of the calendar is read, held or written.
    const sent = [...tx.$queryRaw.mock.calls, ...tx.$executeRaw.mock.calls].map((call) => JSON.stringify(call[0]));
    expect(sent.filter((text) => text.includes('CalendarLessons'))).toEqual([]);
    expect(bandStatements(tx).map((statement) => statement.values.filter(Array.isArray))).toEqual([[['b'], ['a'], ['b']]]);
    expect(endStatements(tx).map((statement) => statement.values.filter(Array.isArray))).toEqual([[['a'], [null]]]);
    expect(tx.masterLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['b'] } } });
    expect(joined.current.map((half) => [half.id, half.endDate])).toEqual([['a', null], ['later', null]]);
    expect(joined.joined).toBe(1);
  });

  it('sends one statement for every run, not six for each: a restore that joins a lesson for each of a thousand classes is not a thousand and more round trips (g659 F6)', async () => {
    const tx = armed();
    const runs = [0, 1, 2, 3, 4].map((n) => bandedRunsTheVersionHolds([first({ id: `a${n}`, studentGroupId: `g${n}` }), second({ id: `b${n}`, splitOfId: `a${n}`, studentGroupId: `g${n}` })], [whole({ id: `w${n}`, studentGroupId: `g${n}` })])[0]!);
    const year = runs.flatMap((run) => [run.first, ...run.later]);
    const joined = await joinBandedHalves(tx as never, year, runs);
    expect(joined.joined).toBe(5);
    // The exemptions kept (a setting), the bands, the ends and the deletion: the same four for one run as for five.
    expect(tx.$executeRaw.mock.calls.length + tx.masterLesson.deleteMany.mock.calls.length + tx.masterLesson.updateMany.mock.calls.length + tx.masterLesson.update.mock.calls.length).toBeLessThanOrEqual(4);
    expect(bandStatements(tx)).toHaveLength(1);
    expect(endStatements(tx).map((statement) => statement.values.filter(Array.isArray))).toEqual([[['a0', 'a1', 'a2', 'a3', 'a4'], [null, null, null, null, null]]]);
    expect(tx.masterLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['b0', 'b1', 'b2', 'b3', 'b4'] } } });
    // A lesson that was not there to be joined is a restore that did less than it meant to.
    const short = createTxMock();
    await expect(joinBandedHalves(short as never, year, runs)).rejects.toThrow('A restore joined 0 of 5 lessons.');
  });

  it('has the lessons cut from a half that goes cut from the first in the list it returns too, and no band of the first to itself (g659b F8)', async () => {
    const tx = armed();
    const year = [first({ splitOfId: 'b' }), second({ teacherId: 'u' }), lesson({ id: 'later', startDate: '2027-01-01', splitOfId: 'b' })];
    const runs = bandedRunsTheVersionHolds([first(), second({ teacherId: 'u' })], [whole()]);
    const joined = await joinBandedHalves(tx as never, year, runs);
    // The table: the statement moves the lessons cut from b to a, and the deletion lets go of a's own band to b (SET NULL); the list says the same.
    expect(joined.current.map((half) => [half.id, half.splitOfId ?? null])).toEqual([['a', null], ['later', 'a']]);
  });
});

describe('a lesson the year has whole that the version holds in halves (E6-2b, del 3)', () => {
  const whole = (over: Partial<YearTemplate> = {}) => lesson({ id: 'w', ...over });
  /** The version's halves: the first with the id it had, the later cut from it. */
  const first = (over: Partial<VersionTemplate> = {}): VersionTemplate => ({ ...lesson({ endDate: '2026-10-04' }), versionId: 'v1', splitOfVersionId: null, ...over });
  const second = (over: Partial<VersionTemplate> = {}): VersionTemplate => ({ ...lesson({ startDate: '2026-10-05' }), versionId: 'v2', splitOfVersionId: 'v1', ...over });
  const middle = (over: Partial<VersionTemplate> = {}) => second({ endDate: '2026-12-20', ...over });
  const last = (over: Partial<VersionTemplate> = {}): VersionTemplate => ({ ...lesson({ startDate: '2026-12-21' }), versionId: 'v3', splitOfVersionId: 'v2', ...over });
  const shape = (runs: ReturnType<typeof cutRunsTheVersionHolds>) => runs.map((run) => [run.lesson.id, run.halves.map((half) => half.versionId)]);

  describe('cutRunsTheVersionHolds', () => {
    it('finds the lesson the year has whole when the version has the halves it is cut in', () => {
      expect(shape(cutRunsTheVersionHolds([whole()], [first(), second()]))).toEqual([['w', ['v1', 'v2']]]);
    });

    it('finds it whatever the halves differ in (a teacher, a room, an hour, a day), the whole being the weeks they make together', () => {
      for (const over of [{ teacherId: 'u' }, { roomId: 'q' }, { startTime: '10:00', endTime: '11:00' }, { dayOfWeek: 2 }]) {
        expect(shape(cutRunsTheVersionHolds([whole()], [first(), second(over)]))).toEqual([['w', ['v1', 'v2']]]);
      }
    });

    it('cuts a chain of three, and a half that was cut from a half', () => {
      expect(shape(cutRunsTheVersionHolds([whole()], [first(), middle(), last()]))).toEqual([['w', ['v1', 'v2', 'v3']]]);
      expect(shape(cutRunsTheVersionHolds([whole()], [first(), middle(), last({ splitOfVersionId: 'v1' })]))).toEqual([['w', ['v1', 'v2', 'v3']]]);
    });

    it('gives the answer whatever order the version lists the lessons in', () => {
      const version = [first(), middle(), last()];
      for (const order of [version, [...version].reverse(), [version[1]!, version[2]!, version[0]!]]) {
        expect(shape(cutRunsTheVersionHolds([whole()], order))).toEqual([['w', ['v1', 'v2', 'v3']]]);
      }
    });

    it('cuts a part of a chain: the year has the first half and the other two as one lesson', () => {
      const year = [lesson({ id: 'a', endDate: '2026-10-04' }), lesson({ id: 'bc', startDate: '2026-10-05', splitOfId: 'a' })];
      expect(shape(cutRunsTheVersionHolds(year, [first(), middle(), last()]))).toEqual([['bc', ['v2', 'v3']]]);
    });

    it('cuts nothing without a band, when the year has the halves already, or when the version has the lesson as the year does', () => {
      expect(cutRunsTheVersionHolds([whole()], [first({ versionId: undefined }), second({ versionId: undefined, splitOfVersionId: undefined })])).toEqual([]);
      expect(cutRunsTheVersionHolds([whole()], [first({ splitOfVersionId: 'gone' }), second({ splitOfVersionId: 'gone' })])).toEqual([]);
      expect(cutRunsTheVersionHolds([lesson({ id: 'a', endDate: '2026-10-04' }), lesson({ id: 'b', startDate: '2026-10-05', splitOfId: 'a' })], [first(), second()])).toEqual([]);
      // The version holds the whole as a lesson of its own, beside two lessons that are halves of another: the year's lesson is that one.
      expect(cutRunsTheVersionHolds([whole()], [first(), second(), { ...whole(), versionId: 'x', splitOfVersionId: null }])).toEqual([]);
    });

    it('cuts no lesson of another class, subject, audience or parity, no parked lesson, and nothing across a gap', () => {
      for (const over of [{ studentGroupId: 'x' }, { subjectId: 'x' }, { extraGroupIds: ['x'] }, { studentIds: ['x'] }, { recurrence: 'ODD_WEEKS' as const }]) {
        expect(cutRunsTheVersionHolds([whole()], [first(), second(over)])).toEqual([]);
      }
      expect(cutRunsTheVersionHolds([whole({ isParked: true })], [first(), second()])).toEqual([]);
      expect(cutRunsTheVersionHolds([whole()], [first({ isParked: true }), second()])).toEqual([]);
      expect(cutRunsTheVersionHolds([whole()], [first(), second({ isParked: true })])).toEqual([]);
      expect(cutRunsTheVersionHolds([whole()], [first(), second({ startDate: '2026-10-12' })])).toEqual([]);
    });

    it('cuts the lesson that is most like the first half when the class has two with the same weeks', () => {
      const monday = whole({ id: 'mon' });
      const wednesday = whole({ id: 'wed', dayOfWeek: 3, startTime: '10:00', endTime: '11:00' });
      expect(shape(cutRunsTheVersionHolds([monday, wednesday], [first(), second()]))).toEqual([['mon', ['v1', 'v2']]]);
      expect(shape(cutRunsTheVersionHolds([wednesday, monday], [first(), second()]))).toEqual([['mon', ['v1', 'v2']]]);
      // Both are cut in the version: each run takes the lesson of its place, and a lesson is cut for one run.
      const cutWednesday = [first({ versionId: 'w1', dayOfWeek: 3, startTime: '10:00', endTime: '11:00' }), second({ versionId: 'w2', splitOfVersionId: 'w1', dayOfWeek: 3, startTime: '10:00', endTime: '11:00' })];
      expect(shape(cutRunsTheVersionHolds([wednesday, monday], [first(), second(), ...cutWednesday])).sort()).toEqual([['mon', ['v1', 'v2']], ['wed', ['w1', 'w2']]]);
    });

    it('cuts the lesson whose teacher is the first half\'s when two lessons of one class are the same in place and weeks and differ only in who teaches (g642: the tie-break of the pick)', () => {
      const mine = whole({ id: 'x' });
      const other = whole({ id: 'y', teacherId: 'u' });
      expect(shape(cutRunsTheVersionHolds([mine, other], [first(), second()]))).toEqual([['x', ['v1', 'v2']]]);
      expect(shape(cutRunsTheVersionHolds([other, mine], [first(), second()]))).toEqual([['x', ['v1', 'v2']]]);
      expect(shape(cutRunsTheVersionHolds([mine, other], [first({ teacherId: 'u' }), second({ teacherId: 'u' })]))).toEqual([['y', ['v1', 'v2']]]);
    });

    it('ends on a ring of bands, which the table’s keys do not make', () => {
      expect(() => cutRunsTheVersionHolds([whole()], [first({ splitOfVersionId: 'v2' }), second()])).not.toThrow();
    });
  });

  describe('cutBandedHalves', () => {
    const NOW = new Date('2026-12-01T09:00:00.000Z');
    const text = (call: unknown[]) => ((call[0] as { strings?: readonly string[] }).strings ?? []).join('?');
    const row = (over: Record<string, unknown> = {}) => ({
      id: 'w',
      schoolId: 'school',
      academicYearId: 'year',
      subjectId: 's',
      studentGroupId: 'g',
      teacherId: 't',
      coTeacherId: null,
      roomId: 'r',
      dayOfWeek: 1,
      startTime: new Date('1970-01-01T09:00:00.000Z'),
      endTime: new Date('1970-01-01T10:00:00.000Z'),
      isLocked: true,
      isParked: false,
      isGenerated: false,
      exemptFrom: ['FRAME'],
      recurrence: 'ALL_WEEKS',
      extraGroups: [{ studentGroupId: 'g2' }],
      participants: [{ studentId: 'p1' }],
      ...over,
    });
    const arrange = (rows = [row()]) => {
      const tx = createTxMock();
      tx.masterLesson['findMany']!.mockResolvedValue(rows);
      tx.$executeRaw.mockResolvedValue(rows.length);
      return tx;
    };
    const runs = (year = [whole()], version = [first(), middle(), last()]) => cutRunsTheVersionHolds(year, version);

    it('does nothing for no run', async () => {
      const tx = arrange();
      const done = await cutBandedHalves(tx as never, [whole()], [], { rows: true, now: NOW });
      expect(done).toEqual({ current: [whole()], cut: 0, made: [] });
      expect(tx.masterLesson['findMany']).not.toHaveBeenCalled();
      expect(tx.masterLesson['createMany']).not.toHaveBeenCalled();
    });

    it('says the exemptions are kept before the first write, so that the trigger that ends one when a lesson moves does not decide for the restore', async () => {
      const tx = arrange();
      await cutBandedHalves(tx as never, [whole()], runs(), { rows: false, now: NOW });
      // A tagged template: the strings are the first argument itself.
      expect(JSON.stringify(tx.$executeRaw.mock.calls[0]![0])).toContain('keep_exemptions');
      expect(tx.$executeRaw.mock.invocationCallOrder[0]!).toBeLessThan(tx.masterLesson['findMany']!.mock.invocationCallOrder[0]!);
    });

    it('shortens the lesson to the first half, then makes each later half as a copy of it with its weeks and the band to the half it was cut from', async () => {
      const tx = arrange();
      const done = await cutBandedHalves(tx as never, [whole()], runs(), { rows: false, now: NOW });
      const shorten = tx.$executeRaw.mock.calls.find((call) => text(call).includes('UPDATE "MasterLessons"'))!;
      expect((shorten[0] as { values: unknown[] }).values.slice(1)).toEqual([['w'], ['2026-10-04']]);
      const made = tx.masterLesson['createMany']!.mock.calls[0]![0].data as Array<Record<string, unknown>>;
      expect(made.map((half) => [half['startDate'], half['endDate']])).toEqual([
        [new Date('2026-10-05T00:00:00.000Z'), new Date('2026-12-20T00:00:00.000Z')],
        [new Date('2026-12-21T00:00:00.000Z'), null],
      ]);
      // The middle half is cut from the lesson, the last from the middle one (the band the version saved).
      expect(made.map((half) => half['splitOfId'])).toEqual(['w', made[0]!['id']]);
      for (const half of made) {
        expect(half).toMatchObject({ schoolId: 'school', academicYearId: 'year', subjectId: 's', studentGroupId: 'g', teacherId: 't', roomId: 'r', dayOfWeek: 1, isLocked: true, exemptFrom: ['FRAME'], fromPlacement: false, recurrence: 'ALL_WEEKS' });
      }
      expect(tx.masterLessonGroup['createMany']).toHaveBeenCalledWith({ data: made.map((half) => ({ schoolId: 'school', masterLessonId: half['id'], studentGroupId: 'g2' })) });
      expect(tx.masterLessonStudent['createMany']).toHaveBeenCalledWith({ data: made.map((half) => ({ schoolId: 'school', masterLessonId: half['id'], studentId: 'p1' })) });
      // Shortened before any half is made: no moment has two lessons of the class for the same weeks.
      expect(tx.$executeRaw.mock.invocationCallOrder[0]!).toBeLessThan(tx.masterLesson['createMany']!.mock.invocationCallOrder[0]!);
      expect(done.cut).toBe(2);
      expect(done.made).toEqual(made.map((half) => ({ id: half['id'], isLocked: true, isGenerated: false, fromPlacement: false, exemptFrom: ['FRAME'] })));
      expect(done.current.map((lesson) => [lesson.id === 'w' ? 'w' : 'half', lesson.startDate, lesson.endDate, lesson.splitOfId ?? null])).toEqual([
        ['w', null, '2026-10-04', null],
        ['half', '2026-10-05', '2026-12-20', 'w'],
        ['half', '2026-12-21', null, done.current[1]!.id],
      ]);
    });

    it('touches no row in Utkast, and in Direkt gives the lesson\'s rows of each later half\'s days to it in one statement, the last half taking all that follows', async () => {
      const utkast = arrange();
      await cutBandedHalves(utkast as never, [whole()], runs(), { rows: false, now: NOW });
      expect([...utkast.$queryRaw.mock.calls, ...utkast.$executeRaw.mock.calls].filter((call) => text(call).includes('"CalendarLessons"'))).toEqual([]);

      const direkt = arrange();
      const done = await cutBandedHalves(direkt as never, [whole()], runs(), { rows: true, now: NOW });
      const ids = done.made.map((half) => half.id);
      const hold = direkt.$queryRaw.mock.calls.find((call) => text(call).includes('"CalendarLessons"'))!;
      expect(text(hold)).toMatch(/ORDER BY c\."id" FOR NO KEY UPDATE OF c\s*$/);
      const values = (hold[0] as { values: unknown[] }).values;
      expect(values).toEqual(['w', ids[0], '2026-10-05', '2026-12-20', 'w', ids[1], '2026-12-21', '9999-12-31']);
      const moved = direkt.$executeRaw.mock.calls.filter((call) => text(call).includes('UPDATE "CalendarLessons"'));
      expect(moved).toHaveLength(1);
      // The same halves and days, and the API's clock the rows are stamped with (the calendar feed's version is read from it).
      expect((moved[0]![0] as { values: unknown[] }).values.slice(1, 9)).toEqual(values);
      expect((moved[0]![0] as { values: unknown[] }).values[0]).toBe(NOW);
      // After the lesson is cut and the halves are made: the rows are given to lessons that exist.
      expect(direkt.masterLesson['createMany']!.mock.invocationCallOrder[0]!).toBeLessThan(direkt.$queryRaw.mock.invocationCallOrder.at(-1)!);
    });

    it('cuts every lesson of the runs in the same few statements', async () => {
      const tx = arrange([row({ id: 'w' }), row({ id: 'w2', dayOfWeek: 3 })]);
      const year = [whole(), whole({ id: 'w2', dayOfWeek: 3, startTime: '10:00', endTime: '11:00' })];
      const version = [first(), second(), first({ versionId: 'u1', dayOfWeek: 3, startTime: '10:00', endTime: '11:00' }), second({ versionId: 'u2', splitOfVersionId: 'u1', dayOfWeek: 3, startTime: '10:00', endTime: '11:00' })];
      await cutBandedHalves(tx as never, year, cutRunsTheVersionHolds(year, version), { rows: true, now: NOW });
      expect(tx.masterLesson['findMany']).toHaveBeenCalledTimes(1);
      expect(tx.masterLesson['createMany']).toHaveBeenCalledTimes(1);
      expect(tx.masterLesson['createMany']!.mock.calls[0]![0].data).toHaveLength(2);
      expect(tx.$executeRaw.mock.calls.filter((call) => text(call).includes('UPDATE "MasterLessons"'))).toHaveLength(1);
      expect(tx.$executeRaw.mock.calls.filter((call) => text(call).includes('UPDATE "CalendarLessons"'))).toHaveLength(1);
    });

    it('gives a later half the band to the lesson it is cut from when the version\'s original is not in the run: a part of a chain, or a cut with a period that names the first half for both (g642)', async () => {
      // The year has the first half and the other two as one lesson; the version\'s last half names the first half (a cut with a period names it for the middle and the last), which the run does not hold.
      const year = [lesson({ id: 'a', endDate: '2026-10-04' }), lesson({ id: 'bc', startDate: '2026-10-05', splitOfId: 'a' })];
      const tx = arrange([row({ id: 'bc' })]);
      const part = cutRunsTheVersionHolds(year, [first(), middle(), last({ splitOfVersionId: 'v1' })]);
      expect(shape(part)).toEqual([['bc', ['v2', 'v3']]]);
      const done = await cutBandedHalves(tx as never, year, part, { rows: false, now: NOW });
      const made = tx.masterLesson['createMany']!.mock.calls[0]![0].data as Array<Record<string, unknown>>;
      // One half is made (the last); it is cut from the lesson the run cuts, which holds the rows of its weeks, and never from nothing.
      expect(made.map((half) => [half['startDate'], half['splitOfId']])).toEqual([[new Date('2026-12-21T00:00:00.000Z'), 'bc']]);
      expect(done.current.map((entry) => [entry.id === 'a' || entry.id === 'bc' ? entry.id : 'half', entry.splitOfId ?? null])).toEqual([['a', null], ['bc', 'a'], ['half', 'bc']]);
    });

    it('refuses a restore that cut fewer lessons than it meant to', async () => {
      const tx = arrange();
      tx.$executeRaw.mockResolvedValue(0);
      await expect(cutBandedHalves(tx as never, [whole()], runs(), { rows: false, now: NOW })).rejects.toThrow('A restore cut 0 of 1 lessons.');
      expect(tx.masterLesson['createMany']).not.toHaveBeenCalled();
    });
  });
});

describe('halves the year cut at another date than the version (g642 F2, the omsnitt)', () => {
  /** The year's halves, cut after the 20th of December: the first, and the second cut from it. */
  const yearFirst = (over: Partial<YearTemplate> = {}) => lesson({ id: 'a', endDate: '2026-12-20', ...over });
  const yearSecond = (over: Partial<YearTemplate> = {}) => lesson({ id: 'b', startDate: '2026-12-21', splitOfId: 'a', ...over });
  /** The version's, cut after the 4th of October. */
  const first = (over: Partial<VersionTemplate> = {}): VersionTemplate => ({ ...lesson({ endDate: '2026-10-04' }), versionId: 'v1', splitOfVersionId: null, ...over });
  const second = (over: Partial<VersionTemplate> = {}): VersionTemplate => ({ ...lesson({ startDate: '2026-10-05' }), versionId: 'v2', splitOfVersionId: 'v1', ...over });
  const ids = (runs: ReturnType<typeof recutRunsTheVersionHolds>) => runs.map((run) => [run.first.id, ...run.later.map((half) => half.id)]);

  it('finds the year\'s halves when they make the whole the version\'s halves make and are cut at another date', () => {
    expect(ids(recutRunsTheVersionHolds([yearFirst(), yearSecond()], [first(), second()]))).toEqual([['a', 'b']]);
  });

  it('finds them whatever the version\'s halves differ in, and whatever the year\'s later half differs in', () => {
    for (const over of [{ teacherId: 'u' }, { roomId: 'q' }, { startTime: '10:00', endTime: '11:00' }, { dayOfWeek: 2 }]) {
      expect(ids(recutRunsTheVersionHolds([yearFirst(), yearSecond()], [first(), second(over)]))).toEqual([['a', 'b']]);
      expect(ids(recutRunsTheVersionHolds([yearFirst(), yearSecond(over)], [first(), second()]))).toEqual([['a', 'b']]);
    }
  });

  it('takes the first half as the lesson they become: the later halves\' rows go to its place, and the version\'s own places are written by the pairing after the cut', () => {
    const [run] = recutRunsTheVersionHolds([yearFirst({ teacherId: 'x' }), yearSecond({ teacherId: 'u' })], [first({ teacherId: 'y' }), second({ teacherId: 'z' })]);
    expect(run!.whole).toMatchObject({ teacherId: 'x', startDate: null, endDate: null });
    expect(Object.keys(run!.whole)).not.toContain('id');
    expect(Object.keys(run!.whole)).not.toContain('splitOfId');
    expect(halvesToMove([run!]).map((half) => half.id)).toEqual(['b']);
  });

  it('follows the year\'s chain of three to the version\'s two, and the year\'s two to the version\'s three', () => {
    const three = [yearFirst({ endDate: '2026-10-04' }), yearSecond({ startDate: '2026-10-05', endDate: '2026-12-20' }), lesson({ id: 'c', startDate: '2026-12-21', splitOfId: 'a' })];
    expect(ids(recutRunsTheVersionHolds(three, [first({ endDate: '2026-11-01' }), second({ startDate: '2026-11-02' })]))).toEqual([['a', 'b', 'c']]);
    const versionThree = [first({ endDate: '2026-10-04' }), second({ startDate: '2026-10-05', endDate: '2026-11-01' }), { ...lesson({ startDate: '2026-11-02' }), versionId: 'v3', splitOfVersionId: 'v2' }];
    expect(ids(recutRunsTheVersionHolds([yearFirst(), yearSecond()], versionThree))).toEqual([['a', 'b']]);
  });

  it('leaves the lessons alone when one cut is only the other with more cuts: the lessons that are cut more are cut or put together by the steps that do it, and keep their ids', () => {
    // The version is cut in more places than the year: the year's halves are each cut in the version's (cutRunsTheVersionHolds).
    const finer = [first({ endDate: '2026-10-04' }), second({ startDate: '2026-10-05', endDate: '2026-12-20' }), { ...lesson({ startDate: '2026-12-21' }), versionId: 'v3', splitOfVersionId: 'v2' } as VersionTemplate];
    expect(recutRunsTheVersionHolds([yearFirst(), yearSecond()], finer)).toEqual([]);
    // The year is cut in more places than the version: the version holds some of the year's halves as one (runsTheVersionHolds, bandedRunsTheVersionHolds).
    const year = [yearFirst({ endDate: '2026-10-04' }), yearSecond({ startDate: '2026-10-05', endDate: '2026-12-20' }), lesson({ id: 'c', startDate: '2026-12-21', splitOfId: 'a' })];
    expect(recutRunsTheVersionHolds(year, [first({ endDate: '2026-12-20' }), second({ startDate: '2026-12-21' })])).toEqual([]);
  });

  it('leaves the halves that are the same from the first as they are, and recuts the rest: the lessons keep their ids as far as the cuts agree', () => {
    const year = [yearFirst({ endDate: '2026-10-04' }), yearSecond({ startDate: '2026-10-05', endDate: '2026-12-20' }), lesson({ id: 'c', startDate: '2026-12-21', splitOfId: 'b' })];
    const version = [first(), second({ endDate: '2026-11-01' }), { ...lesson({ startDate: '2026-11-02' }), versionId: 'v3', splitOfVersionId: 'v2' } as VersionTemplate];
    expect(ids(recutRunsTheVersionHolds(year, version))).toEqual([['b', 'c']]);
  });

  it('finds nothing when the year is cut as the version is: one lesson for the weeks of each half, whatever else differs, so the lessons keep their ids', () => {
    expect(recutRunsTheVersionHolds([yearFirst({ endDate: '2026-10-04' }), yearSecond({ startDate: '2026-10-05', teacherId: 'u' })], [first(), second()])).toEqual([]);
  });

  it('finds nothing without a band in the version, nor in the year, and nothing for halves that make another whole', () => {
    expect(recutRunsTheVersionHolds([yearFirst(), yearSecond()], [first({ versionId: undefined }), second({ versionId: undefined, splitOfVersionId: undefined })])).toEqual([]);
    expect(recutRunsTheVersionHolds([yearFirst(), yearSecond({ splitOfId: null })], [first(), second()])).toEqual([]);
    expect(recutRunsTheVersionHolds([yearFirst(), yearSecond()], [first(), second({ endDate: '2027-03-01' })])).toEqual([]);
    expect(recutRunsTheVersionHolds([yearFirst(), yearSecond()], [first({ studentGroupId: 'other' }), second({ studentGroupId: 'other' })])).toEqual([]);
  });

  it('in Utkast (keepPlace) leaves a chain whose halves stand at another weekday or hour, which the publication would not give the rows of (g655, E4-E6)', () => {
    for (const over of [{ dayOfWeek: 2 }, { startTime: '10:00', endTime: '11:00' }]) {
      const withLaterHalf = [yearFirst(), yearSecond(over)];
      expect(ids(recutRunsTheVersionHolds(withLaterHalf, [first(), second()]))).toEqual([['a', 'b']]);
      expect(ids(recutRunsTheVersionHolds(withLaterHalf, [first(), second()], { keepPlace: true }))).toEqual([]);
      expect(ids(recutRunsTheVersionHolds([yearFirst(), yearSecond()], [first(), second(over)]))).toEqual([['a', 'b']]);
      expect(ids(recutRunsTheVersionHolds([yearFirst(), yearSecond()], [first(), second(over)], { keepPlace: true }))).toEqual([]);
    }
    // another teacher or room is no change of place: the rows are adopted whatever they are
    for (const over of [{ teacherId: 'u' }, { roomId: 'q' }]) {
      expect(ids(recutRunsTheVersionHolds([yearFirst(), yearSecond(over)], [first(), second()], { keepPlace: true }))).toEqual([['a', 'b']]);
    }
    expect(ids(runsToJoin([yearFirst(), yearSecond({ dayOfWeek: 2 })], [first(), second()], { keepPlace: true }))).toEqual([]);
  });

  it('finds nothing for a lesson the year has whole, which the cut below takes, nor for a lesson that is parked', () => {
    expect(recutRunsTheVersionHolds([lesson({ id: 'w' })], [first(), second()])).toEqual([]);
    expect(recutRunsTheVersionHolds([yearFirst({ isParked: true }), yearSecond()], [first(), second()])).toEqual([]);
  });

  it('gives the answer whatever order the lessons are listed in', () => {
    const year = [yearFirst(), yearSecond()];
    const version = [first(), second()];
    expect(ids(recutRunsTheVersionHolds([...year].reverse(), [...version].reverse()))).toEqual([['a', 'b']]);
  });

  describe('runsToJoin', () => {
    it('lists the halves the version holds as one and, after them, the halves cut at another date, and no half twice', () => {
      const asOne = [lesson({ id: 'p', endDate: '2026-10-04', studentGroupId: 'g2' }), lesson({ id: 'q', startDate: '2026-10-05', studentGroupId: 'g2', splitOfId: 'p', teacherId: 'u' })];
      const wholeG2 = lesson({ id: 'v', studentGroupId: 'g2' });
      const runs = runsToJoin([...asOne, yearFirst(), yearSecond()], [{ ...wholeG2, versionId: 'x', splitOfVersionId: null }, first(), second()]);
      expect(runs.map((run) => [run.first.id, ...run.later.map((half) => half.id)])).toEqual([['p', 'q'], ['a', 'b']]);
    });

    it('gives a half to one run only: the version holds the lesson as one and, beside it, a lesson of the same weeks in halves cut at another date', () => {
      const wholeLesson = lesson({ id: 'v' });
      const beside = [first({ dayOfWeek: 2 }), second({ dayOfWeek: 2 })];
      const runs = runsToJoin([yearFirst(), yearSecond()], [{ ...wholeLesson, versionId: 'x', splitOfVersionId: null }, ...beside]);
      expect(runs.map((run) => [run.first.id, ...run.later.map((half) => half.id)])).toEqual([['a', 'b']]);
    });

    it('is the halves the version holds as one when there is no omsnitt, as before', () => {
      const current = [yearFirst({ endDate: '2026-10-04' }), yearSecond({ startDate: '2026-10-05', teacherId: 'u' })];
      const wholeLesson = lesson({ id: 'v' });
      expect(runsToJoin(current, [{ ...wholeLesson, versionId: 'v', splitOfVersionId: null }]).map((run) => run.first.id)).toEqual(['a']);
      expect(runsToJoin(current, [first(), second()])).toEqual([]);
    });
  });
});

describe('several lessons of one class and subject with the same weeks (g655: the omsnitt for a class with three hours of a subject)', () => {
  /*
   * Three hours of mathematics a week, one on each of three days, are three lessons with the same whole (class, subject, audience, parity, weeks): the whole tells them apart by nothing, and the omsnitt chose
   * which of the year's chains was the version's by the order of the ids. The tests run each world with the ids in both orders (the first test of g655 passed because 'm' sorts before 'w'), and with the
   * version's ids unlike the year's.
   */
  const dayBefore = (day: string): string => new Date(Date.parse(`${day}T00:00:00.000Z`) - 86_400_000).toISOString().slice(0, 10);
  /** The year's halves of a lesson on a weekday, cut at `cuts` (the first day of each later half), each cut from the half before it, with ids from `prefix`. */
  const year = (prefix: string, dayOfWeek: number, cuts: string[]): YearTemplate[] =>
    [null, ...cuts].map((from, index) =>
      lesson({ id: `${prefix}${index + 1}`, dayOfWeek, startTime: `${String(8 + dayOfWeek).padStart(2, '0')}:00`, endTime: `${String(9 + dayOfWeek).padStart(2, '0')}:00`, startDate: from, endDate: index < cuts.length ? dayBefore(cuts[index]!) : null, splitOfId: index === 0 ? null : `${prefix}${index}` }),
    );
  /** The version's: the same, with ids of the version's own. */
  const version = (prefix: string, dayOfWeek: number, cuts: string[]): VersionTemplate[] =>
    year(prefix, dayOfWeek, cuts).map((half, index) => ({ ...half, versionId: `v${half.id}`, splitOfVersionId: index === 0 ? null : `v${prefix}${index}` }));
  const ids = (runs: ReadonlyArray<{ first: YearTemplate; later: YearTemplate[] }>) => runs.map((run) => [run.first.id, ...run.later.map((half) => half.id)]);
  const [OCT, DEC, FEB] = ['2026-10-12', '2026-12-14', '2027-02-15'] as const;
  // Both orders of the ids, for the year's and for the version's, and the lessons listed in both orders.
  const orders: Array<[string, string]> = [['a', 'z'], ['z', 'a']];

  it('joins the lesson whose cuts cross and no other, whatever the order of the ids and of the lists is', () => {
    for (const [mon, wed] of orders) {
      for (const [vmon, vwed] of orders) {
        // Monday is cut in February in the year and in October in the version; Wednesday is cut in December in both.
        const yearLessons = [...year(mon, 1, [FEB]), ...year(wed, 3, [DEC])];
        const versionLessons = [...version(vmon, 1, [OCT]), ...version(vwed, 3, [DEC])];
        expect(ids(runsToJoin(yearLessons, versionLessons))).toEqual([[`${mon}1`, `${mon}2`]]);
        expect(ids(runsToJoin([...yearLessons].reverse(), [...versionLessons].reverse()))).toEqual([[`${mon}1`, `${mon}2`]]);
        expect(ids(recutRunsTheVersionHolds(yearLessons, versionLessons))).toEqual([[`${mon}1`, `${mon}2`]]);
      }
    }
  });

  it('joins the lesson whose cuts cross when the class has another lesson of the subject that stands whole in the year and in the version', () => {
    for (const id of ['a', 'z']) {
      const wholeYear = lesson({ id: `${id === 'a' ? 'b' : 'y'}w`, dayOfWeek: 3, startTime: '11:00', endTime: '12:00' });
      const wholeVersion: VersionTemplate = { ...wholeYear, versionId: 'vw', splitOfVersionId: null };
      expect(ids(runsToJoin([...year(id, 1, [FEB]), wholeYear], [...version('m', 1, [OCT]), wholeVersion]))).toEqual([[`${id}1`, `${id}2`]]);
    }
  });

  it('joins both lessons when both cross, each for its own: the cuts swapped between Monday and Wednesday are each the lesson\'s own', () => {
    for (const [mon, wed] of orders) {
      const runs = runsToJoin([...year(mon, 1, [FEB]), ...year(wed, 3, [OCT])], [...version('m', 1, [OCT]), ...version('w', 3, [FEB])]);
      expect(ids(runs).sort()).toEqual([[`${mon}1`, `${mon}2`], [`${wed}1`, `${wed}2`]].sort());
    }
  });

  it('joins nothing for the lessons that stand as the version has them, and so keeps every id: three lessons cut as the version cuts them', () => {
    for (const [mon, wed] of orders) {
      const yearLessons = [...year(mon, 1, [OCT]), ...year(wed, 3, [DEC]), ...year('f', 5, [FEB])];
      const versionLessons = [...version('m', 1, [OCT]), ...version('w', 3, [DEC]), ...version('f', 5, [FEB])];
      expect(runsToJoin(yearLessons, versionLessons)).toEqual([]);
      expect(cutRunsTheVersionHolds(yearLessons, versionLessons)).toEqual([]);
      void wed;
    }
  });

  it('tells the lessons apart by where they stand when one of them is moved: the lesson on the day it stood is the version\'s, whatever else was changed on its later halves', () => {
    // The year's Monday has a later half with another teacher, and a Friday that is whole; the version has the Monday in other halves and the Friday whole.
    const yearLessons = [...year('z', 1, [FEB]).map((half, index) => (index === 1 ? { ...half, teacherId: 'u' } : half)), lesson({ id: 'a-friday', dayOfWeek: 5, startTime: '13:00', endTime: '14:00' })];
    const versionLessons = [...version('a', 1, [OCT]), { ...lesson({ dayOfWeek: 5, startTime: '13:00', endTime: '14:00' }), versionId: 'vf', splitOfVersionId: null } as VersionTemplate];
    expect(ids(runsToJoin(yearLessons, versionLessons))).toEqual([['z1', 'z2']]);
  });

  it('joins only the part where the cuts cross, so that the halves of the lesson that stand as the version has them keep their ids (a chain of four halves)', () => {
    // The year is cut at 12 Oct, 14 Dec and 15 Feb; the version at 12 Oct, 4 Jan and 15 Feb: the middle part crosses, the first and the last halves are the same.
    const runs = runsToJoin(year('a', 1, [OCT, DEC, FEB]), version('v', 1, [OCT, '2027-01-04', FEB]));
    expect(ids(runs)).toEqual([['a2', 'a3']]);
  });

  it('cuts the lesson the version holds in halves, and no other lesson of the class and subject, whatever the order of the ids and of the lists is', () => {
    for (const [mon, wed] of orders) {
      const yearLessons = [lesson({ id: `${mon}1`, dayOfWeek: 1, startTime: '9:00', endTime: '10:00' }), lesson({ id: `${wed}1`, dayOfWeek: 3, startTime: '11:00', endTime: '12:00' })].map((l) => ({ ...l, startTime: l.startTime.padStart(5, '0'), endTime: l.endTime.padStart(5, '0') }));
      const versionLessons = [...version('m', 1, [OCT]).map((half) => ({ ...half, startTime: '09:00', endTime: '10:00' })), { ...yearLessons[1]!, versionId: 'vw', splitOfVersionId: null } as VersionTemplate];
      const cuts = cutRunsTheVersionHolds(yearLessons, versionLessons);
      expect(cuts.map((run) => [run.lesson.id, run.halves.length])).toEqual([[`${mon}1`, 2]]);
      expect(cutRunsTheVersionHolds([...yearLessons].reverse(), [...versionLessons].reverse()).map((run) => run.lesson.id)).toEqual([`${mon}1`]);
    }
  });

  it('is still the halves the version holds as one when the class has several lessons of the subject: the year\'s chain of the lesson the version has whole is joined, the others are not', () => {
    for (const [mon, wed] of orders) {
      const wholeMonday = lesson({ id: 'vm', dayOfWeek: 1, startTime: '09:00', endTime: '10:00' });
      const versionLessons: VersionTemplate[] = [{ ...wholeMonday, versionId: 'vm', splitOfVersionId: null }, ...version('w', 3, [DEC])];
      const yearLessons = [...year(mon, 1, [OCT]).map((half) => ({ ...half, startTime: '09:00', endTime: '10:00' })), ...year(wed, 3, [DEC])];
      expect(ids(runsToJoin(yearLessons, versionLessons))).toEqual([[`${mon}1`, `${mon}2`]]);
    }
  });

  it('in Utkast (keepPlace) joins the halves the version holds as one whatever place they stand at: the probe that holds Utkast to Direkt row for row ((dq)) fails when that part is left to the pairing', () => {
    const wholeAt = (over: Partial<VersionTemplate> = {}): VersionTemplate => ({ ...lesson({ dayOfWeek: 1, startTime: '09:00', endTime: '10:00' }), versionId: 'vw', splitOfVersionId: null, ...over });
    const halves = (over: Partial<YearTemplate>): YearTemplate[] => [lesson({ id: 'a1', dayOfWeek: 1, startTime: '09:00', endTime: '10:00', endDate: dayBefore(OCT) }), lesson({ id: 'a2', dayOfWeek: 1, startTime: '09:00', endTime: '10:00', startDate: OCT, splitOfId: 'a1', ...over })];
    for (const over of [{}, { dayOfWeek: 2 }, { startTime: '10:00', endTime: '11:00' }]) {
      expect(ids(runsToJoin(halves(over), [wholeAt()]))).toEqual([['a1', 'a2']]);
      expect(ids(runsToJoin(halves(over), [wholeAt()], { keepPlace: true }))).toEqual([['a1', 'a2']]);
    }
  });

  it('in Utkast (keepPlace) leaves a CROSSING part to the pairing only when none of the halves that go has the place of a half of the version that has some of its weeks (the publication adopts rows by place)', () => {
    const monday = (id: string, over: Partial<YearTemplate> = {}): YearTemplate => lesson({ id, dayOfWeek: 1, startTime: '09:00', endTime: '10:00', ...over });
    // Crossing, the weeks deciding and not the first half's place: the year's Tuesday half (from February) has only weeks that the version's Tuesday half (from October) has, so its rows are adopted and the part is
    // joined; the year's Tuesday half from October has weeks that the version's Monday half (to the 14th of February) has, so it is left.
    const adoptedYear = [monday('b1', { endDate: dayBefore(FEB) }), monday('b2', { startDate: FEB, splitOfId: 'b1', dayOfWeek: 2 })];
    const tuesdayFromOct: VersionTemplate[] = [{ ...monday('x1', { endDate: dayBefore(OCT) }), versionId: 'vx1', splitOfVersionId: null }, { ...monday('x2', { startDate: OCT, dayOfWeek: 2 }), versionId: 'vx2', splitOfVersionId: 'vx1' }];
    expect(ids(runsToJoin(adoptedYear, tuesdayFromOct, { keepPlace: true }))).toEqual([['b1', 'b2']]);
    const overlappingYear = [monday('d1', { endDate: dayBefore(OCT) }), monday('d2', { startDate: OCT, splitOfId: 'd1', dayOfWeek: 2 })];
    const tuesdayFromFeb: VersionTemplate[] = [{ ...monday('z1', { endDate: dayBefore(FEB) }), versionId: 'vz1', splitOfVersionId: null }, { ...monday('z2', { startDate: FEB, dayOfWeek: 2 }), versionId: 'vz2', splitOfVersionId: 'vz1' }];
    // Some of the year's Tuesday half (from October) is adopted: the version's Tuesday half has the weeks from February. The part is joined, and what the weeks of October to February lose is what leaving it would lose as well.
    expect(ids(runsToJoin(overlappingYear, tuesdayFromFeb, { keepPlace: true }))).toEqual([['d1', 'd2']]);
    // Nothing of it is adopted: the version's halves that have its weeks all stand on Mondays. Left to the pairing, which writes the place in place and moves the rows.
    const allMondays: VersionTemplate[] = [{ ...monday('w1', { endDate: dayBefore(FEB) }), versionId: 'vw1', splitOfVersionId: null }, { ...monday('w2', { startDate: FEB }), versionId: 'vw2', splitOfVersionId: 'vw1' }];
    expect(ids(runsToJoin(overlappingYear, allMondays, { keepPlace: true }))).toEqual([]);
    // The Tuesday half's weeks begin after the version's Tuesday half ends: nothing of it is adopted by a half that stands elsewhere, so it is joined.
    const late = [monday('c1', { endDate: dayBefore(FEB) }), monday('c2', { startDate: FEB, splitOfId: 'c1', dayOfWeek: 2 })];
    const early: VersionTemplate[] = [{ ...monday('y1', { endDate: dayBefore(OCT) }), versionId: 'vy1', splitOfVersionId: null }, { ...monday('y2', { startDate: OCT, endDate: dayBefore(DEC), dayOfWeek: 2 }), versionId: 'vy2', splitOfVersionId: 'vy1' }, { ...monday('y3', { startDate: DEC, dayOfWeek: 2 }), versionId: 'vy3', splitOfVersionId: 'vy2' }];
    expect(ids(runsToJoin(late, early, { keepPlace: true }))).toEqual([['c1', 'c2']]);
  });

  it('in Utkast (keepPlace) joins a CROSSING part when ANY of the halves that go is adopted, and leaves it when none is (g659b): the year\'s Wednesday half is adopted by nothing, its Tuesday half by the version\'s', () => {
    const monday = (id: string, over: Partial<YearTemplate> = {}): YearTemplate => lesson({ id, dayOfWeek: 1, startTime: '09:00', endTime: '10:00', ...over });
    const NOV = '2026-11-02';
    const yearOf = (): YearTemplate[] => [monday('y1', { endDate: dayBefore(OCT) }), monday('y2', { startDate: OCT, endDate: dayBefore(DEC), splitOfId: 'y1', dayOfWeek: 2 }), monday('y3', { startDate: DEC, splitOfId: 'y2', dayOfWeek: 3 })];
    const versionOf = (day: number): VersionTemplate[] => [
      { ...monday('z1', { endDate: dayBefore(NOV) }), versionId: 'vz1', splitOfVersionId: null },
      { ...monday('z2', { startDate: NOV, dayOfWeek: day }), versionId: 'vz2', splitOfVersionId: 'vz1' },
    ];
    // The version's second half stands on a Tuesday from the 2nd of November: it has the weeks and the place of the year's second half (y2), and none of the third's (a Wednesday): one half that goes is adopted, the other is not.
    expect(ids(runsToJoin(yearOf(), versionOf(2), { keepPlace: true }))).toEqual([['y1', 'y2', 'y3']]);
    // On a Thursday it has the place of neither: nothing is adopted, and the part is left to the pairing.
    expect(ids(runsToJoin(yearOf(), versionOf(4), { keepPlace: true }))).toEqual([]);
  });

  it('matches the chains that stand at nearer hours when nothing else tells them apart (g659b): the version\'s lesson at 08:10 is the year\'s at 08:00, whatever the ids', () => {
    for (const [first, second] of [['a', 'b'], ['b', 'a']] as const) {
      const at = (id: string, hour: string, over: Partial<YearTemplate> = {}): YearTemplate => lesson({ id, dayOfWeek: 1, startTime: `${hour}:00`, endTime: `${hour}:45`, ...over });
      const early = (id: string, over: Partial<YearTemplate> = {}): YearTemplate => ({ ...lesson({ id, dayOfWeek: 1, startTime: '08:10', endTime: '08:55' }), ...over });
      const late = (id: string, over: Partial<YearTemplate> = {}): YearTemplate => ({ ...lesson({ id, dayOfWeek: 1, startTime: '10:10', endTime: '10:55' }), ...over });
      // The year: the 08:00 lesson (cut in October) and the 10:00 lesson (cut in October). The version: the 08:10 lesson whole, and the 10:10 lesson cut in December (so that its part crosses the year's October cut).
      const yearLessons = [at(`${first}1`, '08', { endDate: dayBefore(OCT) }), at(`${first}2`, '08', { startDate: OCT, splitOfId: `${first}1` }), at(`${second}1`, '10', { endDate: dayBefore(OCT) }), at(`${second}2`, '10', { startDate: OCT, splitOfId: `${second}1` })];
      const versionLessons: VersionTemplate[] = [
        { ...early('v1'), versionId: 'v1', splitOfVersionId: null },
        { ...late('v2', { endDate: dayBefore(DEC) }), versionId: 'v2', splitOfVersionId: null },
        { ...late('v3', { startDate: DEC }), versionId: 'v3', splitOfVersionId: 'v2' },
      ];
      const runs = runsToJoin(yearLessons, versionLessons);
      // The early lesson's halves are joined into the version's whole lesson (08:10), the late lesson's halves into the year's own whole (crossing): the other way round would give the early halves the 10:10 lesson.
      expect(runs.map((run) => [run.first.id, run.whole.startTime])).toEqual(expect.arrayContaining([[`${first}1`, '08:10'], [`${second}1`, '10:00']]));
    }
  });

  it('in Utkast (keepPlace) leaves a part to the pairing only for a chain that is alone in its whole: with company the pairing is what could not tell the lessons apart (g661: the exemption stays)', () => {
    for (const [mon, wed] of orders) {
      const wednesday = year(wed, 3, [DEC]);
      const mondayYear = year(mon, 1, [FEB]).map((half, index) => (index === 1 ? { ...half, dayOfWeek: 2 } : half));
      const mondayVersion = version('m', 1, [OCT]);
      // Alone: the Monday lesson's later year half stands on a Tuesday, the version's halves on Mondays: left to the pairing.
      expect(ids(runsToJoin(mondayYear, mondayVersion, { keepPlace: true }))).toEqual([]);
      // With company (the Wednesday lesson, cut as the version cuts it): joined, as in Direkt, whatever the order of the ids.
      expect(ids(runsToJoin([...mondayYear, ...wednesday], [...mondayVersion, ...version('w', 3, [DEC])], { keepPlace: true }))).toEqual([[`${mon}1`, `${mon}2`]]);
      // In Direkt the rows move with the lesson, so the same part is joined, with and without company.
      expect(ids(runsToJoin([...mondayYear, ...wednesday], [...mondayVersion, ...version('w', 3, [DEC])]))).toEqual([[`${mon}1`, `${mon}2`]]);
    }
  });

  it('tells two chains apart by the places of their later halves when their first halves are as alike as can be and no cut is the same, whatever the order of the ids (g659 F4)', () => {
    // No weekday of the year's first halves is the version's, every first half is at the same hour, in the same room and cut on another day than any other: all four pairs of first halves are as alike as each other,
    // and no chain has a half with the weeks of another's. The later halves stand where only one pairing has them: P's on Fridays as X's, Q's on Thursdays as Y's.
    const at = (id: string, dayOfWeek: number, over: Partial<YearTemplate> = {}): YearTemplate => lesson({ id, dayOfWeek, startTime: '08:00', endTime: '09:00', ...over });
    const half = (id: string, dayOfWeek: number, over: Partial<VersionTemplate>): VersionTemplate => ({ ...at(id, dayOfWeek), versionId: id, splitOfVersionId: null, ...over });
    for (const [p, q] of orders) {
      const yearLessons = [
        at(`${p}1`, 1, { endDate: dayBefore(FEB) }), at(`${p}2`, 5, { startDate: FEB, splitOfId: `${p}1` }),
        at(`${q}1`, 3, { endDate: dayBefore(DEC) }), at(`${q}2`, 4, { startDate: DEC, splitOfId: `${q}1` }),
      ];
      const versionLessons = [
        half('x1', 2, { endDate: dayBefore(OCT) }), half('x2', 5, { startDate: OCT, splitOfVersionId: 'x1' }),
        half('y1', 4, { endDate: dayBefore('2027-01-04') }), half('y2', 4, { startDate: '2027-01-04', splitOfVersionId: 'y1' }),
      ];
      const pairs = (year: YearTemplate[], versions: VersionTemplate[]) => pairChains(year, versions).map((pair) => [pair.year[0]!.id, pair.version[0]!.versionId]).sort();
      expect(pairs(yearLessons, versionLessons)).toEqual([[`${p}1`, 'x1'], [`${q}1`, 'y1']].sort());
      expect(pairs([...yearLessons].reverse(), [...versionLessons].reverse())).toEqual([[`${p}1`, 'x1'], [`${q}1`, 'y1']].sort());
    }
  });

  it('leaves a lesson whose weeks are other than any of the version\'s: it is another lesson, and the pairing has it', () => {
    const shorter = year('a', 1, [FEB]).map((half) => (half.startDate === null ? { ...half, startDate: '2026-09-01' } : half));
    expect(runsToJoin(shorter, version('v', 1, [OCT]))).toEqual([]);
  });
});

describe('the lessons that no chain is matched with are found by their whole, as before the match (g659 F7b)', () => {
  const [OCT, JAN] = ['2026-10-12', '2027-01-04'] as const;
  const dayBefore = (day: string): string => new Date(Date.parse(`${day}T00:00:00.000Z`) - 86_400_000).toISOString().slice(0, 10);
  // The year has two lessons that are no halves of one (no band: cut before the band existed): the first to the 11th of October, and the rest of the year as one. The version holds three halves of one lesson, by its band.
  const yearA = lesson({ id: 'a', endDate: dayBefore(OCT) });
  const yearBC = lesson({ id: 'bc', startDate: OCT });
  const version: VersionTemplate[] = [
    { ...lesson({ endDate: dayBefore(OCT) }), versionId: 'v1', splitOfVersionId: null },
    { ...lesson({ startDate: OCT, endDate: dayBefore(JAN) }), versionId: 'v2', splitOfVersionId: 'v1' },
    { ...lesson({ startDate: JAN }), versionId: 'v3', splitOfVersionId: 'v2' },
  ];

  it('cuts the year\'s lesson that is the whole of the version\'s last two halves, when no chain of the year has the version\'s whole (cutRunsByWhole)', () => {
    const runs = cutRunsTheVersionHolds([yearA, yearBC], version);
    expect(runs.map((run) => [run.lesson.id, run.halves.map((half) => half.versionId)])).toEqual([['bc', ['v2', 'v3']]]);
    // whatever the order the lessons and the halves are listed in
    expect(cutRunsTheVersionHolds([yearBC, yearA], [...version].reverse()).map((run) => run.lesson.id)).toEqual(['bc']);
  });

  it('cuts nothing for a lesson of the year that is not the whole of any part of the chain, or that is already as the version has it', () => {
    expect(cutRunsTheVersionHolds([yearA, lesson({ id: 'x', startDate: '2026-11-02' })], version)).toEqual([]);
    expect(cutRunsTheVersionHolds([yearA, lesson({ id: 'b', startDate: OCT, endDate: dayBefore(JAN) }), lesson({ id: 'c', startDate: JAN })], version)).toEqual([]);
  });

  it('joins the year\'s halves that make one lesson of the version, when the year has the chain and the version holds a part of it as a lesson of its own (bandedRunsByWhole)', () => {
    // The year\'s chain (a band) of three; the version has the first as it is and the last two as one lesson, and no band.
    const chain = [lesson({ id: 'p1', endDate: dayBefore(OCT) }), lesson({ id: 'p2', startDate: OCT, endDate: dayBefore(JAN), splitOfId: 'p1' }), lesson({ id: 'p3', startDate: JAN, splitOfId: 'p2' })];
    const plain: VersionTemplate[] = [{ ...lesson({ endDate: dayBefore(OCT) }) }, { ...lesson({ startDate: OCT }) }];
    expect(runsToJoin(chain, plain).map((run) => [run.first.id, ...run.later.map((half) => half.id)])).toEqual([['p2', 'p3']]);
  });
});

describe('the order the pairing decides in: where the first halves are, how far apart the hours are, where the later halves stand, how many cuts are the same, then the ids (g661 F6)', () => {
  // Two chains of the year and two of the version, one whole (the class, the subject, the room, the weeks from the first day to the last): the first halves tie on likeness in every case below, so that what
  // decides is what comes after it. `half` is a lesson of the year; the version's carry the id the version has for them.
  const at = (id: string, dayOfWeek: number, over: Partial<YearTemplate> = {}): YearTemplate => lesson({ id, dayOfWeek, startTime: '08:00', endTime: '09:00', ...over });
  const inVersion = (id: string, dayOfWeek: number, over: Partial<VersionTemplate> = {}): VersionTemplate => ({ ...at(id, dayOfWeek), versionId: id, splitOfVersionId: null, ...over });
  const pairs = (year: YearTemplate[], versions: VersionTemplate[]): Array<Array<string | null | undefined>> => pairChains(year, versions).map((pair) => [pair.year[0]!.id, pair.version[0]!.versionId]).sort();

  it('lets the hours decide before the later halves (`gap` before `agree`): the later halves stand where the other pairing has them, and the hours say which chain is the moved one', () => {
    // No day of the year\'s first halves is the version\'s, and no hour is: every pair of first halves has the same likeness but the gap in minutes (20, 80, 40, 20). The later halves stand as the pairing
    // that the hours do not give has them: Y1\'s where V2\'s are, Y2\'s where V1\'s are.
    const yearLessons = [
      at('y1a', 1, { endDate: '2026-10-01' }), at('y1b', 5, { startDate: '2026-10-02', splitOfId: 'y1a' }),
      at('y2a', 1, { startTime: '08:30', endTime: '09:30', endDate: '2026-11-01' }), at('y2b', 3, { startDate: '2026-11-02', splitOfId: 'y2a' }),
    ];
    const versionLessons = [
      inVersion('v1a', 4, { startTime: '08:10', endTime: '09:10', endDate: '2026-12-01' }), inVersion('v1b', 3, { startDate: '2026-12-02', splitOfVersionId: 'v1a' }),
      inVersion('v2a', 4, { startTime: '08:40', endTime: '09:40', endDate: '2027-01-01' }), inVersion('v2b', 5, { startDate: '2027-01-02', splitOfVersionId: 'v2a' }),
    ];
    for (const reversed of [false, true]) {
      const year = reversed ? [...yearLessons].reverse() : yearLessons;
      const versions = reversed ? [...versionLessons].reverse() : versionLessons;
      expect(pairs(year, versions)).toEqual([['y1a', 'v1a'], ['y2a', 'v2a']]);
    }
  });

  it('lets the later halves decide before the cuts that are the same (`agree` before `same`): the chain whose later halves stand where the version\'s do is the one, though another has the version\'s weeks', () => {
    // Every first half is at the same hour, and the year\'s first halves are on Monday and the version\'s on Tuesday (the same likeness for every pair, and the same cut for the first half). The version\'s V1 has the
    // weeks both of the year\'s chains have (same: 2) and stands on Thursday; V2 has other weeks for its second half (same: 1) and stands on Friday as Y1\'s later half does.
    const yearLessons = [
      at('y1a', 1, { endDate: '2026-10-04' }), at('y1b', 5, { startDate: '2026-10-05', splitOfId: 'y1a' }),
      at('y2a', 1, { endDate: '2026-10-04' }), at('y2b', 3, { startDate: '2026-10-05', splitOfId: 'y2a' }),
    ];
    const versionLessons = [
      inVersion('v1a', 2, { endDate: '2026-10-04' }), inVersion('v1b', 4, { startDate: '2026-10-05', splitOfVersionId: 'v1a' }),
      inVersion('v2a', 2, { endDate: '2026-10-04' }), inVersion('v2b', 5, { startDate: '2026-10-05', endDate: '2026-11-30', splitOfVersionId: 'v2a' }), inVersion('v2c', 5, { startDate: '2026-12-01', splitOfVersionId: 'v2b' }),
    ];
    for (const [year, versions] of [[yearLessons, versionLessons], [[...yearLessons].reverse(), [...versionLessons].reverse()]] as const) {
      expect(pairs([...year], [...versions])).toEqual([['y1a', 'v2a'], ['y2a', 'v1a']]);
    }
  });

  it('counts a later half as standing where the version\'s does only at the same day, start and end: the end of the hour counts', () => {
    // As in the case above, but the version\'s V2 later halves end at 09:30, where Y1\'s later half ends at 09:00: they do not stand at one place, so nothing separates the pairings but the cuts, which are the
    // same for all, and the ids decide (y1 before y2, v1 before v2).
    const yearLessons = [
      at('y1a', 1, { endDate: '2026-10-04' }), at('y1b', 5, { startDate: '2026-10-05', splitOfId: 'y1a' }),
      at('y2a', 1, { endDate: '2026-10-04' }), at('y2b', 3, { startDate: '2026-10-05', splitOfId: 'y2a' }),
    ];
    const versionLessons = [
      inVersion('v1a', 2, { endDate: '2026-10-04' }), inVersion('v1b', 4, { startDate: '2026-10-05', splitOfVersionId: 'v1a' }),
      inVersion('v2a', 2, { endDate: '2026-10-04' }), inVersion('v2b', 5, { endTime: '09:30', startDate: '2026-10-05', splitOfVersionId: 'v2a' }),
    ];
    expect(pairs(yearLessons, versionLessons)).toEqual([['y1a', 'v1a'], ['y2a', 'v2a']]);
    expect(pairs([...yearLessons].reverse(), [...versionLessons].reverse())).toEqual([['y1a', 'v1a'], ['y2a', 'v2a']]);
  });

  it('counts two halves as sharing weeks when one ends the day the other begins: the overlap is not strict', () => {
    // Every first half ends on another day, so that likeness and the cuts say nothing. Y1\'s first half (Monday, to the 4th of October) and V2\'s second (Monday, from the 4th) share that one day; Y2\'s first half
    // shares weeks with V2\'s second as well, over a month. With the one day counted both pairs agree once and the ids decide (y1 first); without it Y2 agrees more and takes V2.
    const yearLessons = [
      at('y1a', 1, { endDate: '2026-10-04' }), at('y1b', 5, { startDate: '2026-10-05', splitOfId: 'y1a' }),
      at('y2a', 1, { endDate: '2026-11-01' }), at('y2b', 3, { startDate: '2026-11-02', splitOfId: 'y2a' }),
    ];
    const versionLessons = [
      inVersion('v1a', 2, { endDate: '2026-12-01' }), inVersion('v1b', 4, { startDate: '2026-12-02', splitOfVersionId: 'v1a' }),
      inVersion('v2a', 2, { endDate: '2026-10-03' }), inVersion('v2b', 1, { startDate: '2026-10-04', splitOfVersionId: 'v2a' }),
    ];
    expect(pairs(yearLessons, versionLessons)).toEqual([['y1a', 'v2a'], ['y2a', 'v1a']]);
    expect(pairs([...yearLessons].reverse(), [...versionLessons].reverse())).toEqual([['y1a', 'v2a'], ['y2a', 'v1a']]);
  });

  it('counts a later half as standing where the version\'s does only over weeks they share: the same place over other weeks is nothing', () => {
    // Three halves each, with the same cuts in every chain. Y1\'s second half stands on Friday where V2\'s third does, but over the weeks before it: that is no agreement, and the ids decide.
    const chain = (prefix: string, days: [number, number, number]): YearTemplate[] => [
      at(`${prefix}a`, days[0], { endDate: '2026-10-04' }),
      at(`${prefix}b`, days[1], { startDate: '2026-10-05', endDate: '2026-11-15', splitOfId: `${prefix}a` }),
      at(`${prefix}c`, days[2], { startDate: '2026-11-16', splitOfId: `${prefix}b` }),
    ];
    const inVersionChain = (prefix: string, days: [number, number, number]): VersionTemplate[] =>
      chain(prefix, days).map((half, index, all) => ({ ...half, versionId: half.id, splitOfVersionId: index === 0 ? null : all[index - 1]!.id }));
    const yearLessons = [...chain('y1', [1, 5, 1]), ...chain('y2', [1, 3, 1])];
    const versionLessons = [...inVersionChain('v1', [2, 4, 4]), ...inVersionChain('v2', [2, 4, 5])];
    expect(pairs(yearLessons, versionLessons)).toEqual([['y1a', 'v1a'], ['y2a', 'v2a']]);
    expect(pairs([...yearLessons].reverse(), [...versionLessons].reverse())).toEqual([['y1a', 'v1a'], ['y2a', 'v2a']]);
  });
});

describe('the cuts the two chains have in common decide when nothing before them does (g666)', () => {
  // Four chains of three halves, one whole. Every first half stands on Monday in the year and on Tuesday in the version, at one hour, and ends on the 4th of October: the same likeness, the same gap and the same first cut
  // for every pair. No half stands where another does (the year's on Monday, Wednesday and Friday, the version's on Tuesday, Thursday and Saturday), so that `agree` is nothing for every pair, and the cuts after the first
  // are all that is left to tell the pairs apart: Y1 is cut again on the 15th of November and Y2 on the 20th of December; V1 on the 20th of December and V2 on the 15th of November. The ids alone would give Y1-V1.
  const halves = (prefix: string, days: [number, number, number], second: string, before: string): YearTemplate[] => [
    lesson({ id: `${prefix}a`, dayOfWeek: days[0], startTime: '08:00', endTime: '09:00', endDate: '2026-10-04' }),
    lesson({ id: `${prefix}b`, dayOfWeek: days[1], startTime: '08:00', endTime: '09:00', startDate: '2026-10-05', endDate: before, splitOfId: `${prefix}a` }),
    lesson({ id: `${prefix}c`, dayOfWeek: days[2], startTime: '08:00', endTime: '09:00', startDate: second, splitOfId: `${prefix}b` }),
  ];
  const inVersion = (prefix: string, days: [number, number, number], second: string, before: string): VersionTemplate[] =>
    halves(prefix, days, second, before).map((half, index, all) => ({ ...half, versionId: half.id, splitOfVersionId: index === 0 ? null : all[index - 1]!.id }));
  const pairs = (year: YearTemplate[], versions: VersionTemplate[]): Array<Array<string | null | undefined>> => pairChains(year, versions).map((pair) => [pair.year[0]!.id, pair.version[0]!.versionId]).sort();

  it('pairs the chains that are cut on the same days before the chains the ids would pair, in both orders of the input', () => {
    const year = [...halves('y1', [1, 3, 5], '2026-11-15', '2026-11-14'), ...halves('y2', [1, 3, 5], '2026-12-20', '2026-12-19')];
    const versions = [...inVersion('v1', [2, 4, 6], '2026-12-20', '2026-12-19'), ...inVersion('v2', [2, 4, 6], '2026-11-15', '2026-11-14')];
    expect(pairs(year, versions)).toEqual([['y1a', 'v2a'], ['y2a', 'v1a']]);
    expect(pairs([...year].reverse(), [...versions].reverse())).toEqual([['y1a', 'v2a'], ['y2a', 'v1a']]);
  });
});

describe('the statements for every run: what one statement for all of them still says (g661)', () => {
  /** The statements a fake transaction was sent through $executeRaw, whichever way they were written (a template or Prisma.sql), as text with the placeholders as ?. */
  const sent = (tx: ReturnType<typeof createTxMock>) =>
    tx.$executeRaw.mock.calls.map(([query]) => (Array.isArray(query) ? (query as string[]).join('?') : ((query as { strings?: readonly string[] }).strings ?? []).join('?')));
  const orderOf = (tx: ReturnType<typeof createTxMock>, includes: string) => tx.$executeRaw.mock.invocationCallOrder[sent(tx).findIndex((text) => text.includes(includes))]!;
  const armedTx = () => {
    const tx = createTxMock();
    tx.$executeRaw.mockImplementation(async (query?: { strings?: readonly string[]; values: readonly unknown[] }) =>
      (query?.strings ?? []).join('?').includes('SET "endDate"') ? ((query!.values.find(Array.isArray) as unknown[] | undefined)?.length ?? 0) : 0,
    );
    return tx;
  };
  /** n runs of two halves each, one class each, the later half with another teacher than the lesson the version holds (so that its rows are moved). */
  const runsOf = (n: number, over: (k: number) => Partial<YearTemplate> = () => ({})) =>
    Array.from({ length: n }, (_unused, k) => {
      const a = lesson({ id: `a${k}`, studentGroupId: `g${k}`, endDate: '2026-10-04' });
      const b = lesson({ id: `b${k}`, studentGroupId: `g${k}`, startDate: '2026-10-05', splitOfId: `a${k}`, teacherId: 'u', ...over(k) });
      return { year: [a, b], run: bandedRunsTheVersionHolds([a, b], [lesson({ id: `v${k}`, studentGroupId: `g${k}` })])[0]! };
    });
  const context = { schoolId: 's', academicYearId: 'y', timezone: 'Europe/Stockholm', now: new Date('2026-12-01T09:00:00.000Z') };
  afterEach(() => jest.restoreAllMocks());

  it('asks moveRows once, for the halves of every run that are to move, and tells of a lesson only when one of ITS halves was reached', async () => {
    // Run 2's later half is as the lesson the version holds (no other teacher): it is held and given to the first, and no row of it is moved.
    const worlds = runsOf(3, (k) => (k === 2 ? { teacherId: 't' } : {}));
    const spy = jest.spyOn(restoreCalendar, 'moveRows').mockResolvedValue({ moved: 3, removed: 1, reached: ['b1'], leftOpen: 2 });
    const joined = await joinBandedHalves(armedTx() as never, worlds.flatMap((w) => w.year), worlds.map((w) => w.run), context);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![1].map((move) => [move.from.id, move.to.id])).toEqual([['b0', 'b0'], ['b1', 'b1']]);
    expect(joined.moves).toEqual({ moved: 3, removed: 1, reached: ['b1'], leftOpen: 2 });
    expect(joined.reachedBy.map((lesson) => lesson.id)).toEqual(['a1']);
    expect(joined.joined).toBe(3);
  });

  it('says the exemptions are kept before the first write, in both joins, and stamps what it writes with the API\'s clock: the rows, the ends and the bands', async () => {
    const worlds = runsOf(2);
    jest.spyOn(restoreCalendar, 'moveRows').mockResolvedValue({ moved: 0, removed: 0, reached: [], leftOpen: 0 });
    const banded = armedTx();
    await joinBandedHalves(banded as never, worlds.flatMap((w) => w.year), worlds.map((w) => w.run), context);
    expect(sent(banded)[0]).toContain('app.keep_exemptions');
    for (const part of ['"CalendarLessons"', 'SET "endDate"', 'SET "splitOfId"']) {
      const text = sent(banded).find((statement) => statement.includes(part))!;
      expect(text).toContain('"updatedAt"');
    }
    const chain = [lesson({ id: 'a', endDate: '2026-10-04' }), lesson({ id: 'b', startDate: '2026-10-05', endDate: '2026-12-20' }), lesson({ id: 'c', startDate: '2026-12-21', splitOfId: 'b' }), lesson({ id: 'x', studentGroupId: 'h', splitOfId: 'b' })];
    const equal = armedTx();
    await joinHalvesTheVersionHolds(equal as never, chain, [lesson({ id: 'v' , endDate: '2026-12-20'}), lesson({ id: 'w', startDate: '2026-12-21' })]);
    expect(sent(equal)[0]).toContain('app.keep_exemptions');
    for (const part of ['SET "endDate"', 'SET "splitOfId"']) expect(sent(equal).find((statement) => statement.includes(part))).toContain('"updatedAt"');
  });

  it('moves the bands before the halves go, in Utkast too (the deletion lets go of a band: SET NULL), and sets the end of a run of three halves to the last one\'s', async () => {
    const a = lesson({ id: 'a', endDate: '2026-10-04' });
    const b = lesson({ id: 'b', startDate: '2026-10-05', endDate: '2026-12-20', splitOfId: 'a', teacherId: 'u' });
    const c = lesson({ id: 'c', startDate: '2026-12-21', endDate: '2027-03-01', splitOfId: 'b', teacherId: 'u' });
    const kid = lesson({ id: 'k', startDate: '2027-03-02', splitOfId: 'c', teacherId: 'u' });
    const runs = bandedRunsTheVersionHolds([a, b, c, kid], [lesson({ id: 'v', endDate: '2027-03-01' }), lesson({ id: 'w', startDate: '2027-03-02', teacherId: 'u' })]);
    expect(runs.map((run) => [run.first.id, ...run.later.map((half) => half.id)])).toEqual([['a', 'b', 'c']]);
    const tx = armedTx();
    await joinBandedHalves(tx as never, [a, b, c, kid], runs);
    expect(orderOf(tx, 'SET "splitOfId"')).toBeLessThan(tx.masterLesson.deleteMany.mock.invocationCallOrder[0]!);
    const ends = tx.$executeRaw.mock.calls.map(([query]) => query as { strings?: readonly string[]; values: readonly unknown[] }).filter((query) => (query.strings ?? []).join('').includes('SET "endDate"'));
    expect(ends.map((query) => query.values.filter(Array.isArray))).toEqual([[['a'], ['2027-03-01']]]);
  });

  it('asks for no band statement when the only lesson cut from a half that goes is itself a half that goes (it is deleted with the others)', async () => {
    const chain = [lesson({ id: 'a1', endDate: '2026-10-04' }), lesson({ id: 'b1', startDate: '2026-10-05' }), lesson({ id: 'a2', studentGroupId: 'g2', endDate: '2026-10-04' }), lesson({ id: 'b2', studentGroupId: 'g2', startDate: '2026-10-05', splitOfId: 'b1' })];
    const tx = armedTx();
    const { current } = await joinHalvesTheVersionHolds(tx as never, chain, [lesson({ id: 'v1' }), lesson({ id: 'v2', studentGroupId: 'g2' })]);
    expect(current.map((l) => l.id)).toEqual(['a1', 'a2']);
    expect(sent(tx).filter((text) => text.includes('SET "splitOfId"'))).toEqual([]);
  });
});
