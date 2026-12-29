import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPrismaMock, createTxMock, testUser } from '../../test/utils/prisma-mock';
import { OptimizationProxyService } from './optimization-proxy.service';

/*
 * The request the generator really sends about each world of the board's oracle (common/__fixtures__/board-week-rules-cases.json): the same post, teacher and standing lessons as database
 * rows, built by the real builder (prepareSchedule), so that what optimization-engine/tests/test_board_week_rules_oracle.py asks the engine is what the gateway would ask it and not a
 * copy written by hand. The anonymous ids are new on every build and are numbered here by first appearance. BOARD_WEEK_RULES_WRITE=1 writes the fixture.
 */

const WORLDS = join(__dirname, '../common/__fixtures__/board-week-rules-cases.json');
const REQUESTS = join(__dirname, '../common/__fixtures__/board-week-rules-requests.json');

/** [day, start, end, weeks, of the post, the teacher: 0 not on it, 1 leads it, 2 co-teaches it] */
type Lock = [number, number, number, 'A' | 'O' | 'E', 0 | 1, 0 | 1 | 2];

interface World {
  maxPerDay: number | null;
  minDaysBetween: number | null;
  cap: number | null;
  days: number | null;
  minutes: number;
  locks: Lock[];
}

interface SentRequest {
  requirements: { lessonsPerWeek: number; minutesPerLesson: number; maxLessonsPerDay?: number; minDaysBetween?: number }[];
  teacherWorkRules: { maxTeachingMinutesPerDay: number | null }[];
  teacherDayLimits?: { maxTeachingDaysPerWeek: number }[];
}

const YEAR = 'aaaaaaaa-0000-4000-8000-000000000000';
const RECURRENCE = { A: 'ALL_WEEKS', O: 'ODD_WEEKS', E: 'EVEN_WEEKS' } as const;
const EVERY_WEEK = { recurrence: 'ALL_WEEKS', startDate: null, endDate: null };
const clock = (minutes: number): Date => new Date(Date.UTC(1970, 0, 1, 0, minutes));

/** The world's rows as the database would hand them to the builder: one post with the lesson left to lay, and its locked lessons beside it. */
function rowsOf(world: World) {
  const locks = world.locks.map(([dayOfWeek, start, end, weeks, ofPost, role], at) => ({
    id: `lock-${at}`,
    subjectId: ofPost ? 'maths' : 'other',
    studentGroupId: ofPost ? '7a' : `group-${at}`,
    teacherId: role === 1 ? 'anna' : 'bertil',
    coTeacherId: role === 2 ? 'anna' : null,
    roomId: null,
    dayOfWeek,
    startTime: clock(start),
    endTime: clock(end),
    recurrence: RECURRENCE[weeks],
    startDate: null,
    endDate: null,
    exemptFrom: [],
    extraGroups: [],
    participants: [],
    isLocked: true,
    isGenerated: false,
  }));
  // The post asks one lesson beyond the ones locked for it every week, each of those at its own length, so that one is left for the engine.
  const covered = world.locks.filter((lock) => lock[4] === 1 && lock[3] === 'A').map(([, start, end]) => end - start);
  const post = {
    id: 'post',
    subjectId: 'maths',
    studentGroupId: '7a',
    teacherId: 'anna',
    coTeacherId: null,
    lessonsPerWeek: 1 + covered.length,
    minutesPerLesson: Math.max(world.minutes, ...covered),
    lessonLengths: covered.length > 0 ? [world.minutes, ...covered] : [],
    minutesBefore: 0,
    minutesAfter: 0,
    ownDistribution: true,
    maxLessonsPerDay: world.maxPerDay,
    minDaysBetween: world.minDaysBetween,
    subject: { requiredRoomTypeId: null, name: 'Matematik', maxLessonsPerDay: null, minDaysBetween: null },
    ...EVERY_WEEK,
  };
  const groups = ['7a', ...locks.filter((lock) => lock.studentGroupId !== '7a').map((lock) => lock.studentGroupId)].map((id) => ({ id, gradeLevel: 7, kind: 'CLASS', name: id }));
  return { post, locks, groups };
}

async function requestOf(world: World): Promise<Record<string, unknown>> {
  const { post, locks, groups } = rowsOf(world);
  const tx = createTxMock();
  tx['teachingRequirement']!['findMany']!.mockResolvedValue([post]);
  tx['studentGroup']!['findMany']!.mockResolvedValue(groups);
  tx['room']!['findMany']!.mockResolvedValue([{ id: 'room', capacity: 30, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null }]);
  // The kept lessons are read with the preserved arms; every other read of the week's lessons finds none.
  tx['masterLesson']!['findMany']!.mockImplementation((query: { where?: { OR?: unknown } }) => Promise.resolve(query.where?.OR !== undefined ? locks : []));
  tx['teacherWorkRule']!['findMany']!.mockResolvedValue(
    world.cap === null ? [] : [{ id: 'rule', userId: 'anna', lunchMinutes: null, lunchStartTime: null, lunchEndTime: null, minDailyRestMinutes: null, maxTeachingMinutesPerDay: world.cap, preferredFreeDayOfWeek: null }],
  );
  tx['teacherEmployment']!['findMany']!.mockResolvedValue(
    world.days === null ? [] : [{ id: 'employment', userId: 'anna', maxTeachingDaysPerWeek: world.days, maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null }],
  );
  tx['academicYear']!['findUnique']!.mockResolvedValue({ startDate: new Date('2027-08-16T00:00:00.000Z'), endDate: new Date('2028-06-09T00:00:00.000Z') });

  const config = { getOrThrow: () => ({ url: 'http://engine', apiKey: 'k', timeoutMs: 1000 }) };
  const masters = { findConflicts: jest.fn().mockResolvedValue([]) };
  const proxy = new OptimizationProxyService(createPrismaMock(tx) as never, { post: jest.fn() } as never, config as never, masters as never);
  const prepared = await proxy.prepareSchedule(tx as never, YEAR, testUser());
  if (!prepared.ready) throw new Error('The world was refused before the engine.');
  return prepared.payload as unknown as Record<string, unknown>;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g;

/** The request with its ids numbered by first appearance. */
function numbered(request: Record<string, unknown>): Record<string, unknown> {
  const fixed = new Map<string, string>();
  const of = (id: string): string => {
    if (!fixed.has(id)) fixed.set(id, `00000000-0000-4000-8000-${String(fixed.size + 1).padStart(12, '0')}`);
    return fixed.get(id)!;
  };
  return JSON.parse(JSON.stringify(request).replace(UUID, of)) as Record<string, unknown>;
}

describe('the request about each world of the board’s oracle', () => {
  it('is what the engine’s oracle is asked', async () => {
    const worlds = (JSON.parse(readFileSync(WORLDS, 'utf8')) as { cases: World[] }).cases;
    const requests: Record<string, unknown>[] = [];
    for (const world of worlds) requests.push(numbered(await requestOf(world)));
    // One request to a line, so that a change to one is one line of the diff.
    const about =
      'The request the gateway builds about each world of board-week-rules-cases.json, anonymous ids numbered. Written by src/optimization/week-rules-request.engine.spec.ts (BOARD_WEEK_RULES_WRITE=1) and read by optimization-engine/tests/test_board_week_rules_oracle.py.';
    const written = `{"about":${JSON.stringify(about)},"requests":[\n${requests.map((request) => JSON.stringify(request)).join(',\n')}\n]}\n`;
    if (process.env.BOARD_WEEK_RULES_WRITE === '1') writeFileSync(REQUESTS, written);
    expect(readFileSync(REQUESTS, 'utf8')).toBe(written);
  });

  it('asks for one lesson, of the world’s own length, under the world’s own rules', () => {
    const { cases } = JSON.parse(readFileSync(WORLDS, 'utf8')) as { cases: World[] };
    const { requests } = JSON.parse(readFileSync(REQUESTS, 'utf8')) as { requests: SentRequest[] };
    expect(
      requests.map(({ requirements, teacherWorkRules, teacherDayLimits }) => ({
        lessons: requirements.map(({ lessonsPerWeek, minutesPerLesson }) => [lessonsPerWeek, minutesPerLesson]),
        maxPerDay: requirements[0]!.maxLessonsPerDay ?? null,
        minDaysBetween: requirements[0]!.minDaysBetween ?? null,
        cap: teacherWorkRules[0]?.maxTeachingMinutesPerDay ?? null,
        days: teacherDayLimits?.[0]?.maxTeachingDaysPerWeek ?? null,
      })),
    ).toEqual(cases.map(({ minutes, maxPerDay, minDaysBetween, cap, days }) => ({ lessons: [[1, minutes]], maxPerDay, minDaysBetween, cap, days })));
  });
});
