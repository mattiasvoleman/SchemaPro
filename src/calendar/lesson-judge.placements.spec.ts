import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { judgeLessons, type JudgeItem, type JudgeWorld } from './lesson-judge';
import { readBoardFacts } from '../swaps/board-rules';
import { readOtherSchoolHolds } from '../optimization/other-school-holds';
import type { PlacedRows, PlacementLock } from '../common/placement-locks';
import type { MasterLessonConflict } from './master-lessons.service';

/*
 * FÖRLÄGGNINGARNA IN THE HAND EDIT'S JUDGE (L2e). findConflicts meets them as lessons (ids "row:…"); what the judge makes of such a hit is here: a person's own change goes through and is
 * told (LESSON_ON_PLACEMENT, which row, what they share and where the link goes), a proposal of the machine's is refused (PLACEMENT), and a change that does not touch what the two share
 * is told nothing. The rows' ids are not lessons' and are asked of no table.
 */

jest.mock('../swaps/board-rules', () => ({ ...jest.requireActual('../swaps/board-rules'), readBoardFacts: jest.fn(), readBoardRaw: jest.fn() }));
jest.mock('../optimization/other-school-holds', () => ({ ...jest.requireActual('../optimization/other-school-holds'), readOtherSchoolHolds: jest.fn() }));

const YEAR = '00000000-0000-4000-8000-0000000000a1';
const SCHOOL = '00000000-0000-4000-8000-0000000000b1';
const POST = '00000000-0000-4000-8000-0000000000c1';
const FACTS = { frames: [], sittings: new Map(), gradeRules: [], spans: new Map() };

const row = (over: Partial<PlacementLock> = {}): PlacementLock => ({
  id: `row:${POST}:0`,
  dayOfWeek: 1,
  startMinutes: 600,
  endMinutes: 660,
  groupIds: ['g-7a'],
  subjectId: 'idh',
  subjectName: 'Idrott',
  groupName: '7A',
  postId: POST,
  ...over,
});

const rowHit = (kind: MasterLessonConflict['kind'], rowId = `row:${POST}:0`, over: Partial<MasterLessonConflict> = {}): MasterLessonConflict => ({ kind, message: 'x', masterLessonId: rowId, ...over }) as MasterLessonConflict;

/** A lesson of 7A moved to Monday at `start`, standing where `stands` says (absent: a new lesson). */
const item = (start: number, extra: Partial<JudgeItem> = {}): JudgeItem => ({
  lesson: { id: null, studentGroupId: 'g-7a', subjectId: 's' },
  candidate: { dayOfWeek: 1, startMinutes: start, endMinutes: start + 60, teacherId: 'kim', roomId: 'r1' },
  ...extra,
});
const standingAt = (start: number) => ({ dayOfWeek: 1, startMinutes: start, endMinutes: start + 60, teacherId: 'kim', roomId: 'r1' });

describe("the judge and the school's förläggningar", () => {
  let tx: TxMock;
  let asked: unknown[];
  let answers: MasterLessonConflict[][];
  const masters = {
    findConflicts: jest.fn(async (...args: unknown[]) => {
      asked.push((args[4] as { placed?: PlacedRows }).placed);
      return answers.shift() ?? [];
    }),
  };
  const world = (rows: PlacementLock[]): JudgeWorld => ({
    academicYearId: YEAR,
    schoolId: SCHOOL,
    basis: {} as never,
    gradeNumbering: 'TIOARIG',
    placed: jest.fn(async () => ({ placements: rows, countedByRow: new Map<string, string>() })),
  });

  beforeEach(() => {
    tx = createTxMock();
    asked = [];
    answers = [];
    (readBoardFacts as jest.Mock).mockReset().mockResolvedValue(FACTS);
    (readOtherSchoolHolds as jest.Mock).mockReset().mockResolvedValue({ holds: [] });
    masters.findConflicts.mockClear();
  });

  it('tells of a förläggning of a class the lesson is read with as that class’s, not as some pupils’ (samläsning)', async () => {
    answers = [[rowHit('GROUP')]];
    const read = item(600, { candidate: { dayOfWeek: 1, startMinutes: 600, endMinutes: 660, teacherId: 'kim', roomId: 'r1', extraGroupIds: ['g-7b'] } });
    const [verdict] = await judgeLessons(tx as never, masters as never, world([row({ groupIds: ['g-7b'], groupName: '7B' })]), [read]);
    expect(verdict!.dayRules).toEqual([expect.objectContaining({ code: 'LESSON_ON_PLACEMENT', params: expect.objectContaining({ resource: 'GROUP', className: '7B' }) })]);
  });

  it("warns a person's own change once for each förläggning, with the heaviest thing they share, and lets it through", async () => {
    answers = [[rowHit('GROUP'), rowHit('TEACHER'), rowHit('ROOM')]];
    const [verdict] = await judgeLessons(tx as never, masters as never, world([row()]), [item(600)]);
    expect(verdict!.refusals).toEqual([]);
    expect(verdict!.dayRules).toEqual([
      {
        code: 'LESSON_ON_PLACEMENT',
        params: { resource: 'TEACHER', className: '7A', subjectName: 'Idrott', day: 1, start: '10:00', end: '11:00', postId: POST, blockId: '', academicYearId: YEAR },
      },
    ]);
  });

  it('tells a person’s own change nothing of a changeover Generera does not ask, and refuses a proposal it all the same (L4)', async () => {
    const corridor = (kind: MasterLessonConflict['kind']) => rowHit(kind, undefined, { corridorMinutes: 10 });
    const judged = async (hits: MasterLessonConflict[], over: Partial<PlacementLock>, proposal = false) => {
      answers = [hits];
      const [verdict] = await judgeLessons(tx as never, masters as never, world([row(over)]), [item(530)], proposal ? { proposal } : {});
      return verdict!;
    };
    const told = await judged([corridor('TEACHER'), corridor('GROUP')], { roomId: 'r9' });
    expect([told.refusals, told.dayRules ?? []]).toEqual([[], []]);
    expect((await judged([corridor('TEACHER')], { roomId: 'r9' }, true)).refusals).toEqual([{ reason: 'PLACEMENT', params: expect.objectContaining({ resource: 'TEACHER', near: 1 }) }]);
    // A row the engine pins (no room, a block's) it pads, so the change is told.
    expect((await judged([corridor('GROUP')], { pinned: true })).dayRules).toEqual([{ code: 'LESSON_ON_PLACEMENT', params: expect.objectContaining({ resource: 'GROUP', near: 1 }) }]);
    // The pupils' own minutes are the engine's too: a plain hit beside the changeover's is told, as what it is.
    expect((await judged([corridor('TEACHER'), rowHit('GROUP')], { roomId: 'r9' })).dayRules).toEqual([{ code: 'LESSON_ON_PLACEMENT', params: expect.objectContaining({ resource: 'GROUP' }) }]);
  });

  it("refuses a proposal of the machine's a förläggning (PLACEMENT), and says no warning of it", async () => {
    answers = [[rowHit('ROOM')]];
    const [verdict] = await judgeLessons(tx as never, masters as never, world([row()]), [item(600)], { proposal: true });
    expect(verdict!.refusals.map((refusal) => [refusal.reason, refusal.params['resource']])).toEqual([['PLACEMENT', 'ROOM']]);
    expect(verdict!.dayRules).toBeUndefined();
  });

  it("tells a class's own förläggning from a pupil's (a teaching group or a half), and a block's row by its block", async () => {
    answers = [[rowHit('GROUP', 'row:a'), rowHit('GROUP', 'row:b')]];
    const [verdict] = await judgeLessons(
      tx as never,
      masters as never,
      world([row({ id: 'row:a', groupIds: ['g-ng'], groupName: 'NG' }), row({ id: 'row:b', blockId: 'block-1', startMinutes: 615 })]),
      [item(600)],
    );
    expect(verdict!.dayRules!.map((warning) => [warning.params['className'], warning.params['resource'], warning.params['blockId']])).toEqual([
      ['NG', 'PUPILS', ''],
      ['7A', 'GROUP', 'block-1'],
    ]);
  });

  it('says `near` of a förläggning the lesson shares no minute with: the pupils’ time or the corridor reaches it', async () => {
    answers = [[rowHit('GROUP', `row:${POST}:0`, { pupilMinutes: 10 })]];
    const [verdict] = await judgeLessons(tx as never, masters as never, world([row()]), [item(660)]);
    expect(verdict!.dayRules![0]!.params['near']).toBe(1);
  });

  it('tells nothing of a förläggning a change does not touch: the room is the only thing changed, and they share the teacher', async () => {
    const moved = item(600, { stands: standingAt(600) });
    moved.candidate.roomId = 'r2';
    answers = [[rowHit('TEACHER', 'row:a'), rowHit('ROOM', 'row:b')]];
    const [verdict] = await judgeLessons(tx as never, masters as never, world([row({ id: 'row:a' }), row({ id: 'row:b', groupName: '8B', groupIds: ['g-8b'] })]), [moved]);
    expect(verdict!.dayRules!.map((warning) => warning.params['className'])).toEqual(['8B']);
  });

  it('tells a change of the weeks of every förläggning the lesson then meets', async () => {
    const moved = item(600, { stands: standingAt(600) });
    moved.candidate.recurrence = 'ODD_WEEKS';
    answers = [[rowHit('GROUP')]];
    const [verdict] = await judgeLessons(tx as never, masters as never, world([row()]), [moved]);
    expect(verdict!.dayRules).toHaveLength(1);
  });

  it('asks no table about a förläggning (its id is no lesson’s), and reads the rows once for the whole call', async () => {
    answers = [[rowHit('GROUP')], [rowHit('GROUP')]];
    const held = world([row()]);
    await judgeLessons(tx as never, masters as never, held, [item(600), item(600)]);
    expect(held.placed).toHaveBeenCalledTimes(1);
    for (const call of tx.masterLesson.findMany.mock.calls) expect(JSON.stringify(call[0])).not.toContain('row:');
    expect(asked.every((placed) => (placed as PlacedRows).placements.length === 1)).toBe(true);
  });

  it('asks for no rows when the school has none to give, or every item only locks', async () => {
    const plain: JudgeWorld = { academicYearId: YEAR, schoolId: SCHOOL, basis: {} as never, gradeNumbering: 'TIOARIG' };
    await judgeLessons(tx as never, masters as never, plain, [item(600)]);
    expect(asked).toEqual([undefined]);
    const held = world([row()]);
    await judgeLessons(tx as never, masters as never, held, [item(600, { lockOnly: true, stands: standingAt(600) })]);
    expect(held.placed).not.toHaveBeenCalled();
  });
});
