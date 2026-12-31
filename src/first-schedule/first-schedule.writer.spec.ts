import 'reflect-metadata';
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import type { FillProposal } from '../board-fill/board-fill.service';
import type { RunWrite } from '../board-fill/run-options';
import type { TrayBrick } from '../board-tray/board-tray.service';
import type { GrundschemaDigests } from '../calendar/grundschema-state';
import type { SwapProposalView } from '../swaps/swaps.service';
import { FIRST_SCHEDULE_GENERATE_RUNNING } from './first-schedule.codes';
import { ConflictException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { askLayWhatFits } from '../optimization/lay-what-fits';
import type { EnginePiece } from './first-schedule.engine';
import { WorkStopped } from '../common/breather';
import { LESSON_NOT_FOUND } from '../common/problems';
import { DIRECT_REACH_UNANSWERED } from '../publication/direct-reach';
import { PUBLISH_IN_PROGRESS } from '../publication/publish-mode';
import { ENGINE_FILL_MS, ENGINE_STOP_POLL_MS, FIRST_SCHEDULE_LEASE_SECONDS, FirstScheduleWriter, frozenOf, JOB_PROPOSAL_MS, PUBLICATION_TRIES, RunGone, strangersBeside, waitedOutPublication, type RunControl, type RunState } from './first-schedule.writer';

jest.mock('../optimization/lay-what-fits', () => ({ askLayWhatFits: jest.fn() }));
const askEngine = askLayWhatFits as jest.Mock;

const lesson = (digest: string, isLocked = false, isGenerated = true) => ({ digest, isLocked, isGenerated });
const digests = (state: string, lessons: Record<string, ReturnType<typeof lesson>>): GrundschemaDigests => ({ state, lessons: new Map(Object.entries(lessons)) });
const rows = (value: GrundschemaDigests) =>
  value.lessons.size === 0
    ? [{ id: null, digest: null, isLocked: null, isGenerated: null, state: value.state }]
    : [...value.lessons].map(([id, entry]) => ({ id, ...entry, state: value.state }));

const stateOf = (over: Partial<RunState> = {}): RunState => ({
  runId: 'run',
  attempt: 2,
  user: testUser(),
  academicYearId: 'year',
  versionId: 'version',
  mayMoveStanding: false,
  boardState: 'before',
  own: new Map(),
  frozen: new Set(),
  moved: 0,
  laid: 0,
  lessons: 3,
  ...over,
});

const brick: TrayBrick = {
  postId: 'post',
  nth: 1,
  partKey: 'part',
  lessonId: null,
  studentGroupId: 'group',
  subjectId: 'subject',
  teacherId: 'teacher',
  coTeacherId: 'co',
  minutes: 60,
  recurrence: 'ODD_WEEKS',
  startDate: '2027-01-11',
  endDate: '2027-06-11',
  blockId: null,
  cannotPlace: null,
  possibleTimes: null,
};

function harness() {
  const tx: TxMock = createTxMock();
  const prisma = createPrismaMock(tx);
  const tray = { trayOfYear: jest.fn(), trayIn: jest.fn(), lay: jest.fn() };
  const fill = { propose: jest.fn(), apply: jest.fn(), basisOf: jest.fn() };
  const swaps = { suggest: jest.fn(), apply: jest.fn() };
  const whatFits = { roomChoices: jest.fn() };
  const release = { handOverIn: jest.fn() };
  const masters = { putFlagsBackIn: jest.fn(), updateIn: jest.fn() };
  const proxy = { prepareSchedule: jest.fn() };
  const config = { get: jest.fn() };
  const writer = new FirstScheduleWriter(prisma as never, tray as never, fill as never, swaps as never, whatFits as never, release as never, masters as never, proxy as never, config as never);
  return { tx, prisma, tray, fill, swaps, whatFits, release, masters, proxy, config, writer };
}

const control = (): RunControl => ({ stopping: false, lost: false, interrupted: false });

describe('frozenOf', () => {
  it('holds everything but the run’s own lessons as it left them', () => {
    const state = stateOf({ own: new Map([['mine', 'd1'], ['touched', 'd2'], ['gone', 'd3']]) });
    frozenOf(state, digests('s', { mine: lesson('d1'), touched: lesson('other'), school: lesson('d4') }));
    expect([...state.own.keys()]).toEqual(['mine']);
    expect([...state.frozen].sort()).toEqual(['school', 'touched']);
  });

  it('holds nothing when the school said what stands may move, and still forgets what it touched', () => {
    const state = stateOf({ mayMoveStanding: true, own: new Map([['touched', 'd2']]) });
    frozenOf(state, digests('s', { touched: lesson('other'), school: lesson('d4') }));
    expect(state.frozen.size).toBe(0);
    expect(state.own.size).toBe(0);
  });
});

describe('strangersBeside', () => {
  const before = digests('a', { kept: lesson('1'), moved: lesson('2') });

  it('is nobody’s doing when only the write’s own lessons differ', () => {
    expect(strangersBeside(before, digests('b', { kept: lesson('1'), moved: lesson('3'), laid: lesson('4') }), { laid: ['laid'], moved: ['moved'] })).toBe(false);
  });

  it('counts a lesson that was given a room among the write’s own', () => {
    expect(strangersBeside(before, digests('b', { kept: lesson('1'), moved: lesson('x') }), { laid: [], moved: [], roomed: ['moved'] })).toBe(false);
  });

  it('sees a lesson the write did not name changed, removed or added', () => {
    expect(strangersBeside(before, digests('b', { kept: lesson('x'), moved: lesson('2') }), { laid: [], moved: [] })).toBe(true);
    expect(strangersBeside(before, digests('b', { moved: lesson('2') }), { laid: [], moved: [] })).toBe(true);
    expect(strangersBeside(before, digests('b', { kept: lesson('1'), moved: lesson('2'), other: lesson('5') }), { laid: [], moved: [] })).toBe(true);
  });
});

describe('the writes of a run', () => {
  function primed(before: GrundschemaDigests, after: GrundschemaDigests) {
    const h = harness();
    const answers = [rows(before), rows(after)];
    h.tx.$queryRaw.mockImplementation(async (query: { strings: readonly string[] }) => (query.strings?.join('?').includes('WITH lesson') ? answers.shift() : []));
    h.tx.$executeRaw.mockResolvedValue(1);
    h.tx.optimizationJob.findMany.mockResolvedValue([]);
    return h;
  }

  const enterAndRecord = async (write: RunWrite, written: { laid: string[]; moved: string[] }, tx: TxMock) => {
    await write.enter!(tx as never);
    await write.record(tx as never, written);
  };

  it('puts the flags back, hands what it laid to the engine, and keeps what it left for the next step', async () => {
    const before = digests('before', { stood: lesson('1', true, false) });
    const after = digests('after', { stood: lesson('2', true, false), laid: lesson('3') });
    const h = primed(before, after);
    const state = stateOf({ own: new Map() });
    const { write, commit } = h.writer.writeOf(state);
    expect(write.versionId).toBe('version');
    expect(write.budgetMs).toBe(JOB_PROPOSAL_MS);
    await enterAndRecord(write, { laid: ['laid'], moved: ['stood'] }, h.tx);
    expect(h.masters.putFlagsBackIn).toHaveBeenCalledWith(h.tx, state.user.schoolId, 'year', before.lessons, new Set(['laid']), state.user, 'DIRECT');
    expect(h.release.handOverIn).toHaveBeenCalledWith(h.tx, 'year', ['laid'], state.user);
    // Nothing is kept until the transaction has committed.
    expect(state.boardState).toBe('before');
    commit();
    expect(state.boardState).toBe('after');
    expect(state.own.get('laid')).toBe('3');
    expect(state.own.has('stood')).toBe(false);
    expect(state.moved).toBe(1);
    commit();
    expect(state.moved).toBe(1);
  });

  it('gives a lesson laid back from the tray the flags it had, and hands over only what the write made', async () => {
    // Locked by the school, then set aside: the lay locks it, and a hand-over of it would take the school's lock away.
    const before = digests('before', { parked: lesson('1', true, false) });
    const after = digests('after', { parked: lesson('2', true, false), made: lesson('3') });
    const h = primed(before, after);
    const state = stateOf();
    const { write, commit } = h.writer.writeOf(state);
    await enterAndRecord(write, { laid: ['parked', 'made'], moved: [] }, h.tx);
    expect(h.masters.putFlagsBackIn).toHaveBeenCalledWith(h.tx, state.user.schoolId, 'year', before.lessons, new Set(['made']), state.user, 'DIRECT');
    expect(h.release.handOverIn).toHaveBeenCalledWith(h.tx, 'year', ['made'], state.user);
    commit();
    expect([...state.own.keys()].sort()).toEqual(['made', 'parked']);
  });

  it('hands nothing over when all it laid was on the tray', async () => {
    const h = primed(digests('before', { parked: lesson('1') }), digests('after', { parked: lesson('2') }));
    const { write } = h.writer.writeOf(stateOf());
    await enterAndRecord(write, { laid: ['parked'], moved: [] }, h.tx);
    expect(h.release.handOverIn).not.toHaveBeenCalled();
  });

  it('keeps a lesson the run laid as its own when a later write moves it', async () => {
    const before = digests('before', { mine: lesson('1') });
    const after = digests('after', { mine: lesson('2') });
    const h = primed(before, after);
    const state = stateOf({ own: new Map([['mine', '1']]) });
    const { write, commit } = h.writer.writeOf(state);
    await enterAndRecord(write, { laid: [], moved: ['mine'] }, h.tx);
    commit();
    expect(state.own.get('mine')).toBe('2');
    expect(h.release.handOverIn).not.toHaveBeenCalled();
  });

  it('marks in the row that somebody else wrote, when the state before was not the run’s', async () => {
    const h = primed(digests('changed', { a: lesson('1') }), digests('after', { a: lesson('1') }));
    const { write } = h.writer.writeOf(stateOf());
    await enterAndRecord(write, { laid: [], moved: [] }, h.tx);
    const update = h.tx.$executeRaw.mock.calls.at(-1)![0] as { strings: string[]; values: unknown[] };
    expect(update.strings.join('?')).toContain('"othersWroteAt" = CASE WHEN ?');
    expect(update.values).toContain(true);
  });

  it('writes the row of a run that was asked to stop meanwhile too: the write that was on its way stands', async () => {
    const h = primed(digests('before', {}), digests('after', {}));
    const { write } = h.writer.writeOf(stateOf());
    await enterAndRecord(write, { laid: [], moved: [] }, h.tx);
    const update = h.tx.$executeRaw.mock.calls.at(-1)![0] as { strings: string[] };
    expect(update.strings.join('?')).toContain(`"status" IN ('RUNNING', 'STOPPING')`);
  });

  it('takes the school’s publication lock before the year’s, as every writer does', async () => {
    const h = primed(digests('before', {}), digests('after', {}));
    const taken: string[] = [];
    const sqlOf = (first: unknown) => (Array.isArray(first) ? first.join('?') : ((first as { strings?: string[] }).strings?.join('?') ?? ''));
    const rows = h.tx.$queryRaw.getMockImplementation()!;
    h.tx.$queryRaw.mockImplementation(async (first: unknown) => {
      if (sqlOf(first).includes('app.enter_grundschema_write')) taken.push('publication');
      return rows(first);
    });
    h.tx.$executeRaw.mockImplementation(async (first: unknown) => {
      if (sqlOf(first).includes('pg_advisory_xact_lock')) taken.push('year');
      return 1;
    });
    await h.writer.writeOf(stateOf()).write.enter!(h.tx as never);
    expect(taken).toEqual(['publication', 'year']);
  });

  it('takes the write back when the row is not this attempt’s any more', async () => {
    const h = primed(digests('before', {}), digests('after', {}));
    h.tx.$executeRaw.mockResolvedValue(0);
    const { write } = h.writer.writeOf(stateOf());
    await expect(enterAndRecord(write, { laid: [], moved: [] }, h.tx)).rejects.toBeInstanceOf(RunGone);
  });

  it('refuses a write that was never entered', async () => {
    const h = harness();
    const { write } = h.writer.writeOf(stateOf());
    await expect(write.record(h.tx as never, { laid: [], moved: [] })).rejects.toThrow('never entered');
  });

  it('is refused while Generera holds the year, but not after its run was abandoned', async () => {
    const h = primed(digests('before', {}), digests('after', {}));
    h.tx.optimizationJob.findMany.mockResolvedValue([{ status: 'RUNNING', leaseUntil: new Date(Date.now() + 60_000), createdAt: new Date() }]);
    await expect(h.writer.writeOf(stateOf()).write.enter!(h.tx as never)).rejects.toMatchObject({ response: { code: FIRST_SCHEDULE_GENERATE_RUNNING } });

    const gone = primed(digests('before', {}), digests('after', {}));
    gone.tx.optimizationJob.findMany.mockResolvedValue([{ status: 'RUNNING', leaseUntil: new Date(Date.now() - 3_600_000), createdAt: new Date(0) }]);
    await expect(gone.writer.writeOf(stateOf()).write.enter!(gone.tx as never)).resolves.toBeUndefined();
  });
});

describe('the doors', () => {
  const trayView = {
    bricks: [brick],
    tally: { lessons: 3, laid: 1, left: 2 },
    groups: [{ studentGroupId: 'group', left: 2, gradeSpan: { min: 7, max: 8 } }],
  };

  it('reads the tray with each group’s name once and the highest year its pupils are in', async () => {
    const h = harness();
    h.tray.trayOfYear.mockResolvedValue(trayView);
    h.tx.studentGroup.findMany.mockResolvedValue([{ id: 'group', name: '7A', gradeLevel: null }]);
    const state = stateOf();
    const doors = h.writer.doorsFor(state, control());
    const view = await doors.read();
    await doors.read();
    expect(h.tx.studentGroup.findMany).toHaveBeenCalledTimes(1);
    expect(view.groups.get('group')).toEqual({ name: '7A', gradeLevel: 8 });
    expect(view).toMatchObject({ bricks: [brick], lessons: 3, laid: 1 });
    expect([state.laid, state.lessons]).toEqual([1, 3]);
  });

  it('asks for a proposal under the run’s frozen lessons and time, with Får flytta when asked', async () => {
    const h = harness();
    h.fill.propose.mockResolvedValue({});
    const state = stateOf({ frozen: new Set(['held']) });
    const doors = h.writer.doorsFor(state, control());
    await doors.propose([brick], false);
    await doors.propose([brick], true);
    expect(h.fill.propose.mock.calls[0]![0]).toEqual({ academicYearId: 'year', scope: 'BRICKS', bricks: [{ postId: 'post', teacherId: 'teacher', minutes: 60, nth: 1 }] });
    expect(h.fill.propose.mock.calls[1]![0].mayMove).toEqual({ max: 30 });
    expect(h.fill.propose.mock.calls[0]![2]).toEqual({ frozen: state.frozen, budgetMs: JOB_PROPOSAL_MS });
  });

  it('takes a proposal in with each brick’s moves, a room only when it changes', async () => {
    const h = harness();
    h.fill.apply.mockResolvedValue({ laid: [{}], moved: ['a'] });
    const doors = h.writer.doorsFor(stateOf(), control());
    const proposal = {
      basis: 'basis',
      placed: [{ key: 'k', dayOfWeek: 2, startMinutes: 485, roomId: 'r1' }],
      moved: [
        { forBrick: 'k', lessonId: 'a', from: { roomId: 'r1' }, to: { dayOfWeek: 3, startMinutes: 600, roomId: 'r2' } },
        { forBrick: 'k', lessonId: 'b', from: { roomId: 'r1' }, to: { dayOfWeek: 4, startMinutes: 660, roomId: 'r1' } },
        { forBrick: 'other', lessonId: 'c', from: { roomId: 'r1' }, to: { dayOfWeek: 1, startMinutes: 660, roomId: null } },
      ],
    } as unknown as FillProposal;
    await expect(doors.take(proposal)).resolves.toEqual({ laid: 1, moved: 1 });
    expect(h.fill.apply.mock.calls[0]![0]).toEqual({
      academicYearId: 'year',
      basis: 'basis',
      items: [
        {
          key: 'k',
          dayOfWeek: 2,
          startTime: '08:05',
          roomId: 'r1',
          moves: [
            { lessonId: 'a', dayOfWeek: 3, startTime: '10:00', roomId: 'r2' },
            { lessonId: 'b', dayOfWeek: 4, startTime: '11:00' },
          ],
        },
      ],
    });
  });

  it('asks Gör plats as the lay form does: the best free room goes with the brick, and only a free one of rank 1', async () => {
    const h = harness();
    h.whatFits.roomChoices.mockResolvedValue({ rooms: [{ state: 'TAKEN', rank: 1, roomId: 'no' }, { state: 'FREE', rank: 2, roomId: 'second' }, { state: 'FREE', rank: 1, roomId: 'yes' }] });
    h.swaps.suggest.mockResolvedValue({ proposals: [{ id: 'first' }], makeRoom: {} });
    const state = stateOf();
    const doors = h.writer.doorsFor(state, control());
    const answer = await doors.makeRoom(brick, { dayOfWeek: 1, startMinutes: 480 } as never);
    expect(answer).toEqual({ proposal: { id: 'first' } });
    expect(h.swaps.suggest.mock.calls[0]![0]).toEqual({
      brick: {
        academicYearId: 'year',
        studentGroupId: 'group',
        subjectId: 'subject',
        minutes: 60,
        teacherId: 'teacher',
        coTeacherId: 'co',
        recurrence: 'ODD_WEEKS',
        startDate: '2027-01-11',
        endDate: '2027-06-11',
        roomId: 'yes',
      },
      limit: 8,
      makeRoom: { dayOfWeek: 1, startTime: '08:00', otherRooms: true },
    });
    expect(h.swaps.suggest.mock.calls[0]![2]).toEqual({ frozen: state.frozen });

    h.whatFits.roomChoices.mockResolvedValue({ rooms: [] });
    h.swaps.suggest.mockResolvedValue({ proposals: [], makeRoom: { stuck: 'LOCKED_IN_THE_WAY', blockers: [{ lockedLessonIds: ['l1'] }, { lockedLessonIds: [] }] } });
    const bare = await doors.makeRoom({ ...brick, teacherId: null, coTeacherId: null, startDate: null, endDate: null }, { dayOfWeek: 1, startMinutes: 480 } as never);
    expect(bare).toEqual({ proposal: null, stuck: 'LOCKED_IN_THE_WAY' });
    expect(h.swaps.suggest.mock.calls[1]![0].brick).not.toHaveProperty('roomId');
    expect(h.swaps.suggest.mock.calls[1]![0].brick).not.toHaveProperty('teacherId');
  });

  it('asks Gör plats about the brick and never about a lesson, also for one on the tray: nothing that stands is asked to be moved aside for itself', async () => {
    const h = harness();
    h.whatFits.roomChoices.mockResolvedValue({ rooms: [] });
    h.swaps.suggest.mockResolvedValue({ proposals: [], makeRoom: {} });
    const doors = h.writer.doorsFor(stateOf({ frozen: new Set(['parked']) }), control());
    await doors.makeRoom({ ...brick, lessonId: 'parked' }, { dayOfWeek: 1, startMinutes: 480 } as never);
    const asked = h.swaps.suggest.mock.calls[0]![0];
    expect(asked).not.toHaveProperty('lessonId');
    expect(asked.brick).not.toHaveProperty('lessonId');
  });

  it('lays with nothing to move through Lägg, and moves first through Tillämpa', async () => {
    const h = harness();
    const doors = h.writer.doorsFor(stateOf(), control());
    const lay = { slot: { dayOfWeek: 2, startMinutes: 540 }, roomId: 'r' };
    await expect(doors.writeRoom(brick, { lay, moves: [] } as unknown as SwapProposalView)).resolves.toEqual({ laid: 1, moved: 0 });
    expect(h.tray.lay.mock.calls[0]![0]).toEqual({ academicYearId: 'year', postId: 'post', teacherId: 'teacher', minutes: 60, partKey: 'part', dayOfWeek: 2, startTime: '09:00', roomId: 'r' });
    expect(h.swaps.apply).not.toHaveBeenCalled();

    const slot = (day: number, start: number) => ({ dayOfWeek: day, startMinutes: start, endMinutes: start + 60 });
    const moves = [
      { lessonId: 'a', from: slot(1, 480), to: slot(1, 600) },
      { lessonId: 'b', from: slot(2, 480), to: slot(2, 600), room: { from: 'r1', to: 'r2' } },
    ];
    await expect(doors.writeRoom({ ...brick, lessonId: 'parked' }, { lay, moves } as unknown as SwapProposalView)).resolves.toEqual({ laid: 1, moved: 2 });
    expect(h.swaps.apply.mock.calls[0]![0]).toEqual({
      forBrick: true,
      moves: [
        { lessonId: 'a', from: { dayOfWeek: 1, startTime: '08:00', endTime: '09:00' }, to: { dayOfWeek: 1, startTime: '10:00', endTime: '11:00' } },
        { lessonId: 'b', from: { dayOfWeek: 2, startTime: '08:00', endTime: '09:00' }, to: { dayOfWeek: 2, startTime: '10:00', endTime: '11:00' }, room: { from: 'r1', to: 'r2' } },
      ],
      lay: expect.objectContaining({ lessonId: 'parked' }),
    });
  });

  it('says where the run is in the row, renews the lease and reads the school’s stop off it', async () => {
    const h = harness();
    const signals = control();
    const doors = h.writer.doorsFor(stateOf(), signals);
    const at = { phase: 'ROUNDS' as const, pass: 1, round: 2, rounds: 3, grade: 9 };

    h.tx.$queryRaw.mockResolvedValueOnce([{ status: 'RUNNING' }]);
    await doors.step(at);
    expect(signals).toEqual({ stopping: false, lost: false, interrupted: false });
    const sql = h.tx.$queryRaw.mock.calls[0]![0] as { values: unknown[] };
    expect(sql.values).toEqual(['ROUNDS', 1, 2, 3, 9, 3, 0, 0, FIRST_SCHEDULE_LEASE_SECONDS, 'run', 2]);
    expect(doors.stopAsked()).toBe(false);

    h.tx.$queryRaw.mockResolvedValueOnce([{ status: 'STOPPING' }]);
    await doors.step(at);
    expect(signals.stopping).toBe(true);
    expect(doors.stopAsked()).toBe(true);

    h.tx.$queryRaw.mockResolvedValueOnce([]);
    await doors.step(at);
    expect(signals.lost).toBe(true);
  });

  it('recovers as the run’s own table says, and tells the time', () => {
    const doors = harness().writer.doorsFor(stateOf(), control());
    expect(doors.recover(new Error('x'))).toBeNull();
    expect(doors.now()).toBeGreaterThan(0);
  });
});

describe('a room for what the run laid without one', () => {
  const at = { lessonId: 'mine', dayOfWeek: 2, startMinutes: 485 };
  const choices = { rooms: [{ state: 'BUSY', rank: 1, roomId: 'taken' }, { state: 'FREE', rank: 2, roomId: 'second' }, { state: 'FREE', rank: 1, roomId: 'best' }] };

  function primed(before: GrundschemaDigests, after: GrundschemaDigests) {
    const h = harness();
    const answers = [rows(before), rows(after)];
    h.tx.$queryRaw.mockImplementation(async (query: { strings: readonly string[] }) => (query.strings?.join('?').includes('WITH lesson') ? answers.shift() : []));
    h.tx.$executeRaw.mockResolvedValue(1);
    h.tx.optimizationJob.findMany.mockResolvedValue([]);
    h.whatFits.roomChoices.mockResolvedValue(choices);
    return h;
  }

  it('reads the run’s own lessons that stand without a room, in the week’s order, and nothing when it has none of its own', async () => {
    const h = harness();
    h.tx.masterLesson.findMany.mockResolvedValue([{ id: 'mine', dayOfWeek: 2, startTime: new Date('1970-01-01T08:05:00.000Z') }]);
    await expect(h.writer.doorsFor(stateOf(), control()).roomless()).resolves.toEqual([]);
    expect(h.tx.masterLesson.findMany).not.toHaveBeenCalled();
    await expect(h.writer.doorsFor(stateOf({ own: new Map([['mine', 'd'], ['other', 'e']]) }), control()).roomless()).resolves.toEqual([at]);
    expect(h.tx.masterLesson.findMany.mock.calls[0]![0]).toMatchObject({ where: { id: { in: ['mine', 'other'] }, roomId: null, isParked: false }, orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }, { id: 'asc' }] });
  });

  it('writes the field’s best free room to the lesson as a machine’s proposal, and keeps the lesson as its own', async () => {
    const before = digests('before', { mine: lesson('1') });
    const h = primed(before, digests('after', { mine: lesson('2') }));
    const state = stateOf({ own: new Map([['mine', '1']]) });
    await expect(h.writer.doorsFor(state, control()).giveRoom(at)).resolves.toBe(true);
    expect(h.whatFits.roomChoices).toHaveBeenCalledWith({ lessonId: 'mine', dayOfWeek: 2, startTime: '08:05' }, state.user);
    expect(h.masters.updateIn).toHaveBeenCalledWith(h.tx, 'mine', { roomId: 'best' }, state.user, undefined, { proposal: true });
    expect(state.own.get('mine')).toBe('2');
    expect(state.boardState).toBe('after');
    expect(state.moved).toBe(0);
    expect(h.release.handOverIn).not.toHaveBeenCalled();
  });

  it('waits out a publication that holds the school’s lock', async () => {
    const before = digests('before', { mine: lesson('1') });
    const h = primed(before, digests('after', { mine: lesson('2') }));
    // The first try was rolled back: the second one reads what stood before it again.
    const answers = [rows(before), rows(before), rows(digests('after', { mine: lesson('2') }))];
    h.tx.$queryRaw.mockImplementation(async (query: { strings: readonly string[] }) => (query.strings?.join('?').includes('WITH lesson') ? answers.shift() : []));
    h.masters.updateIn.mockRejectedValueOnce(new ConflictException({ message: 'Publicering pågår.', code: PUBLISH_IN_PROGRESS }));
    await expect(h.writer.doorsFor(stateOf({ own: new Map([['mine', '1']]) }), control()).giveRoom(at)).resolves.toBe(true);
    expect(h.masters.updateIn).toHaveBeenCalledTimes(2);
  });

  it('writes nothing when no room is free and allowed', async () => {
    const h = harness();
    h.whatFits.roomChoices.mockResolvedValue({ rooms: [{ state: 'BUSY', rank: null, roomId: 'taken' }, { state: 'FREE', rank: null, roomId: 'not-allowed' }] });
    await expect(h.writer.doorsFor(stateOf({ own: new Map([['mine', '1']]) }), control()).giveRoom(at)).resolves.toBe(false);
    expect(h.masters.updateIn).not.toHaveBeenCalled();
    expect(h.tx.optimizationJob.findMany).not.toHaveBeenCalled();
  });

  it('lets a lesson that has been taken away be, and ends on any other failure of the question', async () => {
    const h = harness();
    const door = h.writer.doorsFor(stateOf({ own: new Map([['mine', '1']]) }), control());
    h.whatFits.roomChoices.mockRejectedValueOnce(new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND }));
    await expect(door.giveRoom(at)).resolves.toBe(false);
    h.whatFits.roomChoices.mockRejectedValueOnce(new Error('down'));
    await expect(door.giveRoom(at)).rejects.toThrow('down');
    expect(h.masters.updateIn).not.toHaveBeenCalled();
  });

  it('leaves a lesson somebody has written since: it is the school’s', async () => {
    const h = primed(digests('before', { mine: lesson('another') }), digests('after', {}));
    const state = stateOf({ own: new Map([['mine', '1']]) });
    await expect(h.writer.doorsFor(state, control()).giveRoom(at)).resolves.toBe(false);
    expect(h.masters.updateIn).not.toHaveBeenCalled();
    expect(state.boardState).toBe('before');
  });

  it('leaves the rooms at a failure nobody answered with, and ends the run at a refusal or when the run is gone', () => {
    const doors = harness().writer.doorsFor(stateOf(), control());
    expect(doors.leaveRooms(new Error('Transaction already closed'))).toBe(true);
    expect(doors.leaveRooms(new RunGone())).toBe(false);
    expect(doors.leaveRooms(new ConflictException({ message: 'x', code: DIRECT_REACH_UNANSWERED }))).toBe(false);
    expect(doors.leaveRooms(new ForbiddenException())).toBe(false);
  });

  it('writes nothing when the stop came while the field was asked', async () => {
    const h = primed(digests('before', { mine: lesson('1') }), digests('after', { mine: lesson('2') }));
    const signals = control();
    h.whatFits.roomChoices.mockImplementation(async () => {
      signals.stopping = true;
      return choices;
    });
    await expect(h.writer.doorsFor(stateOf({ own: new Map([['mine', '1']]) }), signals).giveRoom(at)).resolves.toBe(false);
    expect(h.masters.updateIn).not.toHaveBeenCalled();
  });
});

describe('a publication that holds the school’s lock (review of #797)', () => {
  const held = () => new ConflictException({ message: 'Publicering pågår.', code: PUBLISH_IN_PROGRESS });

  it('is waited out, and the write goes through', async () => {
    const write = jest.fn().mockRejectedValueOnce(held()).mockRejectedValueOnce(held()).mockResolvedValue('written');
    await expect(waitedOutPublication(write, () => false, 0)).resolves.toBe('written');
    expect(write).toHaveBeenCalledTimes(3);
  });

  it('ends on a stop, on any other failure, and after PUBLICATION_TRIES', async () => {
    const stopped = jest.fn().mockRejectedValue(held());
    await expect(waitedOutPublication(stopped, () => true, 0)).rejects.toMatchObject({ response: { code: PUBLISH_IN_PROGRESS } });
    expect(stopped).toHaveBeenCalledTimes(1);

    const other = jest.fn().mockRejectedValue(new Error('down'));
    await expect(waitedOutPublication(other, () => false, 0)).rejects.toThrow('down');
    expect(other).toHaveBeenCalledTimes(1);

    const forever = jest.fn().mockRejectedValue(held());
    await expect(waitedOutPublication(forever, () => false, 0)).rejects.toMatchObject({ response: { code: PUBLISH_IN_PROGRESS } });
    expect(forever).toHaveBeenCalledTimes(PUBLICATION_TRIES);
  });

  it('is waited out by Ta in and by both writes of Gör plats', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const h = harness();
      h.fill.apply.mockRejectedValueOnce(held()).mockResolvedValue({ laid: [{}], moved: [] });
      h.tray.lay.mockRejectedValueOnce(held()).mockResolvedValue({});
      h.swaps.apply.mockRejectedValueOnce(held()).mockResolvedValue({});
      const doors = h.writer.doorsFor(stateOf(), control());
      const lay = { slot: { dayOfWeek: 2, startMinutes: 540 }, roomId: 'r' };
      const move = { lessonId: 'a', from: { dayOfWeek: 1, startMinutes: 480, endMinutes: 540 }, to: { dayOfWeek: 1, startMinutes: 600, endMinutes: 660 } };
      const all = Promise.all([
        doors.take({ basis: 'b', placed: [], moved: [] } as unknown as FillProposal),
        doors.writeRoom(brick, { lay, moves: [] } as unknown as SwapProposalView),
        doors.writeRoom(brick, { lay, moves: [move] } as unknown as SwapProposalView),
      ]);
      await jest.advanceTimersByTimeAsync(1_000);
      await expect(all).resolves.toEqual([{ laid: 1, moved: 0 }, { laid: 1, moved: 0 }, { laid: 1, moved: 1 }]);
      expect([h.fill.apply.mock.calls.length, h.tray.lay.mock.calls.length, h.swaps.apply.mock.calls.length]).toEqual([2, 2, 2]);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('the engine’s doors (M15 B)', () => {
  const prepared = { ready: true, requestId: 'request', placedRows: [] };
  const answered = { requirementId: 'post', roomId: 'r1', dayOfWeek: 2, startTime: '08:00:00', endTime: '09:00:00' };
  let warn: jest.SpyInstance;

  beforeEach(() => {
    askEngine.mockReset();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    warn.mockRestore();
    jest.useRealTimers();
  });

  /** A writer whose switch is on, for a run that has written nothing. */
  function switchedOn(state: RunState = stateOf(), signals: RunControl = control()) {
    const h = harness();
    h.config.get.mockImplementation((key: string) => (key === 'firstSchedule' ? { engine: true } : undefined));
    h.tx.masterLesson.findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
    h.proxy.prepareSchedule.mockResolvedValue(prepared);
    return { ...h, state, engine: h.writer.doorsFor(state, signals).engine! };
  }

  it('has none while the switch is off, and none for a run with lessons of its own: the job is then as it was', () => {
    const h = harness();
    expect(h.writer.doorsFor(stateOf(), control())).not.toHaveProperty('engine');
    h.config.get.mockReturnValue({ engine: false });
    expect(h.writer.doorsFor(stateOf(), control())).not.toHaveProperty('engine');
    expect(h.config.get).toHaveBeenCalledWith('firstSchedule');
    h.config.get.mockReturnValue({ engine: true });
    expect(h.writer.doorsFor(stateOf({ own: new Map([['mine', 'd']]) }), control())).not.toHaveProperty('engine');
    expect(h.writer.doorsFor(stateOf(), control()).engine).toBeDefined();
    expect(h.proxy.prepareSchedule).not.toHaveBeenCalled();

    const bare = new FirstScheduleWriter(h.prisma as never, h.tray as never, h.fill as never, h.swaps as never, h.whatFits as never, h.release as never, h.masters as never, h.proxy as never);
    expect(bare.doorsFor(stateOf(), control())).not.toHaveProperty('engine');
  });

  it('asks for the week with every lesson that stands held, and hands back what the engine approved', async () => {
    const h = switchedOn();
    askEngine.mockResolvedValue({ approved: true, lessons: [answered], leftOut: [], ended: 'ALL_LAID', steps: 3 });
    await expect(h.engine.ask()).resolves.toEqual([answered]);
    // A lesson a förläggning wrote is sent from the förläggning, and a parked one stands nowhere.
    expect(h.tx.masterLesson.findMany.mock.calls[0]![0]).toEqual({ where: { academicYearId: 'year', isParked: false, fromPlacement: false }, select: { id: true } });
    expect(h.proxy.prepareSchedule.mock.calls[0]!.slice(1)).toEqual(['year', h.state.user, { requestId: expect.any(String), alsoKeepLessonIds: ['a', 'b'] }]);
    expect(askEngine).toHaveBeenCalledWith(h.proxy, prepared, { signal: expect.any(AbortSignal) });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each<[string, (h: ReturnType<typeof switchedOn>) => void, string]>([
    ['a week the gateway refuses', (h) => h.proxy.prepareSchedule.mockResolvedValue({ ready: false, refusalCode: 'BLOCK_PARTLY_LOCKED' }), 'BLOCK_PARTLY_LOCKED'],
    ['an answer the engine does not accept', () => askEngine.mockResolvedValue({ approved: false, codes: ['A', 'B'], steps: 1 }), 'NOT_APPROVED A,B'],
    ['a refusal of the engine', () => askEngine.mockRejectedValue(new ConflictException({ message: '7A får ingen lunch', code: 'LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK' })), 'LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK'],
    ['an engine that fails with no code', () => askEngine.mockRejectedValue(new TypeError('7A')), 'TypeError'],
  ])('gives nothing of %s, and logs why without a name', async (_name, arrange, reason) => {
    const h = switchedOn();
    arrange(h);
    await expect(h.engine.ask()).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(`First schedule went on without the engine [runId=run, ${reason}]`);
  });

  it('takes the förläggningars’ own lessons out of the answer: the tray has no brick for them', async () => {
    const h = switchedOn();
    const row = { id: 'row', requirementId: answered.requirementId, dayOfWeek: 5, startTime: new Date('1970-01-01T14:00:00Z'), endTime: new Date('1970-01-01T15:00:00Z'), minutes: 60, roomId: null, ownTeacher: false, teacherId: null };
    h.proxy.prepareSchedule.mockResolvedValue({ ...(prepared as object), placedRows: [row] });
    const pin = { ...answered, dayOfWeek: 5, startTime: '14:00:00', endTime: '15:00:00' };
    askEngine.mockResolvedValue({ approved: true, lessons: [pin, answered], leftOut: [], ended: 'ALL_LAID', steps: 3 });
    await expect(h.engine.ask()).resolves.toEqual([answered]);
  });

  it('uses nothing of an answer that lacks a förläggning’s lesson: it is an answer to another question', async () => {
    const h = switchedOn();
    const row = { id: 'row', requirementId: answered.requirementId, dayOfWeek: 5, startTime: new Date('1970-01-01T14:00:00Z'), endTime: new Date('1970-01-01T15:00:00Z'), minutes: 60, roomId: null, ownTeacher: false, teacherId: null };
    h.proxy.prepareSchedule.mockResolvedValue({ ...(prepared as object), placedRows: [row] });
    askEngine.mockResolvedValue({ approved: true, lessons: [answered], leftOut: [], ended: 'ALL_LAID', steps: 3 });
    await expect(h.engine.ask()).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith('First schedule went on without the engine [runId=run, PINNED_MISSING, pinned=1]');
  });

  it('says in one line what became of the answer it wrote, in lessons', () => {
    const h = switchedOn();
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    h.engine.written({ offered: 9, laid: 6, refused: 2, left: 1 });
    expect(log).toHaveBeenCalledWith("First schedule wrote the engine's answer [runId=run, offered=9, laid=6, refused=2, left=1]");
    log.mockRestore();
  });

  it('hangs up the call when the school says stop while the engine searches, and says nothing went wrong', async () => {
    jest.useFakeTimers();
    const signals = control();
    const h = switchedOn(stateOf(), signals);
    askEngine.mockImplementation((_proxy, _prepared, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('gone')))));
    const asking = h.engine.ask();
    await jest.advanceTimersByTimeAsync(ENGINE_STOP_POLL_MS * 3);
    const { signal } = askEngine.mock.calls[0]![2] as { signal: AbortSignal };
    expect(signal.aborted).toBe(false);
    signals.stopping = true;
    await jest.advanceTimersByTimeAsync(ENGINE_STOP_POLL_MS);
    await expect(asking).resolves.toBeNull();
    expect(signal.aborted).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does not call the engine for a run stopped while the week was read', async () => {
    const signals = control();
    const h = switchedOn(stateOf(), signals);
    h.proxy.prepareSchedule.mockImplementation(async () => {
      signals.lost = true;
      return prepared;
    });
    await expect(h.engine.ask()).resolves.toBeNull();
    expect(askEngine).not.toHaveBeenCalled();
  });

  it('counts the fill’s proposal of the whole tray without moving anything, and says nothing when its time ran out', async () => {
    const h = switchedOn(stateOf({ frozen: new Set(['held']) }));
    h.fill.propose.mockResolvedValue({ truncated: false, placed: [{}, {}, {}] });
    await expect(h.engine.fillCount()).resolves.toBe(3);
    expect(h.fill.propose.mock.calls[0]).toEqual([{ academicYearId: 'year', scope: 'SCHOOL' }, h.state.user, { frozen: h.state.frozen, budgetMs: ENGINE_FILL_MS, countOnly: true, stopAsked: expect.any(Function) }]);
    h.fill.propose.mockResolvedValue({ truncated: true, placed: [{}] });
    await expect(h.engine.fillCount()).resolves.toBeNull();
    h.fill.propose.mockRejectedValue(new Error('7A'));
    await expect(h.engine.fillCount()).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith("First schedule could not count the fill's proposal [runId=run, Error]");
  });

  it('hands the count the run’s own stop, and says nothing when the count ended on it', async () => {
    const signals = control();
    const h = switchedOn(stateOf(), signals);
    const heard: boolean[] = [];
    h.fill.propose.mockImplementation(async (_dto: unknown, _user: unknown, run: { stopAsked: () => boolean }) => {
      heard.push(run.stopAsked());
      signals.stopping = true;
      heard.push(run.stopAsked());
      throw new WorkStopped();
    });
    await expect(h.engine.fillCount()).resolves.toBeNull();
    expect(heard).toEqual([false, true]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('takes the engine’s lessons in as the fill’s are taken in, on the board as it stands, under the run’s own write', async () => {
    const h = switchedOn();
    h.tray.trayIn.mockResolvedValue({ bricks: [] });
    h.fill.basisOf.mockResolvedValue('now');
    h.fill.apply.mockResolvedValue({ laid: [{}, {}], moved: [] });
    const piece = (key: string, startMinutes: number) => ({ key, dayOfWeek: 2, startMinutes, roomId: 'r1', studentGroupId: 'group', postId: 'post', blockId: null, lesson: answered }) as unknown as EnginePiece;
    await expect(h.engine.take([piece('k1', 485), piece('k2', 600)])).resolves.toEqual({ laid: 2, moved: 0 });
    expect(h.fill.apply.mock.calls[0]![0]).toEqual({
      academicYearId: 'year',
      basis: 'now',
      items: [
        { key: 'k1', dayOfWeek: 2, startTime: '08:05', roomId: 'r1' },
        { key: 'k2', dayOfWeek: 2, startTime: '10:00', roomId: 'r1' },
      ],
    });
    expect(h.fill.apply.mock.calls[0]![2]).toMatchObject({ versionId: 'version', frozen: h.state.frozen });
    expect(h.fill.basisOf).toHaveBeenCalledWith(h.tx, 'year', { bricks: [] });
  });

  it('says how much fewer the engine laid, or that it could not be compared, and leaves only a failure no refusal stands behind', () => {
    const h = switchedOn();
    h.engine.setAside({ engine: 4, fill: 6 });
    expect(warn).toHaveBeenLastCalledWith('First schedule went on without the engine [runId=run, FEWER, engine=4, fill=6]');
    h.engine.setAside({ engine: 4, fill: null });
    expect(warn).toHaveBeenLastCalledWith('First schedule went on without the engine [runId=run, NOT_COUNTED, engine=4]');
    expect(h.engine.leave(new RunGone())).toBe(false);
    expect(h.engine.leave(new ForbiddenException())).toBe(false);
    expect(h.engine.leave(new Error('7A'))).toBe(true);
    expect(warn).toHaveBeenLastCalledWith("First schedule left the engine's answer [runId=run, Error]");
  });
});
