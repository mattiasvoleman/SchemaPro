import { ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createPrismaMock, createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import type { LessonSplitService } from '../calendar/lesson-split.service';
import type { MasterLessonsService } from '../calendar/master-lessons.service';
import type { ScheduleVersionsService } from '../calendar/schedule-versions.service';
import { schoolTimezone } from '../cover/cover-context';
import type { PrismaService } from '../database/prisma.service';
import { yearHasRunningFirstSchedule } from '../first-schedule/first-schedule.running';
import type { NotificationsService } from '../notifications/notifications.service';
import { abandonedAt } from '../optimization/generate-runs';
import { lockYearForRegeneration, SCHEDULE_BUSY } from '../optimization/regeneration-lock';
import { mustAsk, readDirectReachFacts } from '../publication/direct-reach';
import { publishModeOf } from '../publication/publish-mode';
import { handoverHash } from './handover-hash';
import { TeacherHandoverJobService, HANDOVER_HEARTBEAT_MS, HANDOVER_VERSION_NAME } from './teacher-handover.job';
import { enterStep, RunGone, StepRefused } from './teacher-handover.run';
import type { HandoverPreview, TeacherHandoverService } from './teacher-handover.service';
import { writeStep } from './teacher-handover.step';
import { rowsAwaitingPublication } from './teacher-handover.published';
import type { TeacherHandoverSweep } from './teacher-handover.sweep';
import { stepsToUndo, undoRemainingPosts, undoStep } from './teacher-handover.undo';

jest.mock('../cover/cover-context', () => ({ ...jest.requireActual('../cover/cover-context'), schoolTimezone: jest.fn() }));
jest.mock('../first-schedule/first-schedule.running', () => ({ ...jest.requireActual('../first-schedule/first-schedule.running'), yearHasRunningFirstSchedule: jest.fn() }));
jest.mock('../optimization/generate-runs', () => ({ ...jest.requireActual('../optimization/generate-runs'), abandonedAt: jest.fn() }));
jest.mock('../optimization/regeneration-lock', () => ({ ...jest.requireActual('../optimization/regeneration-lock'), lockYearForRegeneration: jest.fn() }));
jest.mock('../publication/direct-reach', () => ({ ...jest.requireActual('../publication/direct-reach'), readDirectReachFacts: jest.fn(), mustAsk: jest.fn() }));
jest.mock('../publication/publish-mode', () => ({ ...jest.requireActual('../publication/publish-mode'), publishModeOf: jest.fn() }));
jest.mock('./teacher-handover.published', () => ({ rowsAwaitingPublication: jest.fn() }));
jest.mock('./teacher-handover.run', () => ({ ...jest.requireActual('./teacher-handover.run'), enterStep: jest.fn() }));
jest.mock('./teacher-handover.step', () => ({ ...jest.requireActual('./teacher-handover.step'), writeStep: jest.fn() }));
jest.mock('./teacher-handover.undo', () => ({ stepsToUndo: jest.fn(), undoStep: jest.fn(), undoRemainingPosts: jest.fn() }));

const SCHOOL = '00000000-0000-4000-8000-00000000000a';
const ADMIN = '00000000-0000-4000-8000-00000000000b';
const FROM = '00000000-0000-4000-8000-000000000001';
const TO = '00000000-0000-4000-8000-000000000002';
const YEAR = '00000000-0000-4000-8000-000000000010';
const RUN = '00000000-0000-4000-8000-000000000099';
const POST = '00000000-0000-4000-8000-000000000021';
const LESSON = '00000000-0000-4000-8000-000000000031';

const user = { authId: 'a', userId: ADMIN, schoolId: SCHOOL, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'WEB' } as AuthenticatedUser;
const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);

const preview = (over: Record<string, unknown> = {}): HandoverPreview =>
  ({
    hash: 'x',
    fromDate: '2027-01-11',
    mode: 'DIRECT',
    fromTeacher: { id: FROM },
    toTeacher: { id: TO },
    canRun: true,
    posts: [{ requirementId: POST, status: 'GOES', selected: true, roles: ['LEAD'], successorRoles: [], groupName: '7A', subjectName: 'Matematik' }],
    lessons: [{ lessonId: LESSON, status: 'GOES', selected: true, cut: false, cutFrom: null }],
    duties: [],
    shifts: [],
    classes: [],
    exams: [],
    summary: { duties: 0, shifts: 0, classes: 0, exams: 0 },
    calendar: { manual: 0 },
    ...over,
  }) as unknown as HandoverPreview;

const runRow = (over: Record<string, unknown> = {}) => ({
  id: RUN,
  schoolId: SCHOOL,
  academicYearId: YEAR,
  status: 'DONE',
  attempt: 1,
  fromTeacherId: FROM,
  toTeacherId: TO,
  fromDate: day('2027-01-11'),
  selection: { groups: [{ posts: [POST], lessons: [] }], hand: false },
  total: 1,
  done: 1,
  versionId: null,
  errorCode: null,
  error: null,
  errorParams: null,
  createdAt: new Date('2027-01-05T08:00:00Z'),
  finishedAt: new Date(),
  undoneAt: null,
  undoStartedAt: null,
  leaseUntil: new Date(Date.now() + 60_000),
  ...over,
});

interface Built {
  tx: TxMock;
  jobs: TeacherHandoverJobService;
  readIn: jest.Mock;
  notify: jest.Mock;
  snapshot: jest.Mock;
  sweep: jest.Mock;
}

function build(): Built {
  const tx = createTxMock();
  const prisma = createPrismaMock(tx) as unknown as PrismaService;
  const readIn = jest.fn(async () => preview());
  const notify = jest.fn(async () => 2);
  const snapshot = jest.fn(async () => ({ id: 'version' }));
  const sweep = jest.fn(async () => 0);
  const jobs = new TeacherHandoverJobService(
    prisma,
    { readIn } as unknown as TeacherHandoverService,
    {} as MasterLessonsService,
    {} as LessonSplitService,
    { snapshotInTransaction: snapshot } as unknown as ScheduleVersionsService,
    { notifyUsers: notify, recipientsPerLesson: jest.fn(async () => []) } as unknown as NotificationsService,
    { sweep } as unknown as TeacherHandoverSweep,
  );
  tx['academicYear']!['findUnique']!.mockResolvedValue({ id: YEAR });
  tx['teacherHandover']!['count']!.mockResolvedValue(0);
  tx['teacherHandover']!['create']!.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => runRow({ ...data, id: RUN, attempt: 1, status: 'PENDING', versionId: null }));
  tx['teacherHandover']!['findUnique']!.mockResolvedValue({ attempt: 1, versionId: null });
  tx['teacherHandover']!['updateMany']!.mockResolvedValue({ count: 1 });
  tx['teachingRequirement']!['findMany']!.mockResolvedValue([{ id: POST, studentGroupId: 'g', subjectId: 's', subject: { name: 'Matematik' }, studentGroup: { name: '7A' } }]);
  tx['teachingRequirement']!['findUnique']!.mockResolvedValue({ subject: { name: 'Matematik' }, studentGroup: { name: '7A' } });
  tx['masterLesson']!['findMany']!.mockResolvedValue([{ id: LESSON, studentGroupId: 'g', subjectId: 's', extraGroups: [], dayOfWeek: 2, startTime: new Date('1970-01-01T08:00:00Z'), subject: { name: 'Matematik' }, studentGroup: { name: '7A' } }]);
  tx['teacherHandoverPost']!['findFirst']!.mockResolvedValue(null);
  tx['user']!['findUnique']!.mockResolvedValue({ isActive: true });
  tx.$executeRaw = jest.fn().mockResolvedValue(1) as never;
  return { tx, jobs, readIn, notify, snapshot, sweep };
}

/** The run's items, answered by the kind they are asked for. */
const itemsOf =
  (items: ReadonlyArray<Record<string, unknown>>) =>
  async ({ where }: { where: { kind?: string | { in: string[] } } }) =>
    items.filter((item) => where.kind === undefined || (typeof where.kind === 'string' ? item['kind'] === where.kind : where.kind.in.includes(item['kind'] as string)));

/** Until the background task has ended. */
async function settled(jobs: TeacherHandoverJobService): Promise<void> {
  for (const until = Date.now() + 10_000; jobs.running.length > 0; ) {
    if (Date.now() > until) throw new Error('the run did not end');
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const startBody = (over: Record<string, unknown> = {}) => ({ academicYearId: YEAR, fromTeacherId: FROM, toTeacherId: TO, fromDate: '2027-01-11', hash: handoverHash(preview()), ...over }) as never;

const codeOf = async (body: () => Promise<unknown>): Promise<string | undefined> => {
  const error = await body().then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HttpException);
  return ((error as HttpException).getResponse() as { code?: string }).code;
};

/** The updates of the run's row the task made, by status. */
const ended = (tx: TxMock): unknown[] => tx['teacherHandover']!['updateMany']!.mock.calls.map((call) => call[0]!.data).filter((data: { status?: string }) => data.status !== undefined);

const writes = writeStep as jest.Mock;

beforeEach(() => {
  jest.resetAllMocks();
  (schoolTimezone as jest.Mock).mockResolvedValue('Europe/Stockholm');
  (yearHasRunningFirstSchedule as jest.Mock).mockResolvedValue(false);
  (abandonedAt as jest.Mock).mockReturnValue(new Date());
  (publishModeOf as jest.Mock).mockResolvedValue('DIRECT');
  (mustAsk as jest.Mock).mockReturnValue(false);
  (readDirectReachFacts as jest.Mock).mockResolvedValue(null);
  writes.mockResolvedValue({ told: new Set(['p1']) });
  (stepsToUndo as jest.Mock).mockResolvedValue([0]);
  (undoStep as jest.Mock).mockResolvedValue({ told: new Set() });
  (undoRemainingPosts as jest.Mock).mockResolvedValue(undefined);
  (enterStep as jest.Mock).mockResolvedValue('DIRECT');
});

describe('start', () => {
  it('runs Pröva’s read under the year’s lock, inserts the run and works it to DONE', async () => {
    const { tx, jobs, notify, snapshot, sweep, readIn } = build();
    tx['teacherHandoverItem']!['findMany']!.mockImplementation(itemsOf([{ kind: 'POST', refId: POST, newRefId: null, wrote: { g: 0 } }]));
    tx['user']!['findMany']!.mockResolvedValue([{ id: FROM }, { id: TO }]);
    tx['teacherDuty']!['count']!.mockResolvedValue(2);
    tx['supervisionShift']!['count']!.mockResolvedValue(1);
    tx['classTeacherAppointment']!['count']!.mockResolvedValue(1);
    tx['examInvigilator']!['findMany']!.mockResolvedValue([{ examId: 'e1', sitting: { bookingId: null } }]);

    const answer = await jobs.start(startBody(), user);
    expect(answer).toEqual({ runId: RUN, staying: { duties: 2, shifts: 1, classes: 1, exams: 1 } });
    await settled(jobs);

    expect(sweep).toHaveBeenCalledTimes(1);
    expect(lockYearForRegeneration).toHaveBeenCalledWith(tx, YEAR, SCHEDULE_BUSY);
    expect(readIn).toHaveBeenCalledTimes(1);
    expect(tx['teacherHandover']!['create']!.mock.calls[0]![0].data).toMatchObject({ total: 2, selection: { groups: [{ posts: [POST], lessons: [LESSON] }], hand: true }, drivenBy: [ADMIN] });
    expect(snapshot).toHaveBeenCalledWith(tx, YEAR, HANDOVER_VERSION_NAME, user);
    // The group, then the rows the leaving teacher was put on by hand: the whole tjänst goes.
    expect(writes.mock.calls.map((call) => call[3])).toEqual([0, 1]);
    expect(ended(tx)).toEqual([expect.objectContaining({ status: 'DONE' })]);
    // One notice to the two teachers, keyed by the run, the direction and the attempt.
    expect(notify).toHaveBeenCalledWith(tx, expect.objectContaining({ userIds: [FROM, TO], idempotencyKey: `teacher-handover:${RUN}:HANDOVER:1`, meta: expect.objectContaining({ subjectName: 'Matematik', direction: 'HANDOVER' }) }));
  });

  it.each<[string, (b: Built) => void, string]>([
    ['another handover is going', ({ tx }) => tx['teacherHandover']!['count']!.mockResolvedValue(1), 'TEACHER_HANDOVER_ACTIVE'],
    ['Generera is running', ({ tx }) => (tx['optimizationJob']!['findMany']!.mockResolvedValue([{}]), (abandonedAt as jest.Mock).mockReturnValue(null)), 'TEACHER_HANDOVER_GENERATE_RUNNING'],
    ['a candidate run is alive', ({ tx }) => tx['scheduleCandidateRun']!['findMany']!.mockResolvedValue([{ heartbeatAt: new Date(), leaseSeconds: 60 }]), 'TEACHER_HANDOVER_GENERATE_RUNNING'],
    ['Lägg ett första schema is running', () => (yearHasRunningFirstSchedule as jest.Mock).mockResolvedValue(true), 'FIRST_SCHEDULE_RUNNING'],
    ['the answer has changed since it was tried', ({ readIn }) => readIn.mockResolvedValue(preview({ mode: 'DRAFT' })), 'TEACHER_HANDOVER_CHANGED'],
    ['the reach of the published calendar is unanswered', () => ((mustAsk as jest.Mock).mockReturnValue(true), (readDirectReachFacts as jest.Mock).mockResolvedValue({ year: {}, rows: 1 })), 'DIRECT_REACH_UNANSWERED'],
  ])('is refused when %s', async (_name, arrange, code) => {
    const built = build();
    arrange(built);
    expect(await codeOf(() => built.jobs.start(startBody(), user))).toBe(code);
    expect(built.tx['teacherHandover']!['create']).not.toHaveBeenCalled();
    expect(built.jobs.running).toEqual([]);
  });

  it('is refused when Pröva says it cannot run', async () => {
    const { tx, jobs, readIn } = build();
    readIn.mockResolvedValue(preview({ canRun: false }));
    expect(await codeOf(() => jobs.start(startBody({ hash: handoverHash(preview({ canRun: false })) }), user))).toBe('TEACHER_HANDOVER_CANNOT_RUN');
    expect(tx['teacherHandover']!['create']).not.toHaveBeenCalled();
  });

  it('gives the last step what is chosen and goes, the things that cannot among it, and none that is over', async () => {
    const over = {
      duties: [{ dutyId: 'd1', selected: true, action: 'SPLIT' }, { dutyId: 'd2', selected: true, action: 'ENDED' }, { dutyId: 'd3', selected: false, action: 'MOVE' }],
      shifts: [{ shiftId: 's1', selected: true, action: 'MOVE', blocked: 'BOARD_DECISION' }],
      classes: [{ groupId: 'c1', selected: true }, { groupId: 'c2', selected: false }],
      exams: [{ examId: 'e1', selected: true, status: 'GOES' }, { examId: 'e2', selected: true, status: 'LEFT' }, { examId: 'e3', selected: true, status: 'ENDED' }],
      summary: { duties: 1, shifts: 0, classes: 1, exams: 1 },
    };
    const { jobs, readIn, tx } = build();
    readIn.mockResolvedValue(preview(over));
    tx['teacherHandoverItem']!['findMany']!.mockResolvedValue([]);
    await jobs.start(startBody({ hash: handoverHash(preview(over)) }), user);
    await settled(jobs);
    const data = tx['teacherHandover']!['create']!.mock.calls[0]![0].data;
    expect(data.selection.rest).toEqual({ duties: ['d1'], shifts: ['s1'], classes: ['c1'], exams: ['e1', 'e2'] });
    // The group, the rows put on by hand, and the rest.
    expect(data.total).toBe(3);
    expect(writes.mock.calls.map((call) => call[3])).toEqual([0, 1, 2]);
  });

  it('runs for the last step alone, and not when nothing of it would be written', async () => {
    const only = { posts: [], lessons: [], summary: { duties: 1, shifts: 0, classes: 0, exams: 0 }, duties: [{ dutyId: 'd1', selected: true, action: 'MOVE' }] };
    const first = build();
    first.readIn.mockResolvedValue(preview(only));
    first.tx['teachingRequirement']!['findMany']!.mockResolvedValue([]);
    first.tx['masterLesson']!['findMany']!.mockResolvedValue([]);
    first.tx['teacherHandoverItem']!['findMany']!.mockResolvedValue([]);
    await first.jobs.start(startBody({ hash: handoverHash(preview(only)) }), user);
    await settled(first.jobs);
    // No post goes, and the whole tjänst does: the rows put on by hand are looked at before the rest.
    expect(first.tx['teacherHandover']!['create']!.mock.calls[0]![0].data).toMatchObject({ total: 2, selection: { groups: [], hand: true, rest: { duties: ['d1'], shifts: [], classes: [], exams: [] } } });

    const stopped = { ...only, summary: { duties: 0, shifts: 0, classes: 0, exams: 0 }, duties: [], shifts: [{ shiftId: 's1', selected: true, action: 'MOVE', blocked: 'BOARD_DECISION' }] };
    const second = build();
    second.readIn.mockResolvedValue(preview(stopped));
    second.tx['teachingRequirement']!['findMany']!.mockResolvedValue([]);
    second.tx['masterLesson']!['findMany']!.mockResolvedValue([]);
    expect(await codeOf(() => second.jobs.start(startBody({ hash: handoverHash(preview(stopped)) }), user))).toBe('TEACHER_HANDOVER_NOTHING_CHOSEN');
  });

  it('is refused for a chosen post that is not of the year, and when there is nothing to hand over', async () => {
    const first = build();
    first.tx['teachingRequirement']!['findMany']!.mockResolvedValue([]);
    expect(await codeOf(() => first.jobs.start(startBody(), user))).toBe('TEACHER_HANDOVER_OTHER_YEAR');

    const empty = { posts: [], lessons: [] };
    const second = build();
    second.readIn.mockResolvedValue(preview(empty));
    second.tx['teachingRequirement']!['findMany']!.mockResolvedValue([]);
    second.tx['masterLesson']!['findMany']!.mockResolvedValue([]);
    expect(await codeOf(() => second.jobs.start(startBody({ hash: handoverHash(preview(empty)) }), user))).toBe('TEACHER_HANDOVER_NOTHING_CHOSEN');
  });

  it('is refused when a chosen post already changes teacher later, naming it', async () => {
    const { jobs, tx } = build();
    tx['teacherHandoverPost']!['findFirst']!.mockResolvedValue({ requirementId: POST, fromDate: day('2027-03-01') });
    const error = await jobs.start(startBody(), user).catch((caught: unknown) => caught);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'TEACHER_HANDOVER_LATER_HANDOVER', params: { group: '7A', subject: 'Matematik', date: '2027-03-01' } });
  });

  it('answers ACTIVE when the unique index refuses the insert, and 404 for a year that is not there', async () => {
    const first = build();
    first.tx['teacherHandover']!['create']!.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: '7' }));
    expect(await codeOf(() => first.jobs.start(startBody(), user))).toBe('TEACHER_HANDOVER_ACTIVE');

    const second = build();
    second.tx['academicYear']!['findUnique']!.mockResolvedValue(null);
    await expect(second.jobs.start(startBody(), user)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('goes on when the sweep before it fails', async () => {
    const { jobs, sweep, tx } = build();
    sweep.mockRejectedValue(new Error('no database'));
    tx['teacherHandoverItem']!['findMany']!.mockResolvedValue([]);
    await expect(jobs.start(startBody(), user)).resolves.toMatchObject({ runId: RUN });
    await settled(jobs);
  });
});

describe('the task', () => {
  const start = async (built: Built) => {
    built.tx['teacherHandoverItem']!['findMany']!.mockResolvedValue([]);
    await built.jobs.start(startBody(), user);
    await settled(built.jobs);
  };
  const failureOf = (tx: TxMock) => tx['teacherHandover']!['updateMany']!.mock.calls.map((call) => call[0]!.data).find((data: { status: string }) => data.status === 'FAILED');

  it('fails the run with the refusal’s code and the post it was met at', async () => {
    const built = build();
    writes.mockRejectedValue(new StepRefused('TEACHER_HANDOVER_PERSON_GONE', { who: 'TO' }));
    await start(built);
    expect(failureOf(built.tx)).toMatchObject({ errorCode: 'TEACHER_HANDOVER_PERSON_GONE', errorParams: { who: 'TO', atGroup: '7A', atSubject: 'Matematik' } });
  });

  it('keeps the place a judgement named, and takes a gateway code and its values', async () => {
    const built = build();
    writes.mockRejectedValue(new ConflictException({ message: 'x', code: 'STAFFING_REFUSED', params: { atGroup: '8B', atSubject: 'NO', nested: { a: 1 } } }));
    await start(built);
    expect(failureOf(built.tx)).toMatchObject({ errorCode: 'STAFFING_REFUSED', errorParams: { atGroup: '8B', atSubject: 'NO' } });
  });

  it('fails with the general code on an unknown error, and never keeps its words', async () => {
    const built = build();
    writes.mockRejectedValue(new Error('row of Fia Före'));
    await start(built);
    expect(failureOf(built.tx)).toMatchObject({ errorCode: 'TEACHER_HANDOVER_FAILED' });
    expect(JSON.stringify(failureOf(built.tx))).not.toContain('Fia');
  });

  it('writes nothing more when the row is no longer this attempt’s', async () => {
    const built = build();
    writes.mockRejectedValue(new RunGone());
    await start(built);
    expect(ended(built.tx)).toEqual([]);
  });

  it('tries a step that met the year’s lock again', async () => {
    const built = build();
    writes.mockRejectedValueOnce(new ConflictException({ message: 'x', code: SCHEDULE_BUSY }));
    await start(built);
    expect(writes.mock.calls.map((call) => call[3])).toEqual([0, 0, 1]);
    expect(ended(built.tx)).toEqual([expect.objectContaining({ status: 'DONE' })]);
  }, 15_000);

  it('passes a step already written by, and tells only what was written', async () => {
    const built = build();
    built.tx['teacherHandoverItem']!['findMany']!.mockImplementation(itemsOf([{ kind: 'GROUP', refId: POST }, { kind: 'HAND', refId: RUN }]));
    await built.jobs.start(startBody(), user);
    await settled(built.jobs);
    expect(writes).not.toHaveBeenCalled();
    expect(built.notify).not.toHaveBeenCalled();
    expect(ended(built.tx)).toEqual([expect.objectContaining({ status: 'DONE' })]);
  });

  it('fails when the run is not PENDING any more as it begins', async () => {
    const built = build();
    built.tx.$executeRaw = jest.fn().mockResolvedValue(0) as never;
    await start(built);
    expect(writes).not.toHaveBeenCalled();
    expect(ended(built.tx)).toEqual([]);
  });

  it('marks its runs interrupted when the process is shut down, without a notice', async () => {
    const built = build();
    let release!: () => void;
    writes.mockImplementation(() => new Promise<never>((_resolve, reject) => (release = () => reject(new RunGone()))));
    built.tx['teacherHandoverItem']!['findMany']!.mockResolvedValue([]);
    await built.jobs.start(startBody(), user);
    for (let i = 0; i < 50 && writes.mock.calls.length === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
    await built.jobs.onModuleDestroy();
    expect(failureOf(built.tx)).toMatchObject({ errorCode: 'TEACHER_HANDOVER_INTERRUPTED' });
    expect(built.notify).not.toHaveBeenCalled();
    release();
    // A start that comes in while the process is shutting down is ended at once.
    built.tx['teacherHandover']!['updateMany']!.mockClear();
    await built.jobs.start(startBody(), user);
    await new Promise((resolve) => setImmediate(resolve));
    expect(failureOf(built.tx)).toMatchObject({ errorCode: 'TEACHER_HANDOVER_INTERRUPTED' });
    expect(built.jobs.running).toEqual([]);
  });

  it('renews the lease while a step is being written, and sees a stop or a lost run on the way', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      for (const [answer, status] of [
        [[{ status: 'STOPPING' }], 'STOPPED'],
        [[], null],
      ] as const) {
        const built = build();
        let release!: () => void;
        writes.mockImplementation(() => new Promise((resolve) => (release = () => resolve({ told: new Set() }))));
        built.tx.$queryRaw = jest.fn().mockResolvedValue(answer) as never;
        built.tx['teacherHandoverItem']!['findMany']!.mockResolvedValue([]);
        built.tx['teacherHandover']!['create']!.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => runRow({ ...data, id: RUN, status: 'PENDING', selection: { groups: [{ posts: [POST], lessons: [] }, { posts: ['p2'], lessons: [] }], hand: false } }));
        writes.mockClear();
        await built.jobs.start(startBody(), user);
        for (let i = 0; i < 50 && writes.mock.calls.length === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
        await jest.advanceTimersByTimeAsync(HANDOVER_HEARTBEAT_MS);
        release();
        await settled(built.jobs);
        expect(writes).toHaveBeenCalledTimes(1);
        expect(ended(built.tx)).toEqual(status === null ? [] : [expect.objectContaining({ status })]);
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps two runs going at once and lets a third wait; one stopped while it waits ends STOPPED', async () => {
    const built = build();
    const releases: Array<() => void> = [];
    writes.mockImplementation(() => new Promise((resolve) => releases.push(() => resolve({ told: new Set() }))));
    built.tx['teacherHandoverItem']!['findMany']!.mockResolvedValue([]);
    let n = 0;
    built.tx['teacherHandover']!['create']!.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => runRow({ ...data, id: `run-${(n += 1)}`, status: 'PENDING' }));
    built.tx['teacherHandover']!['findUnique']!.mockResolvedValue({ attempt: 1, versionId: 'v' });
    for (let i = 0; i < 3; i += 1) await built.jobs.start(startBody(), user);
    for (let i = 0; i < 50 && releases.length < 2; i += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(writes).toHaveBeenCalledTimes(2);
    await built.jobs.stop('run-3', user);
    // Each of the two goes on to its second step once its first is written.
    for (let i = 0; i < 500 && built.jobs.running.length > 0; i += 1) {
      releases.splice(0).forEach((release) => release());
      await new Promise((resolve) => setImmediate(resolve));
    }
    await settled(built.jobs);
    expect(writes).toHaveBeenCalledTimes(4);
    expect(ended(built.tx).filter((data) => (data as { status: string }).status === 'STOPPED')).toHaveLength(1);
  });
});

describe('what Fortsätt has told already', () => {
  it('is read from the dated rows the run wrote, so that nobody is told twice', async () => {
    const b = build();
    b.tx['teacherHandover']!['findUnique']!.mockImplementation(async ({ select }: { select?: { versionId?: boolean } }) => (select?.versionId ? { attempt: 2, versionId: 'v' } : runRow({ status: 'FAILED' })));
    b.tx['teacherHandover']!['findFirst']!.mockResolvedValue({ id: RUN });
    b.tx['teacherHandoverItem']!['findMany']!.mockImplementation(itemsOf([{ kind: 'CALENDAR_ROW', refId: 'row', newRefId: null, wrote: { g: 0 } }]));
    b.tx['calendarLesson']!['findMany']!.mockResolvedValue([{ masterLessonId: LESSON }, { masterLessonId: null }]);
    b.tx['masterLesson']!['findMany']!.mockResolvedValue([{ subjectId: 's', studentGroupId: 'g', extraGroups: [{ studentGroupId: 'g2' }], participants: [{ studentId: 'n1' }], subject: { name: 'NO' } }]);
    const perLesson = jest.fn(async () => [['p1', 'p2']]);
    (b.jobs as unknown as { notifications: { recipientsPerLesson: jest.Mock } }).notifications.recipientsPerLesson = perLesson;
    const told: string[][] = [];
    writes.mockImplementation(async (_tx: unknown, _deps: unknown, run: { told: Set<string> }) => {
      told.push([...run.told]);
      return { told: run.told };
    });
    await b.jobs.continueRun(RUN, user);
    await settled(b.jobs);
    expect(perLesson).toHaveBeenCalledWith(b.tx, [{ subjectId: 's', groupIds: ['g', 'g2'], participantIds: ['n1'] }]);
    expect(told[0]).toEqual(['p1', 'p2']);
  });
});

describe('Fortsätt, Stoppa and Ångra allt', () => {
  const built = (row: Record<string, unknown>) => {
    const b = build();
    const attempt = typeof row['attempt'] === 'number' ? row['attempt'] : 1;
    b.tx['teacherHandover']!['findUnique']!.mockImplementation(async ({ select }: { select?: { versionId?: boolean } }) => (select?.versionId ? { attempt: attempt + 1, versionId: 'v' } : runRow(row)));
    b.tx['teacherHandover']!['findFirst']!.mockResolvedValue({ id: RUN });
    b.tx['teacherHandoverItem']!['findMany']!.mockResolvedValue([]);
    b.tx['teacherHandoverItem']!['count']!.mockResolvedValue(1);
    b.tx['teacherHandoverPost']!['findMany']!.mockResolvedValue([]);
    return b;
  };

  it('continues the latest stopped or failed run under a new attempt', async () => {
    const b = built({ status: 'FAILED', attempt: 2 });
    await expect(b.jobs.continueRun(RUN, user)).resolves.toEqual({ runId: RUN });
    await settled(b.jobs);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(writes.mock.calls[0]![2]).toMatchObject({ runId: RUN, attempt: 3, fromId: FROM, toId: TO });
  });

  it('continues an undo as an undo', async () => {
    const b = built({ status: 'FAILED', undoStartedAt: new Date() });
    await b.jobs.continueRun(RUN, user);
    await settled(b.jobs);
    expect(writes).not.toHaveBeenCalled();
    expect(undoStep).toHaveBeenCalledTimes(1);
    expect(undoRemainingPosts).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['it is done', { status: 'DONE' }, 'TEACHER_HANDOVER_NOT_CONTINUABLE'],
    ['the leaving teacher is gone', { status: 'STOPPED', fromTeacherId: null }, 'TEACHER_HANDOVER_PERSON_GONE'],
    ['the successor is gone', { status: 'STOPPED', toTeacherId: null }, 'TEACHER_HANDOVER_PERSON_GONE'],
  ])('does not continue a run when %s', async (_name, row, code) => {
    const b = built(row);
    expect(await codeOf(() => b.jobs.continueRun(RUN, user))).toBe(code);
  });

  it('does not continue an older run, one that moved on, one that is not there, or one the unique index refuses', async () => {
    const older = built({ status: 'STOPPED' });
    older.tx['teacherHandover']!['findFirst']!.mockResolvedValue({ id: 'newer' });
    expect(await codeOf(() => older.jobs.continueRun(RUN, user))).toBe('TEACHER_HANDOVER_NOT_CONTINUABLE');

    const moved = built({ status: 'STOPPED' });
    moved.tx.$executeRaw = jest.fn().mockResolvedValue(0) as never;
    expect(await codeOf(() => moved.jobs.continueRun(RUN, user))).toBe('TEACHER_HANDOVER_NOT_CONTINUABLE');

    const gone = built({});
    gone.tx['teacherHandover']!['findUnique']!.mockResolvedValue(null);
    expect(await codeOf(() => gone.jobs.continueRun(RUN, user))).toBe('TEACHER_HANDOVER_NOT_FOUND');

    const unique = built({ status: 'STOPPED' });
    unique.tx.$executeRaw = jest.fn().mockRejectedValue(new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: '7' })) as never;
    expect(await codeOf(() => unique.jobs.continueRun(RUN, user))).toBe('TEACHER_HANDOVER_ACTIVE');
  });

  it('stops a run that is going, and says when it is not', async () => {
    const b = build();
    await expect(b.jobs.stop(RUN, user)).resolves.toBeUndefined();
    expect(b.tx['teacherHandover']!['updateMany']).toHaveBeenCalledWith({ where: { id: RUN, status: { in: ['PENDING', 'RUNNING'] } }, data: { status: 'STOPPING' } });

    b.tx['teacherHandover']!['updateMany']!.mockResolvedValue({ count: 0 });
    b.tx['teacherHandover']!['findUnique']!.mockResolvedValue({ status: 'STOPPING' });
    await expect(b.jobs.stop(RUN, user)).resolves.toBeUndefined();
    b.tx['teacherHandover']!['findUnique']!.mockResolvedValue({ status: 'DONE' });
    expect(await codeOf(() => b.jobs.stop(RUN, user))).toBe('TEACHER_HANDOVER_NOT_ACTIVE');
    b.tx['teacherHandover']!['findUnique']!.mockResolvedValue(null);
    expect(await codeOf(() => b.jobs.stop(RUN, user))).toBe('TEACHER_HANDOVER_NOT_FOUND');
  });

  it('puts a finished run back as a job, the latest step first, and tells the teachers once', async () => {
    const b = built({ status: 'DONE' });
    (stepsToUndo as jest.Mock).mockResolvedValue([1, 0]);
    b.tx['teacherHandoverItem']!['findMany']!.mockImplementation(itemsOf([{ kind: 'POST', refId: POST, newRefId: null, wrote: { g: 0, u: true } }]));
    b.tx['user']!['findMany']!.mockResolvedValue([{ id: FROM }, { id: TO }]);
    b.tx['teacherHandoverItem']!['count']!.mockImplementation(async ({ where }: { where: { kind: unknown } }) => (where.kind === 'TOLD_UNDO' ? 0 : 1));
    await expect(b.jobs.undo(RUN, user)).resolves.toEqual({ runId: RUN });
    await settled(b.jobs);
    expect((undoStep as jest.Mock).mock.calls.map((call) => call[3])).toEqual([1, 0]);
    expect(ended(b.tx)).toEqual([expect.objectContaining({ status: 'UNDONE' })]);
    expect(b.notify).toHaveBeenCalledWith(b.tx, expect.objectContaining({ idempotencyKey: `teacher-handover:${RUN}:UNDO:2` }));
  });

  it.each<[string, number | null, number]>([
    ['nothing was written since the last notice', 1, 0],
    ['more was written since the last notice, so they are told again', 0, 1],
    ['nobody was told before', null, 1],
  ])('a run that ends again: %s', async (_name, saidBefore, told) => {
    const b = built({ status: 'DONE' });
    b.tx['teacherHandoverItem']!['findMany']!.mockImplementation(itemsOf([{ kind: 'POST', refId: POST, newRefId: null, wrote: { g: 0, u: true } }]));
    b.tx['teacherHandoverItem']!['findFirst']!.mockResolvedValue(saidBefore === null ? null : { id: 'told', wrote: { attempt: 1, n: saidBefore } });
    b.tx['teacherHandoverItem']!['count']!.mockResolvedValue(1);
    b.tx['user']!['findMany']!.mockResolvedValue([{ id: FROM }, { id: TO }]);
    await b.jobs.undo(RUN, user);
    await settled(b.jobs);
    expect(b.notify).toHaveBeenCalledTimes(told);
    const marked = b.tx['teacherHandoverItem']!['update']!.mock.calls.map((call) => call[0]);
    expect(marked).toEqual(saidBefore === 0 ? [{ where: { id: 'told' }, data: { wrote: { attempt: 2, n: 1, r: 0 } } }] : []);
  });

  // A run that wrote nothing but the last step's things (the review's L7): told of by what each is called, and not of one *Ångra allt* left as it is.
  it('tells the teachers of the things the last step put back, by their names, but not of one it left', async () => {
    const b = built({ status: 'DONE' });
    b.tx['teacherHandoverItem']!['findMany']!.mockImplementation(
      itemsOf([
        { kind: 'DUTY', refId: 'd1', newRefId: 'd2', wrote: { g: 0, u: true } },
        { kind: 'SHIFT', refId: 's1', newRefId: null, wrote: { g: 0, u: true } },
        { kind: 'CLASS', refId: 'c1', newRefId: null, wrote: { g: 0, u: true } },
        { kind: 'EXAM', refId: 'e1', newRefId: null, wrote: { g: 0, u: true } },
        { kind: 'UNDO_LEFT', refId: 'e1', newRefId: null, wrote: { g: 0 } },
      ]),
    );
    b.tx['teacherHandoverItem']!['count']!.mockResolvedValue(1);
    b.tx['user']!['findMany']!.mockResolvedValue([{ id: FROM }, { id: TO }]);
    // Nothing of a post or a lesson was written.
    for (const model of ['teachingRequirement', 'masterLesson', 'calendarLesson']) b.tx[model]!['findMany']!.mockResolvedValue([]);
    b.tx['teacherDuty']!['findMany']!.mockResolvedValue([{ label: 'Mentor 7A' }]);
    b.tx['supervisionShift']!['findMany']!.mockResolvedValue([{ area: { name: 'Skolgården' } }]);
    b.tx['studentGroup']!['findMany']!.mockResolvedValue([{ name: '10A' }, { name: '9A' }]);
    b.tx['exam']!['findMany']!.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) => (where.id.in.length === 0 ? [] : [{ name: 'Nationellt prov' }]));
    await b.jobs.undo(RUN, user);
    await settled(b.jobs);
    expect(b.tx['teacherDuty']!['findMany']).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['d1', 'd2'] } } }));
    expect(b.notify).toHaveBeenCalledTimes(1);
    expect(b.notify).toHaveBeenCalledWith(b.tx, expect.objectContaining({ type: 'SCHEDULE_CHANGED', meta: expect.objectContaining({ subjectName: '9A, 10A, Mentor 7A, Skolgården', direction: 'UNDO' }) }));
  });

  it.each<[string, Record<string, unknown>, (b: Built) => void, string, Record<string, unknown>?]>([
    ['it is undone already', { status: 'UNDONE' }, () => undefined, 'TEACHER_HANDOVER_NOT_UNDOABLE', { reason: 'UNDONE' }],
    ['it is going', { status: 'RUNNING' }, () => undefined, 'TEACHER_HANDOVER_NOT_UNDOABLE', { reason: 'ACTIVE' }],
    ['the leaving teacher is gone', { fromTeacherId: null }, () => undefined, 'TEACHER_HANDOVER_PERSON_GONE', { who: 'FROM' }],
    ['the successor is gone', { toTeacherId: null }, () => undefined, 'TEACHER_HANDOVER_PERSON_GONE', { who: 'TO' }],
    ['it wrote nothing', {}, (b) => b.tx['teacherHandoverItem']!['count']!.mockResolvedValue(0), 'TEACHER_HANDOVER_NOT_UNDOABLE', { reason: 'NOTHING_WRITTEN' }],
    ['30 days have passed and the date too', { finishedAt: new Date('2020-01-01T00:00:00Z'), fromDate: day('2020-01-06') }, () => undefined, 'TEACHER_HANDOVER_NOT_UNDOABLE', { reason: 'TOO_LATE' }],
    [
      'a later run has taken a post over',
      {},
      (b) =>
        b.tx['teacherHandoverPost']!['findMany']!.mockResolvedValueOnce([{ requirementId: POST }]).mockResolvedValueOnce([{ requirement: { subject: { name: 'Matematik' }, studentGroup: { name: '7A' } } }]),
      'TEACHER_HANDOVER_TAKEN_OVER_LATER',
      { posts: '7A Matematik' },
    ],
    ['it moved on', {}, (b) => (b.tx.$executeRaw = jest.fn().mockResolvedValue(0) as never), 'TEACHER_HANDOVER_NOT_UNDOABLE', { reason: 'MOVED_ON' }],
  ])('does not put a run back when %s', async (_name, row, arrange, code, params) => {
    const b = built(row);
    arrange(b);
    const error = await b.jobs.undo(RUN, user).catch((caught: unknown) => caught);
    expect((error as HttpException).getResponse()).toMatchObject({ code, ...(params ? { params } : {}) });
    expect(b.jobs.running).toEqual([]);
  });

  it('puts back after the 30 days a run whose date has not passed, and one already being undone', async () => {
    for (const row of [{ finishedAt: new Date('2020-01-01T00:00:00Z'), fromDate: day('2090-01-02') }, { undoStartedAt: new Date(), finishedAt: new Date('2020-01-01T00:00:00Z'), fromDate: day('2020-01-06') }]) {
      const b = built(row);
      await expect(b.jobs.undo(RUN, user)).resolves.toEqual({ runId: RUN });
      await settled(b.jobs);
    }
  });
});

describe('the read of the latest run', () => {
  const read = async (row: Record<string, unknown> | null, arrange: (b: Built) => void = () => undefined) => {
    const b = build();
    b.tx['teacherHandover']!['findMany']!.mockResolvedValue(row === null ? [] : [runRow(row)]);
    b.tx['user']!['findMany']!.mockResolvedValue([{ id: FROM, firstName: 'Fia', lastName: 'Före' }]);
    b.tx['school']!['findUnique']!.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    arrange(b);
    return (await b.jobs.latest(YEAR, user)).run;
  };

  it('is null for a year without a run', async () => {
    expect(await read(null)).toBeNull();
  });

  /** What a run that moved some things, left two and then could not put one back has written. */
  const ITEMS = [
    { kind: 'POST', refId: POST, reason: null },
    { kind: 'LESSON', refId: LESSON, reason: null },
    { kind: 'CALENDAR_ROW', refId: 'row', reason: null },
    { kind: 'LESSON_LEFT', refId: LESSON, reason: 'CLASH' },
    { kind: 'CALENDAR_ROW_LEFT', refId: 'row2', reason: 'SUCCESSOR_BUSY' },
    { kind: 'UNDO_LEFT', refId: 'unknown', reason: null },
    { kind: 'CALENDAR_ROW_OPEN', refId: 'row3', reason: null },
  ];
  const listed = (b: Built): void => {
    b.tx['teacherHandoverItem']!['findMany']!.mockResolvedValue(ITEMS);
    b.tx['calendarLesson']!['findMany']!.mockResolvedValue([{ id: 'row2', date: day('2027-02-01'), subject: { name: 'NO' }, studentGroup: { name: '8B' } }]);
  };

  it('counts what is written and left, names what was left and says whether it can be put back', async () => {
    const run = await read({ status: 'DONE' }, (b) => {
      listed(b);
      b.tx['timetablePublication']!['count']!.mockResolvedValue(1);
    });
    expect(run).toMatchObject({
      status: 'DONE',
      undoing: false,
      fromTeacher: { id: FROM, name: 'Fia Före' },
      toTeacher: null,
      written: { posts: 1, lessons: 1, rows: 1, duties: 0, shifts: 0, classes: 0, exams: 0 },
      leftList: 'HANDOVER',
      leftCount: 2,
      openCount: 1,
      canContinue: false,
      canUndo: true,
      undoRefused: null,
      mode: 'DIRECT',
      publishedSince: 'DIRECT',
      classesToLeave: [],
    });
    // What Ångra allt could not put back is not part of what the handover left.
    expect(run!.left).toEqual([
      { kind: 'LESSON_LEFT', reason: 'CLASH', subjectName: 'Matematik', groupName: '7A', date: null, dayOfWeek: 2, startTime: '08:00', thing: null, label: null, generateRefused: false },
      { kind: 'CALENDAR_ROW_LEFT', reason: 'SUCCESSOR_BUSY', subjectName: 'NO', groupName: '8B', date: '2027-02-01', dayOfWeek: null, startTime: null, thing: null, label: null, generateRefused: false },
    ]);
  });

  it.each<[string, string, Record<string, unknown>, boolean]>([
    ['a placed lesson left for a time the successor does not have', 'LESSON', { fromPlacement: true, teacherId: FROM, coTeacherId: null }, true],
    ['one the leaving teacher is the medlärare of', 'UNAVAILABLE', { fromPlacement: true, teacherId: null, coTeacherId: FROM }, true],
    ['one left for a reason the förläggning is not judged by', 'SUPERVISION', { fromPlacement: true, teacherId: FROM, coTeacherId: null }, false],
    ['one the school has since given somebody else', 'LESSON', { fromPlacement: true, teacherId: TO, coTeacherId: null }, false],
    ['one that is no förläggning\'s', 'LESSON', { fromPlacement: false, teacherId: FROM, coTeacherId: null }, false],
  ])('says that Generera is refused while such a lesson stands: %s', async (_name, reason, lesson, refused) => {
    const run = await read({ status: 'DONE' }, (b) => {
      b.tx['teacherHandoverItem']!['findMany']!.mockResolvedValue([{ kind: 'LESSON_LEFT', refId: LESSON, reason }]);
      b.tx['masterLesson']!['findMany']!.mockResolvedValue([{ id: LESSON, dayOfWeek: 2, startTime: new Date('1970-01-01T08:00:00Z'), subject: { name: 'Matematik' }, studentGroup: { name: '7A' }, ...lesson }]);
    });
    expect(run!.left[0]).toMatchObject({ generateRefused: refused });
  });

  it.each([
    ['done', { status: 'UNDONE', undoStartedAt: new Date(), undoneAt: new Date() }],
    ['going', { status: 'UNDOING', undoStartedAt: new Date(), finishedAt: new Date() }],
    ['broken off', { status: 'FAILED', undoStartedAt: new Date(), errorCode: 'TEACHER_HANDOVER_INTERRUPTED' }],
  ])('lists only what could not be put back once Ångra allt is %s: what never moved is as it was', async (_name, row) => {
    const run = await read(row, listed);
    // Ångra allt gives an open pass back to who had it, so it is not said once the undo has begun.
    expect(run).toMatchObject({ leftList: 'UNDO', leftCount: 1, openCount: 0 });
    expect(run!.left).toEqual([{ kind: 'UNDO_LEFT', reason: 'UNKNOWN', subjectName: null, groupName: null, date: null, dayOfWeek: null, startTime: null, thing: null, label: null, generateRefused: false }]);
  });

  it('counts all that was left when the list is cut', async () => {
    const run = await read({ status: 'DONE' }, (b) => {
      b.tx['teacherHandoverItem']!['findMany']!.mockResolvedValue(Array.from({ length: 201 }, (_unused, at) => ({ kind: 'LESSON_LEFT', refId: `l${at}`, reason: 'CLASH' })));
    });
    expect(run!.leftCount).toBe(201);
    expect(run!.left).toHaveLength(200);
  });

  it('offers no Ångra allt while a later handover holds the posts, and says which', async () => {
    const run = await read({ status: 'FAILED', undoStartedAt: new Date(), errorCode: 'TEACHER_HANDOVER_INTERRUPTED' }, (b) => {
      b.tx['teacherHandoverPost']!['findMany']!
        .mockResolvedValueOnce([{ requirementId: POST }])
        .mockResolvedValueOnce([{ requirement: { subject: { name: 'Matematik' }, studentGroup: { name: '7A' } } }]);
    });
    expect(run).toMatchObject({
      canUndo: false,
      undoRefused: { code: 'TEACHER_HANDOVER_TAKEN_OVER_LATER', params: { posts: '7A Matematik' } },
    });
    expect(run!.undoRefused!.message).toContain('Ångra den först');
  });

  it('shows a run whose lease has run out as what the sweep will make of it', async () => {
    const run = await read({ status: 'RUNNING', leaseUntil: new Date(0), finishedAt: null });
    expect(run).toMatchObject({ status: 'FAILED', errorCode: 'TEACHER_HANDOVER_ABANDONED', canContinue: true, canUndo: false, publishedSince: null });
  });

  it('offers no way on when a teacher is gone, and no staying list without the one who left', async () => {
    const run = await read({ status: 'STOPPED', fromTeacherId: null });
    expect(run).toMatchObject({ fromTeacher: null, canContinue: false, canUndo: false, staying: { duties: 0, shifts: 0, classes: 0, exams: 0 } });
  });

  it('offers Ångra allt again on a run whose undo was broken off', async () => {
    const run = await read({ status: 'FAILED', undoStartedAt: new Date() });
    expect(run).toMatchObject({ undoing: true, canUndo: true });
  });

  it('reads the year’s runs with the role’s own client, the newest first', async () => {
    const b = build();
    b.tx['teacherHandover']!['findMany']!.mockResolvedValue([]);
    await expect(b.jobs.latest(YEAR, user)).resolves.toEqual({ run: null, earlier: [], earlierMore: false });
    expect(b.tx['teacherHandover']!['findMany']).toHaveBeenCalledWith({ where: { academicYearId: YEAR }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200 });
  });

  /** The year's runs as the database gives them, newest first, with what each has written. */
  const year = (rows: Array<Record<string, unknown>>, wrote: string[] = rows.map((row) => row['id'] as string)) => {
    const b = build();
    b.tx['teacherHandover']!['findMany']!.mockResolvedValue(rows.map((row) => runRow(row)));
    b.tx['teacherHandoverItem']!['groupBy']!.mockImplementation(async ({ where }: { where: { handoverId: { in: string[] } } }) =>
      where.handoverId.in.filter((id) => wrote.includes(id)).map((handoverId) => ({ handoverId })),
    );
    b.tx['user']!['findMany']!.mockResolvedValue([
      { id: FROM, firstName: 'Fia', lastName: 'Före' },
      { id: TO, firstName: 'Tor', lastName: 'Efter' },
    ]);
    b.tx['school']!['findUnique']!.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    return b;
  };
  const at = (hour: number) => new Date(Date.UTC(2027, 0, 1, hour));
  const made = (id: string, hour: number, over: Record<string, unknown> = {}) => ({ id, createdAt: at(hour), finishedAt: new Date(), status: 'DONE', ...over });

  it('lists the earlier runs that can still be undone, and the older ones have no Fortsätt', async () => {
    const b = year([made('b', 2), made('a', 1, { status: 'STOPPED' })]);
    const read = await b.jobs.latest(YEAR, user);
    expect(read.run!.id).toBe('b');
    expect(read.earlier).toEqual([
      expect.objectContaining({ id: 'a', status: 'STOPPED', canContinue: false, canUndo: true, fromTeacher: { id: FROM, name: 'Fia Före' }, toTeacher: { id: TO, name: 'Tor Efter' } }),
    ]);
    expect(read.earlierMore).toBe(false);
  });

  it('leaves out a run that is put back, and one that wrote nothing and cannot go on', async () => {
    const b = year([made('d', 4), made('c', 3, { status: 'UNDONE', undoStartedAt: at(3) }), made('b', 2, { status: 'FAILED' }), made('a', 1)], ['d', 'a']);
    const read = await b.jobs.latest(YEAR, user);
    expect(read.earlier.map((other) => other.id)).toEqual(['a']);
  });

  it('keeps one whose posts a later run holds, and says why it is not put back', async () => {
    const b = year([made('b', 2), made('a', 1)]);
    b.tx['teacherHandoverPost']!['findMany']!.mockImplementation(async ({ where }: { where: { handoverId?: unknown } }) =>
      where.handoverId === 'a' ? [{ requirementId: POST }] : where.handoverId === 'b' ? [] : [{ requirement: { subject: { name: 'Matematik' }, studentGroup: { name: '7A' } } }],
    );
    const read = await b.jobs.latest(YEAR, user);
    expect(read.earlier[0]).toMatchObject({ id: 'a', canUndo: false, undoRefused: { code: 'TEACHER_HANDOVER_TAKEN_OVER_LATER', params: { posts: '7A Matematik' } } });
  });

  it('lists no more than twenty, and says that there are more', async () => {
    const b = year(Array.from({ length: 23 }, (_unused, index) => made(`r${index}`, 23 - index)));
    const read = await b.jobs.latest(YEAR, user);
    expect(read.earlier).toHaveLength(20);
    expect(read.earlier[0]!.id).toBe('r1');
    expect(read.earlierMore).toBe(true);
  });

  it('reads the run that is being undone, though a later one has been made since', async () => {
    const b = year([made('b', 2), made('a', 1, { status: 'UNDOING', undoStartedAt: at(1), leaseUntil: new Date(Date.now() + 60_000) })]);
    const read = await b.jobs.latest(YEAR, user);
    expect(read.run!.id).toBe('a');
    expect(read.earlier.map((other) => other.id)).toEqual(['b']);
  });

  it('reads the run last put back once it is, and the newest keeps its Fortsätt in the list', async () => {
    const b = year([made('b', 2, { status: 'STOPPED' }), made('a', 1, { status: 'UNDONE', undoStartedAt: at(3), undoneAt: at(3) })]);
    const read = await b.jobs.latest(YEAR, user);
    expect(read.run!.id).toBe('a');
    expect(read.earlier).toEqual([expect.objectContaining({ id: 'b', canContinue: true })]);
  });

  it.each<[string, Date | null, string, string | null]>([
    ['thirty days after the run finished', new Date('2027-01-05T13:05:00Z'), '2027-01-11', '2027-02-04T13:05:00.000Z'],
    ['the start of its date, when that is later', new Date('2027-01-05T13:05:00Z'), '2027-04-12', '2027-04-11T22:00:00.000Z'],
    ['nothing before the run has finished', null, '2027-01-11', null],
  ])('says until when Ångra allt is offered: %s', async (_name, finishedAt, fromDate, until) => {
    const run = await read({ status: 'DONE', finishedAt, fromDate: day(fromDate) });
    expect(run!.undoUntil).toBe(until);
  });

  it('gives no limit once the run is being put back', async () => {
    const run = await read({ status: 'FAILED', undoStartedAt: new Date(), finishedAt: new Date() });
    expect(run!.undoUntil).toBeNull();
  });

  /** A finished run in Utkast that nothing has been published since, with a pass to come on the leaving teacher that the draft no longer gives them. */
  const awaiting = (over: { mode?: string; status?: string; publishedSince?: number; waiting?: string[] } = {}) =>
    read({ status: over.status ?? 'DONE' }, (b) => {
      (publishModeOf as jest.Mock).mockResolvedValue(over.mode ?? 'DRAFT');
      (rowsAwaitingPublication as jest.Mock).mockResolvedValue(new Set(over.waiting ?? ['c1']));
      b.tx['timetablePublication']!['count']!.mockResolvedValue(over.publishedSince ?? 0);
      b.tx['calendarLesson']!['findMany']!.mockResolvedValue([{ id: 'c1' }]);
      b.tx['academicYear']!['findUniqueOrThrow']!.mockResolvedValue({ endDate: day('2027-06-11') });
    });

  it('says that passes await the publication in Utkast, and asks the publication about those the draft no longer gives the leaving teacher', async () => {
    expect((await awaiting())!.awaitsPublication).toBe(true);
    expect((rowsAwaitingPublication as jest.Mock).mock.calls[0]!.slice(2)).toEqual([FROM, [{ id: 'c1' }]]);
  });

  it.each([
    ['in Direkt', { mode: 'DIRECT' }],
    ['once something has been published since the run', { publishedSince: 1 }],
    ['of a run that is put back', { status: 'UNDONE' }],
    ['of a run that is going', { status: 'RUNNING' }],
    ['of a run that stopped', { status: 'STOPPED' }],
    ['of a run that failed', { status: 'FAILED' }],
    ['when the publication has none of the passes', { waiting: [] }],
  ])('does not say that passes await a publication %s', async (_name, over) => {
    expect((await awaiting(over))!.awaitsPublication).toBe(false);
  });

  it('asks for the planned passes to come, from the run’s date to the year’s last day, that have the leaving teacher on them and no lesson of theirs', async () => {
    let asked: jest.Mock | undefined;
    await read({ status: 'DONE' }, (b) => {
      (publishModeOf as jest.Mock).mockResolvedValue('DRAFT');
      (rowsAwaitingPublication as jest.Mock).mockResolvedValue(new Set());
      b.tx['timetablePublication']!['count']!.mockResolvedValue(0);
      b.tx['academicYear']!['findUniqueOrThrow']!.mockResolvedValue({ endDate: day('2027-06-11') });
      asked = b.tx['calendarLesson']!['findMany']!;
      asked.mockResolvedValue([]);
    });
    const notTheirs = { AND: [{ OR: [{ teacherId: null }, { teacherId: { not: FROM } }] }, { OR: [{ coTeacherId: null }, { coTeacherId: { not: FROM } }] }] };
    expect(asked!.mock.calls.map(([query]) => query.where)).toContainEqual({
      schoolId: SCHOOL,
      date: { gte: day('2027-01-11'), lte: day('2027-06-11') },
      startsAt: { gte: expect.any(Date) },
      status: 'SCHEDULED',
      teachers: { some: { teacherId: FROM } },
      OR: [{ masterLessonId: null }, { masterLesson: notTheirs }],
    });
  });

  /** An undone run in Utkast, with a publication since it and a pass to come that still has the successor. */
  const behind = (over: { mode?: string; status?: string; publishedSince?: number; published?: number; rows?: number } = {}) =>
    read({ status: over.status ?? 'UNDONE', undoStartedAt: new Date(), undoneAt: new Date() }, (b) => {
      (publishModeOf as jest.Mock).mockResolvedValue(over.mode ?? 'DRAFT');
      b.tx['timetablePublication']!['count']!.mockResolvedValue(over.publishedSince ?? 1);
      b.tx['timetablePublication']!['findFirst']!.mockResolvedValue({ id: 'publication' });
      b.tx['teacherHandoverItem']!['findMany']!.mockResolvedValue([{ kind: 'LESSON', refId: LESSON, newRefId: 'half', reason: null }]);
      b.tx['publishedLesson']!['findMany']!.mockResolvedValue((over.published ?? 1) ? [{ masterLessonId: LESSON, subjectId: 's', studentGroupId: 'g' }] : []);
      b.tx['calendarLesson']!['count']!.mockResolvedValue(over.rows ?? 3);
    });

  it('says that the calendar is behind after an undo in Utkast, while a pass to come has the successor', async () => {
    expect((await behind())!.calendarBehind).toBe(true);
  });

  it.each([
    ['in Direkt', { mode: 'DIRECT' }],
    ['while the undo is not done', { status: 'FAILED' }],
    ['when nothing has been published since the run', { publishedSince: 0 }],
    ['once the last publication gave the successor none of the lessons', { published: 0 }],
    ['when no pass to come has the successor', { rows: 0 }],
  ])('does not say it %s', async (_name, over) => {
    expect((await behind(over))!.calendarBehind).toBe(false);
  });

  it('asks about passes to come that the successor has: of a lesson that stands without them, and of a part that is put back together and gone', async () => {
    let asked: Record<string, unknown> | undefined;
    await read({ status: 'UNDONE', undoStartedAt: new Date(), undoneAt: new Date() }, (b) => {
      (publishModeOf as jest.Mock).mockResolvedValue('DRAFT');
      b.tx['timetablePublication']!['count']!.mockResolvedValue(1);
      b.tx['timetablePublication']!['findFirst']!.mockResolvedValue({ id: 'publication' });
      b.tx['teacherHandoverItem']!['findMany']!.mockResolvedValue([{ kind: 'LESSON', refId: LESSON, newRefId: 'half', reason: null }]);
      b.tx['publishedLesson']!['findMany']!.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
        expect(where).toEqual({ publicationId: 'publication', masterLessonId: { in: [LESSON, 'half'] }, OR: [{ teacherId: TO }, { coTeacherId: TO }] });
        return [
          { masterLessonId: LESSON, subjectId: 's', studentGroupId: 'g' },
          { masterLessonId: 'half', subjectId: 's2', studentGroupId: 'g2' },
        ];
      });
      b.tx['masterLesson']!['findMany']!.mockResolvedValue([{ id: LESSON }]);
      b.tx['calendarLesson']!['count']!.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
        asked = where;
        return 1;
      });
    });
    expect(asked).toEqual({
      schoolId: SCHOOL,
      startsAt: { gte: expect.any(Date) },
      teachers: { some: { teacherId: TO } },
      OR: [
        { masterLessonId: { in: [LESSON] }, masterLesson: { AND: [{ OR: [{ teacherId: null }, { teacherId: { not: TO } }] }, { OR: [{ coTeacherId: null }, { coTeacherId: { not: TO } }] }] } },
        { masterLessonId: null, addedAt: null, subjectId: 's2', studentGroupId: 'g2' },
      ],
    });
  });

  it('refuses a caller without a school', async () => {
    const b = build();
    await expect(b.jobs.latest(YEAR, { ...user, schoolId: undefined } as unknown as AuthenticatedUser)).rejects.toBeInstanceOf(HttpException);
    await expect(b.jobs.start(startBody(), { ...user, userId: undefined } as unknown as AuthenticatedUser)).rejects.toBeInstanceOf(HttpException);
  });
});
