import { ConflictException } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import * as lunchReads from '../calendar/lunch-break-reads';
import * as projectedRosters from '../year-rollover/projected-rosters';
import type { PrismaClient } from '@prisma/client';
import { createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { PUPIL_LIST, WITH_SVA, WITHOUT, type PupilListSchool } from '../../test/utils/pupil-list';
import { clashFinding, clashFindings, type GateLesson, lunchBreakFinding, mealStretches } from './publication-gates.reader';
import type { PlacementLock } from '../common/placement-locks';

/**
 * PUB_CLASHES over replacing groups (Ersättande grupper), with the reader's
 * own database reads played by a mock that answers by the filter it is asked:
 * the läsår of the replacing groups, and the lessons' own teaching groups
 * that keep their members on (keptByOf). Alva is in 7A.
 */
type Row = Record<string, unknown>;
type Query = { where?: Record<string, any> };

const YEAR = 'y26';
const gateLesson = (id: string, studentGroupId: string, subjectId: string, extra: Partial<GateLesson> = {}): GateLesson => ({
  id,
  subjectId,
  studentGroupId,
  teacherId: `t-${id}`,
  coTeacherId: null,
  roomId: `r-${id}`,
  dayOfWeek: 1,
  startTime: '10:00',
  endTime: '11:00',
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isParked: false,
  extraGroupIds: [],
  studentIds: [],
  subjectName: subjectId,
  groupName: studentGroupId,
  ...extra,
});

describe('PUB_CLASHES with replacing groups', () => {
  let tx: TxMock;
  const client = () => tx as unknown as PrismaClient;

  /** The school: its groups (with läsår, kind, half, replaced subject) and memberships. */
  const arrange = (groups: Row[], memberships: Array<{ studentId: string; studentGroupId: string }>) => {
    tx.availabilityConstraint.findMany.mockResolvedValue([]);
    tx.teachingRequirement.findMany.mockResolvedValue([]);
    tx.academicYear.findUnique.mockResolvedValue({ isActive: true, predecessorId: null });
    tx.studentGroup.findMany.mockImplementation((query: Query = {}) => {
      const where = query.where ?? {};
      if ('halfOfId' in where && where['halfOfId']?.not === null && !('kind' in where)) return Promise.resolve([]);
      return Promise.resolve(
        groups.filter(
          (group) =>
            (where['academicYearId'] === undefined || group['academicYearId'] === where['academicYearId']) &&
            (where['replacesSubjectId']?.not !== null || group['replacesSubjectId'] !== null) &&
            (where['id']?.in === undefined || where['id'].in.includes(group['id'])) &&
            (where['kind'] === undefined || group['kind'] === where['kind']) &&
            (!('halfOfId' in where) || where['halfOfId'] !== null || group['halfOfId'] === null),
        ),
      );
    });
    tx.studentGroupMember.findMany.mockImplementation((query: Query = {}) =>
      Promise.resolve(memberships.filter((row) => query.where?.['studentGroupId']?.in?.includes(row.studentGroupId) ?? true)),
    );
    tx.user.findMany.mockImplementation((query: Query = {}) => {
      const homes = [{ id: 'alva', studentGroupId: '7A' }];
      const where = query.where ?? {};
      if (where['id']?.in) return Promise.resolve(homes.filter((row) => where['id'].in.includes(row.id)));
      const classes = where['studentGroupId']?.in ?? [where['studentGroupId']];
      return Promise.resolve(homes.filter((row) => classes.includes(row.studentGroupId)));
    });
  };

  beforeEach(() => {
    tx = createTxMock();
  });

  it('keeps a teaching group’s own svenska apart from SvA7 when they share a pupil', async () => {
    // Sv7n is Svenska fördjupning (a teaching group, not a half); Alva is in
    // it and in SvA7, which replaces Svenska. Placed in Sv7n, she goes there.
    arrange(
      [
        { id: 'SvA7', academicYearId: YEAR, kind: 'TEACHING_GROUP', halfOfId: null, replacesSubjectId: 'SV' },
        { id: 'Sv7n', academicYearId: YEAR, kind: 'TEACHING_GROUP', halfOfId: null, replacesSubjectId: null },
      ],
      [
        { studentId: 'alva', studentGroupId: 'Sv7n' },
        { studentId: 'alva', studentGroupId: 'SvA7' },
      ],
    );
    const finding = await clashFinding(client(), testUser(), YEAR, [gateLesson('fd', 'Sv7n', 'SV'), gateLesson('sva', 'SvA7', 'SVA')]);
    expect(finding.count).toBe(1);
    // The own teaching groups were read only beside a replacing group.
    expect(tx.studentGroup.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['Sv7n', 'SvA7'] }, kind: 'TEACHING_GROUP', halfOfId: null },
      select: { id: true },
    });
  });

  it('lets SvA7 sit beside 7A’s svenska, and last year’s SvA6 hide no named pupil’s clash', async () => {
    arrange(
      [
        { id: 'SvA7', academicYearId: YEAR, kind: 'TEACHING_GROUP', halfOfId: null, replacesSubjectId: 'SV' },
        { id: 'SvA6', academicYearId: 'y25', kind: 'TEACHING_GROUP', halfOfId: null, replacesSubjectId: 'SV' },
        { id: '7A', academicYearId: YEAR, kind: 'CLASS', halfOfId: null, replacesSubjectId: null },
      ],
      [
        { studentId: 'alva', studentGroupId: 'SvA6' },
        { studentId: 'bo', studentGroupId: 'SvA7' },
      ],
    );
    // Alva, of last year's SvA6, is named on Ma7's lesson at the hour of 7A's
    // svenska: she is on both. SvA7's lesson beside it shares nobody.
    const finding = await clashFinding(client(), testUser(), YEAR, [
      gateLesson('sv', '7A', 'SV'),
      gateLesson('named', 'Ma7', 'MA', { studentIds: ['alva'] }),
      gateLesson('sva', 'SvA7', 'SVA'),
    ]);
    expect(finding.count).toBe(1);
    expect(tx.studentGroup.findMany).toHaveBeenCalledWith({
      where: { academicYearId: YEAR, replacesSubjectId: { not: null } },
      select: { id: true, replacesSubjectId: true, academicYearId: true },
    });
  });
});

describe('PUB_PLACEMENT_CLASHES: förläggningar that meet a lesson Generera keeps (L2e)', () => {
  let tx: TxMock;
  const client = () => tx as unknown as PrismaClient;
  const laid = (id: string, classId: string, over: Partial<PlacementLock> = {}): PlacementLock => ({
    id,
    dayOfWeek: 1,
    startMinutes: 600,
    endMinutes: 660,
    groupIds: [classId],
    subjectId: 'IDH',
    subjectName: 'Idrott',
    groupName: classId,
    ...over,
  });
  const hand = (id: string, extra: Partial<GateLesson> = {}) => gateLesson(id, '7A', 'MA', { isGenerated: false, isLocked: false, ...extra });
  const find = async (lessons: GateLesson[], rows: PlacementLock[]) => clashFindings(client(), testUser(), YEAR, lessons, undefined, rows);

  beforeEach(() => {
    tx = createTxMock();
    tx.availabilityConstraint.findMany.mockResolvedValue([]);
    tx.teachingRequirement.findMany.mockResolvedValue([]);
    tx.academicYear.findUnique.mockResolvedValue({ isActive: true, predecessorId: null });
    tx.studentGroup.findMany.mockResolvedValue([]);
    tx.studentGroupMember.findMany.mockResolvedValue([]);
    tx.user.findMany.mockResolvedValue([]);
  });

  it('is not answered at all where the year has none, and PUB_CLASHES is the same with them as without', async () => {
    const lessons = [hand('a'), hand('b', { teacherId: 't-a', roomId: 'r-z' })];
    const without = await find(lessons, []);
    expect(without.map((finding) => finding.code)).toEqual(['PUB_CLASHES']);
    const withRow = await find(lessons, [laid('row:p:0', '8B')]);
    expect(withRow[0]).toEqual(without[0]);
    expect(withRow[1]).toEqual({ code: 'PUB_PLACEMENT_CLASHES', count: 0, entries: [], info: true });
  });

  it('names the lesson that is kept and the förläggning it meets, by the class, teacher or room they share', async () => {
    const [, found] = await find([hand('a', { teacherId: 'kim' })], [laid('row:p:0', '7A'), laid('row:q:0', '8B', { teacherId: 'kim' })]);
    expect(found!.count).toBe(2);
    expect(found!.entries!.map((entry) => [entry.masterLessonId, entry.label.includes('förlagd Idrott · 7A, mån 10:00–11:00'), entry.label.includes('förlagd Idrott · 8B')])).toEqual(
      expect.arrayContaining([
        ['a', true, false],
        ['a', false, true],
      ]),
    );
  });

  it('names a lesson read with another class against that class’s förläggning, which Generera keeps whoever made it (samläsning)', async () => {
    const read = gateLesson('s', '7A', 'MA', { isGenerated: true, isLocked: false, extraGroupIds: ['8B'] });
    const [, found] = await find([read], [laid('row:p:0', '8B')]);
    expect(found!.entries!.map((entry) => entry.masterLessonId)).toEqual(['s']);
    expect(found!.entries![0]!.label).toContain('förlagd Idrott · 8B');
  });

  it('leaves out a lesson Generera lays again, and two förläggningar that meet each other', async () => {
    const [, found] = await find(
      [gateLesson('g', '7A', 'MA', { isGenerated: true, isLocked: false })],
      [laid('row:p:0', '7A'), laid('row:q:0', '7A', { subjectId: 'SV', subjectName: 'Svenska' })],
    );
    expect(found!.count).toBe(0);
  });

  it('keeps a locked lesson the machine laid, and one with pupils named on it', async () => {
    const rows = [laid('row:p:0', '7A')];
    expect((await find([gateLesson('g', '7A', 'MA', { isGenerated: true, isLocked: true })], rows))[1]!.count).toBe(1);
    expect((await find([gateLesson('g', '7A', 'MA', { isGenerated: true, studentIds: ['p1'] })], rows))[1]!.count).toBe(1);
    expect((await find([gateLesson('g', '7A', 'MA', { isGenerated: true, isLocked: true, fromPlacement: true })], rows))[1]!.count).toBe(0);
  });
});

describe('PUB_CLASHES, Elevlistan i uppföljningen: the shared school\'s three cases', () => {
  // src/common/__fixtures__/pupil-list-cases.json: 7A of Alva (SvA7), Bo
  // (Stöd7, a support group in svenska that replaces nothing) and Cim. 7A's
  // svenska, SvA7's SvA and Stöd7's svenska all on Monday at ten.
  let tx: TxMock;
  const sv = PUPIL_LIST.subjects.find((subject) => subject.nationalCode === 'SV')!.id;
  const sva = PUPIL_LIST.subjects.find((subject) => subject.nationalCode === 'SVA')!.id;
  const year = PUPIL_LIST.academicYearId;

  const arrange = (school: PupilListSchool) => {
    const id = (name: string) => school.groups.find((group) => group.name === name)!.id;
    const memberships = PUPIL_LIST.pupils.flatMap((pupil) => pupil.groupIds.map((studentGroupId) => ({ studentId: pupil.id, studentGroupId })));
    tx.availabilityConstraint.findMany.mockResolvedValue([]);
    tx.teachingRequirement.findMany.mockResolvedValue([]);
    tx.academicYear.findUnique.mockResolvedValue({ isActive: true, predecessorId: null });
    tx.studentGroup.findMany.mockImplementation((query: Query = {}) => {
      const where = query.where ?? {};
      if ('halfOfId' in where && where['halfOfId']?.not === null && !('kind' in where)) {
        return Promise.resolve(school.groups.filter((group) => group.halfOfId !== null));
      }
      return Promise.resolve(
        school.groups.filter(
          (group) =>
            (where['academicYearId'] === undefined || group.academicYearId === where['academicYearId']) &&
            (where['replacesSubjectId']?.not !== null || group.replacesSubjectId !== null) &&
            (where['id']?.in === undefined || where['id'].in.includes(group.id)) &&
            (where['kind'] === undefined || group.kind === where['kind']) &&
            (!('halfOfId' in where) || where['halfOfId'] !== null || group.halfOfId === null),
        ),
      );
    });
    tx.studentGroupMember.findMany.mockImplementation((query: Query = {}) =>
      Promise.resolve(memberships.filter((row) => query.where?.['studentGroupId']?.in?.includes(row.studentGroupId) ?? true)),
    );
    tx.user.findMany.mockImplementation((query: Query = {}) => {
      const homes = PUPIL_LIST.pupils.map((pupil) => ({ id: pupil.id, studentGroupId: pupil.homeGroupId }));
      const where = query.where ?? {};
      if (where['id']?.in) return Promise.resolve(homes.filter((row) => where['id'].in.includes(row.id)));
      const classes = where['studentGroupId']?.in ?? [where['studentGroupId']];
      return Promise.resolve(homes.filter((row) => classes.includes(row.studentGroupId)));
    });
    return [gateLesson('7A-sv', id('7A'), sv), gateLesson('SvA7-sva', id('SvA7'), sva), gateLesson('Stod7-sv', id('Stöd7'), sv)];
  };

  beforeEach(() => {
    tx = createTxMock();
  });

  it('with SvA7 replacing svenska: SvA7 beside 7A\'s svenska is no clash, Stöd7 beside it is (Bo is in both)', async () => {
    const lessons = arrange(WITH_SVA);
    const with7A = await clashFinding(tx as unknown as PrismaClient, testUser(), year, [lessons[0]!, lessons[1]!]);
    expect(with7A.count).toBe(0);
    const withStod = await clashFinding(tx as unknown as PrismaClient, testUser(), year, [lessons[0]!, lessons[2]!]);
    expect(withStod.count).toBe(1);
  });

  it('with no replacing group: both clash with 7A\'s svenska, as before', async () => {
    const lessons = arrange(WITHOUT);
    expect((await clashFinding(tx as unknown as PrismaClient, testUser(), year, [lessons[0]!, lessons[1]!])).count).toBe(1);
    expect((await clashFinding(tx as unknown as PrismaClient, testUser(), year, [lessons[0]!, lessons[2]!])).count).toBe(1);
  });
});

describe('PUB_CLASHES in a shared room (Delade salar)', () => {
  // 7A (Alva, Bo) and 7B (Cim, Dag) both have a lesson in the hall on Monday
  // at ten. The school marks the hall shared with `capacity` seats while the
  // rule is on; four pupils then fit four seats and not three.
  let tx: TxMock;
  const client = () => tx as unknown as PrismaClient;
  const homes = [
    { id: 'alva', studentGroupId: '7A' },
    { id: 'bo', studentGroupId: '7A' },
    { id: 'cim', studentGroupId: '7B' },
    { id: 'dag', studentGroupId: '7B' },
  ];
  const lessons = [
    gateLesson('a', '7A', 'MA', { roomId: 'hall' }),
    gateLesson('b', '7B', 'SV', { roomId: 'hall' }),
  ];

  const arrange = (mode: 'OFF' | 'SOFT' | 'HARD' | null, room: { canBeShared: boolean; capacity: number | null } | null) => {
    tx.availabilityConstraint.findMany.mockResolvedValue([]);
    tx.teachingRequirement.findMany.mockResolvedValue([]);
    tx.academicYear.findUnique.mockResolvedValue({ isActive: true, predecessorId: null });
    tx.studentGroup.findMany.mockResolvedValue([]);
    tx.studentGroupMember.findMany.mockResolvedValue([]);
    tx.user.findMany.mockImplementation((query: Query = {}) => {
      const where = query.where ?? {};
      if (where['id']?.in) return Promise.resolve(homes.filter((row) => where['id'].in.includes(row.id)));
      const classes = where['studentGroupId']?.in ?? [where['studentGroupId']];
      return Promise.resolve(homes.filter((row) => classes.includes(row.studentGroupId)));
    });
    tx.lunchSetting.findFirst.mockResolvedValue(mode === null ? null : { placementSharedMode: mode });
    tx.room.findMany.mockImplementation((query: Query = {}) =>
      Promise.resolve(room !== null && query.where?.['canBeShared'] ? [{ id: 'hall', ...room }] : []),
    );
  };

  beforeEach(() => {
    tx = createTxMock();
  });

  it('is no clash when the pupils of both lessons fit the hall’s seats', async () => {
    arrange('HARD', { canBeShared: true, capacity: 4 });
    expect((await clashFinding(client(), testUser(), YEAR, lessons)).count).toBe(0);
    expect(tx.lunchSetting.findFirst).toHaveBeenCalledWith({
      where: { school: { academicYears: { some: { id: YEAR } } } },
      select: { placementSharedMode: true },
    });
    expect(tx.room.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['hall'] }, canBeShared: true, capacity: { not: null } },
      select: { id: true, canBeShared: true, capacity: true },
    });
  });

  it('is a ROOM clash, named once, when they do not', async () => {
    arrange('SOFT', { canBeShared: true, capacity: 3 });
    const finding = await clashFinding(client(), testUser(), YEAR, lessons);
    expect(finding.count).toBe(1);
    expect(finding.entries?.[0]?.label).toMatch(/^Sal dubbelbokad: /);
  });

  it('is a clash as before for a hall nobody marked, a hall with no capacity, and a school with the rule off', async () => {
    arrange('HARD', null);
    expect((await clashFinding(client(), testUser(), YEAR, lessons)).count).toBe(1);
    arrange('HARD', { canBeShared: true, capacity: null });
    expect((await clashFinding(client(), testUser(), YEAR, lessons)).count).toBe(1);
    tx.room.findMany.mockClear();
    arrange('OFF', { canBeShared: true, capacity: 100 });
    expect((await clashFinding(client(), testUser(), YEAR, lessons)).count).toBe(1);
    arrange(null, { canBeShared: true, capacity: 100 });
    expect((await clashFinding(client(), testUser(), YEAR, lessons)).count).toBe(1);
    // With the rule off the rooms were not asked about.
    expect(tx.room.findMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ canBeShared: true }) }),
    );
  });

  it('asks nothing about the rule when no placed lesson has a room', async () => {
    arrange('HARD', { canBeShared: true, capacity: 4 });
    const roomless = lessons.map((lesson) => ({ ...lesson, roomId: null }));
    expect((await clashFinding(client(), testUser(), YEAR, roomless)).count).toBe(0);
    expect(tx.lunchSetting.findFirst).not.toHaveBeenCalled();
  });
});

describe('PUB_CLASHES and the weeks of a lov (school-weeks.ts)', () => {
  // An autumn lesson to the 10th of January and a spring lesson from the 4th, in one hour with one teacher and one
  // room. The jullov (22 December to 9 January) is the only week they share, and nobody sits it.
  let tx: TxMock;
  const client = () => tx as unknown as PrismaClient;
  const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
  const together = { teacherId: 'musikläraren', roomId: 'salen' };
  const lessonsMeeting = (autumnEnds: string) => [
    gateLesson('a', '9A', 'MU', { ...together, endDate: autumnEnds }),
    gateLesson('b', '9B', 'SL', { ...together, startDate: '2027-01-04' }),
  ];

  const arrange = (breaks: Row[], grades: Array<number | null> = [9]) => {
    tx.availabilityConstraint.findMany.mockResolvedValue([]);
    tx.teachingRequirement.findMany.mockResolvedValue([]);
    tx.academicYear.findUnique.mockImplementation((query: { select?: Record<string, unknown> } = {}) =>
      Promise.resolve(
        query.select && 'endDate' in query.select
          ? { startDate: day('2026-08-17'), endDate: day('2027-06-11') }
          : { isActive: true, predecessorId: null },
      ),
    );
    // The year's groups answer only the question of their years; no other read finds a group.
    tx.studentGroup.findMany.mockImplementation((query: { select?: Record<string, unknown> } = {}) =>
      Promise.resolve(query.select && Object.keys(query.select).join() === 'gradeLevel' ? grades.map((gradeLevel) => ({ gradeLevel })) : []),
    );
    tx.studentGroupMember.findMany.mockResolvedValue([]);
    tx.user.findMany.mockResolvedValue([]);
    tx.schoolBreak.findMany.mockResolvedValue(breaks);
  };
  const jullov = { startDate: day('2026-12-22'), endDate: day('2027-01-09'), minGradeLevel: null, maxGradeLevel: null };

  beforeEach(() => {
    tx = createTxMock();
  });

  it('counts no clash for two lessons that meet only in the jullov', async () => {
    arrange([jullov]);
    expect((await clashFinding(client(), testUser(), YEAR, lessonsMeeting('2027-01-10'))).count).toBe(0);
  });

  it('counts them where the school has no lov, and where they also meet in a week with school', async () => {
    arrange([]);
    const without = await clashFinding(client(), testUser(), YEAR, lessonsMeeting('2027-01-10'));
    // The teacher and the room, one pair named once for each kind.
    expect(without.count).toBe(2);
    arrange([jullov]);
    expect((await clashFinding(client(), testUser(), YEAR, lessonsMeeting('2027-01-17'))).count).toBe(2);
  });

  it('asks the läsår being published for its lov, its days and its groups, and no other year', async () => {
    arrange([jullov]);
    await clashFinding(client(), testUser(), YEAR, lessonsMeeting('2027-01-10'));
    expect(tx.schoolBreak.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { academicYearId: YEAR } }));
    expect(tx.studentGroup.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { academicYearId: YEAR }, select: { gradeLevel: true } }),
    );
  });

  it('asks the year’s groups: a lov for åk 7–9 leaves the weeks open while the school has an åk 3 class', async () => {
    const upper = { ...jullov, minGradeLevel: 7, maxGradeLevel: 9 };
    arrange([upper], [9]);
    expect((await clashFinding(client(), testUser(), YEAR, lessonsMeeting('2027-01-10'))).count).toBe(0);
    arrange([upper], [9, 3]);
    expect((await clashFinding(client(), testUser(), YEAR, lessonsMeeting('2027-01-10'))).count).toBe(2);
  });
});

describe('the parts a publication is asked in for the lunch (mealStretches, L1b)', () => {
  const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
  const range = { from: '2026-08-17', to: '2027-06-11' };

  it('is the whole range with no dated meal, and with meals that start before it and end after it', () => {
    expect(mealStretches(range, [])).toEqual([range]);
    expect(mealStretches(range, [{ startDate: day('2026-08-17'), endDate: day('2027-06-11') }, { startDate: day('2026-01-01'), endDate: null }])).toEqual([range]);
  });

  it('cuts where a meal starts to hold and where it has stopped', () => {
    expect(mealStretches(range, [{ startDate: day('2027-01-11'), endDate: null }])).toEqual([{ from: '2026-08-17', to: '2027-01-10' }, { from: '2027-01-11', to: '2027-06-11' }]);
    expect(mealStretches(range, [{ startDate: day('2026-10-05'), endDate: day('2026-10-09') }, { startDate: null, endDate: day('2026-10-09') }])).toEqual([
      { from: '2026-08-17', to: '2026-10-04' },
      { from: '2026-10-05', to: '2026-10-09' },
      { from: '2026-10-10', to: '2027-06-11' },
    ]);
    // The meal's last day is the range's first: one day of its own.
    expect(mealStretches(range, [{ startDate: null, endDate: day('2026-08-17') }])).toEqual([{ from: '2026-08-17', to: '2026-08-17' }, { from: '2026-08-18', to: '2027-06-11' }]);
  });
});

describe('PUB_LUNCH_BREAK and a läsår with no roster basis (R6)', () => {
  const range = { from: '2028-08-21', to: '2029-06-08' };
  const tx = { lunchSitting: { findMany: jest.fn(async () => []) } } as unknown as PrismaClient;
  const user = { schoolId: 's1' } as AuthenticatedUser;

  it('reads the classes of a year two steps ahead as they stand, and lets any other failure through', async () => {
    const rosters = jest.spyOn(projectedRosters, 'rostersOfYear');
    const rule = jest.spyOn(lunchReads, 'readLunchBreakRule').mockResolvedValue({ standingOnBoard: () => [{ classId: 'c', className: '7A', dayOfWeek: 2, kind: 'NO_BREAK' }] } as never);
    try {
      rosters.mockRejectedValue(new ConflictException('two steps ahead'));
      await expect(lunchBreakFinding(tx, user, 'y', 's1', range)).resolves.toMatchObject({ code: 'PUB_LUNCH_BREAK', count: 5 });
      expect(rule.mock.calls[0]![1]).toMatchObject({ basis: projectedRosters.CURRENT, published: range });
      rosters.mockRejectedValue(new Error('the database went away'));
      await expect(lunchBreakFinding(tx, user, 'y', 's1', range)).rejects.toThrow('the database went away');
    } finally {
      rosters.mockRestore();
      rule.mockRestore();
    }
  });
});
