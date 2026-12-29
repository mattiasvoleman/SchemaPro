import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPrismaMock, createTxMock, testUser } from '../../test/utils/prisma-mock';
import { OptimizationProxyService } from '../optimization/optimization-proxy.service';
import { dayRulesFindings, lunchBreakFinding, readGateLessons, weekRulesFindings } from '../publication/publication-gates.reader';
import { SwapContext } from '../swaps/swap-context';
import { readSwapData } from '../swaps/swap-snapshot';
import type { SwapLesson } from '../swaps/swap-types';

/*
 * WHOSE rule is it (optimization-engine/tests/test_board_group_rules_oracle.py): a school with a teaching group of three classes and a class in halves, under the rast that asks a lesson before it,
 * Max lektioner per dag, the lunch break or one subject's ämnesfördelning. One set of database rows per world answers all three readers: the proxy that builds the generator's request, the board's snapshot and the check before publication. The engine is asked
 * with the proxy's request, so which groups the rule is asked of is nowhere read off the board's own code. BOARD_GROUP_RULES_WRITE=1 writes the requests.
 */

const WORLDS = join(__dirname, '__fixtures__/board-group-rules-cases.json');
const REQUESTS = join(__dirname, '__fixtures__/board-group-rules-requests.json');

interface World {
  halves: 'none' | 'empty' | 'placed';
  rasts: [number, number, number, number, boolean][];
  /** [weekday, start, end, group, extra class...]. */
  locks: Lock[];
  lay: [string, number];
  at: number;
  week: [string, number, number][];
  engine: number[];
  solved: [number, number, number, number][] | null;
  cap?: number;
  lunch?: [number, number, number];
  spread?: number;
  shared?: boolean;
}

type Lock = [number, number, number, string, ...string[]];

/** A group's own subject; in a world of the distribution every group reads one. */
const subjectOf = (world: World, group: string, post: number): string => (world.spread === undefined ? `subject-${group}-${post}` : 'subject-D');

const YEAR = 'aaaaaaaa-0000-4000-8000-000000000000';
const WEEKDAYS = [1, 2, 3, 4, 5];
const RANGE = { from: '2027-08-16', to: '2028-06-09' };
const clock = (minutes: number): Date => new Date(Date.UTC(1970, 0, 1, 0, minutes));

const HOME: Record<string, string[]> = { '6A': ['p1', 'p2'], '7A': ['p3', 'p4'], '7B': ['p5', 'p6', 'p7', 'p8'] };
/** The teaching group takes a pupil of each of 6A, 7A and 7B; 7B's halves hold nobody, or three of its four, so the teaching group's 7B pupil is in neither (class-halves.ts, part 2). */
const membersOf = (halves: World['halves']): Record<string, string[]> => ({ EV: ['p1', 'p3', 'p8'], ...(halves === 'placed' ? { '7B1': ['p5', 'p6'], '7B2': ['p7'] } : {}) });

const groupRows = (halves: World['halves']) => [
  ...[['6A', 6], ['7A', 7], ['7B', 7]].map(([id, gradeLevel]) => ({ id, name: id, kind: 'CLASS', gradeLevel, halfOfId: null, replacesSubjectId: null })),
  { id: 'EV', name: 'EV', kind: 'TEACHING_GROUP', gradeLevel: null, halfOfId: null, replacesSubjectId: null },
  // A half is made with its class's year (student-groups.service.ts).
  ...(halves === 'none' ? [] : ['7B1', '7B2'].map((id) => ({ id, name: id, kind: 'TEACHING_GROUP', gradeLevel: 7, halfOfId: '7B', replacesSubjectId: null }))),
];

type Where = { where?: Record<string, unknown> };
const listed = (filter: unknown): string[] => (typeof filter === 'string' ? [filter] : ((filter as { in?: string[] } | undefined)?.in ?? []));

/** The lessons of a week as their rows: [weekday, start, end, group]. */
function lessonRows(world: World, lessons: readonly Lock[]) {
  return lessons.map(([dayOfWeek, start, end, group, ...beside], at) => ({
    id: `lesson-${at}`,
    academicYearId: YEAR,
    subjectId: world.spread === undefined ? `subject-${group}` : 'subject-D',
    studentGroupId: group,
    teacherId: `teacher-${at}`,
    coTeacherId: null,
    roomId: null,
    dayOfWeek,
    startTime: clock(start),
    endTime: clock(end),
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    isLocked: true,
    isGenerated: false,
    isParked: false,
    fromPlacement: false,
    exemptFrom: [],
    extraGroups: beside.map((studentGroupId) => ({ studentGroupId, studentGroup: { name: studentGroupId, kind: 'CLASS', gradeLevel: null } })),
    participants: [],
    subject: { name: `Ämne ${group}` },
    studentGroup: { name: group },
    teacher: null,
    coTeacher: null,
    room: null,
    _count: { extraGroups: beside.length, participants: 0 },
  }));
}

/** The world as the database would hand it to any of the three readers. */
function databaseOf(world: World, lessons: readonly Lock[]) {
  const tx = createTxMock();
  const members = membersOf(world.halves);
  const homeOf = new Map(Object.entries(HOME).flatMap(([group, pupils]) => pupils.map((pupil) => [pupil, group] as const)));
  tx['studentGroup']!['findMany']!.mockImplementation(({ where }: Where = {}) =>
    Promise.resolve(groupRows(world.halves).filter((group) => (where?.['kind'] === undefined || group.kind === where['kind']) && (where?.['halfOfId'] !== null || group.halfOfId === null))),
  );
  if (world.cap !== undefined || world.lunch) {
    const [from, to, minutes] = world.lunch ?? [];
    tx['lunchSetting']!['findUnique']!.mockResolvedValue({
      lunchEnabled: world.lunch !== undefined,
      lunchStartTime: from === undefined ? null : clock(from),
      lunchEndTime: to === undefined ? null : clock(to),
      lunchMinutes: minutes ?? null,
      diningSeats: null,
      maxLessonsPerDayPerGroup: world.cap ?? null,
    });
  }
  tx['user']!['findMany']!.mockImplementation(({ where }: Where) => {
    const classes = where?.['studentGroupId'] === undefined ? null : listed(where['studentGroupId']);
    const ids = where?.['id'] === undefined ? null : listed(where['id']);
    if (!classes && !ids) return Promise.resolve([]);
    return Promise.resolve([...homeOf].filter(([pupil, group]) => (classes ? classes.includes(group) : ids!.includes(pupil))).map(([id, studentGroupId]) => ({ id, studentGroupId })));
  });
  tx['studentGroupMember']!['findMany']!.mockImplementation(({ where }: Where) => {
    const groups = listed(where?.['studentGroupId']);
    return Promise.resolve(groups.flatMap((studentGroupId) => (members[studentGroupId] ?? []).map((studentId) => ({ studentId, studentGroupId }))));
  });
  tx['rast']!['findMany']!.mockResolvedValue(
    world.rasts.map(([minGradeLevel, maxGradeLevel, start, end, requiresLessonBefore], at) => ({ name: `Rast ${at + 1}`, minGradeLevel, maxGradeLevel, dayOfWeek: null, startTime: clock(start), endTime: clock(end), requiresLessonBefore })),
  );
  const rows = lessonRows(world, lessons);
  // The week's lessons are all locked and none has dates: a read of the unlocked, the machine-laid or the dated ones finds none, and a read of one weekday that day's.
  tx['masterLesson']!['findMany']!.mockImplementation(({ where }: Where) => {
    if (where?.['NOT'] !== undefined || where?.['isLocked'] === false || where?.['isGenerated'] === true || JSON.stringify(where?.['AND'] ?? '').includes('startDate')) return Promise.resolve([]);
    const asked = where?.['dayOfWeek'] as number | { in: number[] } | undefined;
    const days = asked === undefined ? null : typeof asked === 'number' ? [asked] : asked.in;
    return Promise.resolve(days ? rows.filter((row) => days.includes(row.dayOfWeek)) : rows);
  });
  tx['academicYear']!['findUnique']!.mockResolvedValue({ gradeNumbering: 'NIOARIG', startDate: new Date(`${RANGE.from}T00:00:00.000Z`), endDate: new Date(`${RANGE.to}T00:00:00.000Z`), isActive: true, predecessorId: null });
  // Where a post's locked lessons are of its subject (the distribution), they are lessons of its week: the post to lay has one more than them.
  const locked = world.spread === undefined ? 0 : world.locks.filter(([, , , ...of]) => of.includes(world.lay[0])).length;
  const posts = [[world.lay[0], 1 + locked, world.lay[1]] as const, ...world.week].map(([group, lessonsPerWeek, minutesPerLesson], at) => ({
    id: `post-${at}`,
    subjectId: subjectOf(world, group, at),
    studentGroupId: group,
    teacherId: `post-teacher-${at}`,
    coTeacherId: null,
    lessonsPerWeek,
    minutesPerLesson,
    lessonLengths: [],
    minutesBefore: 0,
    minutesAfter: 0,
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    subject: { requiredRoomTypeId: null, name: `Ämne ${group}`, maxLessonsPerDay: world.spread ?? null, minDaysBetween: null },
  }));
  tx['teachingRequirement']!['findMany']!.mockResolvedValue(posts);
  tx['room']!['findMany']!.mockResolvedValue(Array.from({ length: 8 }, (_, at) => ({ id: `room-${at}`, capacity: 30, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null })));
  return tx;
}

async function requestOf(world: World): Promise<Record<string, unknown>> {
  const tx = databaseOf(world, world.locks);
  const config = { getOrThrow: () => ({ url: 'http://engine', apiKey: 'k', timeoutMs: 1000 }) };
  const masters = { findConflicts: jest.fn().mockResolvedValue([]) };
  const proxy = new OptimizationProxyService(createPrismaMock(tx) as never, { post: jest.fn() } as never, config as never, masters as never);
  const prepared = await proxy.prepareSchedule(tx as never, YEAR, testUser());
  if (!prepared.ready) throw new Error(`The world was refused before the engine: ${JSON.stringify(prepared)}`);
  // As the call to the engine puts it together: the school's rules travel beside the payload (optimizeSchedule's `effectiveRules`).
  return { ...prepared.payload, ...(prepared.storedRules ? { rules: prepared.storedRules } : {}) } as unknown as Record<string, unknown>;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g;

/** The request with its ids numbered by first appearance: they are new on every build. */
function numbered(request: Record<string, unknown>): string {
  const fixed = new Map<string, string>();
  return JSON.stringify(request).replace(UUID, (id) => fixed.get(id) ?? fixed.set(id, `00000000-0000-4000-8000-${String(fixed.size + 1).padStart(12, '0')}`).get(id)!);
}

/** The weekdays the board's proposals let the one lesson lie on at the world's hour, by the four rules of a day. */
async function boardAllows(world: World): Promise<number[]> {
  const context = new SwapContext(await readSwapData(databaseOf(world, world.locks) as never, testUser(), YEAR));
  const [group, minutes] = world.lay;
  const lesson = (dayOfWeek: number): SwapLesson => ({
    id: 'new',
    subjectId: subjectOf(world, group, 0),
    subjectName: '',
    studentGroupId: group,
    groupName: group,
    teacherId: 'post-teacher-0',
    coTeacherId: null,
    roomId: null,
    dayOfWeek,
    startMinutes: world.at,
    endMinutes: world.at + minutes,
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    isLocked: false,
    isGenerated: false,
    extraGroupIds: [],
    studentIds: [],
  });
  return WEEKDAYS.filter((dayOfWeek) => {
    const landings = [{ lesson: lesson(dayOfWeek), to: { dayOfWeek, startMinutes: world.at, endMinutes: world.at + minutes } }];
    return (
      context.rastBeforeLost(landings, new Set()) === null &&
      context.dayCapPassedBy(landings, new Set()).length === 0 &&
      !context.lunchBreakBroken(landings, new Set()) &&
      context.weekRulesPassedBy(landings, new Set()) === null
    );
  });
}

/** The posts' rules as weekRulesFindings reads them: the subject's cap a day on each class or group that has a post of it, and no teacher with a rule of their day. */
function withPostRules(world: World, tx: ReturnType<typeof databaseOf>) {
  const groups = world.spread === undefined ? [] : [...new Set([world.lay[0], ...world.week.map(([group]) => group)])];
  const rows = groups.map((studentGroupId) => ({
    studentGroupId,
    subjectId: 'subject-D',
    ownDistribution: false,
    maxLessonsPerDay: null,
    minDaysBetween: null,
    subjectMaxLessonsPerDay: world.spread,
    subjectMinDaysBetween: null,
  }));
  tx.$queryRaw.mockImplementation(((strings: TemplateStringsArray) => Promise.resolve(strings.join('').includes('"TeachingRequirements" r') ? rows : [])) as never);
  return tx;
}

/** What the check before publication says of a week, about the four rules. */
async function checked(world: World, lessons: readonly Lock[]): Promise<string[]> {
  const user = testUser();
  const posted = withPostRules(world, databaseOf(world, lessons)) as never;
  const findings = [
    ...(await dayRulesFindings(databaseOf(world, lessons) as never, user, YEAR, user.schoolId!, RANGE)),
    await lunchBreakFinding(databaseOf(world, lessons) as never, user, YEAR, user.schoolId!, RANGE),
    ...(await weekRulesFindings(posted, YEAR, await readGateLessons(posted, YEAR), RANGE)),
  ];
  const asked = ['PUB_RAST_BEFORE', 'PUB_DAY_CAP', 'PUB_LUNCH_BREAK', 'PUB_DISTRIBUTION'];
  return findings.filter((finding) => asked.includes(finding.code)).flatMap((finding) => (finding.entries ?? []).map((entry) => `${finding.code} ${entry.label}`));
}

const worlds = (): World[] => (JSON.parse(readFileSync(WORLDS, 'utf8')) as { cases: World[] }).cases;

describe('the request about each school of the teaching groups’ oracle', () => {
  it('is what the engine is asked', async () => {
    const built: string[] = [];
    for (const world of worlds()) built.push(numbered(await requestOf(world)));
    const about = 'The request the gateway builds about each world of board-group-rules-cases.json, anonymous ids numbered. Written by src/calendar/board-group-rules.engine.spec.ts (BOARD_GROUP_RULES_WRITE=1).';
    const written = `{"about":${JSON.stringify(about)},"requests":[\n${built.join(',\n')}\n]}\n`;
    if (process.env.BOARD_GROUP_RULES_WRITE === '1') writeFileSync(REQUESTS, written);
    expect(existsSync(REQUESTS) ? readFileSync(REQUESTS, 'utf8') : '').toBe(written);
  });

  it('asks the rule of the classes alone, and pairs a half with its class whether or not it holds anyone', () => {
    const { requests } = JSON.parse(readFileSync(REQUESTS, 'utf8')) as { requests: { groups: unknown[]; groupConflicts: unknown[] }[] };
    const expected = worlds().map((world) => {
      const taught = new Set([world.lay[0], ...world.week.map(([group]) => group), ...world.locks.flatMap(([, , , ...of]) => of)]);
      // The classes at school: by a lesson of their own, of a half, or of the teaching group their pupils sit in.
      const classes = [['6A', 'EV'], ['7A', 'EV'], ['7B', '7B1', '7B2', 'EV']].filter((groups) => groups.some((group) => taught.has(group))).length;
      // The teaching group with each of its three classes; each half that has a lesson with 7B, and with the teaching group of its class's unplaced pupil.
      const pairs = (taught.has('EV') ? 3 : 0) + ['7B1', '7B2'].filter((half) => taught.has(half)).length * (taught.has('EV') ? 2 : 1);
      return [classes, pairs];
    });
    expect(requests.map((request) => [request.groups.length, request.groupConflicts.length])).toEqual(expected);
  });
});

describe('the board, the check before publication and the engine, about whom a rule of a day is asked of', () => {
  it('takes every day the engine takes, and no other where the standing week misses nothing', async () => {
    const wrong: unknown[] = [];
    let alike = 0;
    for (const [at, world] of worlds().entries()) {
      const board = await boardAllows(world);
      const whole = (await checked(world, world.locks)).length === 0;
      if (whole) alike += 1;
      if (world.engine.some((day) => !board.includes(day)) || (whole && board.length !== world.engine.length)) wrong.push({ at, engine: world.engine, board });
    }
    expect(wrong).toEqual([]);
    expect(alike).toBeGreaterThan(worlds().length / 3);
  });

  it('says before publication something of the lesson on a day the engine refuses, and nothing on one it takes, where the standing week misses nothing', async () => {
    const wrong: unknown[] = [];
    let refused = 0;
    for (const [at, world] of worlds().entries()) {
      if ((await checked(world, world.locks)).length > 0) continue;
      const [group, minutes] = world.lay;
      for (const day of WEEKDAYS) {
        const rows = await checked(world, [...world.locks, [day, world.at, world.at + minutes, group]]);
        const taken = world.engine.includes(day);
        if (!taken) refused += 1;
        if (taken !== (rows.length === 0)) wrong.push({ at, day, engine: taken, rows });
      }
    }
    expect(wrong).toEqual([]);
    expect(refused).toBeGreaterThan(worlds().length);
  });

  it('finds nothing before publication in a week the engine laid', async () => {
    const found: unknown[] = [];
    let weeks = 0;
    for (const [at, world] of worlds().entries()) {
      if (!world.solved) continue;
      weeks += 1;
      const rows = await checked(world, [...world.locks, ...world.solved.map(([day, start, end, post]): Lock => [day, start, end, world.week[post]![0]])]);
      if (rows.length > 0) found.push({ at, rows });
    }
    expect(found).toEqual([]);
    expect(weeks).toBeGreaterThan(worlds().length / 2);
  });
});
