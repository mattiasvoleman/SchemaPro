import 'reflect-metadata';
import { keyOf } from '../board-fill/brick-key';
import type { FillBlockedTime } from '../board-fill/fill-blockers';
import type { FillProposal } from '../board-fill/board-fill.service';
import type { TrayBrick } from '../board-tray/board-tray.service';
import type { LaidLesson } from '../optimization/lay-what-fits';
import type { SwapProposalView } from '../swaps/swaps.service';
import { DIRECT_REACH_UNANSWERED, directReachUnanswered } from '../publication/direct-reach';
import { ENGINE_CHUNK, ENGINE_REFUSALS_MAX, type EnginePiece } from './first-schedule.engine';
import { recoverOf } from './first-schedule.recover';
import { FIRST_SCHEDULE_BOARD_BUSY } from './first-schedule.codes';
import { BOARD_CHANGED, CHANGED_PASSES, GIVE_ROOMS_MS, layableOf, leftoverOf, NOT_TRIED, partOf, runFirstSchedule, unitsOfRound, type BoardView, type FirstScheduleDoors, type MakeRoomAnswer, type RoomlessLesson, type StepAt } from './first-schedule.steps';

const brick = (over: Partial<TrayBrick> = {}): TrayBrick => ({
  postId: 'p1',
  nth: 1,
  partKey: 'k',
  lessonId: null,
  studentGroupId: 'g7',
  subjectId: 's',
  teacherId: 't',
  coTeacherId: null,
  minutes: 60,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  blockId: null,
  cannotPlace: null,
  possibleTimes: null,
  ...over,
});

const time = (dayOfWeek: number): FillBlockedTime => ({ dayOfWeek, startMinutes: 480, endMinutes: 540, lessons: [] }) as unknown as FillBlockedTime;

const proposalOf = (bricks: readonly TrayBrick[], laid: number, left: Partial<Record<string, { reason: string; times?: FillBlockedTime[] }>> = {}): FillProposal => {
  const keys = bricks.map((entry) => `${partOf(entry)}|${entry.nth}`);
  return {
    asked: keys.length,
    basis: 'b',
    placed: keys.slice(0, laid).map((key) => ({ key }) as never),
    left: keys.slice(laid).map((key) => ({ key, reason: left[key.split('|').slice(0, 3).join('|')]?.reason ?? 'NO_FREE_START', inTheWay: left[key.split('|').slice(0, 3).join('|')]?.times }) as never),
    moved: [],
  } as unknown as FillProposal;
};

/** A school as the doors see it: bricks on the tray, a rule for how many of a proposal can be laid, and what Gör plats answers. */
class School {
  bricks: TrayBrick[];
  lessons: number;
  stop = false;
  readonly steps: StepAt[] = [];
  readonly calls: string[] = [];
  readonly asked: Array<{ mayMove: boolean; keys: string[] }> = [];
  /** How many of the bricks asked about the fill can lay, by whether it may move. */
  fits: (bricks: readonly TrayBrick[], mayMove: boolean) => number = (bricks) => bricks.length;
  left: Partial<Record<string, { reason: string; times?: FillBlockedTime[] }>> = {};
  room: (entry: TrayBrick, at: FillBlockedTime) => MakeRoomAnswer = () => ({ proposal: null });
  takeFails: (attempt: number) => Error | null = () => null;
  private takes = 0;
  pending: TrayBrick[] = [];
  /** The run's own lessons without a room. */
  noRoom: RoomlessLesson[] = [];
  /** What giving a room to a lesson does: a throw is a failure of the write, false is no room to take. */
  roomFor: (lessonId: string, attempt: number) => boolean = () => true;
  /** Whether a failure the last step does not know only leaves the rooms (FirstScheduleDoors.leaveRooms). */
  leavesRooms = false;
  readonly roomed: string[] = [];
  private readonly roomTries = new Map<string, number>();

  constructor(bricks: TrayBrick[], readonly clock = { now: 0 }) {
    this.bricks = bricks;
    this.lessons = bricks.length;
  }

  private remove(picked: readonly TrayBrick[]) {
    const gone = new Set(picked);
    this.bricks = this.bricks.filter((entry) => !gone.has(entry));
  }

  readonly doors: FirstScheduleDoors = {
    read: async (): Promise<BoardView> => ({
      bricks: this.bricks,
      lessons: this.lessons,
      laid: this.lessons - this.bricks.length,
      groups: new Map([
        ['g7', { name: '7A', gradeLevel: 7 }],
        ['g7b', { name: '7B', gradeLevel: 7 }],
        ['g9', { name: '9A', gradeLevel: 9 }],
      ]),
    }),
    propose: async (bricks, mayMove) => {
      this.asked.push({ mayMove, keys: bricks.map((entry) => `${entry.studentGroupId}:${entry.nth}`) });
      this.calls.push('propose');
      this.pending = bricks.slice(0, this.fits(bricks, mayMove));
      return proposalOf(bricks, this.pending.length, this.left);
    },
    take: async () => {
      this.calls.push('take');
      this.takes += 1;
      const failure = this.takeFails(this.takes);
      if (failure) throw failure;
      const laid = this.pending.length;
      this.remove(this.pending);
      return { laid, moved: 0 };
    },
    makeRoom: async (entry, at) => {
      this.calls.push('makeRoom');
      return this.room(entry, at);
    },
    writeRoom: async (entry) => {
      this.calls.push('writeRoom');
      this.remove([entry]);
      return { laid: 1, moved: 0 };
    },
    roomless: async () => this.noRoom,
    giveRoom: async (lesson) => {
      this.calls.push('giveRoom');
      const attempt = (this.roomTries.get(lesson.lessonId) ?? 0) + 1;
      this.roomTries.set(lesson.lessonId, attempt);
      const given = this.roomFor(lesson.lessonId, attempt);
      if (given) this.roomed.push(lesson.lessonId);
      return given;
    },
    recover: (failure) => (String(failure).includes('refused') ? 'REFUSED' : String(failure).includes('changed') ? 'CHANGED' : null),
    leaveRooms: () => this.leavesRooms,
    stopAsked: () => this.stop,
    step: async (at) => {
      this.steps.push(at);
    },
    now: () => this.clock.now,
  };
}

const withProposal = { lay: { slot: { dayOfWeek: 1, startMinutes: 480, endMinutes: 540 }, roomId: null }, moves: [] } as unknown as SwapProposalView;

describe('partOf, layableOf and leftoverOf', () => {
  it('keys a part by post, teacher and length', () => {
    expect(partOf(brick())).toBe('p1|t|60');
    expect(partOf(brick({ teacherId: null }))).toBe('p1|-|60');
  });

  it('takes a block card whole and leaves a brick with no teacher', () => {
    const bricks = [brick(), brick({ cannotPlace: 'NO_TEACHER' }), brick({ cannotPlace: 'BLOCK', card: 1 })];
    expect(layableOf(bricks)).toEqual([bricks[0], bricks[2]]);
  });

  it('says what is left by ids, a reason and a count, a line for each post and reason', () => {
    const lines = leftoverOf([brick(), brick({ nth: 2 }), brick({ postId: 'p2', studentGroupId: 'g9', cannotPlace: 'NO_TEACHER' }), brick({ postId: 'p3' })], {
      reasons: new Map([['p1|t|60', 'NO_ROOM']]),
      stoppedBy: new Map(),
      locked: new Set(),
      standing: new Set(),
      changed: new Set(),
      changedRoom: new Set(),
    });
    expect(lines).toEqual([
      { postId: 'p1', studentGroupId: 'g7', subjectId: 's', reason: 'NO_ROOM', count: 2 },
      { postId: 'p3', studentGroupId: 'g7', subjectId: 's', reason: NOT_TRIED, count: 1 },
      { postId: 'p2', studentGroupId: 'g9', subjectId: 's', reason: 'NO_TEACHER', count: 1 },
    ]);
  });

  it('carries the rules that shut a part\u2019s free times, each once over the parts of a line, and only with the reason they belong to', () => {
    const learnt = {
      reasons: new Map([['p1|t|60', 'NO_FREE_START'], ['p1|t|40', 'NO_FREE_START']]),
      stoppedBy: new Map<string, readonly string[]>([['p1|t|60', ['DISTRIBUTION', 'RAST']], ['p1|t|40', ['RAST', 'TEACHER_DAYS']]]),
      locked: new Set<string>(),
      standing: new Set<string>(),
      changed: new Set<string>(),
      changedRoom: new Set<string>(),
    };
    const bricks = [brick(), brick({ nth: 2, minutes: 40 })];
    expect(leftoverOf(bricks, learnt)).toEqual([{ postId: 'p1', studentGroupId: 'g7', subjectId: 's', reason: 'NO_FREE_START', count: 2, stoppedBy: ['DISTRIBUTION', 'RAST', 'TEACHER_DAYS'] }]);
    // Another reason said instead (a lesson in the way) takes none of them.
    for (const line of leftoverOf(bricks, { ...learnt, locked: new Set(['p1|t|60', 'p1|t|40']) })) expect(line).not.toHaveProperty('stoppedBy');
  });

  it('names a locked lesson in the way before the reason the fill gave, and only standing ones before a lock', () => {
    const reasons = new Map([['p1|t|60', 'JUDGE']]);
    const none = { changed: new Set<string>(), changedRoom: new Set<string>(), stoppedBy: new Map<string, readonly string[]>() };
    expect(leftoverOf([brick()], { reasons, locked: new Set(['p1|t|60']), standing: new Set(), ...none })[0]!.reason).toBe('LOCKED_IN_THE_WAY');
    // One time holds a lock and another only lessons the run may not move: the box helps at the second.
    expect(leftoverOf([brick()], { reasons, locked: new Set(['p1|t|60']), standing: new Set(['p1|t|60']), ...none })[0]!.reason).toBe('STANDING_IN_THE_WAY');
    expect(leftoverOf([brick()], { reasons, locked: new Set(), standing: new Set(['p1|t|60']), ...none })[0]!.reason).toBe('STANDING_IN_THE_WAY');
  });

  it('says that the board changed of a part whose write was missed, before anything learnt of it earlier; never of a brick with no teacher', () => {
    const learnt = { stoppedBy: new Map<string, readonly string[]>(), reasons: new Map([['p1|t|60', 'JUDGE']]), locked: new Set(['p1|t|60']), standing: new Set(['p1|t|60']), changed: new Set(['p1|t|60']), changedRoom: new Set<string>() };
    expect(leftoverOf([brick()], learnt)[0]!.reason).toBe(BOARD_CHANGED);
    expect(leftoverOf([brick()], { ...learnt, changed: new Set<string>(), changedRoom: new Set(['p1|t|60']) })[0]!.reason).toBe(BOARD_CHANGED);
    expect(leftoverOf([brick({ cannotPlace: 'NO_TEACHER' })], learnt)[0]!.reason).toBe('NO_TEACHER');
  });

  it('says of a block card what was learnt of it, not that it lies in a block: the fill lays it with its block', () => {
    const card = brick({ cannotPlace: 'BLOCK', card: 1 });
    const nothing = { locked: new Set<string>(), standing: new Set<string>(), changed: new Set<string>(), changedRoom: new Set<string>(), stoppedBy: new Map<string, readonly string[]>() };
    expect(leftoverOf([card], { ...nothing, reasons: new Map([['p1|t|60', 'NO_ROOM']]) })[0]!.reason).toBe('NO_ROOM');
    expect(leftoverOf([card], { ...nothing, reasons: new Map() })[0]!.reason).toBe(NOT_TRIED);
    // A block the fill cannot lay is no card, and keeps what the tray says.
    expect(leftoverOf([brick({ cannotPlace: 'BLOCK' })], { ...nothing, reasons: new Map([['p1|t|60', 'NO_ROOM']]) })[0]!.reason).toBe('BLOCK');
  });

  it('marks a line as a block card\u2019s only where every lesson of it is one: a post with lessons outside the block has a brick to open', () => {
    const learnt = { reasons: new Map([['p1|t|60', 'NO_FREE_START']]), locked: new Set<string>(), standing: new Set<string>(), changed: new Set<string>(), changedRoom: new Set<string>(), stoppedBy: new Map<string, readonly string[]>() };
    const card = brick({ cannotPlace: 'BLOCK', card: 1 });
    expect(leftoverOf([card, brick({ nth: 2, cannotPlace: 'BLOCK', card: 2 })], learnt)).toEqual([expect.objectContaining({ count: 2, card: true })]);
    for (const bricks of [[card, brick({ nth: 2 })], [brick(), brick({ nth: 2, cannotPlace: 'BLOCK', card: 1 })]]) {
      const lines = leftoverOf(bricks, learnt);
      expect(lines).toEqual([expect.objectContaining({ count: 2 })]);
      expect(lines[0]).not.toHaveProperty('card');
    }
  });
});

describe('runFirstSchedule', () => {
  it('lays a school that fits in the rounds alone, highest year first, and stops asking', async () => {
    const school = new School([brick({ nth: 1 }), brick({ nth: 1, studentGroupId: 'g9', postId: 'p9' })]);
    const outcome = await runFirstSchedule(school.doors);
    expect(outcome).toEqual({ ended: 'ALL_LAID', leftover: [], laid: 2, lessons: 2 });
    expect(school.asked.map((entry) => entry.keys)).toEqual([['g9:1'], ['g7:1']]);
    expect(school.asked.every((entry) => !entry.mayMove)).toBe(true);
    expect(school.steps.map((step) => step.phase)).toEqual(['ROUNDS', 'ROUNDS']);
    expect(school.steps.map((step) => step.grade)).toEqual([9, 7]);
  });

  it('passes over what is left with Får flytta, then Gör plats on the times in the way, then the passes once more', async () => {
    const school = new School([brick({ nth: 1 }), brick({ nth: 2 }), brick({ nth: 3 })]);
    school.fits = (bricks, mayMove) => (mayMove ? 0 : Math.min(1, bricks.length));
    school.left = { 'p1|t|60': { reason: 'NO_FREE_START', times: [time(1), time(2), time(3)] } };
    let tried = 0;
    school.room = (_entry, at) => {
      tried += 1;
      return at.dayOfWeek === 2 ? { proposal: withProposal } : { proposal: null };
    };
    const outcome = await runFirstSchedule(school.doors);
    // The first time gave nothing, the second did; the third is never asked (two times a brick).
    expect(school.calls.filter((call) => call === 'writeRoom')).toHaveLength(2);
    expect(tried).toBe(4);
    expect(school.steps.map((step) => step.phase).filter((phase, index, all) => phase !== all[index - 1])).toEqual(['ROUNDS', 'PASSES', 'ROOM']);
    expect(school.asked.filter((entry) => entry.mayMove).length).toBeGreaterThan(0);
    expect(outcome.ended).toBe('ALL_LAID');
  });

  it('leaves a brick a locked lesson is in the way of, and says so', async () => {
    const school = new School([brick()]);
    school.fits = () => 0;
    school.left = { 'p1|t|60': { reason: 'NO_FREE_START', times: [time(1)] } };
    school.room = () => ({ proposal: null, stuck: 'LOCKED_IN_THE_WAY' });
    const outcome = await runFirstSchedule(school.doors);
    expect(outcome).toEqual({ ended: 'NOTHING_MORE', leftover: [{ postId: 'p1', studentGroupId: 'g7', subjectId: 's', reason: 'LOCKED_IN_THE_WAY', count: 1 }], laid: 0, lessons: 1 });
  });

  it('says that only lessons the run may not move are in the way, when none of them is locked', async () => {
    const school = new School([brick()]);
    school.fits = () => 0;
    school.left = { 'p1|t|60': { reason: 'NO_FREE_START', times: [time(1)] } };
    school.room = () => ({ proposal: null, stuck: 'STANDING_IN_THE_WAY' });
    const outcome = await runFirstSchedule(school.doors);
    expect(outcome.leftover.map((line) => line.reason)).toEqual(['STANDING_IN_THE_WAY']);
  });

  it('gives Gör plats its own cap and goes on to the last passes', async () => {
    const school = new School([brick()]);
    school.fits = () => 0;
    school.left = { 'p1|t|60': { reason: 'NO_FREE_START', times: [time(1)] } };
    const outcome = await runFirstSchedule(school.doors, { makeRoomMs: 0 });
    expect(school.calls).not.toContain('makeRoom');
    expect(outcome.ended).toBe('NOTHING_MORE');
  });

  it('asks Gör plats only for a part the proposal named a time of', async () => {
    const school = new School([brick()]);
    school.fits = () => 0;
    await runFirstSchedule(school.doors);
    expect(school.calls).not.toContain('makeRoom');
  });

  it('goes on past a round the check refuses, and past one the board changed under', async () => {
    for (const word of ['refused', 'changed']) {
      const school = new School([brick()]);
      school.takeFails = (attempt) => (attempt === 1 ? new Error(word) : null);
      const outcome = await runFirstSchedule(school.doors);
      expect(outcome.ended).toBe('ALL_LAID');
    }
  });

  it('says REFUSED of the bricks a refused Ta in placed, not that nobody tried them', async () => {
    const school = new School([brick()]);
    school.takeFails = () => new Error('refused');
    const outcome = await runFirstSchedule(school.doors);
    expect(outcome.leftover).toEqual([{ postId: 'p1', studentGroupId: 'g7', subjectId: 's', reason: 'REFUSED', count: 1 }]);
    // One class alone is not taken apart: the rounds ask it once, and each later phase once.
    expect(school.asked).toHaveLength(3);
  });

  it('asks a refused round of two classes a class at a time: what the check takes is laid, and the other class alone is left', async () => {
    const school = new School([brick({ postId: 'pa' }), brick({ postId: 'pb', studentGroupId: 'g7b' })]);
    school.takeFails = () => (school.pending.some((entry) => entry.studentGroupId === 'g7b') ? new Error('refused') : null);
    const outcome = await runFirstSchedule(school.doors);
    expect(school.asked.slice(0, 3).map((entry) => entry.keys)).toEqual([['g7:1', 'g7b:1'], ['g7:1'], ['g7b:1']]);
    expect(outcome.laid).toBe(1);
    expect(outcome.leftover).toEqual([{ postId: 'pb', studentGroupId: 'g7b', subjectId: 's', reason: 'REFUSED', count: 1 }]);
  });

  it('does not ask a round again in the same phase when the check took none of its classes', async () => {
    const school = new School([
      brick({ postId: 'pn', studentGroupId: 'g9', nth: 1 }),
      brick({ postId: 'pn', studentGroupId: 'g9', nth: 2 }),
      brick({ postId: 'pa' }),
      brick({ postId: 'pb', studentGroupId: 'g7b' }),
    ]);
    // Year 9 lays one brick a proposal once it may move, so the passes have a second pass; year 7 is refused however it is asked.
    school.fits = (bricks, mayMove) => (bricks[0]!.studentGroupId !== 'g9' ? bricks.length : mayMove ? 1 : 0);
    school.takeFails = () => (school.pending.some((entry) => entry.studentGroupId !== 'g9') ? new Error('refused') : null);
    const outcome = await runFirstSchedule(school.doors);
    const sevens = school.asked.filter((entry) => entry.mayMove && entry.keys.some((key) => key.startsWith('g7')));
    // Two phases that may move, each: the round, then its two classes. The second pass of the first phase leaves it alone.
    expect(sevens.map((entry) => entry.keys)).toEqual([['g7:1', 'g7b:1'], ['g7:1'], ['g7b:1'], ['g7:1', 'g7b:1'], ['g7:1'], ['g7b:1']]);
    expect(outcome.leftover.map((line) => [line.studentGroupId, line.reason])).toEqual([['g7', 'REFUSED'], ['g7b', 'REFUSED']]);
  });

  it('asks a round the check has refused a class at a time straight away in the later passes, and not what was refused alone', async () => {
    const school = new School([brick({ postId: 'pa', nth: 1 }), brick({ postId: 'pa', nth: 2 }), brick({ postId: 'pb', studentGroupId: 'g7b' })]);
    // Nothing without Får flytta; with it one brick a proposal, so that a phase that may move has a second pass.
    school.fits = (_bricks, mayMove) => (mayMove ? 1 : 0);
    // The check refuses whatever is asked together with 7B.
    school.takeFails = () => (school.asked.at(-1)!.keys.some((key) => key.startsWith('g7b')) ? new Error('refused') : null);
    const outcome = await runFirstSchedule(school.doors);
    expect(school.asked.filter((entry) => entry.mayMove).map((entry) => entry.keys)).toEqual([
      // The first pass: whole, refused, then 7A and 7B apart.
      ['g7:1', 'g7:2', 'g7b:1'],
      ['g7:1', 'g7:2'],
      ['g7b:1'],
      // The second: 7A alone at once; 7B, refused alone, is left. A third pass has nothing to ask.
      ['g7:2'],
      // The phase after the hand is another: asked once again.
      ['g7b:1'],
    ]);
    expect(outcome.laid).toBe(2);
    expect(outcome.leftover.map((line) => [line.studentGroupId, line.reason])).toEqual([['g7b', 'REFUSED']]);
  });

  it('keeps the classes a parallel block’s cards join together when a round is taken apart', () => {
    const cards = [brick({ studentGroupId: 'g7', blockId: 'b', card: 1 }), brick({ studentGroupId: 'g9', blockId: 'b', card: 1 }), brick({ studentGroupId: 'g7b' })];
    expect(unitsOfRound({ groupIds: ['g7', 'g7b', 'g9'] }, cards)).toEqual([['g7', 'g9'], ['g7b']]);
    expect(unitsOfRound({ groupIds: ['g7', 'g7b'] }, [brick(), brick({ studentGroupId: 'g7b' })])).toEqual([['g7'], ['g7b']]);
    // Two blocks that share a class are one unit.
    const chained = [...cards, brick({ studentGroupId: 'g9', blockId: 'c', card: 1 }), brick({ studentGroupId: 'g7b', blockId: 'c', card: 1 })];
    expect(unitsOfRound({ groupIds: ['g7', 'g7b', 'g9'] }, chained)).toEqual([['g7', 'g9', 'g7b']]);
  });

  it('ends the run on a question only a person can answer, met while it goes', async () => {
    const school = new School([brick()]);
    school.takeFails = () => directReachUnanswered({ validFrom: '2027-01-11', validTo: '2027-06-11' });
    await expect(runFirstSchedule({ ...school.doors, recover: recoverOf })).rejects.toMatchObject({ response: { code: DIRECT_REACH_UNANSWERED } });
    expect(school.calls.filter((call) => call === 'take')).toHaveLength(1);
  });

  it('keeps going through Gör plats when a write of it is refused', async () => {
    const school = new School([brick()]);
    school.fits = () => 0;
    school.left = { 'p1|t|60': { reason: 'NO_FREE_START', times: [time(1), time(2)] } };
    school.room = () => ({ proposal: withProposal });
    const doors = { ...school.doors, writeRoom: jest.fn().mockRejectedValue(new Error('refused')) };
    const outcome = await runFirstSchedule(doors);
    expect(doors.writeRoom).toHaveBeenCalled();
    expect(outcome.ended).toBe('NOTHING_MORE');
  });

  it('throws what a door throws and does not recover, in the passes and in Gör plats', async () => {
    const passes = new School([brick()]);
    passes.takeFails = () => new Error('boom');
    await expect(runFirstSchedule(passes.doors)).rejects.toThrow('boom');

    const room = new School([brick()]);
    room.fits = () => 0;
    room.left = { 'p1|t|60': { reason: 'NO_FREE_START', times: [time(1)] } };
    await expect(runFirstSchedule({ ...room.doors, makeRoom: async () => Promise.reject(new Error('boom')) })).rejects.toThrow('boom');
  });

  it('stops between two steps when asked, and says it was asked', async () => {
    const school = new School([brick({ studentGroupId: 'g9', postId: 'p9' }), brick()]);
    const doors = {
      ...school.doors,
      take: async (proposal: FillProposal) => {
        const written = await school.doors.take(proposal);
        school.stop = true;
        return written;
      },
    };
    const outcome = await runFirstSchedule(doors);
    expect(outcome.ended).toBe('ASKED');
    expect(outcome.laid).toBe(1);
    expect(outcome.leftover).toEqual([{ postId: 'p1', studentGroupId: 'g7', subjectId: 's', reason: NOT_TRIED, count: 1 }]);
  });

  it('asks nothing when the tray has nothing the fill lays', async () => {
    const school = new School([brick({ cannotPlace: 'NO_TEACHER' })]);
    const outcome = await runFirstSchedule(school.doors);
    expect(school.calls).toEqual([]);
    expect(outcome.leftover.map((line) => line.reason)).toEqual(['NO_TEACHER']);
  });
});

describe('a board that somebody works on (review of #797)', () => {
  const two = () => new School([brick({ postId: 'pa' }), brick({ postId: 'pb', studentGroupId: 'g7b' })]);

  it('asks a round the board changed under again at once, a class at a time', async () => {
    const school = two();
    school.takeFails = (attempt) => (attempt === 1 ? new Error('changed') : null);
    const outcome = await runFirstSchedule(school.doors);
    expect(school.asked.map((entry) => entry.keys)).toEqual([['g7:1', 'g7b:1'], ['g7:1'], ['g7b:1']]);
    // Both are laid in the rounds: no later phase is needed.
    expect(school.steps.every((step) => step.phase === 'ROUNDS')).toBe(true);
    expect(outcome).toEqual({ ended: 'ALL_LAID', leftover: [], laid: 2, lessons: 2 });
  });

  it('asks one class once more at once, too', async () => {
    const school = new School([brick()]);
    school.takeFails = (attempt) => (attempt === 1 ? new Error('changed') : null);
    const outcome = await runFirstSchedule(school.doors);
    expect(school.asked).toHaveLength(2);
    expect(school.steps.every((step) => step.phase === 'ROUNDS')).toBe(true);
    expect(outcome.laid).toBe(1);
  });

  it('gives up with FIRST_SCHEDULE_BOARD_BUSY when a phase can write nothing, after the first attempt and CHANGED_PASSES more', async () => {
    const school = new School([brick()]);
    school.takeFails = () => new Error('changed');
    await expect(runFirstSchedule(school.doors)).rejects.toMatchObject({ response: { code: FIRST_SCHEDULE_BOARD_BUSY } });
    // Each attempt is one pass of one class: asked, written, missed, asked and written once more.
    expect(school.calls.filter((call) => call === 'take')).toHaveLength((CHANGED_PASSES + 1) * 2);
  });

  it('counts only attempts in a row with nothing: one that laid something before it was missed starts the count again', async () => {
    const school = new School([1, 2, 3, 4, 5, 6].map((nth) => brick({ nth })));
    // One brick a proposal, once it may move: the passes. Every attempt lays one brick in its first pass and finds the board changed in its second.
    school.fits = (bricks, mayMove) => (mayMove ? Math.min(1, bricks.length) : 0);
    school.takeFails = (attempt) => (attempt % 3 === 1 ? null : new Error('changed'));
    const outcome = await runFirstSchedule(school.doors);
    // More attempts than CHANGED_PASSES + 1 ended on a changed board, and none of them in vain.
    expect(outcome).toEqual({ ended: 'ALL_LAID', leftover: [], laid: 6, lessons: 6 });
  });

  it('asks a round that was missed a class at a time straight away in the next pass, without the round’s own long proposal first', async () => {
    const school = new School([brick({ postId: 'pa', nth: 1 }), brick({ postId: 'pa', nth: 2 }), brick({ postId: 'pb', studentGroupId: 'g7b' })]);
    school.fits = (bricks, mayMove) => (mayMove ? Math.min(1, bricks.length) : 0);
    // The round whole is missed; 7A alone is written; 7B alone is missed once.
    school.takeFails = (attempt) => (attempt === 1 || attempt === 3 ? new Error('changed') : null);
    await runFirstSchedule(school.doors);
    expect(school.asked.filter((entry) => entry.mayMove).slice(0, 5).map((entry) => entry.keys)).toEqual([['g7:1', 'g7:2', 'g7b:1'], ['g7:1', 'g7:2'], ['g7b:1'], ['g7:2'], ['g7b:1']]);
  });

  it('asks a round again in the next pass when the classes of a refused one found the board changed', async () => {
    const school = two();
    // Written whole: refused. Each class then finds the board changed, once. After that everything is written.
    school.takeFails = (attempt) => (attempt === 1 ? new Error('refused') : attempt <= 3 ? new Error('changed') : null);
    const outcome = await runFirstSchedule(school.doors);
    expect(outcome).toEqual({ ended: 'ALL_LAID', leftover: [], laid: 2, lessons: 2 });
    // Asked again within the rounds themselves, and not left for the passes that may move lessons.
    expect(school.asked.every((entry) => !entry.mayMove)).toBe(true);
  });

  it('keeps a class the board changed under apart from one the check refused: only the refused one is left alone', async () => {
    const school = two();
    let sevenBmissed = 0;
    school.takeFails = () => {
      if (school.asked.at(-1)!.keys.length > 1) return new Error('refused');
      if (school.asked.at(-1)!.keys[0]!.startsWith('g7b') && sevenBmissed++ === 0) return new Error('changed');
      return null;
    };
    const outcome = await runFirstSchedule(school.doors);
    expect(outcome.laid).toBe(2);
    expect(sevenBmissed).toBeGreaterThan(1);
  });

  it('says BOARD_CHANGED, never that nobody tried, of a part whose write was missed when the run is stopped', async () => {
    const school = new School([brick()]);
    school.takeFails = () => new Error('changed');
    const doors = {
      ...school.doors,
      take: async (proposal: FillProposal) => {
        school.stop = true;
        return school.doors.take(proposal);
      },
    };
    const outcome = await runFirstSchedule(doors);
    expect(outcome.ended).toBe('ASKED');
    expect(outcome.leftover.map((line) => line.reason)).toEqual([BOARD_CHANGED]);
  });

  it('says BOARD_CHANGED of a part a class’s question itself missed', async () => {
    const school = new School([brick()]);
    const doors = {
      ...school.doors,
      take: async () => Promise.reject(new Error('changed')),
      propose: async (bricks: readonly TrayBrick[], mayMove: boolean) => {
        if (school.asked.length > 0) {
          school.stop = true;
          throw new Error('changed');
        }
        return school.doors.propose(bricks, mayMove);
      },
    };
    const outcome = await runFirstSchedule(doors);
    expect(outcome.leftover.map((line) => line.reason)).toEqual([BOARD_CHANGED]);
  });

  it('forgets the missed write once a later proposal finds no time for the part: the reason is that one’s', async () => {
    const school = new School([brick()]);
    school.takeFails = () => new Error('changed');
    let asks = 0;
    school.fits = () => (++asks === 1 ? 1 : 0);
    school.left = { 'p1|t|60': { reason: 'NO_ROOM' } };
    const outcome = await runFirstSchedule(school.doors);
    expect(outcome.leftover.map((line) => line.reason)).toEqual(['NO_ROOM']);
  });

  it('asks Gör plats’ write again at the same time when the board had changed, and says BOARD_CHANGED if it keeps changing', async () => {
    const school = new School([brick()]);
    school.fits = () => 0;
    school.left = { 'p1|t|60': { reason: 'NO_FREE_START', times: [time(1)] } };
    school.room = () => ({ proposal: withProposal });
    let writes = 0;
    const once = { ...school.doors, writeRoom: async (entry: TrayBrick) => (++writes === 1 ? Promise.reject(new Error('changed')) : school.doors.writeRoom(entry, withProposal)) };
    await expect(runFirstSchedule(once)).resolves.toMatchObject({ ended: 'ALL_LAID', laid: 1 });
    expect(writes).toBe(2);

    const always = new School([brick()]);
    always.fits = () => 0;
    always.left = school.left;
    always.room = school.room;
    const writeRoom = jest.fn().mockRejectedValue(new Error('changed'));
    const outcome = await runFirstSchedule({ ...always.doors, writeRoom });
    expect(writeRoom).toHaveBeenCalledTimes(CHANGED_PASSES + 1);
    expect(outcome.leftover.map((line) => line.reason)).toEqual([BOARD_CHANGED]);
  });
});

describe('stop between a question and its write (review of #797)', () => {
  it('writes nothing for a class whose proposal came after the stop', async () => {
    const school = new School([brick({ postId: 'pa' }), brick({ postId: 'pb', studentGroupId: 'g7b' })]);
    school.takeFails = (attempt) => (attempt === 1 ? new Error('refused') : null);
    const doors = {
      ...school.doors,
      propose: async (bricks: readonly TrayBrick[], mayMove: boolean) => {
        const proposal = await school.doors.propose(bricks, mayMove);
        if (bricks.length === 1) school.stop = true;
        return proposal;
      },
    };
    const outcome = await runFirstSchedule(doors);
    expect(outcome.ended).toBe('ASKED');
    expect(school.calls.filter((call) => call === 'take')).toHaveLength(1);
    expect(outcome.laid).toBe(0);
  });

  it('writes nothing for Gör plats when the stop came while it looked', async () => {
    const school = new School([brick()]);
    school.fits = () => 0;
    school.left = { 'p1|t|60': { reason: 'NO_FREE_START', times: [time(1)] } };
    school.room = () => {
      school.stop = true;
      return { proposal: withProposal };
    };
    const outcome = await runFirstSchedule(school.doors);
    expect(school.calls).not.toContain('writeRoom');
    expect(outcome.ended).toBe('ASKED');
  });

  it('asks Gör plats about no second time after a stop, or after its time ran out', async () => {
    for (const end of ['stop', 'deadline'] as const) {
      const school = new School([brick()]);
      school.fits = () => 0;
      school.left = { 'p1|t|60': { reason: 'NO_FREE_START', times: [time(1), time(2)] } };
      school.room = () => {
        if (end === 'stop') school.stop = true;
        else school.clock.now = 10;
        return { proposal: null };
      };
      await runFirstSchedule(school.doors, { makeRoomMs: 5 });
      expect(school.calls.filter((call) => call === 'makeRoom')).toHaveLength(1);
    }
  });
});

describe('what the run remembers of a part', () => {
  it('forgets that a part was refused once a write of it goes through: a brick that comes back to the tray is not called refused', async () => {
    const school = new School([brick()]);
    school.takeFails = (attempt) => (attempt === 1 ? new Error('refused') : null);
    const doors = {
      ...school.doors,
      take: async (proposal: FillProposal) => {
        const written = await school.doors.take(proposal);
        // Somebody takes a lesson of the part back to the tray as the write ends, and the run is stopped before it asks about it.
        school.bricks = [brick({ nth: 2 })];
        school.stop = true;
        return written;
      },
    };
    const outcome = await runFirstSchedule(doors);
    expect(outcome.leftover.map((line) => line.reason)).toEqual([NOT_TRIED]);
  });

  it('says REFUSED, not a lock found earlier, of a part whose later Ta in the check refused', async () => {
    const school = new School([brick()]);
    let looked = false;
    school.fits = () => (looked ? 1 : 0);
    school.left = { 'p1|t|60': { reason: 'NO_FREE_START', times: [time(1)] } };
    school.room = () => {
      looked = true;
      return { proposal: null, stuck: 'LOCKED_IN_THE_WAY' };
    };
    school.takeFails = () => new Error('refused');
    const outcome = await runFirstSchedule(school.doors);
    expect(outcome.leftover.map((line) => line.reason)).toEqual(['REFUSED']);
  });

  it('does not ask a class the check refused alone again in the same phase, while the other goes on', async () => {
    const school = new School([brick({ postId: 'pn', studentGroupId: 'g9', nth: 1 }), brick({ postId: 'pn', studentGroupId: 'g9', nth: 2 }), brick()]);
    school.fits = (bricks, mayMove) => (bricks[0]!.studentGroupId !== 'g9' ? bricks.length : mayMove ? 1 : 0);
    school.takeFails = () => (school.pending.some((entry) => entry.studentGroupId === 'g7') ? new Error('refused') : null);
    await runFirstSchedule(school.doors);
    // Once in the rounds, once in each phase that may move: not again in the second pass, which year 9 makes.
    expect(school.asked.filter((entry) => entry.keys.includes('g7:1'))).toHaveLength(3);
  });
});

describe('a room for what was laid without one', () => {
  const lesson = (lessonId: string): RoomlessLesson => ({ lessonId, dayOfWeek: 1, startMinutes: 480 });
  const roomSteps = (school: School) => school.steps.filter((step) => step.phase === 'CLASSROOMS');

  it('is asked last of all, once for each lesson, also when every brick was laid in the rounds', async () => {
    const school = new School([brick()]);
    school.noRoom = [lesson('l1'), lesson('l2')];
    school.roomFor = (id) => id === 'l1';
    const outcome = await runFirstSchedule(school.doors);
    expect(outcome.ended).toBe('ALL_LAID');
    expect(school.roomed).toEqual(['l1']);
    expect(school.calls.slice(-2)).toEqual(['giveRoom', 'giveRoom']);
    expect(roomSteps(school)).toEqual([
      { phase: 'CLASSROOMS', pass: 1, round: 1, rounds: 2, grade: null },
      { phase: 'CLASSROOMS', pass: 1, round: 2, rounds: 2, grade: null },
    ]);
  });

  it('is asked when the tray has nothing to lay, as a continued run finds it', async () => {
    const school = new School([]);
    school.noRoom = [lesson('l1')];
    await runFirstSchedule(school.doors);
    expect(school.roomed).toEqual(['l1']);
  });

  it('is asked again when the board had changed, and left when the check says no', async () => {
    const school = new School([]);
    school.noRoom = [lesson('l1'), lesson('l2'), lesson('l3')];
    school.roomFor = (id, attempt) => {
      if (id === 'l1' && attempt === 1) throw new Error('changed');
      if (id === 'l2') throw new Error('refused');
      return true;
    };
    await runFirstSchedule(school.doors);
    expect(school.roomed).toEqual(['l1', 'l3']);
    expect(school.calls.filter((call) => call === 'giveRoom')).toHaveLength(4);
  });

  it('gives up a lesson whose write keeps finding the board changed, and goes on to the next', async () => {
    const school = new School([]);
    school.noRoom = [lesson('l1'), lesson('l2')];
    school.roomFor = (id) => {
      if (id === 'l1') throw new Error('changed');
      return true;
    };
    await runFirstSchedule(school.doors);
    expect(school.calls.filter((call) => call === 'giveRoom')).toHaveLength(CHANGED_PASSES + 2);
    expect(school.roomed).toEqual(['l2']);
  });

  it('leaves the rest of the rooms at a failure it does not know, and the run keeps its outcome and its list', async () => {
    const school = new School([brick(), brick({ nth: 2 })]);
    school.fits = () => 1;
    school.noRoom = [lesson('l1'), lesson('l2')];
    school.roomFor = () => {
      throw new Error('broken');
    };
    school.leavesRooms = true;
    const before = new School([brick(), brick({ nth: 2 })]);
    before.fits = () => 1;
    const outcome = await runFirstSchedule(school.doors);
    expect(outcome).toEqual(await runFirstSchedule(before.doors));
    expect(school.calls.filter((call) => call === 'giveRoom')).toHaveLength(1);
  });

  it('throws a failure that ends the run', async () => {
    const school = new School([]);
    school.noRoom = [lesson('l1')];
    school.roomFor = () => {
      throw new Error('broken');
    };
    await expect(runFirstSchedule(school.doors)).rejects.toThrow('broken');
  });

  it('is not asked after a stop, and stops at its time', async () => {
    const stopped = new School([]);
    stopped.noRoom = [lesson('l1')];
    stopped.stop = true;
    await runFirstSchedule(stopped.doors);
    expect(stopped.calls).toEqual([]);

    const late = new School([]);
    late.noRoom = [lesson('l1'), lesson('l2')];
    late.roomFor = () => {
      late.clock.now += GIVE_ROOMS_MS;
      return true;
    };
    await runFirstSchedule(late.doors);
    expect(late.roomed).toEqual(['l1']);
  });

  it('reads a stop between two lessons', async () => {
    const school = new School([brick()]);
    school.noRoom = [lesson('l1'), lesson('l2')];
    school.roomFor = () => {
      school.stop = true;
      return true;
    };
    const outcome = await runFirstSchedule(school.doors);
    expect(school.roomed).toEqual(['l1']);
    expect(outcome.ended).toBe('ASKED');
  });
});

/*
 * THE ENGINE'S STEP (M15 B). The fake tray numbers a post's bricks again after each Ta in, as the real one does, so that a piece keyed before a write is not found after it.
 */
describe('the engine first', () => {
  const lessonOf = (over: Partial<LaidLesson> = {}): LaidLesson => ({ requirementId: 'p1', roomId: 'r', dayOfWeek: 1, startTime: '08:00:00', endTime: '09:00:00', ...over });
  /** `count` bricks of a post, and the engine's lesson of each, told apart by their start. */
  const post = (postId: string, count: number, group = 'g7') => Array.from({ length: count }, (_, at) => brick({ postId, studentGroupId: group, nth: at + 1 }));
  const lessonsFor = (postId: string, count: number) =>
    Array.from({ length: count }, (_, at) => lessonOf({ requirementId: postId, dayOfWeek: ((at % 5) + 1) as LaidLesson['dayOfWeek'] }));

  function withEngine(school: School, answer: () => Promise<LaidLesson[] | null>) {
    const taken: EnginePiece[][] = [];
    const engine = {
      ask: jest.fn(answer),
      fillCount: jest.fn(async (): Promise<number | null> => 0),
      take: jest.fn(async (pieces: readonly EnginePiece[]) => {
        school.calls.push('engineTake');
        const failure = fails(pieces, taken.length);
        if (failure) throw failure;
        const gone = pieces.map((piece) => {
          const found = school.bricks.find((entry) => keyOf(entry) === piece.key);
          if (!found) throw new Error(`a brick that is not on the tray: ${piece.key}`);
          return found;
        });
        const numbers = new Map<string, number>();
        school.bricks = school.bricks
          .filter((entry) => !gone.includes(entry))
          .map((entry) => {
            const nth = (numbers.get(entry.postId) ?? 0) + 1;
            numbers.set(entry.postId, nth);
            return { ...entry, nth };
          });
        taken.push([...pieces]);
        return { laid: pieces.length, moved: 0 };
      }),
      setAside: jest.fn(),
      written: jest.fn(),
      leave: jest.fn(() => true),
    };
    let fails: (pieces: readonly EnginePiece[], written: number) => Error | null = () => null;
    school.doors.engine = engine;
    return { engine, taken, failWith: (value: typeof fails) => void (fails = value) };
  }

  it('asks the engine before anything else and lays what it answers; the fill is not asked when every brick is answered', async () => {
    const school = new School(post('p1', 3));
    const { engine, taken } = withEngine(school, async () => lessonsFor('p1', 3));
    const outcome = await runFirstSchedule(school.doors);
    expect(outcome).toEqual({ ended: 'ALL_LAID', leftover: [], laid: 3, lessons: 3 });
    expect(engine.ask).toHaveBeenCalledTimes(1);
    expect(engine.fillCount).not.toHaveBeenCalled();
    expect(taken.map((chunk) => chunk.length)).toEqual([3]);
    expect(engine.written.mock.calls).toEqual([[{ offered: 3, laid: 3, refused: 0, left: 0 }]]);
    expect(school.asked).toEqual([]);
    expect(school.steps).toEqual([
      { phase: 'ENGINE', pass: 1, round: 0, rounds: 0, grade: null },
      { phase: 'ENGINE', pass: 1, round: 1, rounds: 1, grade: null },
    ]);
  });

  it('leaves what the engine did not lay to the board’s own steps', async () => {
    const school = new School([...post('p1', 2), ...post('p2', 1)]);
    const { engine } = withEngine(school, async () => lessonsFor('p1', 2));
    engine.fillCount.mockResolvedValue(2);
    const outcome = await runFirstSchedule(school.doors);
    expect(outcome.ended).toBe('ALL_LAID');
    // As many as the fill lays is enough.
    expect(engine.setAside).not.toHaveBeenCalled();
    expect(engine.take).toHaveBeenCalledTimes(1);
    expect(school.asked).toEqual([{ mayMove: false, keys: ['g7:1'] }]);
  });

  it.each([
    ['lays fewer than the fill’s own proposal', 3, { engine: 2, fill: 3 }],
    ['cannot be compared with one', null, { engine: 2, fill: null }],
  ])('sets aside an answer that %s, and the board’s steps run as without the engine', async (_name, fill, counts) => {
    const school = new School(post('p1', 3));
    const { engine } = withEngine(school, async () => lessonsFor('p1', 2));
    engine.fillCount.mockResolvedValue(fill);
    const outcome = await runFirstSchedule(school.doors);
    expect(engine.setAside).toHaveBeenCalledWith(counts);
    expect(engine.take).not.toHaveBeenCalled();
    // An answer set aside is said once, by that line.
    expect(engine.written).not.toHaveBeenCalled();
    expect(school.asked[0]).toEqual({ mayMove: false, keys: ['g7:1', 'g7:2', 'g7:3'] });
    expect(outcome.ended).toBe('ALL_LAID');
  });

  it('goes on by the board’s steps alone when the engine gives nothing', async () => {
    const school = new School(post('p1', 2));
    const { engine } = withEngine(school, async () => null);
    const without = new School(post('p1', 2));
    expect(await runFirstSchedule(school.doors)).toEqual(await runFirstSchedule(without.doors));
    expect(school.calls).toEqual(without.calls);
    expect(school.steps.slice(1)).toEqual(without.steps);
    expect(engine.fillCount).not.toHaveBeenCalled();
  });

  it('writes nothing when the school said stop while the engine searched, or while the fill counted', async () => {
    for (const during of ['ask', 'count'] as const) {
      const school = new School(post('p1', 3));
      const { engine } = withEngine(school, async () => {
        school.stop = during === 'ask';
        return lessonsFor('p1', 2);
      });
      // A count that was stopped answers nothing, as the writer's does.
      engine.fillCount.mockImplementation(async () => {
        school.stop = true;
        return null;
      });
      expect((await runFirstSchedule(school.doors)).ended).toBe('ASKED');
      expect(engine.take).not.toHaveBeenCalled();
      expect(school.asked).toEqual([]);
      // Nothing is said of the answer: it was never compared.
      expect(engine.setAside).not.toHaveBeenCalled();
      // Stopped while the engine searched, the fill is not asked either: nothing would be written whatever it said.
      expect(engine.fillCount).toHaveBeenCalledTimes(during === 'ask' ? 0 : 1);
    }
  });

  it('takes a tray somebody changed while the engine searched: a lesson laid meanwhile has no brick, and the others are keyed as the tray now numbers them', async () => {
    const school = new School([...post('p1', 3), ...post('p2', 1)]);
    const { engine, taken } = withEngine(school, async () => {
      // By hand, during the search: the first lesson of p1 and the only one of p2.
      school.bricks = school.bricks.filter((entry) => entry.postId === 'p1' && entry.nth > 1).map((entry) => ({ ...entry, nth: entry.nth - 1 }));
      return [...lessonsFor('p1', 3), lessonOf({ requirementId: 'p2' })];
    });
    const outcome = await runFirstSchedule(school.doors);
    expect(outcome.ended).toBe('ALL_LAID');
    expect(taken.map((chunk) => chunk.map((piece) => piece.key))).toEqual([['p1|t|60|1', 'p1|t|60|2']]);
    // Every brick that is left was answered: the fill is not asked.
    expect(engine.fillCount).not.toHaveBeenCalled();
    expect(school.asked).toEqual([]);
  });

  it('writes a large answer in parts, each keyed on the tray as the part before left it', async () => {
    const school = new School(post('p1', ENGINE_CHUNK + 2));
    const { taken } = withEngine(school, async () => lessonsFor('p1', ENGINE_CHUNK + 2));
    await runFirstSchedule(school.doors);
    expect(taken.map((chunk) => chunk.length)).toEqual([ENGINE_CHUNK, 2]);
    expect(taken[1]!.map((piece) => piece.key)).toEqual(['p1|t|60|1', 'p1|t|60|2']);
    expect(school.steps.filter((at) => at.phase === 'ENGINE').map((at) => [at.round, at.rounds])).toEqual([[0, 0], [1, 2], [2, 2]]);
  });

  it('stops between two parts when the school says stop', async () => {
    const school = new School(post('p1', ENGINE_CHUNK + 2));
    const { engine, taken, failWith } = withEngine(school, async () => lessonsFor('p1', ENGINE_CHUNK + 2));
    failWith(() => {
      school.stop = true;
      return null;
    });
    expect((await runFirstSchedule(school.doors)).ended).toBe('ASKED');
    expect(taken).toHaveLength(1);
    expect(engine.written.mock.calls).toEqual([[{ offered: ENGINE_CHUNK + 2, laid: ENGINE_CHUNK, refused: 0, left: 2 }]]);
  });

  it('halves what the judge refuses until the one lesson is alone, and leaves that one to the board’s steps', async () => {
    const school = new School([...post('p1', 4), ...post('bad', 1, 'g9')]);
    const { engine, taken, failWith } = withEngine(school, async () => [...lessonsFor('p1', 4), lessonOf({ requirementId: 'bad' })]);
    failWith((pieces) => (pieces.some((piece) => piece.postId === 'bad') ? new Error('refused') : null));
    const outcome = await runFirstSchedule(school.doors);
    expect(taken.flat().map((piece) => piece.postId)).toEqual(['p1', 'p1', 'p1', 'p1']);
    expect(engine.written.mock.calls).toEqual([[{ offered: 5, laid: 4, refused: 1, left: 0 }]]);
    expect(school.asked[0]!.keys).toEqual(['g9:1']);
    expect(outcome.ended).toBe('ALL_LAID');
  });

  it('stops halving after so many refusals, and the board’s steps take what is left', async () => {
    const school = new School(post('p1', ENGINE_CHUNK));
    const { engine, failWith } = withEngine(school, async () => lessonsFor('p1', ENGINE_CHUNK));
    failWith(() => new Error('refused'));
    await runFirstSchedule(school.doors);
    // Each refusal up to the cap makes at most two parts; unbounded, 160 lessons refused one and all would be 319 writes.
    expect(engine.take.mock.calls.length).toBeGreaterThan(ENGINE_REFUSALS_MAX);
    expect(engine.take.mock.calls.length).toBeLessThanOrEqual(1 + 2 * ENGINE_REFUSALS_MAX);
    expect(engine.written.mock.calls).toEqual([[{ offered: ENGINE_CHUNK, laid: 0, refused: ENGINE_CHUNK, left: 0 }]]);
    expect(school.asked[0]!.keys).toHaveLength(ENGINE_CHUNK);
  });

  it('goes on to the next part when every lesson of one has been laid by somebody else meanwhile', async () => {
    // p3 is a brick the engine leaves, so that the fill is asked: after the parts are made and before the first is written.
    const school = new School([...post('p1', ENGINE_CHUNK, 'g7'), ...post('p2', 2, 'g8'), ...post('p3', 1, 'g9')]);
    const { engine, taken } = withEngine(school, async () => [...lessonsFor('p1', ENGINE_CHUNK), ...lessonsFor('p2', 2)]);
    engine.fillCount.mockImplementation(async () => {
      school.bricks = school.bricks.filter((entry) => entry.postId !== 'p1');
      return 0;
    });
    await runFirstSchedule(school.doors);
    expect(engine.take).toHaveBeenCalledTimes(1);
    expect(taken.flat().map((piece) => piece.postId)).toEqual(['p2', 'p2']);
  });

  it('halves exactly as many refused parts as the cap says', async () => {
    const school = new School(post('p1', 40));
    const { engine, failWith } = withEngine(school, async () => lessonsFor('p1', 40));
    failWith(() => new Error('refused'));
    await runFirstSchedule(school.doors);
    // 40 lessons refused one and all: 29 writes with the cap of 24 refusals halved, 27 with one fewer.
    expect(engine.take).toHaveBeenCalledTimes(29);
  });

  it('writes a part again when the board had changed, and gives it up after as many tries as any other step', async () => {
    const school = new School(post('p1', 2));
    const { engine, failWith } = withEngine(school, async () => lessonsFor('p1', 2));
    failWith(() => new Error('changed'));
    const outcome = await runFirstSchedule(school.doors);
    expect(engine.take).toHaveBeenCalledTimes(CHANGED_PASSES + 1);
    expect(engine.written.mock.calls).toEqual([[{ offered: 2, laid: 0, refused: 0, left: 2 }]]);
    expect(outcome.ended).toBe('ALL_LAID');
    expect(school.asked).not.toEqual([]);
  });

  it('gives up the engine’s answer on a failure nobody answered with, and ends the run on one that is an answer', async () => {
    const school = new School(post('p1', ENGINE_CHUNK + 1));
    const { engine, failWith } = withEngine(school, async () => lessonsFor('p1', ENGINE_CHUNK + 1));
    failWith(() => new Error('the connection was lost'));
    expect((await runFirstSchedule(school.doors)).ended).toBe('ALL_LAID');
    expect(engine.take).toHaveBeenCalledTimes(1);
    expect(engine.written.mock.calls).toEqual([[{ offered: ENGINE_CHUNK + 1, laid: 0, refused: 0, left: ENGINE_CHUNK + 1 }]]);

    const other = new School(post('p1', 1));
    const second = withEngine(other, async () => lessonsFor('p1', 1));
    second.engine.leave.mockReturnValue(false);
    second.failWith(() => new Error('the school may not write'));
    await expect(runFirstSchedule(other.doors)).rejects.toThrow('the school may not write');
    // Also a step that ends the run says what it got written.
    expect(second.engine.written.mock.calls).toEqual([[{ offered: 1, laid: 0, refused: 0, left: 1 }]]);
  });
});
