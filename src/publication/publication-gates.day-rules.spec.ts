import type { PrismaClient } from '@prisma/client';
import { createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import * as lessonJudge from '../calendar/lesson-judge';
import * as schoolWeeks from '../calendar/school-weeks';
import * as boardRules from '../swaps/board-rules';
import * as projectedRosters from '../year-rollover/projected-rosters';
import { dayRulesFindings } from './publication-gates.reader';

/**
 * PUB_RAST and PUB_DAY_CAP (L2a): what the publication check says of the rasts and of "Max lektioner per dag", over the lessons the range writes.
 */
const at = (clock: string): Date => new Date(`1970-01-01T${clock}:00.000Z`);
const date = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);
const RANGE = { from: '2026-08-17', to: '2027-06-11' };

interface LessonSeed {
  id: string;
  group?: string;
  extra?: string[];
  day?: number;
  start: string;
  end: string;
  from?: string;
  to?: string;
  recurrence?: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS';
}

const row = ({ id, group = '7A', extra = [], day = 1, start, end, from, to, recurrence = 'ALL_WEEKS' }: LessonSeed) => ({
  id,
  dayOfWeek: day,
  startTime: at(start),
  endTime: at(end),
  startDate: from ? date(from) : null,
  endDate: to ? date(to) : null,
  recurrence,
  studentGroupId: group,
  studentGroup: { name: group },
  subject: { name: 'Matematik' },
  extraGroups: extra.map((studentGroupId) => ({ studentGroupId, studentGroup: { name: studentGroupId } })),
});

const RAST = { name: 'Förmiddagsrast', minGradeLevel: 7, maxGradeLevel: 9, dayOfWeek: null, startTime: at('09:42'), endTime: at('09:58') };

let tx: TxMock;

const given = ({ rasts = [] as unknown[], cap = null as number | null, lessons = [] as LessonSeed[] }) => {
  tx.rast.findMany.mockResolvedValue(rasts as never);
  tx.lunchSetting.findUnique.mockResolvedValue({ maxLessonsPerDayPerGroup: cap } as never);
  tx.masterLesson.findMany.mockResolvedValue(lessons.map(row) as never);
};

const ask = (range = RANGE) => dayRulesFindings(tx as unknown as PrismaClient, testUser(), 'y26', 'school', range);

beforeEach(() => {
  tx = createTxMock();
  jest.spyOn(projectedRosters, 'rostersOfYear').mockResolvedValue(projectedRosters.CURRENT);
  jest.spyOn(lessonJudge, 'gradeNumberingOf').mockResolvedValue({} as never);
  jest.spyOn(boardRules, 'readBoardFacts').mockResolvedValue({ spans: new Map([['7A', [7, 7]], ['4B', [4, 4]]]) } as never);
  jest.spyOn(schoolWeeks, 'readYearSchoolDays').mockResolvedValue({ span: { startDate: '2026-08-17', endDate: '2027-06-11' } });
});

afterEach(() => jest.restoreAllMocks());

describe('dayRulesFindings, PUB_RAST', () => {
  it('names each lesson on a rast of its groups’ years: overlap is judged with the rast rounded outward to whole five minutes, the edges free, and the rast is named by its own clock', async () => {
    given({
      rasts: [RAST],
      lessons: [
        { id: 'on', start: '08:50', end: '09:45' },
        { id: 'before', start: '08:40', end: '09:40' },
        { id: 'after', start: '10:00', end: '11:00' },
        { id: 'other-years', group: '4B', start: '09:00', end: '10:00' },
      ],
    });
    await expect(ask()).resolves.toEqual([
      { code: 'PUB_RAST', count: 1, entries: [{ label: 'Matematik · 7A, mån 08:50 (Förmiddagsrast 09:42–09:58)', masterLessonId: 'on', groupId: '7A' }] },
    ]);
  });

  it('names a lesson once, by the group of it the rast binds, and leaves out what the range does not write', async () => {
    given({
      rasts: [RAST],
      lessons: [
        { id: 'joint', group: '4B', extra: ['7A'], start: '09:00', end: '10:00' },
        { id: 'earlier-term', start: '09:00', end: '10:00', from: '2025-08-18', to: '2025-12-19' },
      ],
    });
    const [finding] = await ask();
    expect(finding!.entries!.map((entry) => [entry.masterLessonId, entry.groupId])).toEqual([['joint', '7A']]);
  });
});

describe('dayRulesFindings, PUB_DAY_CAP', () => {
  const hours: LessonSeed[] = [
    { id: 'a', start: '08:00', end: '09:00' },
    { id: 'b', start: '10:00', end: '11:00' },
    { id: 'c', start: '11:00', end: '12:00' },
  ];

  it('says the class, the day and the count of a day past the maximum, and nothing at the maximum', async () => {
    given({ cap: 2, lessons: hours });
    await expect(ask()).resolves.toEqual([{ code: 'PUB_DAY_CAP', count: 1, entries: [{ label: '7A, mån: 3 lektioner (högst 2)', groupId: '7A' }] }]);
    given({ cap: 3, lessons: hours });
    await expect(ask()).resolves.toEqual([{ code: 'PUB_DAY_CAP', count: 0, entries: [] }]);
  });

  it('counts the odd and the even week apart', async () => {
    given({ cap: 2, lessons: [hours[0]!, { ...hours[1]!, recurrence: 'ODD_WEEKS' }, { ...hours[2]!, recurrence: 'EVEN_WEEKS' }] });
    await expect(ask()).resolves.toEqual([{ code: 'PUB_DAY_CAP', count: 0, entries: [] }]);
  });

  it('counts dated lessons on the weeks the range holds', async () => {
    given({ cap: 2, lessons: [hours[0]!, { ...hours[1]!, from: '2026-08-17', to: '2026-12-18' }, { ...hours[2]!, from: '2027-01-11', to: '2027-06-11' }] });
    await expect(ask()).resolves.toEqual([{ code: 'PUB_DAY_CAP', count: 0, entries: [] }]);
    given({ cap: 2, lessons: [...hours, { id: 'spring', start: '13:00', end: '14:00', from: '2027-01-11', to: '2027-06-11' }] });
    const [finding] = await ask();
    expect(finding!.entries!.map((entry) => entry.label)).toEqual(['7A, mån: 4 lektioner (högst 2)']);
  });

  it('counts dated lessons on the first and the last date of the range', async () => {
    const oneMonday = { from: '2026-08-31', to: '2026-08-31' };
    given({ cap: 2, lessons: [hours[0]!, { ...hours[1]!, ...oneMonday }, { ...hours[2]!, ...oneMonday }] });
    for (const range of [oneMonday, { from: '2026-08-31', to: '2026-09-04' }, { from: '2026-08-24', to: '2026-08-31' }]) {
      expect((await ask(range))[0]!.count).toBe(1);
    }
  });

  it('counts no week outside the range, though the lessons of the range would be too many together there', async () => {
    // Week 35 holds the odd lesson, week 36 the one that begins then; week 37, which is not published, holds both.
    given({ cap: 2, lessons: [hours[0]!, { ...hours[1]!, from: '2026-08-24', to: '2026-12-18', recurrence: 'ODD_WEEKS' }, { ...hours[2]!, from: '2026-08-31', to: '2026-12-18' }] });
    expect((await ask({ from: '2026-08-24', to: '2026-09-04' }))[0]!.count).toBe(0);
    expect((await ask({ from: '2026-08-24', to: '2026-09-11' }))[0]!.count).toBe(1);
  });

  it('reads no lesson where the school has neither a rast nor a maximum', async () => {
    given({});
    await expect(ask()).resolves.toEqual([]);
    expect(tx.masterLesson.findMany).not.toHaveBeenCalled();
  });
});

// ISO week 34 of 2026 (from 17 August) is even, week 35 odd: a publication of one week counts that week's lessons alone (g805 F5).
describe('a range of one week counts the odd or the even lessons of that week only', () => {
  const even = { from: '2026-08-17', to: '2026-08-21' };
  const odd = { from: '2026-08-24', to: '2026-08-28' };
  const lessons: LessonSeed[] = [
    { id: 'a', start: '08:00', end: '09:00' },
    { id: 'b', start: '10:00', end: '11:00' },
    { id: 'c', start: '13:00', end: '14:00', recurrence: 'EVEN_WEEKS' },
  ];
  const counts = async (range: { from: string; to: string }) => Object.fromEntries((await ask(range)).map((finding) => [finding.code, finding.count]));

  it('PUB_DAY_CAP', async () => {
    given({ cap: 2, lessons });
    await expect(counts(odd)).resolves.toEqual({ PUB_DAY_CAP: 0 });
    await expect(counts(even)).resolves.toEqual({ PUB_DAY_CAP: 1 });
    await expect(counts({ from: even.from, to: odd.to })).resolves.toEqual({ PUB_DAY_CAP: 1 });
  });

  it('PUB_RAST', async () => {
    given({ rasts: [RAST], lessons: [{ id: 'on', start: '09:00', end: '10:00', recurrence: 'EVEN_WEEKS' }] });
    // A week with no lesson at all has nothing to say of a rast.
    await expect(counts(odd)).resolves.toEqual({});
    await expect(counts(even)).resolves.toEqual({ PUB_RAST: 1 });
  });

  it('a lesson of a weekday the range does not reach is not in it', async () => {
    given({ rasts: [RAST], lessons: [{ id: 'on', day: 5, start: '09:00', end: '10:00' }] });
    await expect(counts({ from: odd.from, to: '2026-08-27' })).resolves.toEqual({});
    await expect(counts(odd)).resolves.toEqual({ PUB_RAST: 1 });
  });
});
