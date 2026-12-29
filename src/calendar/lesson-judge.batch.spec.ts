import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { beginReadMemo } from './read-memo';
import { ConflictReads } from './conflict-reads';
import { judgeLessons, knowYearGroups, type JudgeItem, type JudgeWorld } from './lesson-judge';
import { beginBatch, endBatch } from './write-batch';
import { boardFactsFrom, readBoardFacts, readBoardRaw } from '../swaps/board-rules';
import { readOtherSchoolHolds } from '../optimization/other-school-holds';

/*
 * WHAT A BATCH SPARES THE JUDGE (E7a, judgeLaid and propose; g611).
 *
 * Fråga motorn and Lägg det som går ask the judge for one brick at a time (a `judgeLessons` call for each, with the fill's own reads), and a batch begun for their transaction
 * makes what no brick can change be read once: the board's facts (read ONCE for the whole week and every group of the year, in one reading, so that a brick of any class on any weekday finds
 * them and a colleague's commit is seen by every weekday or by none), the other schools' holds (once) and nothing else. The oracle against Postgres (scripts/test/probe-judgelaid-orakel.ts) holds the ANSWER to the one without a batch; this holds the READS: the statement a brick
 * costs is what the PR measured (786 for 80 bricks, 91 with the batch), and nothing else says so, since (fm-i) allows twelve for each brick.
 */

jest.mock('../swaps/board-rules', () => {
  const actual = jest.requireActual('../swaps/board-rules');
  return { ...actual, readBoardFacts: jest.fn(), readBoardRaw: jest.fn(), boardFactsFrom: jest.fn(actual.boardFactsFrom) };
});
jest.mock('../optimization/other-school-holds', () => ({ ...jest.requireActual('../optimization/other-school-holds'), readOtherSchoolHolds: jest.fn() }));

const YEAR = '00000000-0000-4000-8000-0000000000a1';
const SCHOOL = '00000000-0000-4000-8000-0000000000b1';
const GROUPS = ['g-7a', 'g-7b', 'g-8a'];
const WORLD: JudgeWorld = { academicYearId: YEAR, schoolId: SCHOOL, basis: {} as never, gradeNumbering: 'TIOARIG' };
const FACTS = { frames: [], sittings: new Map(), gradeRules: [], spans: new Map() };
const RAW = { groupRows: [], frames: [], weeklySittings: [], rules: [], lunches: [], rosters: {} };

/** A new lesson of a class, on a weekday: nothing stands, so every rule of the board is asked. */
const item = (group: string, day: number, start = 540): JudgeItem => ({
  lesson: { id: null, studentGroupId: group, subjectId: 's' },
  candidate: { dayOfWeek: day, startMinutes: start, endMinutes: start + 40, teacherId: null, roomId: null },
});

describe('the judge asked one brick at a time, with and without a batch', () => {
  let tx: TxMock;
  const masters = { findConflicts: jest.fn(async (..._args: unknown[]) => []) };
  let ownReads: ConflictReads | null = null;
  const ask = async (items: readonly JudgeItem[]): Promise<void> => {
    const reads = new ConflictReads();
    ownReads = reads;
    for (const one of items) await judgeLessons(tx as never, masters as never, WORLD, [one], { reads });
  };
  const groupsRead = (): string[][] => (readBoardFacts as jest.Mock).mock.calls.map((call) => [...(call[1] as { groupIds: string[] }).groupIds].sort());
  const weekWeekdays = (): number[][] => (readBoardRaw as jest.Mock).mock.calls.map((call) => [...(call[1] as { weekdays: number[] }).weekdays].sort());
  const weekGroups = (): string[][] => (readBoardRaw as jest.Mock).mock.calls.map((call) => [...(call[1] as { groupIds: string[] }).groupIds].sort());
  const takenWeekdays = (): number[] => (boardFactsFrom as jest.Mock).mock.calls.map((call) => (call[1] as { weekday: number }).weekday);
  const takenNumberings = (): string[] => (boardFactsFrom as jest.Mock).mock.calls.map((call) => (call[1] as { gradeNumbering: string }).gradeNumbering);

  beforeEach(() => {
    tx = createTxMock();
    (readBoardFacts as jest.Mock).mockReset().mockResolvedValue(FACTS);
    (readBoardRaw as jest.Mock).mockReset().mockResolvedValue(RAW);
    (boardFactsFrom as jest.Mock).mockClear();
    (readOtherSchoolHolds as jest.Mock).mockReset().mockResolvedValue({ holds: [] });
    tx['studentGroup']!['findMany']!.mockResolvedValue(GROUPS.map((id) => ({ id })));
    masters.findConflicts.mockClear();
  });

  // Nine bricks of three classes on three weekdays (a Friday among them), the way a question about a week asks them.
  const bricks = [item('g-7a', 2), item('g-7b', 1), item('g-8a', 5), item('g-7a', 1), item('g-7b', 5), item('g-8a', 2), item('g-7a', 5), item('g-7b', 2), item('g-8a', 1)];

  it('without a batch every brick reads its weekday (the way it was): nine reads of the board and nine of the holds', async () => {
    await ask(bricks);
    expect(readBoardFacts).toHaveBeenCalledTimes(9);
    expect(readOtherSchoolHolds).toHaveBeenCalledTimes(9);
    expect(groupsRead().every((ids) => ids.length === 1)).toBe(true);
    expect(readBoardRaw).not.toHaveBeenCalled();
  });

  it('with a batch each weekday is read once, for every group of the year and in the year`s own numbering, and the holds once', async () => {
    const batch = beginBatch(tx, { exclusive: false });
    void knowYearGroups(batch, YEAR, GROUPS);
    try {
      await ask(bricks);
    } finally {
      endBatch(tx);
    }
    // One reading of the school for the whole week and every group, whatever the weekdays asked: one moment for the facts of every weekday.
    expect(readBoardFacts).not.toHaveBeenCalled();
    expect(readBoardRaw).toHaveBeenCalledTimes(1);
    expect(weekWeekdays()).toEqual([[1, 2, 3, 4, 5, 6, 7]]);
    expect(weekGroups()).toEqual([[...GROUPS].sort()]);
    // And each weekday takes its facts out of it once, in the year's own numbering.
    expect(takenWeekdays().sort()).toEqual([1, 2, 5]);
    expect(takenNumberings()).toEqual(['TIOARIG', 'TIOARIG', 'TIOARIG']);
    expect(readOtherSchoolHolds).toHaveBeenCalledTimes(1);
    // The groups the snapshot told the batch are not read again.
    expect(tx['studentGroup']!['findMany']).not.toHaveBeenCalled();
  });

  it('a batch that was not told the groups reads them once, and a group it does not know is read as without a batch', async () => {
    const batch = beginBatch(tx, { exclusive: false });
    try {
      await ask([item('g-7a', 3), item('g-7b', 3), item('not-in-the-year', 3)]);
    } finally {
      endBatch(tx);
    }
    void batch;
    expect(tx['studentGroup']!['findMany']).toHaveBeenCalledTimes(1);
    // g-7a reads the week for every group; g-7b finds it; the unknown group is read for itself, as it always was.
    expect(weekGroups()).toEqual([[...GROUPS].sort()]);
    expect(groupsRead()).toEqual([['not-in-the-year']]);
  });

  // Flera på en gång and a swap write lessons one by one with no batch: their read memo keeps the holds for the transaction, and only them.
  it('a transaction that writes many lessons and says so reads the holds once, and one that does not reads them for each', async () => {
    beginReadMemo(tx);
    await judgeLessons(tx as never, masters as never, WORLD, [item('g-7a', 1)]);
    await judgeLessons(tx as never, masters as never, WORLD, [item('g-7b', 2)]);
    expect(readOtherSchoolHolds).toHaveBeenCalledTimes(1);
    const plain = createTxMock();
    await judgeLessons(plain as never, masters as never, WORLD, [item('g-7a', 1)]);
    await judgeLessons(plain as never, masters as never, WORLD, [item('g-7b', 2)]);
    expect(readOtherSchoolHolds).toHaveBeenCalledTimes(3);
  });

  it('the facts of another weekday are another read, and the same weekday of the next transaction is read again', async () => {
    const first = beginBatch(tx, { exclusive: false });
    void knowYearGroups(first, YEAR, GROUPS);
    await ask([item('g-7a', 1), item('g-7a', 2), item('g-7b', 1)]);
    endBatch(tx);
    expect(readBoardRaw).toHaveBeenCalledTimes(1);
    expect(takenWeekdays().sort()).toEqual([1, 2]);
    // The batch is over: the next question of this transaction (a test harness's, not a request's) reads as without one.
    await ask([item('g-7a', 1)]);
    expect(readBoardFacts).toHaveBeenCalledTimes(1);
    const second = beginBatch(tx, { exclusive: false });
    void knowYearGroups(second, YEAR, GROUPS);
    await ask([item('g-7a', 1)]);
    endBatch(tx);
    expect(readBoardRaw).toHaveBeenCalledTimes(2);
  });

  it('the clash rule is given the caller`s own reads (the fill`s, with the bricks laid so far), and never the batch, which holds the year as the database has it', async () => {
    const batch = beginBatch(tx, { exclusive: false });
    void knowYearGroups(batch, YEAR, GROUPS);
    try {
      await ask([item('g-7a', 1), item('g-7b', 1)]);
    } finally {
      endBatch(tx);
    }
    expect(masters.findConflicts).toHaveBeenCalledTimes(2);
    for (const call of masters.findConflicts.mock.calls) expect((call[4] as { reads?: unknown }).reads).toBe(ownReads);
  });

  it('says one refusal for hits that are the same refusal, and keeps two that are not (the dedupe of the clash rule, g461 L-9)', async () => {
    const hit = (kind: 'GROUP' | 'TEACHER') => ({ kind, message: 'x' });
    masters.findConflicts.mockResolvedValueOnce([hit('GROUP'), hit('GROUP'), hit('TEACHER')] as never);
    const [verdict] = await judgeLessons(tx as never, masters as never, WORLD, [item('g-7a', 1)]);
    // Two hits that say the same (a class's clash with no other lesson named is the pupils' own: PUPILS) are one sentence, not two; the teacher's is another.
    expect(verdict!.refusals.map((refusal) => refusal.reason).sort()).toEqual(['PUPILS', 'TEACHER']);
  });

  it('keeps two hits of one reason that say different things: the dedupe is of the refusal as a whole, reason and figures (g461 L-9)', async () => {
    // Two teacher-day rules of the same lesson, with a corridor of 10 and one of 20 minutes: both are CHANGEOVER, and they are not the same refusal.
    masters.findConflicts.mockResolvedValueOnce([{ kind: 'DAY', message: 'x', corridorMinutes: 10 }, { kind: 'DAY', message: 'x', corridorMinutes: 20 }] as never);
    const [verdict] = await judgeLessons(tx as never, masters as never, WORLD, [item('g-7a', 1)]);
    expect(verdict!.refusals.map((refusal) => [refusal.reason, refusal.params])).toEqual([
      ['CHANGEOVER', { resource: 'DAY', minutes: 10 }],
      ['CHANGEOVER', { resource: 'DAY', minutes: 20 }],
    ]);
  });
});
