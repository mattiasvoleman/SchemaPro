import 'reflect-metadata';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { INSTANCE_NAME } from '../optimization/generate-runs';
import { SCHEDULE_BUSY } from '../optimization/regeneration-lock';
import { PUBLISH_IN_PROGRESS } from '../publication/publish-mode';
import {
  FIRST_SCHEDULE_ALREADY_RUNNING,
  FIRST_SCHEDULE_ERRORS,
  FIRST_SCHEDULE_FAILED,
  FIRST_SCHEDULE_INTERRUPTED,
  FIRST_SCHEDULE_NOT_ACTIVE,
  FIRST_SCHEDULE_NOT_CONTINUABLE,
  FIRST_SCHEDULE_NOT_FOUND,
  FIRST_SCHEDULE_NOT_UNDOABLE,
  FIRST_SCHEDULE_NOTHING_TO_LAY,
  FIRST_SCHEDULE_UNDONE,
  FIRST_SCHEDULE_VERSION_GONE,
} from './first-schedule.codes';
import { FIRST_SCHEDULE_SWEEP_JOB, FIRST_SCHEDULE_VERSION_NAME, FirstScheduleService } from './first-schedule.service';
import type { FirstScheduleDoors } from './first-schedule.steps';
import { RunGone, type RunControl, type RunState } from './first-schedule.writer';

const brick = { postId: 'p', nth: 1, partKey: 'k', lessonId: null, studentGroupId: 'g', subjectId: 's', teacherId: 't', coTeacherId: null, minutes: 60, recurrence: 'ALL_WEEKS', startDate: null, endDate: null, blockId: null, cannotPlace: null, possibleTimes: null };

const rowOf = (over: Record<string, unknown> = {}) => ({
  id: 'run-1',
  schoolId: 'school',
  academicYearId: 'year',
  status: 'SUCCEEDED',
  mayMoveStanding: false,
  attempt: 1,
  versionId: 'version',
  boardState: 'a'.repeat(32),
  othersWroteAt: null,
  undoneAt: null,
  ownLessons: {},
  phase: 'AGAIN',
  pass: 2,
  round: 1,
  rounds: 1,
  roundGrade: null,
  total: 10,
  laid: 10,
  moved: 2,
  leftover: [],
  stopReason: 'ALL_LAID',
  errorCode: null,
  error: null,
  errorParams: null,
  drivenBy: ['admin'],
  claimedBy: INSTANCE_NAME,
  heartbeatAt: new Date(),
  leaseUntil: new Date(Date.now() + 60_000),
  createdAt: new Date('2026-12-25T10:00:00Z'),
  startedAt: new Date('2026-12-25T10:00:00Z'),
  finishedAt: new Date('2026-12-25T10:05:00Z'),
  ...over,
});

interface Harness {
  tx: TxMock;
  service: FirstScheduleService;
  tray: { trayIn: jest.Mock };
  versions: { snapshotInTransaction: jest.Mock; restore: jest.Mock };
  writer: { doorsFor: jest.Mock };
  jobs: { register: jest.Mock; unregister: jest.Mock; settled: jest.Mock };
  doors: FirstScheduleDoors;
  states: RunState[];
  controls: RunControl[];
  /** Waits out the task of a run. */
  done(): Promise<void>;
}

/** A read of the board that waits until the test opens the gate; every read after it answers at once. */
function gate(view: unknown) {
  let open = false;
  const waiting: Array<() => void> = [];
  const read = () => new Promise((resolve) => (open ? resolve(view) : waiting.push(() => resolve(view))));
  return {
    read,
    held: async () => {
      for (let waited = 0; waiting.length === 0 && waited < 500; waited += 1) await new Promise((resolve) => setImmediate(resolve));
      expect(waiting.length).toBeGreaterThan(0);
    },
    open: () => {
      open = true;
      for (const go of waiting.splice(0)) go();
    },
  };
}

/** A run whose doors lay everything at once, unless a test says otherwise. */
function harness(config?: { background?: boolean }): Harness {
  const tx = createTxMock();
  const prisma = createPrismaMock(tx);
  const tray = { trayIn: jest.fn().mockResolvedValue({ bricks: [brick] }) };
  const versions = { snapshotInTransaction: jest.fn().mockResolvedValue({ id: 'version' }), restore: jest.fn() };
  const states: RunState[] = [];
  const controls: RunControl[] = [];
  const view = { bricks: [] as unknown[], lessons: 3, laid: 3, groups: new Map() };
  const doors: FirstScheduleDoors = {
    read: jest.fn(async () => view as never),
    propose: jest.fn(),
    take: jest.fn(),
    makeRoom: jest.fn(),
    writeRoom: jest.fn(),
    roomless: jest.fn(async () => []),
    giveRoom: jest.fn(),
    recover: () => null,
    leaveRooms: () => false,
    stopAsked: () => controls.at(-1)?.stopping ?? false,
    step: jest.fn(),
    now: () => Date.now(),
  };
  const writer = {
    doorsFor: jest.fn((state: RunState, control: RunControl) => {
      states.push(state);
      controls.push(control);
      return doors;
    }),
  };
  const jobs = { register: jest.fn(), unregister: jest.fn(), settled: jest.fn() };
  const configService = { get: () => config };
  const service = new FirstScheduleService(prisma as never, tray as never, versions as never, writer as never, configService as never, jobs as never);

  tx.academicYear.findUnique.mockResolvedValue({ id: 'year' });
  tx.optimizationJob.findMany.mockResolvedValue([]);
  tx.firstScheduleRun.count.mockResolvedValue(0);
  tx.firstScheduleRun.create.mockResolvedValue({ id: 'run-1' });
  tx.firstScheduleRun.updateMany.mockResolvedValue({ count: 1 });
  tx.$executeRaw.mockResolvedValue(1);
  tx.$queryRaw.mockImplementation(async (query: { strings?: readonly string[] }) => {
    const sql = query.strings?.join('?') ?? '';
    if (sql.includes('WITH lesson')) return [{ id: null, digest: null, isLocked: null, isGenerated: null, state: 'b'.repeat(32) }];
    if (sql.includes('AS state')) return [{ state: 'a'.repeat(32) }];
    if (sql.includes('first_schedule_sweep')) return [{ changed: 2 }];
    return [];
  });
  return {
    tx,
    service,
    tray,
    versions,
    writer,
    jobs,
    doors,
    states,
    controls,
    done: async () => {
      for (let waited = 0; service.running.length > 0 && waited < 500; waited += 1) await new Promise((resolve) => setImmediate(resolve));
      expect(service.running).toEqual([]);
    },
  };
}

const user = testUser();
const codeOf = async (promise: Promise<unknown>): Promise<string | undefined> => {
  try {
    await promise;
  } catch (error) {
    return (error as { getResponse(): { code?: string } }).getResponse().code;
  }
  throw new Error('not refused');
};
/** What the task wrote to the row, after its start. */
const writes = (h: Harness) => h.tx.firstScheduleRun.updateMany.mock.calls.map((call) => call[0]);

describe('start', () => {
  it('inserts the row, saves one version, marks it running and finishes it with what it laid', async () => {
    const h = harness();
    await expect(h.service.start({ academicYearId: 'year', mayMoveStanding: true }, user)).resolves.toEqual({ runId: 'run-1' });
    await h.done();
    expect(h.tx.firstScheduleRun.create.mock.calls[0]![0].data).toEqual({ schoolId: user.schoolId, academicYearId: 'year', mayMoveStanding: true, claimedBy: INSTANCE_NAME, drivenBy: [user.userId] });
    expect(h.versions.snapshotInTransaction).toHaveBeenCalledWith(h.tx, 'year', FIRST_SCHEDULE_VERSION_NAME, user);
    expect(h.states[0]).toMatchObject({ runId: 'run-1', attempt: 1, versionId: 'version', boardState: 'b'.repeat(32), mayMoveStanding: true });
    const finished = writes(h).at(-1)!;
    expect(finished.where).toEqual({ id: 'run-1', attempt: 1, status: { in: ['RUNNING', 'STOPPING'] } });
    expect(finished.data).toMatchObject({ status: 'SUCCEEDED', stopReason: 'ALL_LAID', leftover: [], laid: 3, total: 3 });
  });

  it.each([
    ['a year that is not the school’s', (h: Harness) => h.tx.academicYear.findUnique.mockResolvedValue(null), 'ACADEMIC_YEAR_NOT_FOUND'],
    ['an active run of the year', (h: Harness) => h.tx.firstScheduleRun.count.mockResolvedValue(1), FIRST_SCHEDULE_ALREADY_RUNNING],
    ['a generation going', (h: Harness) => h.tx.optimizationJob.findMany.mockResolvedValue([{ status: 'RUNNING', leaseUntil: new Date(Date.now() + 60_000), createdAt: new Date() }]), 'FIRST_SCHEDULE_GENERATE_RUNNING'],
    ['a tray with nothing the fill lays', (h: Harness) => h.tray.trayIn.mockResolvedValue({ bricks: [{ ...brick, cannotPlace: 'NO_TEACHER' }] }), FIRST_SCHEDULE_NOTHING_TO_LAY],
    ['two starts at once', (h: Harness) => h.tx.firstScheduleRun.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'x' })), FIRST_SCHEDULE_ALREADY_RUNNING],
  ])('refuses %s', async (_label, arrange, code) => {
    const h = harness();
    arrange(h);
    await expect(codeOf(h.service.start({ academicYearId: 'year' }, user))).resolves.toBe(code);
    expect(h.writer.doorsFor).not.toHaveBeenCalled();
  });

  it('lets any other failure of the insert through', async () => {
    const h = harness();
    h.tx.firstScheduleRun.create.mockRejectedValue(new Error('down'));
    await expect(h.service.start({ academicYearId: 'year' }, user)).rejects.toThrow('down');
  });

  it('starts although the sweep before it failed', async () => {
    const h = harness();
    const sweep = jest.spyOn(h.service, 'sweep').mockRejectedValue(new Error('down'));
    await expect(h.service.start({ academicYearId: 'year' }, user)).resolves.toEqual({ runId: 'run-1' });
    await h.done();
    expect(sweep).toHaveBeenCalled();
  });
});

describe('a school in Direkt that has not answered', () => {
  /** The year has a publication that still holds, and the school's answer is `answered`. */
  const reach = (h: Harness, mode: 'DIRECT' | 'DRAFT', answered: boolean) => {
    const otherwise = h.tx.$queryRaw.getMockImplementation()!;
    h.tx.$queryRaw.mockImplementation(async (query: { strings?: readonly string[] }) => {
      const sql = query.strings?.join('?') ?? '';
      if (sql.includes('school_publish_mode')) return [{ mode }];
      if (sql.includes('direct_reach_facts')) return [{ publishedAt: new Date(), validFrom: new Date('2027-01-11'), validTo: new Date('2027-06-11'), acknowledgedAt: null, answered }];
      return otherwise(query);
    });
  };
  const stoppedRun = (h: Harness) => {
    h.tx.firstScheduleRun.findUnique.mockResolvedValue(rowOf({ status: 'STOPPED' }));
    h.tx.firstScheduleRun.findFirst.mockResolvedValue({ id: 'run-1' });
  };

  it('is asked at the start and at Fortsätt, before anything is made', async () => {
    const h = harness();
    reach(h, 'DIRECT', false);
    await expect(codeOf(h.service.start({ academicYearId: 'year' }, user))).resolves.toBe('DIRECT_REACH_UNANSWERED');
    expect(h.tx.firstScheduleRun.create).not.toHaveBeenCalled();
    stoppedRun(h);
    await expect(codeOf(h.service.continueRun('run-1', user))).resolves.toBe('DIRECT_REACH_UNANSWERED');
    expect(h.tx.$executeRaw.mock.calls.some((call) => (call[0] as { strings?: string[] }).strings?.join('?').includes('"attempt" + 1'))).toBe(false);
    expect(h.writer.doorsFor).not.toHaveBeenCalled();
  });

  it.each([
    ['in Direkt and has answered', 'DIRECT', true],
    ['in Utkast', 'DRAFT', false],
  ] as const)('is not asked of a school that is %s', async (_label, mode, answered) => {
    const h = harness();
    reach(h, mode, answered);
    await expect(h.service.start({ academicYearId: 'year' }, user)).resolves.toEqual({ runId: 'run-1' });
    stoppedRun(h);
    await h.done();
    await expect(h.service.continueRun('run-1', user)).resolves.toEqual({ runId: 'run-1' });
    await h.done();
  });
});

describe('two runs at a time', () => {
  /** Three years' runs started one after the other: the third waits for a turn. */
  const three = async (h: Harness, board: ReturnType<typeof gate>) => {
    (h.doors.read as jest.Mock).mockImplementation(board.read);
    for (const id of ['run-1', 'run-2', 'run-3']) {
      h.tx.firstScheduleRun.create.mockResolvedValueOnce({ id });
      await h.service.start({ academicYearId: `year-of-${id}` }, user);
    }
    await board.held();
    for (let tick = 0; tick < 20; tick += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(h.states.map((state) => state.runId)).toEqual(['run-1', 'run-2']);
    expect(h.service.running).toEqual(['run-1', 'run-2', 'run-3']);
  };
  const view = { bricks: [], lessons: 1, laid: 1, groups: new Map() };

  it('hands the turn on and keeps count: a run started while two work waits, also after one has passed its turn', async () => {
    const h = harness();
    const boards = new Map<string, ReturnType<typeof gate>>();
    const boardOf = (id: string) => boards.get(id) ?? boards.set(id, gate(view)).get(id)!;
    const started: string[] = [];
    h.writer.doorsFor.mockImplementation((state: RunState) => {
      started.push(state.runId);
      return { ...h.doors, read: boardOf(state.runId).read as never };
    });
    const start = async (id: string) => {
      h.tx.firstScheduleRun.create.mockResolvedValueOnce({ id });
      await h.service.start({ academicYearId: `year-of-${id}` }, user);
      for (let tick = 0; tick < 20; tick += 1) await new Promise((resolve) => setImmediate(resolve));
    };
    for (const id of ['run-1', 'run-2', 'run-3']) await start(id);
    expect(started).toEqual(['run-1', 'run-2']);
    boardOf('run-1').open();
    for (let tick = 0; tick < 40; tick += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(started).toEqual(['run-1', 'run-2', 'run-3']);
    await start('run-4');
    expect(started).toEqual(['run-1', 'run-2', 'run-3']);
    for (const id of ['run-2', 'run-3', 'run-4']) boardOf(id).open();
    await h.done();
  });

  it('works two and lets the third wait, pending and alive, until one is done', async () => {
    const h = harness();
    const board = gate(view);
    await three(h, board);
    board.open();
    await h.done();
    expect(h.states.map((state) => state.runId)).toEqual(['run-1', 'run-2', 'run-3']);
  });

  it('ends a waiting run that is stopped at once, with nothing read of the board', async () => {
    const h = harness();
    const board = gate(view);
    await three(h, board);
    await h.service.stop('run-3', user);
    for (let tick = 0; tick < 20; tick += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(h.service.running).toEqual(['run-1', 'run-2']);
    expect(writes(h).at(-1)).toEqual({ where: { id: 'run-3', attempt: 1, status: 'STOPPING' }, data: { status: 'STOPPED', stopReason: 'ASKED', finishedAt: expect.any(Date) } });
    expect(h.writer.doorsFor).toHaveBeenCalledTimes(2);
    board.open();
    await h.done();
  });

  it('leaves a waiting run the heartbeat finds gone, and says nothing when a stop cannot be written', async () => {
    const h = harness();
    const board = gate(view);
    await three(h, board);
    const flights = (h.service as unknown as { inFlight: Map<string, unknown> }).inFlight;
    const renew = (h.service as unknown as { renew(flight: unknown): Promise<void> }).renew.bind(h.service);
    const before = writes(h).length;
    h.tx.$queryRaw.mockResolvedValueOnce([]);
    await renew(flights.get('run-3'));
    for (let tick = 0; tick < 20; tick += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(h.service.running).toEqual(['run-1', 'run-2']);
    expect(writes(h)).toHaveLength(before);
    board.open();
    await h.done();
    expect(h.writer.doorsFor).toHaveBeenCalledTimes(2);

    const failing = harness();
    const held = gate(view);
    await three(failing, held);
    failing.tx.firstScheduleRun.updateMany.mockRejectedValueOnce(new Error('down'));
    failing.tx.firstScheduleRun.updateMany.mockRejectedValueOnce(new Error('down'));
    failing.tx.firstScheduleRun.updateMany.mockResolvedValueOnce({ count: 1 });
    const warn = jest.spyOn((failing.service as unknown as { logger: { warn(message: string): void } }).logger, 'warn');
    failing.tx.firstScheduleRun.updateMany.mockReset().mockResolvedValueOnce({ count: 1 }).mockRejectedValueOnce(new Error('down')).mockResolvedValue({ count: 1 });
    await failing.service.stop('run-3', user);
    for (let tick = 0; tick < 20; tick += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be marked stopped [runId=run-3'));
    held.open();
    await failing.done();
  });

  it('fails the waiting run with the others on SIGTERM, and never starts it', async () => {
    const h = harness();
    const board = gate(view);
    await three(h, board);
    await h.service.onModuleDestroy();
    expect(writes(h).filter((write) => write.data.errorCode === FIRST_SCHEDULE_INTERRUPTED).map((write) => write.where.id)).toEqual(['run-1', 'run-2', 'run-3']);
    board.open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.writer.doorsFor).toHaveBeenCalledTimes(2);
  });

  it('ends a start that comes in after the shutdown at once', async () => {
    const h = harness();
    await h.service.onModuleDestroy();
    await expect(h.service.start({ academicYearId: 'year' }, user)).resolves.toEqual({ runId: 'run-1' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(writes(h).at(-1)!.data).toMatchObject({ status: 'FAILED', errorCode: FIRST_SCHEDULE_INTERRUPTED });
    expect(h.service.running).toEqual([]);
    expect(h.writer.doorsFor).not.toHaveBeenCalled();

    h.tx.firstScheduleRun.updateMany.mockRejectedValue(new Error('down'));
    const warn = jest.spyOn((h.service as unknown as { logger: { warn(message: string): void } }).logger, 'warn');
    await h.service.start({ academicYearId: 'year' }, user);
    await new Promise((resolve) => setImmediate(resolve));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be marked interrupted'));
  });
});

describe('the task', () => {
  const start = async (h: Harness) => {
    await h.service.start({ academicYearId: 'year' }, user);
    await h.done();
  };
  const failureOf = (h: Harness) => writes(h).find((write) => write.data.status === 'FAILED');

  it('keeps a code of a failure and never its words, a teacher’s name among them', async () => {
    const h = harness();
    (h.doors.read as jest.Mock).mockRejectedValue(new ConflictException({ message: 'Zebulon Domaren är inte tillgänglig.', code: 'SOME_REFUSAL' }));
    await start(h);
    expect(failureOf(h)!.data).toMatchObject({ status: 'FAILED', errorCode: 'SOME_REFUSAL', error: FIRST_SCHEDULE_ERRORS[FIRST_SCHEDULE_FAILED] });
    expect(failureOf(h)!.data.errorParams).toBe(Prisma.DbNull);
    expect(JSON.stringify(writes(h))).not.toContain('Zebulon');
    expect(failureOf(h)!.where).toEqual({ id: 'run-1', attempt: 1, status: { in: ['PENDING', 'RUNNING', 'STOPPING'] } });
  });

  it('says the general code of a failure that has none, not the database’s text', async () => {
    const h = harness();
    (h.doors.read as jest.Mock).mockRejectedValue(new Error('Key ("name")=(Zebulon) exists'));
    await start(h);
    expect(failureOf(h)!.data.errorCode).toBe(FIRST_SCHEDULE_FAILED);
    expect(JSON.stringify(writes(h))).not.toContain('Zebulon');
  });

  it('writes nothing more when the run is no longer this attempt’s', async () => {
    const h = harness();
    (h.doors.read as jest.Mock).mockRejectedValue(new RunGone());
    await start(h);
    expect(writes(h)).toEqual([]);
  });

  it('writes nothing more when the run was lost, whether it ended or threw', async () => {
    for (const throws of [false, true]) {
      const h = harness();
      (h.doors.read as jest.Mock).mockImplementation(async () => {
        h.controls[0]!.lost = true;
        if (throws) throw new Error('row security');
        return { bricks: [], lessons: 3, laid: 3, groups: new Map() };
      });
      await start(h);
      expect(writes(h)).toEqual([]);
    }
  });

  it('logs when the row cannot be marked, and goes quietly', async () => {
    const h = harness();
    (h.doors.read as jest.Mock).mockRejectedValue(new Error('boom'));
    h.tx.firstScheduleRun.updateMany.mockRejectedValue(new Error('row security'));
    await expect(start(h)).resolves.toBeUndefined();
  });

  it('ends STOPPED when the school asked it to stop', async () => {
    const h = harness();
    (h.doors.read as jest.Mock).mockImplementation(async () => {
      h.controls[0]!.stopping = true;
      return { bricks: [brick], lessons: 3, laid: 1, groups: new Map() };
    });
    await start(h);
    expect(writes(h).at(-1)!.data).toMatchObject({ status: 'STOPPED', stopReason: 'ASKED' });
  });

  it('waits out a hand edit that holds the year, three times, and then fails the run', async () => {
    const h = harness();
    let locks = 0;
    h.tx.$executeRaw.mockImplementation(async (first: { raw?: readonly string[] } | readonly string[]) => {
      const sql = Array.isArray(first) ? first.join('?') : '';
      if (sql.includes('pg_advisory_xact_lock')) {
        locks += 1;
        // The start's own lock is the first.
        if (locks > 1) throw new Error('canceling statement due to lock timeout');
      }
      return 1;
    });
    await start(h);
    expect(locks).toBe(4);
    expect(failureOf(h)!.data.errorCode).toBe(SCHEDULE_BUSY);
    expect(h.writer.doorsFor).not.toHaveBeenCalled();
  });

  it('tries a failure that is not a changed board only once', async () => {
    const h = harness();
    h.versions.snapshotInTransaction.mockRejectedValue(new Error('down'));
    await start(h);
    expect(h.versions.snapshotInTransaction).toHaveBeenCalledTimes(1);
    expect(failureOf(h)!.data.errorCode).toBe(FIRST_SCHEDULE_FAILED);
  });

  it('waits out a publication before it saves its version, longer than the three tries of a hand edit', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const h = harness();
      let holding = 5;
      h.versions.snapshotInTransaction.mockImplementation(async () => {
        if (holding-- > 0) throw new ConflictException({ message: 'Publicering pågår.', code: PUBLISH_IN_PROGRESS });
        return { id: 'version' };
      });
      await h.service.start({ academicYearId: 'year' }, user);
      for (let second = 0; second < 8; second += 1) await jest.advanceTimersByTimeAsync(1_000);
      await h.done();
      expect(h.versions.snapshotInTransaction).toHaveBeenCalledTimes(6);
      expect(failureOf(h)).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('begins nothing when the row is not pending any more', async () => {
    const h = harness();
    h.tx.$executeRaw.mockImplementation(async (first: { strings?: readonly string[] }) => (first.strings?.join('?').includes('"versionId" =') ? 0 : 1));
    await start(h);
    expect(h.writer.doorsFor).not.toHaveBeenCalled();
    expect(writes(h)).toEqual([]);
  });

  it('refuses to begin beside a generation that started meanwhile', async () => {
    const h = harness();
    h.tx.optimizationJob.findMany.mockResolvedValueOnce([]).mockResolvedValue([{ status: 'PENDING', leaseUntil: null, createdAt: new Date() }]);
    await start(h);
    expect(failureOf(h)!.data.errorCode).toBe('FIRST_SCHEDULE_GENERATE_RUNNING');
  });

  it('renews the lease and reads the school’s stop while a step is writing', async () => {
    const h = harness();
    const board = gate({ bricks: [], lessons: 1, laid: 1, groups: new Map() });
    (h.doors.read as jest.Mock).mockImplementation(board.read);
    await h.service.start({ academicYearId: 'year' }, user);
    await board.held();
    const flight = { state: h.states[0]!, control: h.controls[0]! };
    const renew = (h.service as unknown as { renew(flight: unknown): Promise<void> }).renew.bind(h.service);

    h.tx.$queryRaw.mockResolvedValueOnce([{ status: 'RUNNING' }]);
    await renew(flight);
    expect(flight.control).toMatchObject({ stopping: false, lost: false });
    h.tx.$queryRaw.mockResolvedValueOnce([{ status: 'STOPPING' }]);
    await renew(flight);
    expect(flight.control.stopping).toBe(true);
    h.tx.$queryRaw.mockResolvedValueOnce([]);
    await renew(flight);
    expect(flight.control.lost).toBe(true);
    h.tx.$queryRaw.mockRejectedValueOnce(new Error('down'));
    await expect(renew(flight)).resolves.toBeUndefined();

    // A beat that is still out: the next is skipped, or a slow database collects them.
    let answer: (rows: unknown[]) => void = () => undefined;
    h.tx.$queryRaw.mockClear();
    h.tx.$queryRaw.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const slow = renew(flight);
    await new Promise((resolve) => setImmediate(resolve));
    await renew(flight);
    expect(h.tx.$queryRaw).toHaveBeenCalledTimes(1);
    answer([{ status: 'RUNNING' }]);
    await slow;
    await renew(flight);
    expect(h.tx.$queryRaw).toHaveBeenCalledTimes(2);
    board.open();
    await h.done();
  });

  it('says that a run ended only when its row was still this process’s to end', async () => {
    const h = harness();
    const logger = (h.service as unknown as { logger: { log(message: string): void; warn(message: string): void } }).logger;
    const log = jest.spyOn(logger, 'log');
    const warn = jest.spyOn(logger, 'warn');
    h.tx.firstScheduleRun.updateMany.mockResolvedValue({ count: 0 });
    await h.service.start({ academicYearId: 'year' }, user);
    await h.done();
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('First schedule ended'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('taken from this process'));
  });
});

describe('the restart and the sweep', () => {
  it('marks its own runs interrupted at once on SIGTERM, takes no further step, and leaves the runner', async () => {
    const h = harness();
    const board = gate({ bricks: [brick], lessons: 3, laid: 1, groups: new Map() });
    (h.doors.read as jest.Mock).mockImplementation(board.read);
    await h.service.start({ academicYearId: 'year' }, user);
    await board.held();
    await h.service.onModuleDestroy();
    expect(h.jobs.unregister).toHaveBeenCalledWith(FIRST_SCHEDULE_SWEEP_JOB);
    expect(h.controls[0]!.interrupted).toBe(true);
    expect(writes(h).at(-1)!.data).toMatchObject({ status: 'FAILED', errorCode: FIRST_SCHEDULE_INTERRUPTED, error: FIRST_SCHEDULE_ERRORS[FIRST_SCHEDULE_INTERRUPTED] });
    const count = writes(h).length;
    board.open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(writes(h)).toHaveLength(count);
    expect(h.service.running).toEqual([]);
  });

  it('registers its sweep, unless background jobs are off or there is no runner', () => {
    const on = harness();
    on.service.onModuleInit();
    expect(on.jobs.register.mock.calls[0]![0]).toMatchObject({ name: FIRST_SCHEDULE_SWEEP_JOB });
    const off = harness({ background: false });
    off.service.onModuleInit();
    expect(off.jobs.register).not.toHaveBeenCalled();
    new FirstScheduleService({} as never, {} as never, {} as never, {} as never).onModuleInit();
  });

  it('reports what each pass of the sweep did, and a failed one by its name', async () => {
    const h = harness();
    await h.service.tick();
    expect(h.jobs.settled).toHaveBeenLastCalledWith(FIRST_SCHEDULE_SWEEP_JOB, expect.any(Date), { ok: true, counts: { changed: 2 } });
    h.tx.$queryRaw.mockRejectedValue(new Error('down'));
    const first = h.service.tick();
    const second = h.service.tick();
    await Promise.all([first, second]);
    expect(h.jobs.settled).toHaveBeenLastCalledWith(FIRST_SCHEDULE_SWEEP_JOB, expect.any(Date), { ok: false, error: 'Error' });
    expect(h.jobs.settled).toHaveBeenCalledTimes(2);
  });

  it('counts nothing when the sweep answers no row', async () => {
    const h = harness();
    h.tx.$queryRaw.mockResolvedValue([]);
    await expect(h.service.sweep()).resolves.toBe(0);
  });
});

describe('stop', () => {
  it('asks the row, and tells the task of this process at once', async () => {
    const h = harness();
    const board = gate({ bricks: [], lessons: 1, laid: 1, groups: new Map() });
    (h.doors.read as jest.Mock).mockImplementation(board.read);
    await h.service.start({ academicYearId: 'year' }, user);
    await board.held();
    await h.service.stop('run-1', user);
    expect(writes(h)[0]).toEqual({ where: { id: 'run-1', status: { in: ['PENDING', 'RUNNING'] } }, data: { status: 'STOPPING' } });
    expect(h.controls[0]!.stopping).toBe(true);
    board.open();
    await h.done();
  });

  it('is no error for a run already stopping, a 409 for one that has ended and a 404 for one that is not there', async () => {
    const h = harness();
    h.tx.firstScheduleRun.updateMany.mockResolvedValue({ count: 0 });
    h.tx.firstScheduleRun.findUnique.mockResolvedValue({ status: 'STOPPING' });
    await expect(h.service.stop('run-1', user)).resolves.toBeUndefined();
    h.tx.firstScheduleRun.findUnique.mockResolvedValue({ status: 'SUCCEEDED' });
    await expect(codeOf(h.service.stop('run-1', user))).resolves.toBe(FIRST_SCHEDULE_NOT_ACTIVE);
    h.tx.firstScheduleRun.findUnique.mockResolvedValue(null);
    await expect(codeOf(h.service.stop('run-1', user))).resolves.toBe(FIRST_SCHEDULE_NOT_FOUND);
  });
});

describe('continue', () => {
  const stopped = (over: Record<string, unknown> = {}) => rowOf({ status: 'STOPPED', ownLessons: { a: 'd' }, attempt: 3, ...over });

  it('adds who pressed to the run’s drivers', async () => {
    const h = harness();
    h.tx.firstScheduleRun.findUnique.mockResolvedValue(stopped());
    h.tx.firstScheduleRun.findFirst.mockResolvedValue({ id: 'run-1' });
    await h.service.continueRun('run-1', user);
    await h.done();
    const update = h.tx.$executeRaw.mock.calls.map((call) => call[0] as { strings?: string[]; values?: unknown[] }).find((query) => query.strings?.join('?').includes('"attempt" + 1'))!;
    expect(update.strings!.join('?')).toContain('"drivenBy" = array_append(array_remove("drivenBy", ?::uuid), ?::uuid)');
    // A run that waits for its turn is PENDING with no phase: the last attempt's is not left on it.
    expect(update.strings!.join('?')).toContain('"phase" = NULL, "pass" = 0, "round" = 0, "rounds" = 0, "roundGrade" = NULL');
    expect(update.values!.filter((value) => value === user.userId)).toHaveLength(2);
  });

  it('starts a new attempt with the same version and state, and saves no other', async () => {
    const h = harness();
    h.tx.firstScheduleRun.findUnique.mockResolvedValue(stopped({ mayMoveStanding: true }));
    h.tx.firstScheduleRun.findFirst.mockResolvedValue({ id: 'run-1' });
    // The lesson the run owns stands as it left it.
    const otherwise = h.tx.$queryRaw.getMockImplementation()!;
    h.tx.$queryRaw.mockImplementation(async (query: { strings?: readonly string[] }) =>
      query.strings?.join('?').includes('WITH lesson') ? [{ id: 'a', digest: 'd', isLocked: false, isGenerated: true, state: 'b'.repeat(32) }] : otherwise(query),
    );
    await h.service.continueRun('run-1', user);
    await h.done();
    expect(h.versions.snapshotInTransaction).not.toHaveBeenCalled();
    expect(h.states[0]).toMatchObject({ attempt: 4, versionId: 'version', boardState: 'a'.repeat(32), mayMoveStanding: true });
    expect([...h.states[0]!.own]).toEqual([['a', 'd']]);
  });

  it.each([
    ['not there', null, null, FIRST_SCHEDULE_NOT_FOUND],
    ['undone', stopped({ undoneAt: new Date() }), 'run-1', FIRST_SCHEDULE_UNDONE],
    ['not the year’s latest', stopped(), 'run-9', FIRST_SCHEDULE_NOT_CONTINUABLE],
    ['not stopped or failed', stopped({ status: 'SUCCEEDED' }), 'run-1', FIRST_SCHEDULE_NOT_CONTINUABLE],
  ])('refuses a run that is %s', async (_label, row, latest, code) => {
    const h = harness();
    h.tx.firstScheduleRun.findUnique.mockResolvedValue(row);
    h.tx.firstScheduleRun.findFirst.mockResolvedValue(latest === null ? null : { id: latest });
    await expect(codeOf(h.service.continueRun('run-1', user))).resolves.toBe(code);
    expect(h.writer.doorsFor).not.toHaveBeenCalled();
  });

  it('refuses a run that somebody else continued first, and two at once', async () => {
    const h = harness();
    h.tx.firstScheduleRun.findUnique.mockResolvedValue(stopped({ status: 'FAILED' }));
    h.tx.firstScheduleRun.findFirst.mockResolvedValue({ id: 'run-1' });
    h.tx.$executeRaw.mockResolvedValue(0);
    await expect(codeOf(h.service.continueRun('run-1', user))).resolves.toBe(FIRST_SCHEDULE_NOT_CONTINUABLE);
    h.tx.$executeRaw.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'x' }));
    await expect(codeOf(h.service.continueRun('run-1', user))).resolves.toBe(FIRST_SCHEDULE_ALREADY_RUNNING);
    h.tx.$executeRaw.mockRejectedValue(new Error('down'));
    await expect(h.service.continueRun('run-1', user)).rejects.toThrow('down');
  });

  it('refuses a run whose version has been removed: what it laid next would have no way back', async () => {
    const h = harness();
    h.tx.firstScheduleRun.findUnique.mockResolvedValue(stopped());
    h.tx.firstScheduleRun.findFirst.mockResolvedValue({ id: 'run-1' });
    h.tx.scheduleVersion.findUnique.mockResolvedValue(null);
    await expect(codeOf(h.service.continueRun('run-1', user))).resolves.toBe(FIRST_SCHEDULE_VERSION_GONE);
    expect(h.tx.scheduleVersion.findUnique.mock.calls[0]![0].where).toEqual({ id: 'version' });
    expect(h.tx.$executeRaw.mock.calls.some((call) => (call[0] as { strings?: string[] }).strings?.join('?').includes('"attempt" + 1'))).toBe(false);
    expect(h.writer.doorsFor).not.toHaveBeenCalled();
  });

  it('carries over a row with no version yet as a run that will save one', async () => {
    const h = harness();
    h.tx.firstScheduleRun.findUnique.mockResolvedValue(stopped({ status: 'FAILED', versionId: null, boardState: null }));
    h.tx.firstScheduleRun.findFirst.mockResolvedValue({ id: 'run-1' });
    await h.service.continueRun('run-1', user);
    await h.done();
    expect(h.versions.snapshotInTransaction).toHaveBeenCalledTimes(1);
  });
});

describe('undo', () => {
  it('sweeps first, so that a run whose process is gone can be undone as the panel shows it', async () => {
    const h = harness();
    const sweep = jest.spyOn(h.service, 'sweep').mockResolvedValue(1);
    h.tx.firstScheduleRun.findUnique.mockResolvedValue(rowOf({ status: 'FAILED' }));
    h.tx.firstScheduleRun.findFirst.mockResolvedValue({ id: 'run-1' });
    h.versions.restore.mockResolvedValue({ restoredLessons: 1, safetyVersionId: 's' });
    await h.service.undo('run-1', {}, user);
    expect(sweep).toHaveBeenCalled();
    expect(sweep.mock.invocationCallOrder[0]!).toBeLessThan(h.tx.firstScheduleRun.findUnique.mock.invocationCallOrder[0]!);
  });

  it('restores the run’s version while the year holds what it left, and marks the run in the same transaction', async () => {
    const h = harness();
    h.tx.firstScheduleRun.findUnique.mockResolvedValue(rowOf());
    h.tx.firstScheduleRun.findFirst.mockResolvedValue({ id: 'run-1' });
    h.versions.restore.mockImplementation(async (_id: string, _user: unknown, _accepted: unknown, also: (tx: unknown) => Promise<void>) => {
      await also(h.tx);
      return { restoredLessons: 2, safetyVersionId: 'safety' };
    });
    await expect(h.service.undo('run-1', {}, user)).resolves.toEqual({ restoredLessons: 2, safetyVersionId: 'safety' });
    expect(h.versions.restore.mock.calls[0]!.slice(0, 3)).toEqual(['version', user, { expectedState: 'a'.repeat(32) }]);
    expect(writes(h)[0]).toEqual({ where: { id: 'run-1', attempt: 1, versionId: 'version', undoneAt: null, status: { in: ['SUCCEEDED', 'STOPPED', 'FAILED'] } }, data: { undoneAt: expect.any(Date) } });

    await h.service.undo('run-1', { confirmHandChanged: 4 }, user);
    expect(h.versions.restore.mock.calls[1]![2]).toEqual({ expectedState: 'a'.repeat(32), confirmHandChanged: 4 });
  });

  it('takes the restore back when the run moved on meanwhile', async () => {
    const h = harness();
    h.tx.firstScheduleRun.findUnique.mockResolvedValue(rowOf());
    h.tx.firstScheduleRun.findFirst.mockResolvedValue({ id: 'run-1' });
    h.tx.firstScheduleRun.updateMany.mockResolvedValue({ count: 0 });
    h.versions.restore.mockImplementation(async (_id: string, _user: unknown, _accepted: unknown, also: (tx: unknown) => Promise<void>) => also(h.tx));
    await expect(h.service.undo('run-1', {}, user)).rejects.toMatchObject({ response: { code: FIRST_SCHEDULE_NOT_UNDOABLE, params: { reason: 'MOVED_ON' } } });
  });

  it.each([
    ['NOT_LATEST', rowOf(), 'run-9'],
    ['ACTIVE', rowOf({ status: 'RUNNING' }), 'run-1'],
    ['NO_VERSION', rowOf({ versionId: null }), 'run-1'],
    ['UNDONE', rowOf({ undoneAt: new Date() }), 'run-1'],
    ['OTHERS_WROTE', rowOf({ othersWroteAt: new Date() }), 'run-1'],
  ])('refuses with the reason %s', async (reason, row, latest) => {
    const h = harness();
    h.tx.firstScheduleRun.findUnique.mockResolvedValue(row);
    h.tx.firstScheduleRun.findFirst.mockResolvedValue({ id: latest });
    await expect(h.service.undo('run-1', {}, user)).rejects.toMatchObject({ response: { code: FIRST_SCHEDULE_NOT_UNDOABLE, params: { reason } } });
    expect(h.versions.restore).not.toHaveBeenCalled();
  });
});

describe('the panel’s read', () => {
  const read = async (row: unknown, arrange: (h: Harness) => void = () => undefined) => {
    const h = harness();
    h.tx.firstScheduleRun.findFirst.mockResolvedValue(row);
    h.tx.scheduleVersion.findUnique.mockResolvedValue({ createdById: 'admin', createdAt: new Date('2026-12-25T10:00:00Z') });
    h.tx.user.findUnique.mockResolvedValue({ firstName: 'Alva', lastName: 'Ek' });
    arrange(h);
    return { h, result: await h.service.latest('year', user) };
  };
  const hashes = (h: Harness) => h.tx.$queryRaw.mock.calls.filter((call) => (call[0] as { strings: string[] }).strings.join('?').includes('AS state'));

  it('answers no run for a year that has had none', async () => {
    await expect(read(null).then((value) => value.result)).resolves.toEqual({ run: null });
  });

  it('reads a run that goes without hashing the year', async () => {
    const { h, result } = await read(rowOf({ status: 'RUNNING', finishedAt: null, stopReason: null }));
    expect(hashes(h)).toHaveLength(0);
    expect(result.run).toMatchObject({ status: 'RUNNING', canContinue: false, canUndo: false, changed: null, startedBy: 'Alva Ek', finishedAt: null, undoneAt: null, leftover: [] });
  });

  it('offers Ångra allt on an ended run while the year holds what it left', async () => {
    const { h, result } = await read(rowOf());
    expect(hashes(h)).toHaveLength(1);
    expect(result.run).toMatchObject({ canUndo: true, canContinue: false, changed: null, versionId: 'version', createdAt: '2026-12-25T10:00:00.000Z', placed: 0 });
    // What the run itself put on the board is counted from the lessons it owns.
    const own = await read(rowOf({ status: 'STOPPED', ownLessons: { a: 'd', b: 'e' } }));
    expect(own.result.run).toMatchObject({ placed: 2 });
  });

  it('says who wrote last and when, when the year is another', async () => {
    const at = new Date('2026-12-25T11:00:00Z');
    const { h, result } = await read(rowOf({ status: 'STOPPED', boardState: 'c'.repeat(32) }), (value) => value.tx.scheduleChangeLog.findFirst.mockResolvedValue({ actorId: 'other', createdAt: at }));
    expect(result.run).toMatchObject({ canUndo: false, canContinue: true, changed: { at: at.toISOString(), by: 'Alva Ek' } });
    const where = h.tx.scheduleChangeLog.findFirst.mock.calls[0]![0].where;
    expect(where.OR).toHaveLength(2);
  });

  it('leaves everybody who drove an attempt out of what was changed while the run went, since its writes are in their names', async () => {
    const { h } = await read(rowOf({ status: 'STOPPED', boardState: 'c'.repeat(32), drivenBy: ['admin', 'second'] }), (value) => value.tx.scheduleChangeLog.findFirst.mockResolvedValue(null));
    expect(h.tx.scheduleChangeLog.findFirst.mock.calls[0]![0].where.OR).toEqual([
      { createdAt: { gt: new Date('2026-12-25T10:05:00Z') } },
      { createdAt: { gt: new Date('2026-12-25T10:00:00Z') }, OR: [{ actorId: null }, { actorId: { notIn: ['admin', 'second'] } }] },
    ]);
  });

  it('says that somebody did, without a name or a time the log does not hold', async () => {
    const { result } = await read(rowOf({ othersWroteAt: new Date() }), (value) => value.tx.scheduleChangeLog.findFirst.mockResolvedValue(null));
    expect(result.run!.changed).toEqual({ at: null, by: null });
    const nameless = await read(rowOf({ othersWroteAt: new Date() }), (value) => {
      value.tx.scheduleChangeLog.findFirst.mockResolvedValue({ actorId: null, createdAt: new Date() });
      value.tx.scheduleVersion.findUnique.mockResolvedValue({ createdById: null, createdAt: new Date() });
    });
    expect(nameless.result.run!.changed!.by).toBeNull();
    expect(nameless.result.run!.startedBy).toBeNull();
  });

  it('has no name for a person who is gone', async () => {
    const { result } = await read(rowOf(), (value) => value.tx.user.findUnique.mockResolvedValue(null));
    expect(result.run!.startedBy).toBeNull();
  });

  it('shows a run whose lease has run out as the sweep will leave it', async () => {
    const { result } = await read(rowOf({ status: 'RUNNING', leaseUntil: new Date(Date.now() - 1000), finishedAt: null }));
    expect(result.run).toMatchObject({ status: 'FAILED', errorCode: 'FIRST_SCHEDULE_ABANDONED', canContinue: true });
    expect(result.run!.error).toBe(FIRST_SCHEDULE_ERRORS['FIRST_SCHEDULE_ABANDONED']);
  });

  it('says that something was published since the version was saved, with the school’s publication mode now', async () => {
    for (const mode of ['DIRECT', 'DRAFT'] as const) {
      const { h, result } = await read(rowOf(), (value) => {
        value.tx.timetablePublication.count.mockResolvedValue(1);
        const otherwise = value.tx.$queryRaw.getMockImplementation()!;
        value.tx.$queryRaw.mockImplementation(async (query: { strings?: readonly string[] }) => (query.strings?.join('?').includes('school_publish_mode') ? [{ mode }] : otherwise(query)));
      });
      expect(result.run!.publishedSince).toBe(mode);
      expect(h.tx.timetablePublication.count.mock.calls[0]![0].where).toEqual({
        academicYearId: 'year',
        outcome: 'PUBLISHED',
        kind: { not: 'REFILL' },
        publishedAt: { gt: new Date('2026-12-25T10:00:00Z') },
      });
    }
  });

  it('says nothing published when nothing was, and asks it only of a run that can be undone', async () => {
    const none = await read(rowOf(), (value) => value.tx.timetablePublication.count.mockResolvedValue(0));
    expect(none.result.run!.publishedSince).toBeNull();
    const changed = await read(rowOf({ othersWroteAt: new Date() }), (value) => value.tx.scheduleChangeLog.findFirst.mockResolvedValue(null));
    expect(changed.result.run!.publishedSince).toBeNull();
    expect(changed.h.tx.timetablePublication.count).not.toHaveBeenCalled();
  });

  it('does not offer Fortsätt on a stopped run whose version is gone', async () => {
    const { result } = await read(rowOf({ status: 'STOPPED' }), (value) => value.tx.scheduleVersion.findUnique.mockResolvedValue(null));
    expect(result.run).toMatchObject({ canContinue: false, canUndo: false, versionId: null });
    const never = await read(rowOf({ status: 'FAILED', versionId: null }));
    expect(never.result.run!.canContinue).toBe(true);
  });

  it('offers neither on a run that is undone, or whose version is gone', async () => {
    const undone = await read(rowOf({ status: 'STOPPED', undoneAt: new Date() }));
    expect(undone.result.run).toMatchObject({ canUndo: false, canContinue: false });
    const gone = await read(rowOf(), (value) => value.tx.scheduleVersion.findUnique.mockResolvedValue(null));
    expect(gone.result.run).toMatchObject({ canUndo: false, versionId: null });
    const none = await read(rowOf({ versionId: null, leftover: null }));
    expect(none.result.run).toMatchObject({ versionId: null, leftover: null });
  });
});
