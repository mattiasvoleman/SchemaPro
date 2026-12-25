import 'reflect-metadata';
import type { FillBlockedTime } from '../board-fill/fill-blockers';
import type { FillProposal } from '../board-fill/board-fill.service';
import type { TrayBrick } from '../board-tray/board-tray.service';
import type { SwapProposalView } from '../swaps/swaps.service';
import { DIRECT_REACH_UNANSWERED, directReachUnanswered } from '../publication/direct-reach';
import { recoverOf } from './first-schedule.recover';
import { layableOf, leftoverOf, NOT_TRIED, partOf, runFirstSchedule, unitsOfRound, type BoardView, type FirstScheduleDoors, type MakeRoomAnswer, type StepAt } from './first-schedule.steps';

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
    recover: (failure) => (String(failure).includes('refused') ? 'REFUSED' : String(failure).includes('changed') ? 'CHANGED' : null),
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
      locked: new Set(),
      standing: new Set(),
    });
    expect(lines).toEqual([
      { postId: 'p1', studentGroupId: 'g7', subjectId: 's', reason: 'NO_ROOM', count: 2 },
      { postId: 'p3', studentGroupId: 'g7', subjectId: 's', reason: NOT_TRIED, count: 1 },
      { postId: 'p2', studentGroupId: 'g9', subjectId: 's', reason: 'NO_TEACHER', count: 1 },
    ]);
  });

  it('names a locked lesson in the way before the reason the fill gave, and only standing ones before a lock', () => {
    const reasons = new Map([['p1|t|60', 'JUDGE']]);
    expect(leftoverOf([brick()], { reasons, locked: new Set(['p1|t|60']), standing: new Set() })[0]!.reason).toBe('LOCKED_IN_THE_WAY');
    // One time holds a lock and another only lessons the run may not move: the box helps at the second.
    expect(leftoverOf([brick()], { reasons, locked: new Set(['p1|t|60']), standing: new Set(['p1|t|60']) })[0]!.reason).toBe('STANDING_IN_THE_WAY');
    expect(leftoverOf([brick()], { reasons, locked: new Set(), standing: new Set(['p1|t|60']) })[0]!.reason).toBe('STANDING_IN_THE_WAY');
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
