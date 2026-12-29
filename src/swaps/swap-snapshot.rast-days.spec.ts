import type { PrismaClient } from '@prisma/client';
import { testUser } from '../../test/utils/prisma-mock';
import { askedTimesOf } from '../calendar/board-rast-before';
import { noteAskingRast } from '../calendar/ruled-writes';
import { readLunchYear } from '../common/lunch-year-reads';
import { apartOf, countedByRowOf, placementLockOfRow, type PlacementRow, type WrittenLesson as FromRow } from '../common/placement-locks';
import { loadRosters, type Rosters } from '../optimization/room-eligibility';
import { SwapContext, type WeekLanding } from './swap-context';
import { readSwapData, type SwapData } from './swap-snapshot';
import type { SwapSlot } from './swap-types';
import { rastBeforeWarnings, type WrittenLesson } from './week-rules-of-a-write';

/*
 * The narrow reading (`rastDays`) is what a hand edit pays for a rast that asks for a lesson before it: the lessons of the weekdays the edit leaves and lands on, and only the facts that rule
 * stands on. It must answer as the whole reading does, so both are taken of the same made-up schools and asked the same question.
 */

jest.mock('../year-rollover/projected-rosters', () => ({ ...jest.requireActual('../year-rollover/projected-rosters'), rostersOfYear: jest.fn(async () => ({})) }));
jest.mock('../optimization/room-eligibility', () => ({ ...jest.requireActual('../optimization/room-eligibility'), loadRosters: jest.fn() }));
jest.mock('../optimization/other-school-holds', () => ({ ...jest.requireActual('../optimization/other-school-holds'), readOtherSchoolHolds: jest.fn(async () => ({ holds: [] })) }));
jest.mock('../common/lunch-year-reads', () => ({ ...jest.requireActual('../common/lunch-year-reads'), readLunchYear: jest.fn() }));

const user = testUser();
const YEAR = '00000000-0000-4000-8000-000000000001';

function random(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const time = (minutes: number): Date => new Date(Date.UTC(1970, 0, 1, Math.floor(minutes / 60), minutes % 60));
const date = (day: string | null): Date | null => (day === null ? null : new Date(`${day}T00:00:00.000Z`));

interface Row {
  id: string;
  group: string;
  day: number;
  start: number;
  end: number;
  recurrence: string;
  from: string | null;
  to: string | null;
  fromPlacement: boolean;
  /** A second class of the lesson (samläsning), a named pupil, and a lesson lifted to the tray. */
  extra?: string;
  named?: boolean;
  parked?: boolean;
}

const GROUPS = [
  { id: 'c1', name: '4A', kind: 'CLASS', halfOfId: null, replacesSubjectId: null, gradeLevel: 4 },
  { id: 'c2', name: '4B', kind: 'CLASS', halfOfId: null, replacesSubjectId: null, gradeLevel: 4 },
  { id: 'g1', name: 'Språkval', kind: 'TEACHING', halfOfId: null, replacesSubjectId: null, gradeLevel: null },
];

const members = new Map([
  ['c1', new Set(['p1', 'p2'])],
  ['c2', new Set(['p3', 'p4'])],
  ['g1', new Set(['p2', 'p3'])],
]);
const ROSTERS: Rosters = {
  membersByGroup: members,
  groupsByStudent: new Map(['p1', 'p2', 'p3', 'p4'].map((pupil) => [pupil, new Set([...members].filter(([, set]) => set.has(pupil)).map(([group]) => group))])),
  homeMembers: ['p1', 'p2', 'p3', 'p4'].map((id) => ({ id, studentGroupId: id < 'p3' ? 'c1' : 'c2' })),
  homeClassOf: new Map(['p1', 'p2', 'p3', 'p4'].map((id) => [id, id < 'p3' ? 'c1' : 'c2'])),
  gradeOfGroup: new Map(GROUPS.map((group) => [group.id, group.gradeLevel])),
  halfPairs: [],
  unplacedShare: new Map(),
};

interface School {
  lessons: Row[];
  placements: PlacementRow[];
  lunch: boolean;
  cap: number | null;
  posts: { startDate: string | null; endDate: string | null }[];
  /** Weekday and the minute the rast that asks for a lesson before it starts. */
  rasts: { day: number; start: number }[];
  /** A rast that asks nothing but ends where a stretch begins, a ramtid that opens late and a serving that puts the meal late: each moves where a stretch starts. */
  plain?: number[];
  opens?: number | null;
  serving?: number | null;
}

/** A transaction that holds the school, honours the weekdays a lesson query asks for, and counts its statements per model. */
function transaction(school: School) {
  const asked: string[] = [];
  const read = <T>(model: string, rows: T) => jest.fn(async () => (asked.push(model), rows));
  const tx = {
    academicYear: { findUnique: read('academicYear', { id: YEAR, schoolId: 's', isActive: true, predecessorId: null, gradeNumbering: 'NIOARIG', startDate: date('2026-08-17'), endDate: date('2027-06-11') }) },
    masterLesson: {
      findMany: jest.fn(async ({ where, select }: { where: { dayOfWeek?: { in: number[] }; isParked?: boolean }; select: Record<string, unknown> }) => {
        asked.push('masterLesson');
        return school.lessons
          .filter((row) => (!where.dayOfWeek || where.dayOfWeek.in.includes(row.day)) && (where.isParked !== false || !row.parked))
          .map((row) => ({
            id: row.id,
            subjectId: 'sub',
            studentGroupId: row.group,
            teacherId: null,
            coTeacherId: null,
            roomId: null,
            dayOfWeek: row.day,
            startTime: time(row.start),
            endTime: time(row.end),
            isLocked: false,
            isGenerated: true,
            fromPlacement: row.fromPlacement,
            exemptFrom: null,
            recurrence: row.recurrence,
            startDate: date(row.from),
            endDate: date(row.to),
            ...(select.subject ? { subject: { name: 'Matematik' }, studentGroup: { name: row.group } } : {}),
            extraGroups: row.extra ? [{ studentGroupId: row.extra }] : [],
            participants: row.named ? [{ studentId: 'p1' }] : [],
          }));
      }),
    },
    teachingRequirement: {
      findMany: read('teachingRequirement', school.posts.map((post) => ({ studentGroupId: 'c1', subjectId: 'sub', blockId: null, recurrence: 'ALL_WEEKS', startDate: date(post.startDate), endDate: date(post.endDate), minutesBefore: 0, minutesAfter: 0, ownDistribution: false, maxLessonsPerDay: null, minDaysBetween: null, subject: { maxLessonsPerDay: null, minDaysBetween: null } }))),
    },
    teachingBlock: { findMany: read('teachingBlock', []) },
    studentGroup: { findMany: read('studentGroup', GROUPS) },
    availabilityConstraint: { findMany: read('availabilityConstraint', []) },
    frameTime: {
      findMany: read('frameTime', school.opens ? [{ minGradeLevel: 4, maxGradeLevel: 6, dayOfWeek: null, startTime: time(school.opens), endTime: time(1020), changeoverMinutes: 0 }] : []),
    },
    lunchSetting: { findUnique: read('lunchSetting', { lunchEnabled: school.lunch, lunchStartTime: time(660), lunchEndTime: time(780), lunchMinutes: 30, maxLessonsPerDayPerGroup: school.cap }) },
    lunchSitting: { findMany: read('lunchSitting', []) },
    rast: {
      findMany: jest.fn(async ({ where }: { where: { requiresLessonBefore?: boolean } }) => {
        asked.push('rast');
        return [
          ...school.rasts.map((rast) => ({ name: `Rast ${rast.day} ${rast.start}`, minGradeLevel: 4, maxGradeLevel: 6, dayOfWeek: rast.day, startTime: time(rast.start), endTime: time(rast.start + 20), requiresLessonBefore: true })),
          ...(school.plain ?? []).map((start) => ({ name: 'Liten rast', minGradeLevel: 4, maxGradeLevel: 6, dayOfWeek: null, startTime: time(start), endTime: time(start + 10), requiresLessonBefore: false })),
        ].filter((rast) => where.requiresLessonBefore === undefined || rast.requiresLessonBefore === where.requiresLessonBefore);
      }),
    },
    teacherWorkRule: { findMany: read('teacherWorkRule', []) },
    teacherEmployment: { findMany: read('teacherEmployment', []) },
    schoolBreak: { findMany: read('schoolBreak', []) },
  };
  return { tx: tx as unknown as PrismaClient, asked };
}

/** The year's rows as readLunchYear answers them: the förläggningar, the servings, and the lessons written from a förläggning paired with them (every weekday's, in either reading). */
function rowsOf(school: School) {
  const placements = school.placements.map(placementLockOfRow);
  const written: FromRow[] = school.lessons
    .filter((row) => row.fromPlacement && !row.extra && !row.named)
    .map((row) => ({ id: row.id, dayOfWeek: row.day, groupId: row.group, subjectId: 'sub', startMinutes: row.start, endMinutes: row.end, recurrence: row.recurrence as FromRow['recurrence'], startDate: row.from, endDate: row.to, teacherId: null, coTeacherId: null, parked: row.parked === true }));
  const countedByRow = countedByRowOf(placements, written);
  return {
    placements,
    servings: school.serving ? [{ minGrade: 4, maxGrade: 6, dayOfWeek: null, startMinutes: school.serving, endMinutes: school.serving + 30 }] : [],
    countedByRow,
    apart: apartOf(placements, written, countedByRow),
  };
}

/** The rosters of the groups that were asked for, and of no other: a group the reading leaves out has no pupils in it. */
function rostersOf(groupIds: readonly string[]): Rosters {
  const held = new Map([...members].filter(([group]) => groupIds.includes(group)));
  return { ...ROSTERS, membersByGroup: held, groupsByStudent: new Map(['p1', 'p2', 'p3', 'p4'].map((pupil) => [pupil, new Set([...held].filter(([, set]) => set.has(pupil)).map(([group]) => group))])) };
}

/** The year as it stood before the write, and the written lessons as landings: what week-rules-of-a-write.ts makes of a reading. */
function losses(data: SwapData, written: Row[], from: ReadonlyMap<string, SwapSlot>) {
  const ids = new Set(written.map((row) => row.id));
  const before = data.lessons.flatMap((lesson) => {
    if (!ids.has(lesson.id)) return [lesson];
    const stood = from.get(lesson.id);
    return stood ? [{ ...lesson, ...stood }] : [];
  });
  const byId = new Map(data.lessons.map((lesson) => [lesson.id, lesson]));
  const landings: WeekLanding[] = written.map((row) => ({ lesson: byId.get(row.id)!, to: { dayOfWeek: row.day, startMinutes: row.start, endMinutes: row.end } }));
  return new SwapContext({ ...data, lessons: before }).rastLosses(landings, ids).map((loss) => `${loss.groupId} ${loss.dayOfWeek} ${loss.rast}`);
}

/** A school of a few lessons round a morning rast, with one or two of them just written (moved, or new). */
function made(seed: number) {
  const next = random(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
  const starts = [480, 540, 620, 700, 800, 840];
  const weeks = () => {
    const roll = next();
    if (roll < 0.6) return { recurrence: 'ALL_WEEKS', from: null, to: null };
    if (roll < 0.75) return { recurrence: pick(['ODD_WEEKS', 'EVEN_WEEKS']), from: null, to: null };
    return { recurrence: pick(['ALL_WEEKS', 'ODD_WEEKS']), ...pick([{ from: '2026-08-17', to: '2026-12-18' }, { from: '2027-01-11', to: '2027-06-11' }, { from: '2026-08-17', to: '2027-06-11' }]) };
  };
  const lessons: Row[] = Array.from({ length: 4 + Math.floor(next() * 7) }, (_, index) => {
    const start = pick(starts);
    const group = pick(['c1', 'c2', 'g1']);
    return { id: `l${index}`, group, day: pick([1, 1, 2, 3]), start, end: start + 40, fromPlacement: false, ...weeks(), ...(next() < 0.15 ? { extra: group === 'c1' ? 'c2' : 'c1' } : {}), named: next() < 0.1, parked: next() < 0.1 };
  });
  const placements: PlacementRow[] = Array.from({ length: Math.floor(next() * 4) }, (_, index) => {
    const held = weeks();
    return { id: `p${index}`, dayOfWeek: pick([1, 2, 3]), startTime: time(pick(starts)), minutes: 40, recurrence: held.recurrence as PlacementRow['recurrence'], studentGroupId: pick(['c1', 'c2', 'g1']), subjectId: 'sub', startDate: date(held.from), endDate: date(held.to) };
  });
  // A dated row is a dated post's: a förläggning's dates are never its own.
  const posts = placements.filter((row) => row.startDate !== null || row.endDate !== null).map((row) => ({ startDate: row.startDate!.toISOString().slice(0, 10), endDate: row.endDate!.toISOString().slice(0, 10) }));
  // Some rows have been written in: the lesson that covers its row.
  for (const [index, row] of placements.entries()) {
    if (next() < 0.4) lessons.push({ id: `w${index}`, group: row.studentGroupId, day: row.dayOfWeek, start: row.startTime.getUTCHours() * 60 + row.startTime.getUTCMinutes(), end: row.startTime.getUTCHours() * 60 + row.startTime.getUTCMinutes() + 40, recurrence: row.recurrence, from: row.startDate?.toISOString().slice(0, 10) ?? null, to: row.endDate?.toISOString().slice(0, 10) ?? null, fromPlacement: true });
  }
  const written = lessons.filter((row) => !row.parked).sort(() => next() - 0.5).slice(0, next() < 0.8 ? 1 : 2);
  const from = new Map<string, SwapSlot>();
  for (const row of written) {
    if (next() < 0.2) continue;
    const start = pick(starts);
    // A lesson written from a förläggning is moved away from where its row stands: the row is then nobody's until Generera writes it again.
    if (row.fromPlacement && next() < 0.7) {
      from.set(row.id, { dayOfWeek: row.day, startMinutes: row.start, endMinutes: row.end });
      row.day = pick([1, 2, 3]);
      row.start = pick(starts);
      row.end = row.start + 40;
      continue;
    }
    from.set(row.id, { dayOfWeek: pick([1, 1, 2, 3]), startMinutes: start, endMinutes: start + (row.end - row.start) });
  }
  // 800 lies past the lunch window (11:00-13:00), so the stretch before it holds the meal and starts no sooner than the class can have eaten.
  const school: School = { lessons, placements, posts, lunch: next() < 0.5, cap: next() < 0.2 ? 6 : null, rasts: [{ day: 1, start: pick([590, 800]) }, { day: 2, start: pick([590, 800]) }, { day: 3, start: pick([590, 800]) }], plain: next() < 0.3 ? [pick([530, 660, 740])] : [], opens: next() < 0.3 ? 540 : null, serving: next() < 0.5 ? 720 : null };
  return { school, written, from };
}

async function both(school: School, written: Row[], from: ReadonlyMap<string, SwapSlot>) {
  (loadRosters as jest.Mock).mockImplementation(async (_tx: unknown, _basis: unknown, groupIds: string[]) => rostersOf(groupIds));
  (readLunchYear as jest.Mock).mockImplementation(async () => rowsOf(school));
  const rastDays = [...new Set([...written.map((row) => row.day), ...[...from.values()].map((slot) => slot.dayOfWeek)])];
  const whole = transaction(school);
  const narrow = transaction(school);
  return {
    whole: losses(await readSwapData(whole.tx, user, YEAR), written, from),
    narrow: losses(await readSwapData(narrow.tx, user, YEAR, { rastDays }), written, from),
    asked: narrow.asked,
  };
}

describe('readSwapData, only what a rast that asks for a lesson before it is judged by', () => {
  it('answers as the whole reading does over made-up schools, with weeks, dates and förläggningar', async () => {
    let found = 0;
    let apart = 0;
    const differing: number[] = [];
    for (let seed = 1; seed <= 1500; seed++) {
      const { school, written, from } = made(seed);
      const answer = await both(school, written, from);
      if (answer.whole.join() !== answer.narrow.join()) differing.push(seed);
      if (answer.whole.length > 0) found++;
      if (answer.whole.length > 0 && rowsOf(school).apart.size > 0) apart++;
    }
    expect(differing).toEqual([]);
    // The schools are no use if the rule never fires in them.
    expect(found).toBeGreaterThan(150);
    expect(apart).toBeGreaterThan(10);
  });

  it('reads the day a lesson left as well as the day it came to, through the warning of a hand edit', async () => {
    // Tuesday's lesson before the rast is moved to Monday: Tuesday keeps one after it and none before it.
    const moved: Row = { id: 'a', group: 'c1', day: 1, start: 700, end: 740, recurrence: 'ALL_WEEKS', from: null, to: null, fromPlacement: false };
    const school: School = { lessons: [moved, { ...moved, id: 'b', day: 2 }], placements: [], posts: [], lunch: false, cap: null, rasts: [{ day: 2, start: 590 }] };
    (loadRosters as jest.Mock).mockResolvedValue(ROSTERS);
    (readLunchYear as jest.Mock).mockResolvedValue({ placements: [], servings: [], countedByRow: new Map(), apart: new Set() });
    const { tx } = transaction(school);
    noteAskingRast(tx, askedTimesOf([{ name: 'Rast', minGradeLevel: 4, maxGradeLevel: 6, dayOfWeek: 2, startTime: time(590), endTime: time(610), requiresLessonBefore: true }])!);
    const written = { id: 'a', dayOfWeek: 1, startTime: '11:40', endTime: '12:20', teacherId: null, coTeacherId: null, studentGroupId: 'c1', subjectId: 'sub', recurrence: 'ALL_WEEKS', startDate: null, endDate: null, extraGroupIds: [], studentIds: [] } as unknown as WrittenLesson;
    const warnings = await rastBeforeWarnings(tx, user, YEAR, [written], new Map([['a', { dayOfWeek: 2, startMinutes: 480, endMinutes: 520 }]]));
    expect(warnings).toEqual([{ code: expect.any(String), params: { className: '4A', day: 2, rast: 'Rast 2 590' } }]);
  });

  it('gives a dated förläggning its year though it reads no post', async () => {
    // A förläggning before the rast, dated from the läsår's first day to its last, so it holds the rast in every week there is. A lesson is moved to after the rast that day. Read without
    // the year, the weeks before the läsår's first day are asked too, where the förläggning does not run, and the move is told of a rast it takes nothing from.
    const school: School = {
      lessons: [{ id: 'a', group: 'c1', day: 1, start: 700, end: 740, recurrence: 'ALL_WEEKS', from: null, to: null, fromPlacement: false }],
      placements: [{ id: 'p', dayOfWeek: 1, startTime: time(480), minutes: 40, recurrence: 'ALL_WEEKS', studentGroupId: 'c1', subjectId: 'sub', startDate: date('2026-08-17'), endDate: date('2027-06-11') }],
      posts: [{ startDate: '2026-08-17', endDate: '2027-06-11' }],
      lunch: false,
      cap: null,
      rasts: [{ day: 1, start: 590 }],
    };
    const answer = await both(school, school.lessons, new Map([['a', { dayOfWeek: 2, startMinutes: 700, endMinutes: 740 }]]));
    expect(answer.whole).toEqual([]);
    expect(answer.narrow).toEqual([]);
  });

  it('is the reading a hand edit’s warning makes', async () => {
    const moved: Row = { id: 'a', group: 'c1', day: 1, start: 700, end: 740, recurrence: 'ALL_WEEKS', from: null, to: null, fromPlacement: false };
    (loadRosters as jest.Mock).mockResolvedValue(ROSTERS);
    (readLunchYear as jest.Mock).mockResolvedValue({ placements: [], servings: [], countedByRow: new Map(), apart: new Set() });
    const { tx, asked } = transaction({ lessons: [moved], placements: [], posts: [], lunch: false, cap: null, rasts: [{ day: 1, start: 590 }] });
    noteAskingRast(tx, askedTimesOf([{ name: 'Rast', minGradeLevel: 4, maxGradeLevel: 6, dayOfWeek: 1, startTime: time(590), endTime: time(610), requiresLessonBefore: true }])!);
    const written = { id: 'a', dayOfWeek: 1, startTime: '11:40', endTime: '12:20', teacherId: null, coTeacherId: null, studentGroupId: 'c1', subjectId: 'sub', recurrence: 'ALL_WEEKS', startDate: null, endDate: null, extraGroupIds: [], studentIds: [] } as unknown as WrittenLesson;
    await rastBeforeWarnings(tx, user, YEAR, [written], new Map());
    expect(asked).toContain('masterLesson');
    for (const model of ['teachingRequirement', 'teachingBlock', 'availabilityConstraint', 'lunchSitting']) expect(asked).not.toContain(model);
  });

  it('asks nothing of the posts, the blocks, the closed hours, the meals or the teachers', async () => {
    const { school, written, from } = made(7);
    const { asked } = await both(school, written, from);
    for (const model of ['teachingRequirement', 'teachingBlock', 'availabilityConstraint', 'lunchSitting', 'teacherWorkRule', 'teacherEmployment']) expect(asked).not.toContain(model);
  });
});
