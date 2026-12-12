import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { judgeLessons, type JudgeItem, type JudgeWorld } from './lesson-judge';
import { readBoardFacts, readBoardRaw } from '../swaps/board-rules';
import { readOtherSchoolHolds } from '../optimization/other-school-holds';
import type { DayLesson } from './master-lessons.service';

/*
 * A LESSON THE JUDGE IS TOLD OF BESIDE THE CANDIDATE AND THE DATABASE DOES NOT HOLD (R1, g480 L-3): the lessons of a version a restore would write
 * (schedule-version-check.service.ts) are in no table, so a clash with one cannot be named by reading its row. It is named from the row it came in, where it would stand;
 * a lesson the database does hold is named as it always was, from the database.
 */

jest.mock('../swaps/board-rules', () => ({ ...jest.requireActual('../swaps/board-rules'), readBoardFacts: jest.fn(), readBoardRaw: jest.fn() }));
jest.mock('../optimization/other-school-holds', () => ({ ...jest.requireActual('../optimization/other-school-holds'), readOtherSchoolHolds: jest.fn() }));

const WORLD: JudgeWorld = { academicYearId: '00000000-0000-4000-8000-0000000000a1', schoolId: '00000000-0000-4000-8000-0000000000b1', basis: {} as never, gradeNumbering: 'TIOARIG' };
const OTHER = '00000000-0000-4000-8000-000000000001';
const NEXT_DOOR = (over: Partial<DayLesson> = {}): DayLesson => ({
  id: OTHER,
  teacherId: null,
  coTeacherId: null,
  roomId: null,
  studentGroupId: 'g-7a',
  subjectId: 's2',
  startTime: new Date(Date.UTC(1970, 0, 1, 10, 0)),
  endTime: new Date(Date.UTC(1970, 0, 1, 11, 0)),
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  subject: { name: 'Svenska' },
  extraGroups: [],
  participants: [],
  ...over,
});
const item = (alongside: DayLesson[]): JudgeItem => ({
  lesson: { id: null, studentGroupId: 'g-7a', subjectId: 's1' },
  candidate: { dayOfWeek: 1, startMinutes: 540, endMinutes: 600, teacherId: null, roomId: null },
  alongside,
});

describe('judgeLessons names a clash with a lesson that is told of and not stored', () => {
  let tx: TxMock;
  const clash = { kind: 'GROUP', masterLessonId: OTHER, message: 'x', corridorMinutes: 10 };
  const masters = { findConflicts: jest.fn(async (..._args: unknown[]) => [clash]) };
  beforeEach(() => {
    tx = createTxMock();
    (readBoardFacts as jest.Mock).mockReset().mockResolvedValue({ frames: [], sittings: new Map(), gradeRules: [], spans: new Map() });
    (readBoardRaw as jest.Mock).mockReset().mockResolvedValue({ groupRows: [], frames: [], weeklySittings: [], rules: [], lunches: [], rosters: {} });
    (readOtherSchoolHolds as jest.Mock).mockReset().mockResolvedValue({ holds: [] });
    tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: 'g-7a' }]);
    tx['masterLesson']!['findMany']!.mockResolvedValue([]);
  });

  it('by the class, the subject and the clock of the row it came in, and the day of the candidate it stands beside', async () => {
    const [verdict] = await judgeLessons(tx as never, masters as never, WORLD, [item([NEXT_DOOR({ studentGroup: { name: '7A' } })])]);
    expect(verdict!.refusals).toEqual([{ reason: 'CHANGEOVER', params: expect.objectContaining({ className: '7A', subjectName: 'Svenska', day: 1, start: '10:00', end: '11:00' }) }]);
  });

  it('not at all when the row does not say the class: a caller that never said it (Möjliga tider, a fill) is told as it always was, as another lesson, and no sentence has an empty class (granskning 712)', async () => {
    const [verdict] = await judgeLessons(tx as never, masters as never, WORLD, [item([NEXT_DOOR()])]);
    expect(verdict!.refusals[0]!.params).toEqual({});
  });

  it('and a lesson the database holds is named from the database, as before', async () => {
    tx['masterLesson']!['findMany']!.mockResolvedValue([
      { id: OTHER, dayOfWeek: 3, startTime: new Date(Date.UTC(1970, 0, 1, 13, 0)), endTime: new Date(Date.UTC(1970, 0, 1, 14, 0)), studentGroupId: 'g-7a', subject: { name: 'Historia' }, studentGroup: { name: '7A' }, extraGroups: [] },
    ]);
    const [verdict] = await judgeLessons(tx as never, masters as never, WORLD, [item([])]);
    expect(verdict!.refusals[0]!.params).toMatchObject({ className: '7A', subjectName: 'Historia', day: 3, start: '13:00', end: '14:00' });
  });
});
