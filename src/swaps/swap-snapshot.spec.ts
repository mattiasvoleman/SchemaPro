import { NotFoundException } from '@nestjs/common';
import { loadRosters } from '../optimization/room-eligibility';
import { readOtherSchoolHolds } from '../optimization/other-school-holds';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { readSwapData } from './swap-snapshot';

jest.mock('../year-rollover/projected-rosters', () => ({ rostersOfYear: jest.fn() }));
jest.mock('../optimization/room-eligibility', () => ({ loadRosters: jest.fn() }));
jest.mock('../optimization/other-school-holds', () => ({ readOtherSchoolHolds: jest.fn() }));

const YEAR = 'y-1';
const SCHOOL = 's-1';
const clock = (h: number, m = 0) => new Date(Date.UTC(1970, 0, 1, h, m));
const user = { userId: 'u', role: 'SCHOOL_ADMIN' } as never;

const lessonRow = (over: Record<string, unknown> = {}) => ({
  id: 'l1',
  subjectId: 'ma',
  studentGroupId: '7A',
  teacherId: 't1',
  coTeacherId: null,
  roomId: 'r1',
  dayOfWeek: 1,
  startTime: clock(8),
  endTime: clock(9),
  isLocked: true,
  isGenerated: false,
  recurrence: 'ODD_WEEKS',
  startDate: new Date('2026-09-01T00:00:00.000Z'),
  endDate: null,
  subject: { name: 'Matematik' },
  studentGroup: { name: '7A' },
  extraGroups: [{ studentGroupId: '7C' }, { studentGroupId: '7B' }],
  participants: [{ studentId: 'p2' }, { studentId: 'p1' }],
  ...over,
});

function tx(over: Record<string, unknown> = {}) {
  return {
    academicYear: {
      findUnique: jest.fn(async () => ({ id: YEAR, schoolId: SCHOOL, isActive: true, predecessorId: null, gradeNumbering: 'NIOARIG', startDate: new Date('2026-08-17T00:00:00Z'), endDate: new Date('2027-06-11T00:00:00Z') })),
    },
    // The breaks that close a week, read when something of the world has dates (the class lunch rule cuts the läsår into periods by them).
    schoolBreak: { findMany: jest.fn(async () => []) },
    masterLesson: {
      findMany: jest.fn(async () => [
        lessonRow(),
        // A parked lesson is excluded by the query; one with no length or on a Sunday-plus day by the reader.
        lessonRow({ id: 'zero', endTime: clock(8) }),
        lessonRow({ id: 'eighth-day', dayOfWeek: 8 }),
      ]),
    },
    teachingRequirement: {
      findMany: jest.fn(async () => [
        {
          studentGroupId: '7A',
          subjectId: 'ma',
          blockId: 'b1',
          minutesBefore: 5,
          minutesAfter: 10,
          ownDistribution: true,
          maxLessonsPerDay: 1,
          minDaysBetween: null,
          subject: { maxLessonsPerDay: 3, minDaysBetween: 2 },
        },
        {
          studentGroupId: '7A',
          subjectId: 'sv',
          blockId: null,
          minutesBefore: 0,
          minutesAfter: 0,
          ownDistribution: false,
          maxLessonsPerDay: null,
          minDaysBetween: null,
          subject: { maxLessonsPerDay: 3, minDaysBetween: 2 },
        },
      ]),
    },
    teachingBlock: { findMany: jest.fn(async () => [{ id: 'b1', sameTimesAsBlockId: null }]) },
    studentGroup: {
      findMany: jest.fn(async () => [
        { id: '7A', name: '7A', kind: 'CLASS', halfOfId: null, replacesSubjectId: null, gradeLevel: 7 },
        { id: 'SvA7', name: 'SvA7', kind: 'TEACHING_GROUP', halfOfId: null, replacesSubjectId: 'sv', gradeLevel: null },
      ]),
    },
    availabilityConstraint: {
      findMany: jest.fn(async () => [
        {
          resourceType: 'TEACHER',
          userId: 't1',
          roomId: null,
          studentGroupId: null,
          minGradeLevel: null,
          maxGradeLevel: null,
          dayOfWeek: 2,
          startTime: clock(13),
          endTime: clock(14, 30),
        },
      ]),
    },
    frameTime: {
      findMany: jest.fn(async () => [{ minGradeLevel: 7, maxGradeLevel: 9, dayOfWeek: null, startTime: clock(8), endTime: clock(15) }]),
    },
    lunchSetting: {
      findUnique: jest.fn(async () => ({ lunchEnabled: true, lunchStartTime: clock(11), lunchEndTime: clock(13), lunchMinutes: 30 })),
    },
    rast: { findMany: jest.fn(async () => []) },
    // The förläggningar with a room, joined to their posts: the world's one raw read (placement-locks.ts).
    $queryRaw: jest.fn(async () => []),
    lunchSitting: {
      findMany: jest.fn(async () => [{ studentGroupId: '7A', dayOfWeek: 1, startTime: clock(11, 30), endTime: clock(12) }]),
    },
    teacherWorkRule: { findMany: jest.fn(async () => [{ userId: 't1', maxTeachingMinutesPerDay: 240 }]) },
    teacherEmployment: {
      findMany: jest.fn(async () => [
        { userId: 't1', maxTeachingDaysPerWeek: 4, maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null },
        { userId: 't3', maxTeachingDaysPerWeek: null, maxConsecutiveTeachingMinutes: 180, consecutiveBreakMinutes: 20 },
      ]),
    },
    ...over,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  (rostersOfYear as jest.Mock).mockResolvedValue({ kind: 'CURRENT' });
  (loadRosters as jest.Mock).mockResolvedValue({ membersByGroup: new Map(), groupsByStudent: new Map() });
  (readOtherSchoolHolds as jest.Mock).mockResolvedValue({ holds: [{ holdId: 'h' }] });
});

describe('readSwapData', () => {
  it('reads the year’s placed lessons, in minutes and dates, with their classes and pupils in a stable order', async () => {
    const data = await readSwapData(tx() as never, user, YEAR);
    expect(data.schoolId).toBe(SCHOOL);
    expect(data.gradeNumbering).toBe('NIOARIG');
    expect(data.lessons).toEqual([
      {
        id: 'l1',
        subjectId: 'ma',
        subjectName: 'Matematik',
        studentGroupId: '7A',
        groupName: '7A',
        teacherId: 't1',
        coTeacherId: null,
        roomId: 'r1',
        dayOfWeek: 1,
        startMinutes: 480,
        endMinutes: 540,
        recurrence: 'ODD_WEEKS',
        startDate: '2026-09-01',
        endDate: null,
        isLocked: true,
        isGenerated: false,
        extraGroupIds: ['7B', '7C'],
        studentIds: ['p1', 'p2'],
        // Lås upp would leave it with the school: it has other classes (E20: the button that hands over the lessons in the way of Gör plats is not offered for it).
        releaseKept: 'OTHERS',
      },
    ]);
  });

  it('says of each lesson why the hand-over would leave it with the school, by the rule the hand-over itself reads (E20, g768 M2)', async () => {
    const plain = (over: Record<string, unknown>) => lessonRow({ id: 'x', isLocked: true, isGenerated: false, fromPlacement: false, exemptFrom: [], extraGroups: [], participants: [], ...over });
    const post = { studentGroupId: '7A', subjectId: 'ma', recurrence: 'ODD_WEEKS', startDate: null, endDate: null, blockId: null, minutesBefore: 0, minutesAfter: 0, ownDistribution: false, maxLessonsPerDay: null, minDaysBetween: null, subject: { maxLessonsPerDay: null, minDaysBetween: null } };
    const read = async (rows: unknown[]) =>
      (await readSwapData(tx({ masterLesson: { findMany: jest.fn(async () => rows) }, teachingRequirement: { findMany: jest.fn(async () => [post]) } }) as never, user, YEAR)).lessons.map((l) => [l.id, l.releaseKept]);
    expect(
      await read([
        plain({ id: 'a' }),
        plain({ id: 'b', fromPlacement: true, isGenerated: true }),
        plain({ id: 'c', exemptFrom: ['LUNCH'] }),
        plain({ id: 'd', participants: [{ studentId: 'p1' }] }),
        plain({ id: 'e', extraGroups: [{ studentGroupId: '7B' }] }),
        // A term each of the post 7A Matematik, which runs the odd weeks: one lesson to Generera only together.
        plain({ id: 'f', startDate: null, endDate: new Date('2026-12-20T00:00:00.000Z') }),
        plain({ id: 'g', startDate: new Date('2026-12-21T00:00:00.000Z') }),
      ]),
    ).toEqual([['a', undefined], ['b', 'FROM_PLACEMENT'], ['c', 'EXEMPT'], ['d', 'OTHERS'], ['e', 'OTHERS'], ['f', 'CUT'], ['g', 'CUT']]);
  });

  it('reads the pupils through the year’s basis, for every group the lessons name and every pupil they name', async () => {
    const database = tx();
    await readSwapData(database as never, user, YEAR);
    expect(rostersOfYear).toHaveBeenCalledWith(database, user, YEAR, expect.objectContaining({ id: YEAR }));
    const [, basis, groupIds, groups, named] = (loadRosters as jest.Mock).mock.calls[0]!;
    expect(basis).toEqual({ kind: 'CURRENT' });
    expect([...groupIds].sort()).toEqual(['7A', '7B', '7C', 'SvA7']);
    expect(groups.map((g: { id: string }) => g.id)).toEqual(['7A', 'SvA7']);
    expect([...named].sort()).toEqual(['p1', 'p2']);
  });

  it('takes the post’s own distribution rule or the subject’s, its block and its pupil buffers', async () => {
    const data = await readSwapData(tx() as never, user, YEAR);
    expect(data.posts).toEqual([
      { studentGroupId: '7A', subjectId: 'ma', blockId: 'b1', minutesBefore: 5, minutesAfter: 10, distribution: { maxLessonsPerDay: 1, minDaysBetween: null } },
      { studentGroupId: '7A', subjectId: 'sv', blockId: null, minutesBefore: 0, minutesAfter: 0, distribution: { maxLessonsPerDay: 3, minDaysBetween: 2 } },
    ]);
    expect(data.blocks).toEqual([{ id: 'b1', sameTimesAsBlockId: null }]);
  });

  it('reads the weekly rows, frames, lunch rule, sittings and holds in minutes', async () => {
    const data = await readSwapData(tx() as never, user, YEAR);
    expect(data.constraints).toEqual([
      { resourceType: 'TEACHER', userId: 't1', roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 2, startMinutes: 780, endMinutes: 870 },
    ]);
    expect(data.frames).toEqual([{ min: 7, max: 9, day: null, start: 480, end: 900 }]);
    expect(data.lunch).toEqual({ start: 660, end: 780, minutes: 30 });
    expect(data.sittings).toEqual([{ studentGroupId: '7A', dayOfWeek: 1, startMinutes: 690, endMinutes: 720 }]);
    expect(data.holds).toEqual([{ holdId: 'h' }]);
    expect(readOtherSchoolHolds).toHaveBeenCalledWith(expect.anything(), YEAR, SCHOOL);
  });

  it('reads the weeks each meal holds, and carries them into the sittings as days (20270209090000)', async () => {
    const findMany = jest.fn(async () => [
      { studentGroupId: '7A', dayOfWeek: 1, startTime: clock(11), endTime: clock(11, 30), startDate: null, endDate: new Date('2026-12-20T00:00:00.000Z') },
      { studentGroupId: '7A', dayOfWeek: 1, startTime: clock(11, 30), endTime: clock(12), startDate: new Date('2027-01-11T00:00:00.000Z'), endDate: null },
      { studentGroupId: '7B', dayOfWeek: 2, startTime: clock(11), endTime: clock(11, 30), startDate: null, endDate: null },
    ]);
    const data = await readSwapData(tx({ lunchSitting: { findMany } }) as never, user, YEAR);
    // The query asks for the dates: a column left out of the select is a meal of the whole läsår, silently. And for who laid the meal.
    expect(findMany).toHaveBeenCalledWith({
      where: { academicYearId: YEAR },
      select: { studentGroupId: true, dayOfWeek: true, startTime: true, endTime: true, startDate: true, endDate: true, isGenerated: true },
    });
    expect(data.sittings).toEqual([
      { studentGroupId: '7A', dayOfWeek: 1, startMinutes: 660, endMinutes: 690, startDate: null, endDate: '2026-12-20' },
      { studentGroupId: '7A', dayOfWeek: 1, startMinutes: 690, endMinutes: 720, startDate: '2027-01-11', endDate: null },
      // A meal of the whole läsår is the object it always was.
      { studentGroupId: '7B', dayOfWeek: 2, startMinutes: 660, endMinutes: 690 },
    ]);
  });

  describe('the läsår\u2019s days for the class lunch rule, read when something of the world has dates (E7a, lunchdomaren och datum)', () => {
    const undated = (over: Record<string, unknown> = {}) => tx({ masterLesson: { findMany: jest.fn(async () => [lessonRow({ recurrence: 'ALL_WEEKS', startDate: null, endDate: null })]) }, ...over });
    const postRow = (over: Record<string, unknown> = {}) => ({ studentGroupId: '7A', subjectId: 'ma', blockId: null, minutesBefore: 0, minutesAfter: 0, ownDistribution: false, maxLessonsPerDay: null, minDaysBetween: null, subject: { maxLessonsPerDay: null, minDaysBetween: null }, ...over });

    it('reads the läsår, its breaks and the years of its groups for a world with a dated lesson, and says the year\u2019s first and last day', async () => {
      const breaks = [{ startDate: new Date('2026-10-26T00:00:00.000Z'), endDate: new Date('2026-10-30T00:00:00.000Z'), minGradeLevel: null, maxGradeLevel: null }];
      const database = tx({ schoolBreak: { findMany: jest.fn(async () => breaks) } });
      const data = await readSwapData(database as never, user, YEAR);
      expect(database.schoolBreak.findMany).toHaveBeenCalledTimes(1);
      expect(data.year).toMatchObject({ startDate: '2026-08-17', schoolDays: { breaks, grades: [7, null] } });
      expect(typeof data.year!.endDate).toBe('string');
    });

    it('reads a dated post as a window of the cut, and a world with a dated post and nothing else dated has the year too', async () => {
      const database = undated({ teachingRequirement: { findMany: jest.fn(async () => [postRow({ startDate: new Date('2026-09-01T00:00:00.000Z'), endDate: new Date('2026-12-20T00:00:00.000Z') }), postRow({ subjectId: 'sv' })]) } });
      const data = await readSwapData(database as never, user, YEAR);
      expect(data.posts[0]!.window).toEqual({ startDate: '2026-09-01', endDate: '2026-12-20' });
      expect(data.posts[1]).not.toHaveProperty('window');
      expect(data.year).toBeDefined();
    });

    it('reads nothing of the läsår\u2019s days for a world nothing is dated in, and says no year', async () => {
      const database = undated({ teachingRequirement: { findMany: jest.fn(async () => [postRow()]) } });
      const data = await readSwapData(database as never, user, YEAR);
      expect(data.year).toBeUndefined();
      expect(database.schoolBreak.findMany).not.toHaveBeenCalled();
    });
  });

  describe('the förläggningar are the locks the engine is sent, and a lesson written from one is none of its own (g557 L-1 and L-7, g568 M-5, L2e)', () => {
    const written = (over: Record<string, unknown> = {}) => lessonRow({ id: 'w', subjectId: 'sv', isLocked: true, isGenerated: true, fromPlacement: true, extraGroups: [], participants: [], recurrence: 'ALL_WEEKS', startDate: null, ...over });
    const rowOf = (over: Record<string, unknown> = {}) => ({ kind: 'P', id: 'p1', dayOfWeek: 1, startTime: clock(8), minutes: 45, recurrence: 'ALL_WEEKS', studentGroupId: '7A', startDate: null, endDate: null, ...over });
    const read = async (rows: unknown[], over: Record<string, unknown> = {}) => {
      const placements = jest.fn(async (_query: unknown) => rows);
      const data = await readSwapData(tx({ masterLesson: { findMany: jest.fn(async () => [written()]) }, $queryRaw: placements, ...over }) as never, user, YEAR);
      return { data, placements };
    };

    it('reads the rows of the year, whatever lessons stand, each as a lock with its weeks', async () => {
      const { data, placements } = await read([
        rowOf(),
        rowOf({ id: 'p2', dayOfWeek: 3, startTime: clock(12, 15), minutes: 30, recurrence: 'ODD_WEEKS' }),
        rowOf({ id: 'p3', studentGroupId: '7C', startDate: new Date('2026-09-07T00:00:00.000Z') }),
      ]);
      const query = placements.mock.calls[0]![0] as { strings: readonly string[]; values: unknown[] };
      const sql = query.strings.join('?').replace(/\s+/g, ' ');
      expect(sql).toContain('FROM "TeachingRequirementPlacements" p JOIN "TeachingRequirements" r');
      expect(sql).toContain('WHERE r."academicYearId" = ?::uuid UNION ALL SELECT \'P\', bp."id"');
      // The one statement of the lunch rule's rows (lunch-year-reads.ts): the year twice (the posts' rows and the blocks'), the written lessons by school and year, the school three times
      // (reservations, frames, servings), and the year's numbering.
      expect(query.values).toEqual([YEAR, YEAR, SCHOOL, YEAR, SCHOOL, SCHOOL, SCHOOL, YEAR]);
      expect(data.placementLocks).toEqual([
        { id: 'row:p1', dayOfWeek: 1, startMinutes: 480, endMinutes: 525, groupIds: ['7A'] },
        { id: 'row:p2', dayOfWeek: 3, startMinutes: 735, endMinutes: 765, groupIds: ['7A'], window: { startDate: null, endDate: null, recurrence: 'ODD_WEEKS' } },
        { id: 'row:p3', dayOfWeek: 1, startMinutes: 480, endMinutes: 525, groupIds: ['7C'], window: { startDate: '2026-09-07', endDate: null, recurrence: 'ALL_WEEKS' } },
      ]);
    });

    it('marks a lesson kept by nothing but its förläggning: still locked for the swaps, and no lock to the lunch arithmetic, whether its row stands or not', async () => {
      for (const rows of [[], [rowOf()]]) expect((await read(rows)).data.lessons[0]).toMatchObject({ placedOnly: true, isLocked: true });
    });

    it('says which row each written lesson is counted by, from the lessons the same statement gives, and says nothing where there is none', async () => {
      const inStatement = { kind: 'W', id: 'w', dayOfWeek: 2, startTime: clock(9), endTime: clock(9, 45), recurrence: 'ALL_WEEKS', studentGroupId: '7A', subjectId: 'sv', startDate: null, endDate: null, low: 0 };
      // Written on Tuesday 09.00, and the förläggning stands on Monday 08.00 since: the rules count the row.
      expect((await read([rowOf({ subjectId: 'sv' }), inStatement])).data.countedByRow).toEqual(new Map([['w', 'row:p1']]));
      expect((await read([rowOf({ subjectId: 'en' }), inStatement])).data).not.toHaveProperty('countedByRow');
      expect((await read([rowOf({ subjectId: 'sv' })])).data).not.toHaveProperty('countedByRow');
    });

    it.each([
      ['handed over to the school', { isGenerated: false }],
      ['given a second class', { extraGroups: [{ studentGroupId: '7B' }] }],
      ['given named pupils', { participants: [{ studentId: 'p1' }] }],
    ])('is a lock of its own, beside its row, when the lesson is %s: the engine keeps it by that arm (g568)', async (_name, over) => {
      const data = await readSwapData(tx({ masterLesson: { findMany: jest.fn(async () => [written(over)]) } }) as never, user, YEAR);
      expect(data.lessons[0]).not.toHaveProperty('placedOnly');
    });

    const noLunch = { lunchSetting: { findUnique: jest.fn(async () => null) } };
    const noWeekRules = {
      teachingRequirement: { findMany: jest.fn(async () => []) },
      teacherWorkRule: { findMany: jest.fn(async () => []) },
      teacherEmployment: { findMany: jest.fn(async () => []) },
    };

    it('asks for no rows at a school with no lunch rule, no ämnesfördelning and no teacher\u2019s day rule, which reads none of them', async () => {
      const placements = jest.fn(async () => [rowOf()]);
      const data = await readSwapData(tx({ ...noLunch, ...noWeekRules, $queryRaw: placements }) as never, user, YEAR);
      expect(placements).not.toHaveBeenCalled();
      expect(data.placementLocks).toEqual([]);
      expect(data.servings).toEqual([]);
    });

    it('reads the rows when only a block has a f\u00f6rl\u00e4ggning, which holds its hour as a post\u2019s does', async () => {
      const placements = jest.fn(async () => [rowOf()]);
      const teachingBlock = { findMany: jest.fn(async () => [{ id: 'b1', sameTimesAsBlockId: null, _count: { placements: 1 } }]) };
      const data = await readSwapData(tx({ ...noLunch, ...noWeekRules, teachingBlock, $queryRaw: placements }) as never, user, YEAR);
      expect(placements).toHaveBeenCalledTimes(1);
      expect(data.placementLocks).toMatchObject([{ id: 'row:p1' }]);
    });

    it('asks for none with only a teacher\u2019s wish for teaching in a row, which no proposal holds', async () => {
      const placements = jest.fn(async () => [rowOf()]);
      const wish = { findMany: jest.fn(async () => [{ userId: 't1', maxTeachingDaysPerWeek: null, maxConsecutiveTeachingMinutes: 180, consecutiveBreakMinutes: 20 }]) };
      const data = await readSwapData(tx({ ...noLunch, ...noWeekRules, teacherEmployment: wish, $queryRaw: placements }) as never, user, YEAR);
      expect(data.teacherRules.size).toBe(1);
      expect(placements).not.toHaveBeenCalled();
    });

    it('reads the rows with only a teacher\u2019s rest to hold: a förläggning on no board ends an evening or starts a morning', async () => {
      const placements = jest.fn(async () => [{ ...rowOf(), teacherId: 't1', coTeacherId: null }]);
      const rest = { findMany: jest.fn(async () => [{ userId: 't1', maxTeachingMinutesPerDay: null, lunchMinutes: null, lunchStartTime: null, lunchEndTime: null, minDailyRestMinutes: 660 }]) };
      const data = await readSwapData(tx({ ...noLunch, ...noWeekRules, teacherWorkRule: rest, $queryRaw: placements }) as never, user, YEAR);
      expect(placements).toHaveBeenCalledTimes(1);
      expect(data.placementLocks).toMatchObject([{ id: 'row:p1', teacherId: 't1' }]);
    });

    it.each([
      ['a post\u2019s ämnesfördelning', { teacherWorkRule: noWeekRules.teacherWorkRule, teacherEmployment: noWeekRules.teacherEmployment }],
      ['a teacher\u2019s day rule', { teachingRequirement: noWeekRules.teachingRequirement }],
    ])('reads the rows with %s and no lunch rule: a förläggning counts in the post\u2019s week and in the teacher\u2019s day', async (_name, over) => {
      const placements = jest.fn(async () => [{ ...rowOf(), teacherId: 't1', coTeacherId: null }]);
      const data = await readSwapData(tx({ ...noLunch, ...over, $queryRaw: placements }) as never, user, YEAR);
      expect(placements).toHaveBeenCalledTimes(1);
      expect(data.placementLocks).toMatchObject([{ id: 'row:p1', teacherId: 't1' }]);
      expect(data.servings).toEqual([]);
    });

    it('reads the school\u2019s servings (lunchsittningar) in that one statement: the years they hold, the weekday (none: every day) and the minutes, and a row of the year\u2019s numbering or a frame is none of them (E7a PR 4)', async () => {
      const { data, placements } = await read([
        rowOf(),
        { kind: 'S', id: 's1', dayOfWeek: null, startTime: clock(11), endTime: clock(11, 40), low: 7, high: 9 },
        { kind: 'S', id: 's2', dayOfWeek: 2, startTime: clock(12, 15), endTime: clock(12, 50), low: 4, high: 6 },
        { kind: 'F', id: 'f1', dayOfWeek: null, startTime: clock(8), endTime: clock(16), low: 7, high: 9 },
        { kind: 'N', id: YEAR, numbering: 'NIOARIG' },
      ]);
      expect(placements).toHaveBeenCalledTimes(1);
      expect(data.servings).toEqual([
        { min: 7, max: 9, day: null, start: 660, end: 700 },
        { min: 4, max: 6, day: 2, start: 735, end: 770 },
      ]);
      expect(data.placementLocks).toHaveLength(1);
    });
  });

  it('says of a meal that the school placed it, and of no other: a generation\'s meal is loose (class-lunch.ts)', async () => {
    const findMany = jest.fn(async () => [
      { studentGroupId: '7A', dayOfWeek: 1, startTime: clock(11), endTime: clock(11, 30), startDate: null, endDate: null, isGenerated: false },
      { studentGroupId: '7B', dayOfWeek: 1, startTime: clock(11), endTime: clock(11, 30), startDate: null, endDate: null, isGenerated: true },
    ]);
    const data = await readSwapData(tx({ lunchSitting: { findMany } }) as never, user, YEAR);
    expect(data.sittings).toEqual([
      { studentGroupId: '7A', dayOfWeek: 1, startMinutes: 660, endMinutes: 690, placed: true },
      { studentGroupId: '7B', dayOfWeek: 1, startMinutes: 660, endMinutes: 690 },
    ]);
  });

  it('has no lunch rule when lunch is off, the window is empty, or there is no row; and never longer than the window', async () => {
    const lunch = (row: unknown) => readSwapData(tx({ lunchSetting: { findUnique: jest.fn(async () => row) } }) as never, user, YEAR).then((d) => d.lunch);
    expect(await lunch(null)).toBeNull();
    expect(await lunch({ lunchEnabled: false, lunchStartTime: clock(11), lunchEndTime: clock(13), lunchMinutes: 30 })).toBeNull();
    expect(await lunch({ lunchEnabled: true, lunchStartTime: clock(13), lunchEndTime: clock(11), lunchMinutes: 30 })).toBeNull();
    expect(await lunch({ lunchEnabled: true, lunchStartTime: clock(11), lunchEndTime: clock(11, 20), lunchMinutes: 30 })).toEqual({ start: 660, end: 680, minutes: 20 });
    expect(await lunch({ lunchEnabled: true, lunchStartTime: clock(11), lunchEndTime: clock(12), lunchMinutes: -5 })).toEqual({ start: 660, end: 720, minutes: 0 });
  });

  it('holds a teacher to the cap of their work rule and the limits of their post, and says which are HR data', async () => {
    const data = await readSwapData(tx() as never, user, YEAR);
    expect(data.teacherRules.get('t1')).toEqual({
      maxTeachingMinutesPerDay: 240,
      maxTeachingDaysPerWeek: 4,
      maxConsecutiveTeachingMinutes: null,
      consecutiveBreakMinutes: null,
    });
    // t3 has a post but teaches no placed lesson: not asked about.
    expect(data.teacherRules.has('t3')).toBe(false);
    expect([...data.postLimited]).toEqual(['t1']);
  });

  it('reads a work rule that asks only a rest, and holds the board to it', async () => {
    const findMany = jest.fn(async (_args: { where: { OR?: unknown[] } }) => [
      { userId: 't1', maxTeachingMinutesPerDay: null, lunchMinutes: null, lunchStartTime: null, lunchEndTime: null, minDailyRestMinutes: 660 },
    ]);
    const data = await readSwapData(tx({ teacherWorkRule: { findMany } }) as never, user, YEAR);
    // The statement's own filter has to let such a row through: a mock answers whatever is asked.
    expect(findMany.mock.calls[0]![0].where.OR).toContainEqual({ minDailyRestMinutes: { not: null } });
    expect(findMany.mock.calls[0]![0].where.OR).toContainEqual({ lunchMinutes: { not: null } });
    expect(data.teacherTimes?.get('t1')).toEqual({ lunch: null, restMinutes: 660 });
  });

  it('asks the database nothing about teachers when no lesson has one', async () => {
    const database = tx({ masterLesson: { findMany: jest.fn(async () => [lessonRow({ teacherId: null })]) } });
    const data = await readSwapData(database as never, user, YEAR);
    expect(database.teacherWorkRule.findMany).not.toHaveBeenCalled();
    expect(database.teacherEmployment.findMany).not.toHaveBeenCalled();
    expect(data.teacherRules.size).toBe(0);
  });

  it('is a 404 for a year that is not there', async () => {
    const database = tx({ academicYear: { findUnique: jest.fn(async () => null) } });
    await expect(readSwapData(database as never, user, YEAR)).rejects.toBeInstanceOf(NotFoundException);
  });
});
