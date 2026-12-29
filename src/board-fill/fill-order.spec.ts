import { readFileSync } from 'fs';
import { join } from 'path';
import { pristine } from '../../test/utils/pristine-source';
import { FILL_PASSES_MAX, runFillPasses, type FillPassAnswer, type FillPassPorts } from './fill-passes';
import { bricksOfRound, holdsYear, planRounds, spanOfGroup, type FillRound, type RoundBrick } from './fill-rounds';

/*
 * THE ORDER, ONCE (F1): the dialog, the gateway's job and the measurement take a school's bricks in the same rounds and pass on pass the same way, because there is one text of
 * each. It stands twice (web/ and src/ are built apart); the first test here is what makes the two one. The web's own specs hold the text's behaviour case by case
 * (web/lib/fill-rounds*.test.ts, fill-passes.test.ts); the rest of this file runs the gateway's copy, so that it is run where the gateway's tests are.
 */

describe('the two copies of the order', () => {
  for (const name of ['fill-rounds.ts', 'fill-passes.ts']) {
    it(`web/lib/${name} and src/board-fill/${name} are the same text`, () => {
      const web = readFileSync(pristine(join(__dirname, '../../web/lib', name)), 'utf8');
      const gateway = readFileSync(pristine(join(__dirname, name)), 'utf8');
      expect(gateway).toBe(web);
    });
  }
});

const brick = (studentGroupId: string, over: Partial<RoundBrick> = {}): RoundBrick => ({ studentGroupId, blockId: null, ...over });
const many = (group: string, count: number): RoundBrick[] => Array.from({ length: count }, () => brick(group));
const groups = new Map([
  ['7a', { name: '7A', gradeLevel: 7 }],
  ['7b', { name: '7B', gradeLevel: 7 }],
  ['9a', { name: '9A', gradeLevel: 9 }],
  ['sp', { name: 'Spanska', gradeLevel: null }],
]);

describe('planRounds and bricksOfRound, the gateway\'s copy', () => {
  it('takes the highest year first and groups with no year last, fills a round to the cap, and cuts only a class that alone is over it', () => {
    expect(planRounds([...many('7b', 4), ...many('sp', 2), ...many('7a', 6), ...many('9a', 13)], groups, 10)).toEqual([
      { grade: 9, groupIds: ['9a'], count: 10 },
      { grade: 9, groupIds: ['9a'], count: 3 },
      { grade: 7, groupIds: ['7a', '7b'], count: 10 },
      { grade: null, groupIds: ['sp'], count: 2 },
    ]);
  });

  it('keeps the groups of a parallel block in one round, its cards first, and never cuts a block the cap would split', () => {
    const card = (group: string, block: string, at: number): RoundBrick => brick(group, { blockId: block, card: at });
    const tray = [card('7a', 'x', 0), card('sp', 'x', 0), card('7a', 'y', 0), card('sp', 'y', 0), brick('7a')];
    const [round] = planRounds(tray, groups, 10);
    expect(round).toEqual({ grade: 7, groupIds: ['7a', 'sp'], count: 5 });
    expect(bricksOfRound(round!, tray, 3).map((entry) => entry.blockId)).toEqual(['x', 'x']);
    expect(bricksOfRound(round!, tray, 3, 2).map((entry) => entry.blockId)).toEqual(['y', 'y', null]);
    // A block that alone is over the cap is cut: no round can hold it.
    expect(bricksOfRound(round!, tray, 1)).toHaveLength(1);
  });

  it('reads a group\'s years from what was sent with the tray, and from its own year when nothing was', () => {
    expect(spanOfGroup({ min: 7, max: 8 }, 9)).toEqual({ min: 7, max: 8 });
    expect(spanOfGroup(null, 9)).toBeNull();
    expect(spanOfGroup(undefined, 9)).toEqual({ min: 9, max: 9 });
    expect(spanOfGroup(undefined, null)).toBeNull();
    expect(holdsYear({ min: 7, max: 8 }, 8)).toBe(true);
    expect(holdsYear({ min: 7, max: 8 }, 9)).toBe(false);
    expect(holdsYear(null, 8)).toBe(false);
  });
});

/** A board whose passes lay what `lays` says, round by round, and which records what the run did to it. */
function board(rounds: FillRound[], lays: Array<number | Error>, over: Partial<FillPassPorts<number>> = {}) {
  const calls: string[] = [];
  let take = 0;
  const ports: FillPassPorts<number> = {
    plan: async () => rounds,
    propose: async (round, passed, at): Promise<FillPassAnswer<number> | null> => {
      calls.push(`ask ${at.pass}.${at.round} ${round.groupIds.join('+')} passed=${passed}`);
      return { proposal: take, asked: round.count, placed: round.count };
    },
    take: async () => {
      const laid = lays[take] ?? 0;
      take += 1;
      if (laid instanceof Error) throw laid;
      return { laid, moved: 0 };
    },
    cancelled: () => false,
    ...over,
  };
  return { ports, calls };
}
const round = (group: string, count = 2): FillRound => ({ grade: 7, groupIds: [group], count });

describe('runFillPasses, the gateway\'s copy', () => {
  it('runs pass after pass until one lays nothing, and counts what each laid', async () => {
    const { ports } = board([round('a'), round('b')], [2, 1, 1, 0, 0, 0]);
    const result = await runFillPasses(ports);
    expect(result).toMatchObject({ stopped: 'NOTHING', passes: 3, asked: 6, tookIn: 6, laid: 4, moved: 0 });
    expect(result.perPass.map((entry) => entry.laid)).toEqual([3, 1, 0]);
  });

  it('ends at the cap, and when nothing is left to plan', async () => {
    expect(FILL_PASSES_MAX).toBe(6);
    expect(await runFillPasses(board([round('a')], Array<number>(20).fill(1)).ports)).toMatchObject({ stopped: 'CAP', passes: FILL_PASSES_MAX, laid: FILL_PASSES_MAX });
    expect(await runFillPasses(board([], []).ports)).toMatchObject({ stopped: 'EMPTY', passes: 0 });
  });

  it('stops between steps when told to, and writes nothing for an answer that came after the stop', async () => {
    let asked = false;
    const { ports, calls } = board([round('a')], [2], { cancelled: () => asked });
    const propose = ports.propose;
    ports.propose = async (...args) => {
      asked = true;
      return propose(...args);
    };
    expect(await runFillPasses(ports)).toMatchObject({ stopped: 'CANCELLED', tookIn: 0, laid: 0 });
    expect(calls).toHaveLength(1);
    expect(await runFillPasses(board([round('a')], [], { cancelled: () => true }).ports)).toMatchObject({ stopped: 'CANCELLED', passes: 0 });
  });

  it('goes on without a round whose write was refused and does not ask it again; asks a changed one again; and goes past what a class over the cap left', async () => {
    const refusal = new Error('refused');
    const changed = new Error('changed');
    const { ports, calls } = board([round('a'), round('a'), round('b'), round('c')], [0, refusal, 1, changed, 0, 0, 0], {
      recover: (failure) => (failure === refusal ? 'REFUSED' : failure === changed ? 'CHANGED' : null),
    });
    const result = await runFillPasses(ports);
    expect(result).toMatchObject({ refused: 1, changed: 1, stopped: 'NOTHING', laid: 1, passes: 2 });
    // The second round of `a` was refused at two bricks in: the second pass leaves it alone, and asks `c`, whose board had changed, again.
    expect(calls).toEqual([
      'ask 1.1 a passed=0',
      'ask 1.2 a passed=2',
      'ask 1.3 b passed=0',
      'ask 1.4 c passed=0',
      'ask 2.1 a passed=0',
      'ask 2.3 b passed=0',
      'ask 2.4 c passed=0',
    ]);
  });

  it('ends on a failure it cannot recover from, and says at which step', async () => {
    const lost = new Error('lost');
    expect(await runFillPasses(board([round('a')], [lost]).ports)).toMatchObject({ stopped: 'FAILED', failedAt: 'TAKE', failure: lost });
    const { ports } = board([round('a')], [], {
      plan: async () => {
        throw lost;
      },
    });
    expect(await runFillPasses(ports)).toMatchObject({ stopped: 'FAILED', failedAt: 'PLAN' });
  });

  it('asks no write of a round with nothing to lay or nothing to ask', async () => {
    const { ports } = board([round('a'), round('b')], [], {
      propose: async (asked) => (asked.groupIds[0] === 'a' ? null : { proposal: 0, asked: 2, placed: 0 }),
    });
    expect(await runFillPasses(ports)).toMatchObject({ stopped: 'NOTHING', asked: 1, tookIn: 0 });
  });
});
