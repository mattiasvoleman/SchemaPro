import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPrismaMock, createTxMock, testUser } from '../../test/utils/prisma-mock';
import { OptimizationProxyService } from './optimization-proxy.service';

/*
 * The request the generator really sends about each world of the board's oracle of lunch and rest (common/__fixtures__/board-teacher-times-cases.json): the teacher, their standing lessons,
 * their work rule and reservations as database rows, built by the real builder (prepareSchedule), so that what optimization-engine/tests/test_board_teacher_times_oracle.py asks the engine is
 * what the gateway would ask it. The anonymous ids are new on every build and are numbered here by first appearance. BOARD_TEACHER_TIMES_WRITE=1 writes the fixture.
 */

const WORLDS = join(__dirname, '../common/__fixtures__/board-teacher-times-cases.json');
const REQUESTS = join(__dirname, '../common/__fixtures__/board-teacher-times-requests.json');

interface World {
  /** [window start, window end, minutes] */
  lunch: [number, number, number] | null;
  rest: number | null;
  minutes: number;
  /** [day, start, end, weeks] */
  locks: Array<[number, number, number, 'A' | 'O' | 'E']>;
  /** [day, start, end] */
  reserved: Array<[number, number, number]>;
}

const YEAR = 'aaaaaaaa-0000-4000-8000-000000000000';
const RECURRENCE = { A: 'ALL_WEEKS', O: 'ODD_WEEKS', E: 'EVEN_WEEKS' } as const;
const EVERY_WEEK = { recurrence: 'ALL_WEEKS', startDate: null, endDate: null };
const clock = (minutes: number): Date => new Date(Date.UTC(1970, 0, 1, 0, minutes));

/** The world's rows as the database would hand them to the builder: one post with the lesson to lay, and the teacher's lessons beside it, each of its own class. */
function rowsOf(world: World) {
  const locks = world.locks.map(([dayOfWeek, start, end, weeks], at) => ({
    id: `lock-${at}`,
    subjectId: 'other',
    studentGroupId: `group-${at}`,
    teacherId: 'anna',
    coTeacherId: null,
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
  const post = {
    id: 'post',
    subjectId: 'maths',
    studentGroupId: '7a',
    teacherId: 'anna',
    coTeacherId: null,
    lessonsPerWeek: 1,
    minutesPerLesson: world.minutes,
    lessonLengths: [],
    minutesBefore: 0,
    minutesAfter: 0,
    ownDistribution: false,
    maxLessonsPerDay: null,
    minDaysBetween: null,
    subject: { requiredRoomTypeId: null, name: 'Matematik', maxLessonsPerDay: null, minDaysBetween: null },
    ...EVERY_WEEK,
  };
  const groups = ['7a', ...locks.map((lock) => lock.studentGroupId)].map((id) => ({ id, gradeLevel: 7, kind: 'CLASS', name: id }));
  const reserved = world.reserved.map(([dayOfWeek, start, end], at) => ({
    id: `reserved-${at}`,
    resourceType: 'TEACHER',
    userId: 'anna',
    roomId: null,
    studentGroupId: null,
    minGradeLevel: null,
    maxGradeLevel: null,
    dayOfWeek,
    date: null,
    startTime: clock(start),
    endTime: clock(end),
    type: 'UNAVAILABLE',
  }));
  return { post, locks, groups, reserved };
}

async function requestOf(world: World): Promise<Record<string, unknown>> {
  const { post, locks, groups, reserved } = rowsOf(world);
  const tx = createTxMock();
  tx['teachingRequirement']!['findMany']!.mockResolvedValue([post]);
  tx['studentGroup']!['findMany']!.mockResolvedValue(groups);
  tx['room']!['findMany']!.mockResolvedValue([{ id: 'room', capacity: 30, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null }]);
  // The kept lessons are read with the preserved arms; every other read of the week's lessons finds none.
  tx['masterLesson']!['findMany']!.mockImplementation((query: { where?: { OR?: unknown } }) => Promise.resolve(query.where?.OR !== undefined ? locks : []));
  tx['availabilityConstraint']!['findMany']!.mockResolvedValue(reserved);
  tx['teacherWorkRule']!['findMany']!.mockResolvedValue([
    {
      id: 'rule',
      userId: 'anna',
      lunchMinutes: world.lunch?.[2] ?? null,
      lunchStartTime: world.lunch === null ? null : clock(world.lunch[0]),
      lunchEndTime: world.lunch === null ? null : clock(world.lunch[1]),
      minDailyRestMinutes: world.rest,
      maxTeachingMinutesPerDay: null,
      preferredFreeDayOfWeek: null,
    },
  ]);
  tx['teacherEmployment']!['findMany']!.mockResolvedValue([]);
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

describe('the request about each world of the board’s oracle of lunch and rest', () => {
  it('is what the engine’s oracle is asked', async () => {
    const worlds = (JSON.parse(readFileSync(WORLDS, 'utf8')) as { cases: World[] }).cases;
    const requests: Record<string, unknown>[] = [];
    for (const world of worlds) requests.push(numbered(await requestOf(world)));
    // One request to a line, so that a change to one is one line of the diff.
    const about =
      'The request the gateway builds about each world of board-teacher-times-cases.json, anonymous ids numbered. Written by src/optimization/teacher-times-request.engine.spec.ts (BOARD_TEACHER_TIMES_WRITE=1) and read by optimization-engine/tests/test_board_teacher_times_oracle.py.';
    const written = `{"about":${JSON.stringify(about)},"requests":[\n${requests.map((request) => JSON.stringify(request)).join(',\n')}\n]}\n`;
    if (process.env.BOARD_TEACHER_TIMES_WRITE === '1') writeFileSync(REQUESTS, written);
    expect(readFileSync(REQUESTS, 'utf8')).toBe(written);
  });
});
