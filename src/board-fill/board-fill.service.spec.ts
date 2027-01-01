import { lockAnswers } from '../../test/utils/room-lock-rows';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import * as holds from '../calendar/hold-lesson-rows';
import * as weekRulesWrite from '../swaps/week-rules-of-a-write';
import * as layRoom from '../board-tray/lay-room';
import type { MasterLessonsService } from '../calendar/master-lessons.service';
import type { PossibleTimesService } from '../calendar/possible-times.service';
import type { ScheduleVersionsService } from '../calendar/schedule-versions.service';
import type { BoardTrayService, TrayBrick } from '../board-tray/board-tray.service';
import type { PrismaService } from '../database/prisma.service';
import * as accessLog from '../access-log/access-log';
import { BLOCK_SPLIT } from '../calendar/block-lessons';
import { judgeLessons } from '../calendar/lesson-judge';
import { REFUSED_STATEMENT_MESSAGE } from '../database/ended-transaction-guard';
import { lockYearForRegeneration } from '../optimization/regeneration-lock';
import * as parkedClashes from '../publication/parked-clashes';
import { enterGrundschemaWrite } from '../publication/publish-mode';
import { lockPostsForShares } from '../resources/requirement-shares';
import { makeWorld } from '../swaps/__fixtures__/swap-world';
import { readSwapData } from '../swaps/swap-snapshot';
import * as dayRulesJudge from '../calendar/day-rules-judge';
import { SwapContext } from '../swaps/swap-context';
import type { SwapLesson } from '../swaps/swap-types';
import { BOARD_FILL_STALE, BOARD_FILL_TIMED_OUT, BoardFillService, FILL_APPLY_CEILING_MS, applyTimeoutMs, teachersOfBricks } from './board-fill.service';
import type { RunWrite } from './run-options';
import { FILL_MAX_BRICKS, FILL_MAX_MOVED, FILL_MAX_WRITES } from './dto/fill.dto';
import { fillByMoving, type FillMoveOptions } from './fill-move';
import * as fillPlanModule from './fill-plan';
import { FillReads } from './fill-reads';
import * as fillUnitsModule from './fill-units';
import * as fillBlockers from './fill-blockers';

/*
 * LÄGG DET SOM GÅR, the service (E7a): what it reads and what it writes, with the tray, the judge and the world faked. The planner has its own spec
 * (fill-plan.spec.ts); the database probe (scripts/test/probe-lagg-det-som-gar.ts) holds the whole of it against real Postgres.
 */

jest.mock('../swaps/swap-snapshot', () => ({ ...jest.requireActual('../swaps/swap-snapshot'), readSwapData: jest.fn() }));
jest.mock('../calendar/lesson-judge', () => ({ ...jest.requireActual('../calendar/lesson-judge'), judgeLessons: jest.fn() }));
jest.mock('../publication/publish-mode', () => ({ ...jest.requireActual('../publication/publish-mode'), enterGrundschemaWrite: jest.fn() }));
jest.mock('../optimization/regeneration-lock', () => ({ ...jest.requireActual('../optimization/regeneration-lock'), lockYearForRegeneration: jest.fn() }));
jest.mock('../resources/requirement-shares', () => ({ ...jest.requireActual('../resources/requirement-shares'), lockPostsForShares: jest.fn() }));
jest.mock('./fill-reads');
jest.mock('./fill-move', () => ({ ...jest.requireActual('./fill-move'), fillByMoving: jest.fn() }));

const YEAR = '99999999-9999-4999-8999-999999999999';
const POST_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const POST_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TEACHER = '44444444-4444-4444-8444-444444444444';
const SUBJECT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const brick = (over: Partial<TrayBrick> = {}): TrayBrick => ({
  postId: POST_A,
  nth: 1,
  partKey: 'p'.repeat(16),
  lessonId: null,
  studentGroupId: 'c1',
  subjectId: SUBJECT,
  teacherId: TEACHER,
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
const keyOf = (entry: TrayBrick): string => `${entry.postId}|${entry.teacherId ?? '-'}|${entry.minutes}|${entry.nth}`;

describe('the time a Ta in is given (g517 L-4, and the 17 ms of the production database)', () => {
  /**
   * What a write costs where it costs most, measured since Väg A and E12 (scripts/bench/ta-in-satser.ts with TA_IN_CHANGEOVER=5): a lesson of the tray put back in a school that publishes in Direkt,
   * 13 statements a write (14 with a sister school in the huvudman), some 200 fixed (250 here). That is the bench's school: with the lessons naming pupils (a teaching group's: +5 or 6 a write, the
   * same for two pupils as for ten) and the lunch window over the whole day (+2 or 3) it is 22 a write (g697: 3 560 to 3 590 statements and 85 s for 160 at 20 ms, in a school published for the
   * whole year), and 0.1 s of the computers' own time a write on a loaded machine. The time of a Ta in at a round trip of `ms` is the sum.
   */
  const WORST = { statementsPerWrite: 23, fixedStatements: 250, ownSecondsPerWrite: 0.1 };
  /** What a write cost before Väg A, the figures the time given was raised for (g584): kept for the proof below that the numbers changed for a reason. */
  const BEFORE_VAG_A = { statementsPerWrite: 58, fixedStatements: 59, ownSecondsPerWrite: 0.16 };
  const secondsAt = (writes: number, roundTripMs: number, cost = WORST): number => (cost.fixedStatements + cost.statementsPerWrite * writes) * (roundTripMs / 1000) + cost.ownSecondsPerWrite * writes;
  const MOST_WRITES = FILL_MAX_WRITES;

  it('grows with the writes, from 15 s, 1.4 s each, and stops at a ceiling that lies well under the 300 s the edge lets a silent request live', () => {
    expect(applyTimeoutMs(1)).toBe(15_000);
    expect(applyTimeoutMs(10)).toBe(24_000);
    expect(applyTimeoutMs(50)).toBe(80_000);
    expect(applyTimeoutMs(80)).toBe(FILL_APPLY_CEILING_MS);
    for (let writes = 1; writes <= 600; writes += 1) expect(applyTimeoutMs(writes)).toBeLessThanOrEqual(FILL_APPLY_CEILING_MS);
    expect(FILL_APPLY_CEILING_MS).toBeLessThanOrEqual(150_000);
    expect(FILL_APPLY_CEILING_MS).toBeLessThan(300_000);
  });

  it('is enough for every Ta in that is let in, at a round trip of 17 ms and at the 20 ms every limit is to hold at, for the dearest writes there are', () => {
    const tooSlow: string[] = [];
    for (let writes = 1; writes <= MOST_WRITES; writes += 1) {
      for (const roundTripMs of [17, 20]) {
        if (secondsAt(writes, roundTripMs) * 1000 > applyTimeoutMs(writes)) tooSlow.push(`${writes} writes at ${roundTripMs} ms`);
      }
    }
    expect(tooSlow).toEqual([]);
    // The most a Ta in can be (160 writes of the dearest kind) takes about 95 s at 20 ms: under the ceiling, with a fifth to spare.
    expect(secondsAt(MOST_WRITES, 20)).toBeLessThan((FILL_APPLY_CEILING_MS / 1000) * 0.85);
  });

  it('was not enough before Väg A: a second a write, and 90 bricks with 30 moved, ran out from 28 writes of the dearest kind at 20 ms (the proof that the time a write is given changed for a reason)', () => {
    const before = (writes: number): number => Math.min(FILL_APPLY_CEILING_MS, Math.max(15_000, 10_000 + writes * 1_000));
    const first = Array.from({ length: 120 }, (_, index) => index + 1).find((writes) => secondsAt(writes, 20, BEFORE_VAG_A) * 1000 > before(writes));
    expect(first).toBeGreaterThan(24);
    expect(first).toBeLessThan(32);
    // And the bricks and the moves counted apart (what the two limits let in before they were counted together: 90 and 30) would be 120 writes, 160 s at 20 ms, where the ceiling is 2 minutes.
    expect(secondsAt(90 + FILL_MAX_MOVED, 20, BEFORE_VAG_A)).toBeGreaterThan(FILL_APPLY_CEILING_MS / 1000);
  });

  it('the DTO, the proposal and Ta in hold the same number: the bricks and the lessons moved are 160 writes together', () => {
    expect(FILL_MAX_BRICKS).toBe(160);
    expect(FILL_MAX_WRITES).toBe(160);
    expect(FILL_MAX_WRITES).toBeLessThanOrEqual(FILL_MAX_BRICKS);
  });
});

describe('the teachers a proposal reads the day rules of (g567 L-9)', () => {
  it('names the teachers and the co-teachers of the bricks, once each, and no brick that has none', () => {
    expect(teachersOfBricks([{ teacherId: 'T1', coTeacherId: 'T2' }, { teacherId: 'T1', coTeacherId: null }, { teacherId: null, coTeacherId: null }, { teacherId: 'T3', coTeacherId: 'T2' }])).toEqual(['T1', 'T2', 'T3']);
    expect(teachersOfBricks([])).toEqual([]);
  });
});

describe('BoardFillService', () => {
  let tx: TxMock;
  let prisma: ReturnType<typeof createPrismaMock>;
  let service: BoardFillService;
  let tray: { trayIn: jest.Mock; writeBrick: jest.Mock };
  let versions: { snapshotInTransaction: jest.Mock };
  let masters: { updateIn: jest.Mock; tellOnce: jest.Mock };
  let possible: { worldFactsOf: jest.Mock; worldOf: jest.Mock };
  let bricks: TrayBrick[];
  const world = makeWorld({ seed: 3, classes: 3, perClass: 0 });
  const order: string[] = [];
  const asAdmin = testUser();

  beforeEach(() => {
    order.length = 0;
    tx = createTxMock();
    // What a Ta in left the year as (grundschema-state.ts), read after its last write.
    tx.$queryRaw.mockImplementation(async (query: { strings?: readonly string[] }) => (/md5\(/.test((query.strings ?? []).join('?')) ? [{ state: 'f'.repeat(32) }] : []));
    bricks = [brick(), brick({ nth: 2 }), brick({ postId: POST_B, studentGroupId: 'c2', teacherId: null, cannotPlace: 'NO_TEACHER' })];
    tray = {
      trayIn: jest.fn(async () => ({ academicYearId: YEAR, bricks, tally: { lessons: 3, laid: 0, placedByRow: 0, left: 3 }, groups: [] })),
      writeBrick: jest.fn(async (_tx: unknown, entry: TrayBrick) => ({ lesson: { id: `lesson-${entry.nth}`, isLocked: true, warnings: [] }, noRoom: true })),
    };
    versions = { snapshotInTransaction: jest.fn(async () => (order.push('version'), { id: 'version-1' })) };
    masters = { updateIn: jest.fn(async (_tx: unknown, id: string) => (order.push(`move:${id}`), { id, warnings: [] })), tellOnce: jest.fn(async () => 7) };
    (fillByMoving as jest.Mock).mockReset().mockImplementation(async (_world, _window, _laid, left) => ({ placed: [], moved: [], left, cut: false, stats: {} }));
    possible = {
      worldFactsOf: jest.fn(async () => ({ closedWeeks: null, sharedRooms: new Set<string>() })),
      worldOf: jest.fn(async () => ({ rooms: [], wishes: [], needsOf: () => null })),
    };
    tx['masterLesson']!['aggregate']!.mockResolvedValue({ _count: { _all: 10 }, _max: { updatedAt: new Date('2026-11-01T10:00:00Z') } });
    tx['teachingRequirement']!['aggregate']!.mockResolvedValue({ _count: { _all: 4 }, _max: { updatedAt: new Date('2026-10-01T10:00:00Z') } });
    (readSwapData as jest.Mock).mockReset().mockResolvedValue({ ...world.data, lessons: [], posts: [] });
    (judgeLessons as jest.Mock).mockReset().mockResolvedValue([{ ok: true, refusals: [], exempted: [], exemptable: false }]);
    (enterGrundschemaWrite as jest.Mock).mockReset().mockImplementation(async () => (order.push('mode'), 'DIRECT'));
    (lockYearForRegeneration as jest.Mock).mockReset().mockImplementation(async () => void order.push('year'));
    tx['academicYear']!['findUnique']!.mockResolvedValue({ id: YEAR, _count: { masterLessons: 0 } });
    (lockPostsForShares as jest.Mock).mockReset().mockImplementation(async (_tx: unknown, postIds: string[]) => void order.push(`posts:${postIds.map((postId) => (postId === POST_A ? 'A' : 'B')).join('')}`));
    prisma = createPrismaMock(tx);
    service = new BoardFillService(
      prisma as unknown as PrismaService,
      tray as unknown as BoardTrayService,
      masters as unknown as MasterLessonsService,
      possible as unknown as PossibleTimesService,
      versions as unknown as ScheduleVersionsService,
    );
  });

  describe('propose', () => {
    it('lays the bricks it can and leaves the one nobody teaches, says who answered, and writes and saves nothing', async () => {
      const proposal = await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin);
      // Said of every proposal: the classes the bricks reach that have no lunch break already (none at a school with no lunch rule, as this one).
      expect(proposal).toMatchObject({ academicYearId: YEAR, answeredBy: 'FILL', asked: 3, moved: [], truncated: false, classesWithoutBreak: [] });
      expect(proposal.placed.map((entry) => entry.key)).toEqual([keyOf(bricks[0]!), keyOf(bricks[1]!)]);
      expect(proposal.left).toEqual([expect.objectContaining({ key: keyOf(bricks[2]!), reason: 'NO_TEACHER', postId: POST_B })]);
      expect(proposal.basis).toMatch(/^[0-9a-f]{32}$/);
      expect(tray.writeBrick).not.toHaveBeenCalled();
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
      expect(enterGrundschemaWrite).not.toHaveBeenCalled();
    });

    it('names a brick by ids and by where it lies, and nobody by name', async () => {
      const proposal = await service.propose({ academicYearId: YEAR, scope: 'CLASS', studentGroupId: 'c1' }, asAdmin);
      const first = proposal.placed[0]!;
      expect(first).toMatchObject({ postId: POST_A, studentGroupId: 'c1', subjectId: SUBJECT, teacherId: TEACHER, minutes: 60, lessonId: null, noRoom: true, roomId: null, rank: 1 });
      expect(first.endMinutes - first.startMinutes).toBe(60);
      expect(JSON.stringify(proposal)).not.toMatch(/firstName|lastName|email/);
    });

    it('gives the planner the rooms the school\'s LOCK rules leave each brick (the world\'s lockedRoomsOf), so that no brick is laid in a room the rule leaves out (g524 M-1)', async () => {
      const rooms = ['r1', 'r2', 'r3'].map((id) => ({ id, name: id, capacity: 30, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null }));
      const needs = { studentGroupSize: 3, minGradeLevel: 7, maxGradeLevel: 7, requiredRoomTypeId: null };
      const asked = { academicYearId: YEAR, scope: 'CLASS' as const, studentGroupId: 'c1' };
      possible.worldOf.mockResolvedValue({ rooms, wishes: [], needsOf: () => needs });
      expect((await service.propose(asked, asAdmin)).placed.map((entry) => entry.roomId)).toEqual(['r1', 'r1']);
      possible.worldOf.mockResolvedValue({ rooms, wishes: [], needsOf: () => needs, lockedRoomsOf: () => new Set(['r3']) });
      expect((await service.propose(asked, asAdmin)).placed.map((entry) => entry.roomId)).toEqual(['r3', 'r3']);
    });

    it('asks the judge about every start it chooses, with no exemption, and tells the judge nothing it did not lay', async () => {
      await service.propose({ academicYearId: YEAR, scope: 'CLASS', studentGroupId: 'c1' }, asAdmin);
      const items = (judgeLessons as jest.Mock).mock.calls.flatMap((call) => call[3] as Array<Record<string, unknown>>);
      expect(items.length).toBe(2);
      // As a proposal of the system's: it takes no class's lunch break, whichever lessons are locked (L1).
      // And it counts no day maximum: the board does, which holds the week as the proposal leaves it (OF_A_PROPOSAL).
      for (const call of (judgeLessons as jest.Mock).mock.calls) expect(call[4]).toMatchObject({ proposal: true, capByCaller: true });
      for (const item of items) {
        expect(item).toMatchObject({ lesson: { id: null, studentGroupId: 'c1', subjectId: SUBJECT }, stands: null });
        expect(item).not.toHaveProperty('exempt');
      }
    });

    it('leaves a brick the judge refuses every start of, as JUDGE, and never says it cannot be laid', async () => {
      (judgeLessons as jest.Mock).mockResolvedValue([{ ok: false, refusals: [{ reason: 'TEACHER', params: {} }], exempted: [], exemptable: false }]);
      const proposal = await service.propose({ academicYearId: YEAR, scope: 'CLASS', studentGroupId: 'c1' }, asAdmin);
      expect(proposal.placed).toEqual([]);
      expect(proposal.left.map((entry) => entry.reason)).toEqual(['JUDGE', 'JUDGE']);
      expect(JSON.stringify(proposal)).not.toMatch(/går inte|cannot|impossible/i);
    });

    it('asks the judge about more than six starts of a brick it keeps refusing, and lays the brick on the first it lets through (g517 L-3)', async () => {
      let asked = 0;
      (judgeLessons as jest.Mock).mockImplementation(async () => [{ ok: ++asked > 8, refusals: [], exempted: [], exemptable: false }]);
      const proposal = await service.propose({ academicYearId: YEAR, scope: 'BRICKS', bricks: [{ postId: POST_A, teacherId: TEACHER, minutes: 60, nth: 1 }] }, asAdmin);
      expect(asked).toBe(9);
      expect(proposal.placed).toHaveLength(1);
      expect(proposal.placed[0]).toMatchObject({ rank: 9 });
      expect(proposal.left).toEqual([]);
    });

    it('says the time ran out, and truncated, when it ran out in the middle of the starts a brick is asked about after the first six, and not that the judge refused them (g536 L-4)', async () => {
      // The clock is the judge's: 100 ms a question and 650 given. Six are asked (600), the second round asks one more while the clock reads under 650 and then finds the time spent. (The
      // brick has ten starts in this school, so that a time that does not run out would end the round with all ten asked, and JUDGE.)
      let clock = 0;
      const spy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
      try {
        service.budgetMs = 650;
        let asked = 0;
        (judgeLessons as jest.Mock).mockImplementation(async () => {
          clock += 100;
          asked += 1;
          return [{ ok: false, refusals: [{ reason: 'TEACHER', params: {} }], exempted: [], exemptable: false }];
        });
        const proposal = await service.propose({ academicYearId: YEAR, scope: 'BRICKS', bricks: [{ postId: POST_A, teacherId: TEACHER, minutes: 60, nth: 1 }] }, asAdmin);
        expect(asked).toBe(7);
        expect(proposal.placed).toEqual([]);
        expect(proposal.left.map((entry) => entry.reason)).toEqual(['TIME']);
        // It was tried (the judge refused its first starts), and the page says so in other words than for a brick the time ran out before (g536 L-6).
        expect(proposal.left[0]).toHaveProperty('tried', true);
        expect(proposal.truncated).toBe(true);
      } finally {
        spy.mockRestore();
      }
    });

    it('records the read of the post of a teacher whose brick the time ran out on in the middle of the second round: it was costed, as a brick the judge refused is (g536, EMPLOYMENT)', async () => {
      // The starts of this brick were ranked by the cost, which counts the teacher's days against the limit of the post, before the judge was asked about any of them: the read is the
      // same whether the judge refused all of them or the time ran out among them. Only a brick the time ran out before it was begun (freeStarts -1) was never costed.
      (readSwapData as jest.Mock).mockResolvedValue({ ...world.data, lessons: [], posts: [], postLimited: new Set([TEACHER]) });
      const recorded = jest.spyOn(accessLog, 'recordRead').mockResolvedValue(undefined);
      let clock = 0;
      const spy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
      try {
        service.budgetMs = 650;
        (judgeLessons as jest.Mock).mockImplementation(async () => {
          clock += 100;
          return [{ ok: false, refusals: [{ reason: 'TEACHER', params: {} }], exempted: [], exemptable: false }];
        });
        const proposal = await service.propose({ academicYearId: YEAR, scope: 'BRICKS', bricks: [{ postId: POST_A, teacherId: TEACHER, minutes: 60, nth: 1 }] }, asAdmin);
        expect(proposal.left.map((entry) => entry.reason)).toEqual(['TIME']);
        expect(recorded).toHaveBeenCalledWith(expect.anything(), 'EMPLOYMENT', [TEACHER], asAdmin.channel);
      } finally {
        spy.mockRestore();
        recorded.mockRestore();
      }
    });

    it('records no read of the post of a teacher whose brick the time ran out on before it was begun: it was never costed (g536, EMPLOYMENT)', async () => {
      (readSwapData as jest.Mock).mockResolvedValue({ ...world.data, lessons: [], posts: [], postLimited: new Set([TEACHER]) });
      const recorded = jest.spyOn(accessLog, 'recordRead').mockResolvedValue(undefined);
      try {
        service.budgetMs = -1;
        const proposal = await service.propose({ academicYearId: YEAR, scope: 'BRICKS', bricks: [{ postId: POST_A, teacherId: TEACHER, minutes: 60, nth: 1 }] }, asAdmin);
        expect(proposal.left.map((entry) => entry.reason)).toEqual(['TIME']);
        expect(recorded).toHaveBeenCalledWith(expect.anything(), 'EMPLOYMENT', [], asAdmin.channel);
      } finally {
        recorded.mockRestore();
      }
    });

    it('leaves a brick as JUDGE and the proposal whole when the six starts of the first round took all the time: the second round is not begun (g536 M-1)', async () => {
      let clock = 0;
      const spy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
      try {
        service.budgetMs = 450;
        let asked = 0;
        (judgeLessons as jest.Mock).mockImplementation(async () => {
          clock += 100;
          asked += 1;
          return [{ ok: false, refusals: [{ reason: 'TEACHER', params: {} }], exempted: [], exemptable: false }];
        });
        const proposal = await service.propose({ academicYearId: YEAR, scope: 'BRICKS', bricks: [{ postId: POST_A, teacherId: TEACHER, minutes: 60, nth: 1 }] }, asAdmin);
        expect(asked).toBe(6);
        expect(proposal.left.map((entry) => entry.reason)).toEqual(['JUDGE']);
        expect(proposal.left[0]).not.toHaveProperty('tried');
        expect(proposal.truncated).toBe(false);
      } finally {
        spy.mockRestore();
      }
    });

    it('says the time ran out when it did, and keeps what it had laid', async () => {
      service.budgetMs = -1;
      const proposal = await service.propose({ academicYearId: YEAR, scope: 'CLASS', studentGroupId: 'c1' }, asAdmin);
      expect(proposal.truncated).toBe(true);
      expect(proposal.left.map((entry) => entry.reason)).toEqual(['TIME', 'TIME']);
      // Never begun: not tried, and the answer has no `tried` to say it was.
      for (const entry of proposal.left) expect(entry).not.toHaveProperty('tried');
    });

    it('answers a question about nothing with nothing, without building a world', async () => {
      const proposal = await service.propose({ academicYearId: YEAR, scope: 'CLASS', studentGroupId: 'nobody' }, asAdmin);
      expect(proposal).toMatchObject({ asked: 0, placed: [], left: [] });
      expect(possible.worldOf).not.toHaveBeenCalled();
    });

    it('asks for the class of a CLASS scope, the year of a GRADE scope and the bricks of a BRICKS scope, and is refused without them', async () => {
      await expect(service.propose({ academicYearId: YEAR, scope: 'CLASS' }, asAdmin)).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.propose({ academicYearId: YEAR, scope: 'GRADE' }, asAdmin)).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.propose({ academicYearId: YEAR, scope: 'BRICKS' }, asAdmin)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('asks for the classes whose pupils are in the year when the scope is GRADE', async () => {
      // The swap tests' school has three classes, all of year 7: every brick of the tray is theirs, the one nobody teaches among them.
      expect((await service.propose({ academicYearId: YEAR, scope: 'GRADE', gradeLevel: 7 }, asAdmin)).asked).toBe(3);
      expect((await service.propose({ academicYearId: YEAR, scope: 'GRADE', gradeLevel: 8 }, asAdmin)).asked).toBe(0);
    });

    it('asks for the bricks named, and is told by a 409 when one is not a brick of the tray as it is now', async () => {
      const refs = [{ postId: POST_A, teacherId: TEACHER, minutes: 60, nth: 2 }];
      expect((await service.propose({ academicYearId: YEAR, scope: 'BRICKS', bricks: refs }, asAdmin)).asked).toBe(1);
      await expect(service.propose({ academicYearId: YEAR, scope: 'BRICKS', bricks: [{ ...refs[0]!, nth: 9 }] }, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
    });

    it('makes a basis that is the same for the same year and another for any lesson or post that changed or any part that the tray keys differently', async () => {
      const first = (await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin)).basis;
      expect((await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin)).basis).toBe(first);
      tx['masterLesson']!['aggregate']!.mockResolvedValue({ _count: { _all: 10 }, _max: { updatedAt: new Date('2026-11-01T10:00:01Z') } });
      const moved = (await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin)).basis;
      expect(moved).not.toBe(first);
      tx['masterLesson']!['aggregate']!.mockResolvedValue({ _count: { _all: 10 }, _max: { updatedAt: new Date('2026-11-01T10:00:00Z') } });
      bricks[0] = brick({ partKey: 'q'.repeat(16) });
      expect((await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin)).basis).not.toBe(first);
    });
  });

  describe('propose with "får flytta" (E7a PR 2)', () => {
    const asks = { academicYearId: YEAR, scope: 'SCHOOL' as const };
    const standing = (id: string, day: number, start: number, over: Partial<SwapLesson> = {}): SwapLesson => ({
      id,
      subjectId: 's1',
      subjectName: 'Matematik',
      studentGroupId: 'c1',
      groupName: 'C1',
      teacherId: `t-${id}`,
      coTeacherId: null,
      roomId: null,
      dayOfWeek: day,
      startMinutes: start,
      endMinutes: start + 60,
      recurrence: 'ALL_WEEKS',
      startDate: null,
      endDate: null,
      isLocked: false,
      isGenerated: true,
      extraGroupIds: [],
      studentIds: [],
      ...over,
    });

    it('asks the move round for nothing when the schemaläggare did not choose it, and moves nothing', async () => {
      const proposal = await service.propose(asks, asAdmin);
      expect(fillByMoving).not.toHaveBeenCalled();
      expect(proposal.moved).toEqual([]);
    });

    it('gives the move round what the plan laid and left, the cap and what is left of the proposal\'s time, and says what it laid and moved, with the brick each lesson was moved for', async () => {
      const extra = { brick: { key: keyOf(bricks[0]!), lesson: standing('fill', 1, 0) }, dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: null, score: 1, costs: [], freeStarts: 0, rank: 1, moves: 1 };
      const movedRecord = { lessonId: 'L1', subjectId: 's1', studentGroupId: 'c1', teacherId: null, forBrick: keyOf(bricks[0]!), from: { dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: null }, to: { dayOfWeek: 3, startMinutes: 540, endMinutes: 600, roomId: null } };
      (fillByMoving as jest.Mock).mockResolvedValue({ placed: [extra], moved: [movedRecord], left: [], cut: false, stats: {} });
      const before = Date.now();
      const proposal = await service.propose({ ...asks, mayMove: { max: 4 } }, asAdmin);
      expect(fillByMoving).toHaveBeenCalledTimes(1);
      const [, , laid, , given] = (fillByMoving as jest.Mock).mock.calls[0] as [unknown, unknown, unknown[], unknown, FillMoveOptions];
      expect(laid).toHaveLength(2);
      expect(given.maxMoved).toBe(4);
      // The bricks and the lessons moved are one count, FILL_MAX_WRITES, in the move round as in Ta in (g697: with 80 written here the round stopped at half of what Ta in takes, and no test said so).
      expect(given.maxWrites).toBe(FILL_MAX_WRITES);
      expect(given.deadline).toBeGreaterThanOrEqual(before + service.budgetMs);
      expect(given.deadline).toBeLessThanOrEqual(Date.now() + service.budgetMs);
      expect(proposal.moved).toEqual([movedRecord]);
      expect(proposal.placed.at(-1)).toMatchObject({ key: keyOf(bricks[0]!), dayOfWeek: 2, startMinutes: 540, moves: 1, rank: 1, noRoom: true });
      // What the plan left is what the move round returns of it: the bricks it laid are out.
      expect(proposal.left.map((entry) => entry.reason)).toEqual(['NO_TEACHER']);
    });

    it('gives the move round the proposal\'s own time from where the proposal began: the plan\'s time is not given twice (g546)', async () => {
      // The clock is the judge's: 700 ms a question, from 1 000 000. The plan asks two (the bricks), so it ends at 1 001 400 and the proposal began at 1 000 000, whose 5 000 ms end at 1 005 000.
      let clock = 1_000_000;
      const spy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
      try {
        service.budgetMs = 5_000;
        (judgeLessons as jest.Mock).mockImplementation(async () => {
          clock += 700;
          return [{ ok: true, refusals: [], exempted: [], exemptable: false }];
        });
        await service.propose({ ...asks, mayMove: { max: 4 } }, asAdmin);
        const [, , , , given] = (fillByMoving as jest.Mock).mock.calls[0] as [unknown, unknown, unknown[], unknown, FillMoveOptions];
        expect(clock).toBeGreaterThan(1_000_000);
        expect(given.deadline).toBe(1_005_000);
      } finally {
        spy.mockRestore();
      }
    });

    it('gives the search for what stands in the way its own time, whatever the question before it took', async () => {
      let clock = 1_000_000;
      const now = jest.spyOn(Date, 'now').mockImplementation(() => clock);
      const rules = jest.spyOn(fillBlockers, 'rulesThatShut').mockImplementation(async () => {
        clock += 2_000;
        return new Map();
      });
      const way = jest.spyOn(fillBlockers, 'whatStandsInTheWay').mockResolvedValue(new Map());
      try {
        await service.propose(asks, asAdmin);
        expect(rules.mock.calls[0]![3].deadline).toBe(1_000_000 + fillBlockers.FILL_BLOCKED_BUDGET_MS);
        expect(way.mock.calls[0]![4].deadline).toBe(1_002_000 + fillBlockers.FILL_BLOCKED_BUDGET_MS);
      } finally {
        now.mockRestore();
        rules.mockRestore();
        way.mockRestore();
      }
    });

    it('keeps the bricks the plan laid as they were: a brick it lays by moving comes after them, and the plan\'s own bricks carry no `moves`', async () => {
      (fillByMoving as jest.Mock).mockImplementation(async (_w, _win, _laid, left) => ({ placed: [], moved: [], left, cut: false, stats: {} }));
      const proposal = await service.propose({ ...asks, mayMove: { max: 4 } }, asAdmin);
      expect(proposal.placed).toHaveLength(2);
      for (const entry of proposal.placed) expect(entry).not.toHaveProperty('moves');
    });

    it('says that the time ran out when the move round could not try a brick it was given (TIME), and keeps the plan\'s own answer otherwise', async () => {
      (fillByMoving as jest.Mock).mockImplementation(async (_w, _win, _laid, left) => ({ placed: [], moved: [], left: [{ brick: { key: keyOf(bricks[0]!), lesson: standing('fill', 1, 0) }, reason: 'TIME', freeStarts: -1 }, ...left], cut: true, stats: {} }));
      const proposal = await service.propose({ ...asks, mayMove: { max: 4 } }, asAdmin);
      expect(proposal.truncated).toBe(true);
    });

    it('tells the reads of the fill what it moved and laid, so that the judge asks about the school as it will stand: the lesson that moved is gone from where it stood', async () => {
      const before = standing('L1', 2, 540);
      const after = { ...before, dayOfWeek: 3, isLocked: true, isGenerated: false };
      (fillByMoving as jest.Mock).mockImplementation(async (_w, _win, _laid, left, given: FillMoveOptions) => {
        given.onPlaced?.({ brick: { key: keyOf(bricks[0]!), lesson: standing('fill', 1, 0) }, dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: null, score: 0, costs: [], freeStarts: 0, rank: 1, moves: 1 }, [{ before, after }]);
        return { placed: [], moved: [], left, cut: false, stats: {} };
      });
      await service.propose({ ...asks, mayMove: { max: 4 } }, asAdmin);
      const reads = (FillReads as unknown as jest.Mock).mock.instances.at(-1) as { relocate: jest.Mock; add: jest.Mock };
      expect(reads.relocate).toHaveBeenCalledWith(before, after);
      expect(reads.add).toHaveBeenCalledWith(expect.objectContaining({ dayOfWeek: 2, startMinutes: 540, isLocked: true }));
    });

    it('asks the judge about a set of moves as ONE move: the brick has no place to stand down from, the lesson that moves is left out of where it stood, and one refusal refuses the set', async () => {
      const brickLesson = standing('fill:k', 1, 0, { teacherId: TEACHER });
      const lessons = [standing('L1', 2, 540), standing('L2', 3, 540)];
      const data = { ...world.data, lessons };
      const context = new SwapContext(data, { unplaced: [brickLesson], closedWeeks: null, sharedRooms: new Set() });
      let given!: FillMoveOptions;
      (fillByMoving as jest.Mock).mockImplementation(async (_w, _win, _laid, left, options: FillMoveOptions) => ((given = options), { placed: [], moved: [], left, cut: false, stats: {} }));
      await service.propose({ ...asks, mayMove: { max: 4 } }, asAdmin);
      (judgeLessons as jest.Mock).mockReset().mockResolvedValue([
        { ok: true, refusals: [], exempted: [], exemptable: false },
        { ok: true, refusals: [], exempted: [], exemptable: false },
        { ok: true, refusals: [], exempted: [], exemptable: false },
        { ok: false, refusals: [{ reason: 'TEACHER', params: {} }], exempted: [], exemptable: false },
      ]);
      const slot = (day: number, start: number) => ({ dayOfWeek: day, startMinutes: start, endMinutes: start + 60 });
      const verdicts = await given.judge(
        [
          [{ lessonId: 'fill:k', from: slot(1, 0), to: slot(2, 540) }, { lessonId: 'L1', from: slot(2, 540), to: slot(4, 540) }],
          [{ lessonId: 'fill:k', from: slot(1, 0), to: slot(3, 540) }, { lessonId: 'L2', from: slot(3, 540), to: slot(4, 600) }],
        ],
        context,
        new Set(['fill:k']),
      );
      expect(verdicts).toEqual([true, false]);
      expect((judgeLessons as jest.Mock).mock.calls[0]![4]).toMatchObject({ proposal: true, capByCaller: true });
      const items = (judgeLessons as jest.Mock).mock.calls[0]![3] as Array<{ lesson: { id: string | null }; stands: unknown; excludeIds: string[]; candidate: { dayOfWeek: number } }>;
      expect(items).toHaveLength(4);
      // The brick: no id, nothing to stand down from. The lesson that moves: its own id, where it stood, and itself left out of the week the others are asked in.
      expect(items[0]).toMatchObject({ lesson: { id: null }, stands: null, excludeIds: ['L1'], candidate: { dayOfWeek: 2 } });
      expect(items[1]).toMatchObject({ lesson: { id: 'L1' }, stands: { dayOfWeek: 2, startMinutes: 540 }, excludeIds: ['L1'], candidate: { dayOfWeek: 4, startMinutes: 540 } });
    });
  });

  it('gives the judge the year\u2019s f\u00f6rl\u00e4ggningar, in the board\u2019s own proposal and over the engine\u2019s places alike (L2e)', async () => {
    const row = { id: 'row:post:0', dayOfWeek: 5, startMinutes: 900, endMinutes: 960, groupIds: ['c9'] };
    const data = { ...world.data, lessons: [], posts: [], placementLocks: [row] };
    (readSwapData as jest.Mock).mockResolvedValue(data);
    const judged = () => Promise.all((judgeLessons as jest.Mock).mock.calls.map((call) => (call[2] as { placed?: () => Promise<unknown> }).placed?.()));
    const rows = { placements: [row], countedByRow: new Map() };

    await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin);
    const proposed = await judged();
    expect(proposed.length).toBeGreaterThan(0);
    expect(proposed).toEqual(proposed.map(() => rows));

    (judgeLessons as jest.Mock).mockClear();
    await service.judgeLaid(tx as never, data, bricks, [{ key: keyOf(bricks[0]!), dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: null }]);
    const laid = await judged();
    expect(laid.length).toBeGreaterThan(0);
    expect(laid).toEqual(laid.map(() => rows));
  });

  describe('the places the engine laid (Fråga motorn) are held to "Max lektioner per dag" by the board', () => {
    const stands = (id: string, start: number): SwapLesson => ({ id, subjectId: SUBJECT, subjectName: 'Matematik', studentGroupId: 'c1', groupName: 'C1', teacherId: `t-${id}`, coTeacherId: null, roomId: null, dayOfWeek: 1, startMinutes: start, endMinutes: start + 60, recurrence: 'ALL_WEEKS', startDate: null, endDate: null, isLocked: false, isGenerated: true, extraGroupIds: [], studentIds: [] });
    const at = (entry: TrayBrick, dayOfWeek: number, startMinutes: number) => ({ key: keyOf(entry), dayOfWeek, startMinutes, endMinutes: startMinutes + 60, roomId: null });
    const two = () => [brick(), brick({ nth: 2 })];

    it('refuses a brick on a day that is full, naming the class, the day and the count, and lays the one on another day', async () => {
      bricks = two();
      const data = { ...world.data, lessons: [stands('L1', 480), stands('L2', 540)], posts: [], maxLessonsPerDay: 2 };
      const answer = await service.judgeLaid(tx as never, data, bricks, [at(bricks[0]!, 1, 600), at(bricks[1]!, 2, 480)]);
      expect(answer.placed.map((entry) => [entry.key, entry.dayOfWeek])).toEqual([[keyOf(bricks[1]!), 2]]);
      expect(answer.refused).toEqual([{ brick: bricks[0], refusals: [{ reason: 'DAY_CAP', params: { className: expect.any(String), day: 1, count: 3, cap: 2 } }] }]);
      for (const call of (judgeLessons as jest.Mock).mock.calls) expect(call[4]).toMatchObject({ proposal: true, capByCaller: true });
    });

    it('counts the bricks laid before and the ones held where they were proposed, and adds the judge\'s own refusals to the day\'s', async () => {
      bricks = [...two(), brick({ nth: 3 })];
      const data = { ...world.data, lessons: [], posts: [], maxLessonsPerDay: 2 };
      (judgeLessons as jest.Mock)
        .mockResolvedValueOnce([{ ok: true, refusals: [], exempted: [], exemptable: false }])
        .mockResolvedValueOnce([{ ok: false, refusals: [{ reason: 'FRAME', params: {} }], exempted: [], exemptable: false }]);
      // One held on Monday, one laid on Monday: the day is full for the next, which the judge refuses for a reason of its own too.
      const answer = await service.judgeLaid(tx as never, data, bricks, [at(bricks[0]!, 1, 540), at(bricks[1]!, 1, 600)], [at(bricks[2]!, 1, 480)]);
      expect(answer.placed.map((entry) => entry.key)).toEqual([keyOf(bricks[0]!)]);
      expect(answer.refused.map((entry) => entry.refusals.map((refusal) => refusal.reason))).toEqual([['FRAME', 'DAY_CAP']]);
    });

    /*
     * Fråga motorn with bricks held where the proposal put them (`hold`). The engine lays its bricks with the held ones in mind: the one before a rast may be what the held one after it
     * stands on. Where the judge refuses that one, a proposal that kept the held brick would hold a day Ta in refuses (weekRulesBroughtByWrite).
     */
    const asking = { name: 'Rasten', minGradeLevel: 0, maxGradeLevel: 12, dayOfWeek: null, startTime: new Date('1970-01-01T10:00:00.000Z'), endTime: new Date('1970-01-01T10:20:00.000Z'), requiresLessonBefore: true };
    const refusedByFrame = [{ ok: false, refusals: [{ reason: 'FRAME', params: {} }], exempted: [], exemptable: false }];

    it('refuses a held brick after a rast when the judge refuses the engine’s brick before it, and says why', async () => {
      bricks = two();
      (judgeLessons as jest.Mock).mockResolvedValueOnce(refusedByFrame);
      const answer = await service.judgeLaid(tx as never, { ...world.data, lessons: [], posts: [], rasts: [asking] }, bricks, [at(bricks[0]!, 1, 480)], [at(bricks[1]!, 1, 660)]);
      expect(answer.placed).toEqual([]);
      expect(answer.refused.map((entry) => [keyOf(entry.brick), entry.refusals.map((refusal) => refusal.reason)])).toEqual([
        [keyOf(bricks[0]!), ['FRAME']],
        [keyOf(bricks[1]!), ['RAST_BEFORE']],
      ]);
    });

    it('keeps a held brick after a rast that another lesson stands before, and one before the rast', async () => {
      bricks = two();
      (judgeLessons as jest.Mock).mockResolvedValueOnce(refusedByFrame);
      const fed = { ...world.data, lessons: [stands('L1', 540)], posts: [], rasts: [asking] };
      await expect(service.judgeLaid(tx as never, fed, bricks, [at(bricks[0]!, 1, 480)], [at(bricks[1]!, 1, 660)])).resolves.toMatchObject({ refused: [{ brick: bricks[0] }] });
      (judgeLessons as jest.Mock).mockResolvedValueOnce(refusedByFrame);
      await expect(service.judgeLaid(tx as never, { ...fed, lessons: [] }, bricks, [at(bricks[0]!, 1, 660)], [at(bricks[1]!, 1, 480)])).resolves.toMatchObject({ refused: [{ brick: bricks[0] }] });
    });

    it('counts no day for a school with no maximum', async () => {
      bricks = two();
      const data = { ...world.data, lessons: [stands('L1', 480), stands('L2', 540)], posts: [], maxLessonsPerDay: null };
      const answer = await service.judgeLaid(tx as never, data, bricks, [at(bricks[0]!, 1, 600), at(bricks[1]!, 1, 660)]);
      expect(answer.refused).toEqual([]);
      expect(answer.placed).toHaveLength(2);
    });
  });

  describe('apply (Ta in)', () => {
    const items = () => [
      { key: keyOf(bricks[0]!), dayOfWeek: 2, startTime: '09:00', roomId: null },
      { key: keyOf(bricks[1]!), dayOfWeek: 3, startTime: '10:15' },
    ];
    const basisNow = async (): Promise<string> => (await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin)).basis;

    it('takes the school\'s mode, the year\'s lock (exclusive: one Ta in at a time) and the posts\' locks in id order, reads the tray under them, saves a version, and then writes each lesson', async () => {
      const dto = { academicYearId: YEAR, basis: await basisNow(), items: items() };
      const result = await service.apply(dto, asAdmin);
      expect(order).toEqual(['mode', 'year', 'posts:A', 'version']);
      expect(versions.snapshotInTransaction).toHaveBeenCalledWith(tx, YEAR, 'Före påfyllning', asAdmin);
      expect(tray.writeBrick).toHaveBeenCalledTimes(2);
      expect(tray.writeBrick.mock.calls[0]).toEqual([tx, bricks[0], { academicYearId: YEAR, postId: POST_A, dayOfWeek: 2, startTime: '09:00', roomId: null, ownLessonIds: new Set(), roomLocks: [], told: [], proposal: true }, asAdmin]);
      expect(tray.writeBrick.mock.calls[1]![2]).toMatchObject({ dayOfWeek: 3, startTime: '10:15', roomId: null });
      expect(result).toEqual({
        academicYearId: YEAR,
        versionId: 'version-1',
        laid: [
          { key: keyOf(bricks[0]!), lessonId: 'lesson-1', created: true, noRoom: true },
          { key: keyOf(bricks[1]!), lessonId: 'lesson-2', created: true, noRoom: true },
        ],
        moved: [],
        told: 7,
        warnings: [],
        after: 'f'.repeat(32),
      });
      // Read when every lesson is written, or the Ångra would compare with a year that is not the one the Ta in left (g689 F1).
      const looked = tx.$queryRaw.mock.calls.findIndex((call: unknown[]) => /md5\(/.test((call[0] as { strings: string[] }).strings.join('?')));
      expect(tx.$queryRaw.mock.invocationCallOrder[looked]!).toBeGreaterThan(tray.writeBrick.mock.invocationCallOrder[1]!);
      expect(masters.updateIn).not.toHaveBeenCalled();
    });

    it('refuses a Ta in while a handover of the year is going with 409 TEACHER_HANDOVER_ACTIVE, and writes and saves nothing', async () => {
      const dto = { academicYearId: YEAR, basis: await basisNow(), items: items() };
      tx['teacherHandover']!['count']!.mockResolvedValue(1);

      const error = await service.apply(dto, asAdmin).catch((thrown: unknown) => thrown);

      expect((error as ConflictException).getResponse()).toMatchObject({ code: 'TEACHER_HANDOVER_ACTIVE' });
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
      expect(tray.writeBrick).not.toHaveBeenCalled();
    });

    describe('while a Generera of the year goes (g697)', () => {
      const run = (over: Record<string, unknown> = {}) => ({ status: 'RUNNING', leaseUntil: new Date(Date.now() + 60_000), createdAt: new Date(), ...over });

      it.each(['PENDING', 'RUNNING'])('refuses a Ta in beside a %s run with 409 BOARD_FILL_GENERATE_RUNNING, and writes and saves nothing', async (status) => {
        const dto = { academicYearId: YEAR, basis: await basisNow(), items: items() };
        tx['optimizationJob']!['findMany']!.mockResolvedValue([run({ status })]);

        const error = await service.apply(dto, asAdmin).catch((thrown: unknown) => thrown);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({ code: 'BOARD_FILL_GENERATE_RUNNING' });
        expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
        expect(tray.writeBrick).not.toHaveBeenCalled();
        // Asked of the year's own runs, those that still go, and under the year's lock: a start takes it shared, so none can begin while this Ta in writes.
        expect(tx['optimizationJob']!['findMany']!.mock.calls[0]![0].where).toEqual({ academicYearId: YEAR, status: { in: ['PENDING', 'RUNNING'] } });
        expect(order).toEqual(['mode', 'year']);
      });

      it('holds nothing off for a run whose instance has died: its lease has run out', async () => {
        const dto = { academicYearId: YEAR, basis: await basisNow(), items: items() };
        tx['optimizationJob']!['findMany']!.mockResolvedValue([run({ leaseUntil: new Date(Date.now() - 60_000) })]);

        await expect(service.apply(dto, asAdmin)).resolves.toMatchObject({ versionId: 'version-1' });
      });
    });

    describe('parallel blocks laid as cards (E7c)', () => {
      const TEACHER_B = '55555555-5555-4555-8555-555555555555';
      const card = () => [
        brick({ blockId: 'x', cannotPlace: 'BLOCK', card: 0 }),
        brick({ postId: POST_B, studentGroupId: 'c2', teacherId: TEACHER_B, blockId: 'x', cannotPlace: 'BLOCK', card: 0 }),
      ];
      beforeEach(() => {
        bricks = card();
        (judgeLessons as jest.Mock).mockImplementation(async (_tx, _masters, _world, items: unknown[]) => items.map(() => ({ ok: true, refusals: [], exempted: [], exemptable: false })));
      });
      const cardItems = (times: readonly string[]) => card().map((entry, at) => ({ key: keyOf(entry), dayOfWeek: 2, startTime: times[at]!, roomId: null }));

      it('lays the card whole at one time, asks the judge about both lessons beside each other, and says which block they are of', async () => {
        const proposal = await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin);
        expect(proposal.left).toEqual([]);
        expect(proposal.placed.map((entry) => [entry.key, entry.blockId])).toEqual([
          [keyOf(card()[0]!), 'x'],
          [keyOf(card()[1]!), 'x'],
        ]);
        expect(new Set(proposal.placed.map((entry) => `${entry.dayOfWeek} ${entry.startMinutes}`)).size).toBe(1);
        const asked = (judgeLessons as jest.Mock).mock.calls.at(-1)![3] as Array<{ alongside: unknown[] }>;
        expect(asked.map((item) => item.alongside.length)).toEqual([1, 1]);
      });

      it('leaves the whole card, both lessons, with the judge\'s reason when the judge refuses one of them', async () => {
        const refused = { ok: false, refusals: [{ reason: 'CLASH', params: {} }], exempted: [], exemptable: false };
        (judgeLessons as jest.Mock).mockImplementation(async () => [{ ok: true, refusals: [], exempted: [], exemptable: false }, refused]);
        const proposal = await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin);
        expect(proposal.placed).toEqual([]);
        expect(proposal.left.map((entry) => [entry.key, entry.reason])).toEqual(card().map((entry) => [keyOf(entry), 'JUDGE']));
      });

      it('takes what the card\'s lessons will write off what the move round may write: Ta in refuses more than FILL_MAX_WRITES, cards included', async () => {
        await service.propose({ academicYearId: YEAR, scope: 'SCHOOL', mayMove: { max: 3 } }, asAdmin);
        const [, , , , given] = (fillByMoving as jest.Mock).mock.calls[0] as [unknown, unknown, unknown[], unknown, FillMoveOptions];
        expect(given.maxWrites).toBe(FILL_MAX_WRITES - 2);
      });

      it('counts the lessons of the cards among the bricks a proposal holds: a school of 162 of them is told it is over, as one of single bricks is', async () => {
        bricks = Array.from({ length: 81 }, (_, at) => card().map((entry) => ({ ...entry, nth: at + 1, card: at }))).flat();
        await expect(service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin)).rejects.toThrow(BadRequestException);
      });

      /** What `reads.add` was told of since it was last cleared: a lesson the judge is to see standing. */
      const told = (): Array<[string, boolean]> => jest.mocked(FillReads.prototype.add).mock.calls.map(([lesson]) => [lesson.studentGroupId, lesson.isLocked]);

      it('gives the move round the school with the cards standing where they were laid, locked, and tells the judge\'s reads of each (g698 M-3)', async () => {
        jest.mocked(FillReads.prototype.add).mockClear();
        await service.propose({ academicYearId: YEAR, scope: 'SCHOOL', mayMove: { max: 3 } }, asAdmin);
        const [given] = (fillByMoving as jest.Mock).mock.calls[0] as [{ data: { lessons: SwapLesson[] } }];
        expect(given.data.lessons.map((lesson) => [lesson.studentGroupId, lesson.isLocked])).toEqual([['c1', true], ['c2', true]]);
        expect(told()).toEqual([['c1', true], ['c2', true]]);
      });

      it('records the read of the post of a teacher a block\'s card was laid with: the card\'s times were ranked by it as a single brick\'s are (g698 M-3, EMPLOYMENT)', async () => {
        const data = await (readSwapData as jest.Mock)();
        (readSwapData as jest.Mock).mockResolvedValue({ ...data, postLimited: new Set([TEACHER_B]) });
        const recorded = jest.spyOn(accessLog, 'recordRead').mockResolvedValue(undefined);
        try {
          await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin);
          expect(recorded).toHaveBeenCalledWith(tx, 'EMPLOYMENT', [TEACHER_B], asAdmin.channel);
        } finally {
          recorded.mockRestore();
        }
      });

      it('takes in no card of a block whose other cards are not in the Ta in: a block is laid whole, or half a card of it (g698 M-3)', async () => {
        // The block meets twice a week: two cards. The first card alone, whole and at one time, is still half the block.
        bricks = [...card(), ...card().map((entry) => ({ ...entry, nth: 2, card: 1 }))];
        await expect(service.apply({ academicYearId: YEAR, basis: await basisNow(), items: cardItems(['09:00', '09:00']) }, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
        await expect(service.apply({ academicYearId: YEAR, basis: await basisNow(), items: cardItems(['09:00', '09:00']).slice(0, 1) }, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
        expect(tray.writeBrick).not.toHaveBeenCalled();
      });

      it('tells the judge a card stands beside the other lessons of it and the block\'s cards laid before on the same day, and no other day\'s (g698 M-3)', async () => {
        const lessonOf = (id: string, studentGroupId: string): SwapLesson => ({ id, subjectId: SUBJECT, subjectName: 'Matematik', studentGroupId, groupName: studentGroupId, teacherId: TEACHER, coTeacherId: null, roomId: null, dayOfWeek: 1, startMinutes: 0, endMinutes: 60, recurrence: 'ALL_WEEKS', startDate: null, endDate: null, isLocked: false, isGenerated: false, extraGroupIds: [], studentIds: [] });
        const entry = (id: string, group: string, dayOfWeek: number, startMinutes: number) => ({ brick: { key: id, lesson: lessonOf(id, group) }, dayOfWeek, startMinutes, endMinutes: startMinutes + 60, roomId: null });
        const card = [entry('now-1', 'c1', 2, 600), entry('now-2', 'c2', 2, 600)];
        const before = [entry('same-day', 'c1', 2, 480), entry('other-day', 'c1', 3, 600)];
        const judge = service as unknown as { judgeCard: (...args: unknown[]) => Promise<boolean> };
        await judge.judgeCard(tx, { academicYearId: YEAR, schoolId: 's', basis: null, gradeNumbering: 'NIOARIG' }, card, before, new FillReads([]));
        const items = (judgeLessons as jest.Mock).mock.calls.at(-1)![3] as Array<{ alongside: Array<{ id: string }> }>;
        expect(items.map((item) => item.alongside.map((lesson) => lesson.id).sort())).toEqual([['now-2', 'same-day'], ['now-1', 'same-day']]);
      });

      it('hands the card’s judge the breather of the proposal, so that its items are paused between as a single brick’s are', async () => {
        const judge = service as unknown as { judgeCard: (...args: unknown[]) => Promise<boolean> };
        const breathe = async (): Promise<void> => {};
        await judge.judgeCard(tx, { academicYearId: YEAR, schoolId: 's', basis: null, gradeNumbering: 'NIOARIG' }, [], [], new FillReads([]), breathe);
        expect((judgeLessons as jest.Mock).mock.calls.at(-1)![4]).toMatchObject({ breathe, proposal: true, capByCaller: true });
      });

      it('lays no block for one class: its bricks are left to the block', async () => {
        const proposal = await service.propose({ academicYearId: YEAR, scope: 'CLASS', studentGroupId: 'c1' }, asAdmin);
        expect(proposal.placed).toEqual([]);
        expect(proposal.left).toEqual([expect.objectContaining({ key: keyOf(card()[0]!), reason: 'BLOCK' })]);
      });

      it('takes a card in whole, both lessons written', async () => {
        const basis = (await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin)).basis;
        await service.apply({ academicYearId: YEAR, basis, items: cardItems(['09:00', '09:00']) }, asAdmin);
        expect(tray.writeBrick).toHaveBeenCalledTimes(2);
      });

      it.each([
        ['scattered over two times', () => cardItems(['09:00', '10:00'])],
        ['cut to one of its lessons', () => cardItems(['09:00']).slice(0, 1)],
      ])('refuses a card %s as stale, and writes nothing', async (_what, items) => {
        const basis = (await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin)).basis;
        await expect(service.apply({ academicYearId: YEAR, basis, items: items() }, asAdmin)).rejects.toThrow(ConflictException);
        expect(tray.writeBrick).not.toHaveBeenCalled();
      });
    });

    describe('the groups a subject has in a year, laid as a unit (E14)', () => {
      const TEACHER_B = '55555555-5555-4555-8555-555555555555';
      const TEACHER_C = '66666666-6666-4666-8666-666666666666';
      /** Two groups (ga, gb) that each take a pupil from each of the three classes, in year 7 (the year of the world's classes). */
      const withGroups = (): void => {
        const data = { ...world.data, lessons: [], posts: [], groups: [...world.data.groups], rosters: { ...world.data.rosters, membersByGroup: new Map(world.data.rosters.membersByGroup), groupsByStudent: new Map([...world.data.rosters.groupsByStudent].map(([id, set]) => [id, new Set(set)])), gradeOfGroup: new Map(world.data.rosters.gradeOfGroup) } };
        ['ga', 'gb'].forEach((name, index) => {
          data.groups.push({ id: name, name, kind: 'TEACHING_GROUP', halfOfId: null, replacesSubjectId: null, gradeLevel: 7 });
          const pupils = world.classIds.map((classId) => `p-${classId}-${index + 1}`);
          data.rosters.membersByGroup.set(name, new Set(pupils));
          for (const pupil of pupils) data.rosters.groupsByStudent.get(pupil)!.add(name);
          data.rosters.gradeOfGroup.set(name, 7);
        });
        (readSwapData as jest.Mock).mockResolvedValue(data);
      };
      const pair = () => [brick({ studentGroupId: 'ga' }), brick({ postId: POST_B, studentGroupId: 'gb', teacherId: TEACHER_B })];
      beforeEach(() => {
        withGroups();
        bricks = pair();
        (judgeLessons as jest.Mock).mockImplementation(async (_tx, _masters, _world, items: unknown[]) => items.map(() => ({ ok: true, refusals: [], exempted: [], exemptable: false })));
      });

      it('lays the two groups at one time, asks the judge about both lessons beside each other, and says no block for them', async () => {
        const proposal = await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin);
        expect(proposal.left).toEqual([]);
        expect(proposal.placed.map((entry) => entry.key).sort()).toEqual(pair().map(keyOf).sort());
        expect(new Set(proposal.placed.map((entry) => `${entry.dayOfWeek} ${entry.startMinutes}`)).size).toBe(1);
        expect(proposal.placed.every((entry) => entry.blockId === undefined)).toBe(true);
        const asked = (judgeLessons as jest.Mock).mock.calls.map((call) => call[3] as Array<{ alongside: unknown[] }>).find((items) => items.length === 2)!;
        expect(asked.map((item) => item.alongside.length)).toEqual([1, 1]);
      });

      it('tells the judge\'s reads of each lesson a unit laid, locked (g698 M-3)', async () => {
        jest.mocked(FillReads.prototype.add).mockClear();
        await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin);
        expect(jest.mocked(FillReads.prototype.add).mock.calls.map(([lesson]) => [lesson.studentGroupId, lesson.isLocked]).sort()).toEqual([['ga', true], ['gb', true]]);
      });

      it('asks the judge about the next time when it refuses one, and lays the groups where it lets them through', async () => {
        let first: string | null = null;
        (judgeLessons as jest.Mock).mockImplementation(async (_tx, _masters, _world, items: Array<{ candidate: { dayOfWeek: number; startMinutes: number } }>) => {
          first ??= `${items[0]!.candidate.dayOfWeek} ${items[0]!.candidate.startMinutes}`;
          return items.map((item) => ({ ok: `${item.candidate.dayOfWeek} ${item.candidate.startMinutes}` !== first, refusals: [], exempted: [], exemptable: false }));
        });
        const proposal = await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin);
        expect(proposal.left).toEqual([]);
        expect(proposal.placed).toHaveLength(2);
        expect(new Set(proposal.placed.map((entry) => `${entry.dayOfWeek} ${entry.startMinutes}`)).size).toBe(1);
      });

      it('lays a group that no unit takes one at a time: a lone group, or a group whose teacher the other has too', async () => {
        bricks = [brick({ studentGroupId: 'ga' }), brick({ postId: POST_B, studentGroupId: 'gb', teacherId: TEACHER })];
        const proposal = await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin);
        expect(proposal.placed).toHaveLength(2);
        expect(new Set(proposal.placed.map((entry) => `${entry.dayOfWeek} ${entry.startMinutes}`)).size).toBe(2);
        bricks = [brick({ studentGroupId: 'ga' }), brick({ postId: POST_B, studentGroupId: 'c2', teacherId: TEACHER_C })];
        expect((await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin)).placed).toHaveLength(2);
      });

      const timeOf = (entry: { dayOfWeek: number; startMinutes: number }): string => `${entry.dayOfWeek} ${entry.startMinutes}`;

      it('lays the single bricks around the unit: a lesson of a class whose pupils sit in the two groups is not laid at the unit\'s time (g727)', async () => {
        const single = brick({ postId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', studentGroupId: 'c1', teacherId: TEACHER_C });
        bricks = [...pair(), single];
        const proposal = await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin);
        expect(proposal.left).toEqual([]);
        const unitAt = new Set(proposal.placed.filter((entry) => entry.key !== keyOf(single)).map(timeOf));
        expect(unitAt.size).toBe(1);
        expect(unitAt.has(timeOf(proposal.placed.find((entry) => entry.key === keyOf(single))!))).toBe(false);
      });

      it('asks the units about the starts that grow, as the single bricks are: twelve cards of two groups stand at twelve times, where the frame\'s two ends a day would hold ten (g727)', async () => {
        bricks = Array.from({ length: 12 }, (_, index) => [brick({ studentGroupId: 'ga', nth: index + 1 }), brick({ postId: POST_B, studentGroupId: 'gb', teacherId: TEACHER_B, nth: index + 1 })]).flat();
        const proposal = await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin);
        expect(proposal.left).toEqual([]);
        const perTime = new Map<string, number>();
        for (const entry of proposal.placed) perTime.set(timeOf(entry), (perTime.get(timeOf(entry)) ?? 0) + 1);
        expect(perTime.size).toBe(12);
        expect([...perTime.values()].every((count) => count === 2)).toBe(true);
      });

      it('asks the single bricks about the starts that grow: twelve lessons of one class are laid on a week with nothing in it, where the frame\'s two ends a day would hold ten (g727)', async () => {
        bricks = Array.from({ length: 12 }, (_, index) => brick({ studentGroupId: 'c1', nth: index + 1 }));
        const proposal = await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin);
        expect(proposal.left).toEqual([]);
        expect(proposal.placed).toHaveLength(12);
      });

      it('asks the unit step and the single step the same way: the points, in steps of five minutes, and the starts that grow (g727)', async () => {
        const unitsSpy = jest.spyOn(fillUnitsModule, 'planUnits');
        const planSpy = jest.spyOn(fillPlanModule, 'planFill');
        try {
          await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin);
          expect(unitsSpy.mock.calls[0]![3]).toMatchObject({ starts: 'POINTS', stepMinutes: 5, growStarts: true });
          expect(planSpy.mock.calls[0]![3]).toMatchObject({ starts: 'POINTS', stepMinutes: 5, growStarts: true });
        } finally {
          unitsSpy.mockRestore();
          planSpy.mockRestore();
        }
      });

      it('takes what the unit\'s lessons will write off what the move round may write', async () => {
        await service.propose({ academicYearId: YEAR, scope: 'SCHOOL', mayMove: { max: 3 } }, asAdmin);
        const [, , , , given] = (fillByMoving as jest.Mock).mock.calls[0] as [unknown, unknown, unknown[], unknown, FillMoveOptions];
        expect(given.maxWrites).toBe(FILL_MAX_WRITES - 2);
      });
    });

    describe('the lessons that are moved to make room ("får flytta", E7a PR 2)', () => {
      const L1 = '11111111-1111-4111-8111-111111111111';
      const L2 = '22222222-2222-4222-8222-222222222222';
      const row = (id: string, over: Record<string, unknown> = {}) => ({ id, isLocked: false, isParked: false, fromPlacement: false, exemptFrom: [], startTime: new Date('1970-01-01T09:00:00Z'), endTime: new Date('1970-01-01T10:00:00Z'), roomId: null, studentGroupId: 'g1', subjectId: 's1', extraGroups: [], participants: [], ...over });
      const withMoves = (moves: Array<Record<string, unknown>>) => [{ key: keyOf(bricks[0]!), dayOfWeek: 2, startTime: '09:00', roomId: null, moves }, { key: keyOf(bricks[1]!), dayOfWeek: 3, startTime: '10:15' }];
      const go = async (moves: Array<Record<string, unknown>>) => service.apply({ academicYearId: YEAR, basis: await basisNow(), items: withMoves(moves) as never }, asAdmin);

      // The rooms a move gives are asked of `layRoomRefusal` (its own spec and the database probe say what a room is refused for); here the room is let through unless a test says no.
      let refusal: jest.SpyInstance;
      beforeEach(() => {
        refusal = jest.spyOn(layRoom, 'layRoomRefusal').mockResolvedValue(null);
      });
      afterEach(() => refusal.mockRestore());

      // Ämnesfördelningen and the teachers' days (common/week-rules.ts): no write is refused for them, so the finished week is asked, with what was written and where the moved stood.
      it('asks the finished week of the rules with every lesson written and where the moved one stood, and is stale when the write made a week worse', async () => {
        const asked = jest.spyOn(weekRulesWrite, 'weekRulesBroughtByWrite').mockResolvedValue(null);
        try {
          tx['masterLesson']!['findMany']!.mockResolvedValue([row(L1, { dayOfWeek: 1 })]);
          await go([{ lessonId: L1, dayOfWeek: 4, startTime: '10:00' }]);
          expect(asked).toHaveBeenCalledTimes(1);
          const [, , year, writes, stoodAt] = asked.mock.calls[0]!;
          expect(year).toBe(YEAR);
          expect(writes.map((lesson) => lesson.id)).toEqual([L1, expect.stringMatching(/^lesson-/), expect.stringMatching(/^lesson-/)]);
          expect([...stoodAt]).toEqual([[L1, { dayOfWeek: 1, startMinutes: 540, endMinutes: 600 }]]);
          expect(asked.mock.invocationCallOrder[0]!).toBeGreaterThan(Math.max(...tray.writeBrick.mock.invocationCallOrder));

          asked.mockResolvedValue({ code: 'DISTRIBUTION' } as never);
          // No lesson has changed (the year's lock is held from before the basis is compared): the answer says that a rule has.
          await expect(go([{ lessonId: L1, dayOfWeek: 4, startTime: '10:00' }])).rejects.toMatchObject({ status: 409, response: { code: BOARD_FILL_STALE, params: { reason: 'RULES' } } });
        } finally {
          asked.mockRestore();
        }
      });

      it('writes each lesson that stands first, through the hand edit\'s write, to the place the proposal found, locked, and then the brick: the version before them all', async () => {
        tx['masterLesson']!['findMany']!.mockResolvedValue([row(L1), row(L2)]);
        const result = await go([{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }, { lessonId: L2, dayOfWeek: 4, startTime: '11:30', roomId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' }]);
        expect(masters.updateIn).toHaveBeenCalledTimes(2);
        // The lesson keeps its length (an hour here): the end is the new start and that.
        expect(masters.updateIn.mock.calls[0]).toEqual([tx, L1, { dayOfWeek: 3, startTime: '10:00', endTime: '11:00', isLocked: true }, asAdmin, expect.any(Array), { proposal: true }]);
        expect(masters.updateIn.mock.calls[1]).toEqual([tx, L2, { dayOfWeek: 4, startTime: '11:30', endTime: '12:30', isLocked: true, roomId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' }, asAdmin, expect.any(Array), { proposal: true }]);
        expect(result.moved).toEqual([L1, L2]);
        expect(Math.max(...masters.updateIn.mock.invocationCallOrder)).toBeLessThan(tray.writeBrick.mock.invocationCallOrder[0]!);
        expect(versions.snapshotInTransaction.mock.invocationCallOrder[0]!).toBeLessThan(masters.updateIn.mock.invocationCallOrder[0]!);
        expect(tx['masterLesson']!['findMany']).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: [L1, L2] }, academicYearId: YEAR } }));
      });

      it('refuses a move that gives a lesson a room the generator would not put it in, 400 BOARD_ROOM_NOT_ALLOWED with the room, the reason and the lesson, before anything is written (g771 L3)', async () => {
        tx['masterLesson']!['findMany']!.mockResolvedValue([row(L1, { roomId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', extraGroups: [{ studentGroupId: 'g2' }], participants: [{ studentId: 'p1' }] }), row(L2)]);
        refusal.mockResolvedValue('SEATS');
        const room = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
        await expect(go([{ lessonId: L1, dayOfWeek: 3, startTime: '10:00', roomId: room }])).rejects.toMatchObject({
          status: 400,
          response: { code: 'BOARD_ROOM_NOT_ALLOWED', params: { roomId: room, reason: 'SEATS', lessonId: L1 } },
        });
        // Asked what the lesson is for and who sits in it, with the school's rules read once.
        expect(refusal).toHaveBeenCalledWith(tx, asAdmin, { academicYearId: YEAR, studentGroupId: 'g1', subjectId: 's1', roomId: room, extraGroupIds: ['g2'], studentIds: ['p1'] }, expect.any(Array));
        expect(masters.updateIn).not.toHaveBeenCalled();
        expect(tray.writeBrick).not.toHaveBeenCalled();
      });

      it('asks nothing of a move that gives no room, or gives the room the lesson already stands in', async () => {
        const room = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
        tx['masterLesson']!['findMany']!.mockResolvedValue([row(L1), row(L2, { roomId: room })]);
        await go([{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }, { lessonId: L2, dayOfWeek: 4, startTime: '11:30', roomId: room }]);
        expect(refusal).not.toHaveBeenCalled();
        expect(masters.updateIn).toHaveBeenCalledTimes(2);
      });

      // The published rows of every lesson Ta in moves or lays back are held in id order before the first is written (hold-lesson-rows.ts), so that it queues with a writer that holds
      // rows of two of them (g576 L-1). scripts/test/probe-radlas.ts proves the same hold against a database for the other writers of several lessons.
      it('holds the published rows of the lessons it moves and lays back, together, before the first of them is written', async () => {
        tx['masterLesson']!['findMany']!.mockResolvedValue([row(L1), row(L2)]);
        const hold = jest.spyOn(holds, 'holdRowsOfLessons');
        await go([{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }, { lessonId: L2, dayOfWeek: 4, startTime: '11:30' }]);
        expect(hold).toHaveBeenCalledTimes(1);
        expect(hold.mock.calls[0]!.slice(0, 3)).toEqual([tx, 'DIRECT', [L1, L2]]);
        expect(hold.mock.invocationCallOrder[0]!).toBeLessThan(masters.updateIn.mock.invocationCallOrder[0]!);
        hold.mockRestore();
      });

      it('writes a lesson that is moved with its own length at the new place, whatever the length is: a lesson of 45 minutes is 45 minutes there (g567)', async () => {
        tx['masterLesson']!['findMany']!.mockResolvedValue([row(L1, { startTime: new Date('1970-01-01T09:00:00Z'), endTime: new Date('1970-01-01T09:45:00Z') })]);
        await go([{ lessonId: L1, dayOfWeek: 3, startTime: '10:10' }]);
        expect(masters.updateIn.mock.calls[0]![2]).toMatchObject({ dayOfWeek: 3, startTime: '10:10', endTime: '10:55', isLocked: true });
      });

      it('tells the families once for the whole Ta in: every write is given the one list, and the notice is written once, after the last write, with the number it told (g546 L-4)', async () => {
        tx['masterLesson']!['findMany']!.mockResolvedValue([row(L1), row(L2)]);
        const result = await go([{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }, { lessonId: L2, dayOfWeek: 4, startTime: '11:30' }]);
        const lists = new Set<unknown>([...masters.updateIn.mock.calls.map((call) => call[4]), ...tray.writeBrick.mock.calls.map((call) => (call[2] as { told?: unknown }).told)]);
        expect(lists.size).toBe(1);
        const list = [...lists][0];
        expect(Array.isArray(list)).toBe(true);
        expect(masters.tellOnce).toHaveBeenCalledTimes(1);
        expect(masters.tellOnce).toHaveBeenCalledWith(tx, asAdmin.schoolId, list, asAdmin.userId);
        expect(masters.tellOnce.mock.invocationCallOrder[0]!).toBeGreaterThan(Math.max(...tray.writeBrick.mock.invocationCallOrder));
        expect(result.told).toBe(7);
      });

      it('gives the transaction the time of the lessons it moves as well as the bricks it lays: each is a hand edit\'s write, and thirty of them are not the 15 s of two', async () => {
        const ids = Array.from({ length: 30 }, (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`);
        tx['masterLesson']!['findMany']!.mockResolvedValue(ids.map((id) => row(id)));
        await go(ids.map((lessonId) => ({ lessonId, dayOfWeek: 3, startTime: '10:00' })));
        // Two bricks and thirty lessons moved: thirty-two writes.
        const given = (prisma.withRls.mock.calls.at(-1) as unknown[])[2] as { timeoutMs: number };
        expect(given.timeoutMs).toBe(applyTimeoutMs(32));
        expect(given.timeoutMs).toBeGreaterThan(applyTimeoutMs(2));
      });

      // "Max lektioner per dag": the moves and the bricks are written one at a time, so the maximum is asked of the finished week and of no write (g805 F2).
      describe('at a school with a day maximum', () => {
        let read: jest.SpyInstance;
        let brought: jest.SpyInstance;
        beforeEach(() => {
          tx['lunchSetting']!['findUnique']!.mockResolvedValue({ lunchEnabled: false, lunchStartTime: null, lunchEndTime: null, lunchMinutes: 30, maxLessonsPerDayPerGroup: 2 });
          tx['masterLesson']!['findMany']!.mockResolvedValue([row(L1)]);
          read = jest.spyOn(dayRulesJudge, 'readCapDays').mockResolvedValue(new Map());
          brought = jest.spyOn(dayRulesJudge, 'dayCapBrought').mockResolvedValue([]);
        });
        afterEach(() => [read, brought].forEach((spy) => spy.mockRestore()));

        it('tells every write that the caller counts the day, and counts it before the first write and after the last', async () => {
          await go([{ lessonId: L1, dayOfWeek: 4, startTime: '10:00' }]);
          expect(masters.updateIn.mock.calls[0]![5]).toEqual({ proposal: true, capByCaller: true });
          for (const call of tray.writeBrick.mock.calls) expect(call[2]).toMatchObject({ proposal: true, capByCaller: true });
          expect(read).toHaveBeenCalledTimes(2);
          // The days written to: the moves' and the bricks'.
          expect([...(read.mock.calls[0]![2] as number[])].sort()).toEqual([2, 3, 4]);
          expect(read.mock.invocationCallOrder[0]!).toBeLessThan(masters.updateIn.mock.invocationCallOrder[0]!);
          expect(read.mock.invocationCallOrder[1]!).toBeGreaterThan(Math.max(...tray.writeBrick.mock.invocationCallOrder));
          expect(brought).toHaveBeenCalledTimes(1);
          expect(brought.mock.calls[0]![5]).toBe(2);
        });

        it('is stale when the finished week holds a day past the maximum that the week before did not', async () => {
          brought.mockResolvedValue([{ code: 'DAY_CAP_PASSED', params: { className: 'C1', day: 3, count: 3, cap: 2 } }]);
          await expect(go([{ lessonId: L1, dayOfWeek: 4, startTime: '10:00' }])).rejects.toMatchObject({ status: 409, response: { code: BOARD_FILL_STALE, params: { reason: 'RULES' } } });
        });

        it('counts a Ta in that moves nothing write by write, as a hand edit, and reads no day for it', async () => {
          await service.apply({ academicYearId: YEAR, basis: await basisNow(), items: items() }, asAdmin);
          for (const call of tray.writeBrick.mock.calls) expect((call[2] as { capByCaller?: boolean }).capByCaller).toBeUndefined();
          expect(read).not.toHaveBeenCalled();
          expect(brought).not.toHaveBeenCalled();
        });
      });

      it('moves nothing and reads no lesson when the proposal moved nothing', async () => {
        const result = await service.apply({ academicYearId: YEAR, basis: await basisNow(), items: items() }, asAdmin);
        expect(result.moved).toEqual([]);
        expect(masters.updateIn).not.toHaveBeenCalled();
        expect(tx['masterLesson']!['findMany']).not.toHaveBeenCalled();
      });

      it.each([
        ['locked', { isLocked: true }],
        ['on the tray', { isParked: true }],
        ['written from a förläggning', { fromPlacement: true }],
        ['with an exemption', { exemptFrom: ['FRAME'] }],
      ])('is stale for a lesson that is %s: the generation keeps it, and the fill never moves it, whoever names it', async (_name, over) => {
        tx['masterLesson']!['findMany']!.mockResolvedValue([row(L1, over)]);
        await expect(go([{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }])).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
        expect(masters.updateIn).not.toHaveBeenCalled();
        expect(tray.writeBrick).not.toHaveBeenCalled();
      });

      it('is stale for a lesson that is not the year\'s (no row), and writes nothing', async () => {
        tx['masterLesson']!['findMany']!.mockResolvedValue([]);
        await expect(go([{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }])).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
        expect(masters.updateIn).not.toHaveBeenCalled();
      });

      it('refuses more lessons than a Ta in moves, and a lesson moved twice, before anything is taken', async () => {
        const many = Array.from({ length: 31 }, (_, index) => ({ lessonId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, dayOfWeek: 3, startTime: '10:00' }));
        await expect(go(many)).rejects.toBeInstanceOf(BadRequestException);
        await expect(go([{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }, { lessonId: L1, dayOfWeek: 4, startTime: '10:00' }])).rejects.toBeInstanceOf(BadRequestException);
        expect(enterGrundschemaWrite).not.toHaveBeenCalled();
      });

      it('lets the hand edit\'s refusal of a move through: nothing after it is written, and the transaction takes the version with it', async () => {
        tx['masterLesson']!['findMany']!.mockResolvedValue([row(L1)]);
        masters.updateIn.mockRejectedValueOnce(new ConflictException({ message: 'Läraren är upptagen.', code: 'MASTER_LESSON_REFUSED' }));
        await expect(go([{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }])).rejects.toMatchObject({ response: { code: 'MASTER_LESSON_REFUSED' } });
        expect(tray.writeBrick).not.toHaveBeenCalled();
      });

      it('refuses a move that splits a parallel block as stale, and writes nothing: the move round never moves a lesson of a block, so a request that names one is forged (g546 L-6)', async () => {
        tx['masterLesson']!['findMany']!.mockResolvedValue([row(L1)]);
        masters.updateIn.mockResolvedValueOnce({ id: L1, warnings: [{ code: BLOCK_SPLIT, params: { block: 'Språkval' } }] });
        await expect(go([{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }])).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
        // The brick is not written after it, and the version and the move go with the transaction.
        expect(tray.writeBrick).not.toHaveBeenCalled();
      });

      describe('only a lesson that stands ALONE is moved: a unit of one, as the move round reads it (fill-move.ts), and not a lesson of a group of a kind (g567)', () => {
        const at = (id: string, groupId: string, subjectId: string, start = 540): SwapLesson => ({
          id, subjectId, subjectName: subjectId, studentGroupId: groupId, groupName: groupId, teacherId: null, coTeacherId: null, roomId: null, dayOfWeek: 2, startMinutes: start, endMinutes: start + 60,
          recurrence: 'ALL_WEEKS', startDate: null, endDate: null, isLocked: false, isGenerated: true, extraGroupIds: [], studentIds: [],
        });
        /** The school as Ta in reads it: the class c1 with two halves and a group that replaces the subject sub-x for pupil 1 of the class, and the lessons given. */
        const school = (lessons: SwapLesson[]) => {
          const group = (id: string, over: Record<string, unknown>) => ({ id, name: id, kind: 'TEACHING_GROUP', halfOfId: null, replacesSubjectId: null, gradeLevel: 7, ...over });
          const members = new Map(world.data.rosters.membersByGroup);
          members.set('h1', new Set(['p-c1-1']));
          members.set('h2', new Set(['p-c1-2']));
          members.set('r1', new Set(['p-c1-1']));
          (readSwapData as jest.Mock).mockResolvedValue({ ...world.data, lessons, posts: [], groups: [...world.data.groups, group('h1', { halfOfId: 'c1' }), group('h2', { halfOfId: 'c1' }), group('r1', { replacesSubjectId: 'sub-x' })], rosters: { ...world.data.rosters, membersByGroup: members } });
          tx['masterLesson']!['findMany']!.mockResolvedValue([row(L1)]);
        };

        it.each([
          ['a half of a class whose other half has a lesson at its time', [at(L1, 'h1', 'sub-y'), at(L2, 'h2', 'sub-z')]],
          ['a lesson of a group that replaces a subject, beside the class\'s lesson of that subject', [at(L1, 'r1', 'sub-z'), at(L2, 'c1', 'sub-x')]],
          ['the class\'s lesson of a subject that a group replaces, beside the group\'s lesson', [at(L1, 'c1', 'sub-x'), at(L2, 'r1', 'sub-z')]],
        ])('refuses a move of %s as stale and writes nothing: it stands in a unit of two, which the proposal never moves', async (_name, lessons) => {
          school(lessons);
          await expect(go([{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }])).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
          expect(masters.updateIn).not.toHaveBeenCalled();
          expect(tray.writeBrick).not.toHaveBeenCalled();
        });

        it.each([
          ['a half of a class whose other half has no lesson at its time', [at(L1, 'h1', 'sub-y'), at(L2, 'h2', 'sub-z', 840)]],
          ['a lesson of a group that replaces a subject, with no lesson of that subject beside it', [at(L1, 'r1', 'sub-z'), at(L2, 'c1', 'sub-x', 840)]],
          ['a lesson of an ordinary class', [at(L1, 'c1', 'sub-y'), at(L2, 'c2', 'sub-z')]],
        ])('lets a move of %s through: it stands alone, and the move round moves it, so a proposal that does is one Ta in can take in', async (_name, lessons) => {
          school(lessons);
          await expect(go([{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }])).resolves.toMatchObject({ moved: [L1] });
          expect(masters.updateIn).toHaveBeenCalledTimes(1);
        });

        it('reads the school once for the moves of a Ta in, and not at all when nothing is moved', async () => {
          school([at(L1, 'c1', 'sub-y')]);
          (readSwapData as jest.Mock).mockClear();
          await service.apply({ academicYearId: YEAR, basis: await basisNow(), items: items() }, asAdmin);
          const proposalReads = (readSwapData as jest.Mock).mock.calls.length;
          (readSwapData as jest.Mock).mockClear();
          await go([{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }]);
          expect((readSwapData as jest.Mock).mock.calls.length).toBe(proposalReads + 1);
        });
      });

      it('lets a move through that carries other warnings: only the split of a block is not the proposal\'s', async () => {
        tx['masterLesson']!['findMany']!.mockResolvedValue([row(L1)]);
        masters.updateIn.mockResolvedValueOnce({ id: L1, warnings: [{ code: 'SHARE_BREACH', params: {} }] });
        await expect(go([{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }])).resolves.toMatchObject({ moved: [L1] });
      });
    });

    it('reads the school\'s LOCK rules for rooms once, when a lesson names a room, and hands the same rules to the write of every lesson (a room is held to them as to the seats)', async () => {
      const answers = lockAnswers([{ subjectId: SUBJECT, minGradeLevel: 4, maxGradeLevel: 6, roomTypeId: null, rooms: [{ roomId: 'r2' }, { roomId: 'r3' }] }]);
      tx['roomPreference']!['findMany']!.mockResolvedValue(answers.rules);
      tx['roomPreferenceRoom']!['findMany']!.mockResolvedValue(answers.named);
      const named = [
        { key: keyOf(bricks[0]!), dayOfWeek: 2, startTime: '09:00', roomId: 'r2' },
        { key: keyOf(bricks[1]!), dayOfWeek: 3, startTime: '10:15', roomId: 'r3' },
      ];
      await service.apply({ academicYearId: YEAR, basis: await basisNow(), items: named }, asAdmin);
      expect(tx['roomPreference']!['findMany']).toHaveBeenCalledTimes(1);
      expect(tx['roomPreference']!['findMany']).toHaveBeenCalledWith(expect.objectContaining({ where: { schoolId: asAdmin.schoolId, kind: 'LOCK' } }));
      const rules = [{ subjectId: SUBJECT, minGradeLevel: 4, maxGradeLevel: 6, roomTypeId: null, roomIds: ['r2', 'r3'] }];
      expect(tray.writeBrick.mock.calls[0]![2].roomLocks).toEqual(rules);
      expect(tray.writeBrick.mock.calls[1]![2].roomLocks).toBe(tray.writeBrick.mock.calls[0]![2].roomLocks);
    });

    it('reads the other classes and named pupils of the parked lessons once, when a lesson names a room, and gives each lesson its own to the write: the room is asked the needs the proposal chose it for (g528 L-3)', async () => {
      bricks = [brick({ lessonId: 'parked-1' }), brick({ nth: 2 }), brick({ nth: 3, lessonId: 'parked-3' })];
      const row = (id: string, extra: string) => ({ id, coTeacherId: null, recurrence: 'ALL_WEEKS', startDate: null, endDate: null, extraGroups: [{ studentGroupId: extra }], participants: [] });
      tx['masterLesson']!['findMany']!.mockResolvedValue([row('parked-1', 'c8'), row('parked-3', 'c9')]);
      const named = bricks.map((entry, index) => ({ key: keyOf(entry), dayOfWeek: 2 + index, startTime: '09:00', roomId: 'r2' }));
      const basis = await basisNow();
      tx['masterLesson']!['findMany']!.mockClear();
      await service.apply({ academicYearId: YEAR, basis, items: named }, asAdmin);
      // One read for the lessons of all the bricks that are lessons.
      expect(tx['masterLesson']!['findMany']).toHaveBeenCalledTimes(1);
      expect(tx['masterLesson']!['findMany']).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['parked-1', 'parked-3'] } } }));
      expect(tray.writeBrick.mock.calls[0]![2].own).toMatchObject({ id: 'parked-1', extraGroups: [{ studentGroupId: 'c8' }] });
      expect(tray.writeBrick.mock.calls[1]![2]).not.toHaveProperty('own');
      expect(tray.writeBrick.mock.calls[2]![2].own).toMatchObject({ id: 'parked-3', extraGroups: [{ studentGroupId: 'c9' }] });
    });

    it('reads the parked lessons\' other classes and named pupils only when a lesson names a room: with none named nothing is asked of a room, and who sits in it is not asked either (g530)', async () => {
      bricks = [brick({ lessonId: 'parked-1' }), brick({ nth: 2 })];
      const unnamed = bricks.map((entry, index) => ({ key: keyOf(entry), dayOfWeek: 2 + index, startTime: '09:00', roomId: null }));
      const basis = await basisNow();
      tx['masterLesson']!['findMany']!.mockClear();
      await service.apply({ academicYearId: YEAR, basis, items: unnamed }, asAdmin);
      expect(tx['masterLesson']!['findMany']).not.toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['parked-1'] } } }));
      expect(tray.writeBrick.mock.calls.map((call) => call[2])).not.toContainEqual(expect.objectContaining({ own: expect.anything() }));
    });

    it('reads no LOCK rules when no lesson names a room: there is no room for them to judge', async () => {
      await service.apply({ academicYearId: YEAR, basis: await basisNow(), items: items() }, asAdmin);
      expect(tx['roomPreference']!['findMany']).not.toHaveBeenCalled();
    });

    it('names a version as asked, and moves a lesson on the tray back as itself, saying which lessons on the tray the part has', async () => {
      bricks = [brick({ lessonId: 'parked-1' }), brick({ nth: 2, lessonId: 'parked-2' })];
      const result = await service.apply({ academicYearId: YEAR, basis: await basisNow(), items: items(), versionName: '  Före klass 7A  ' }, asAdmin);
      expect(versions.snapshotInTransaction).toHaveBeenCalledWith(tx, YEAR, 'Före klass 7A', asAdmin);
      expect(tray.writeBrick.mock.calls[0]![2]).toMatchObject({ lessonId: 'parked-1', ownLessonIds: new Set(['parked-1', 'parked-2']) });
      expect(result.laid.map((entry) => entry.created)).toEqual([false, false]);
    });

    it('does not take the lock of a year that is not the school\'s: 404 before any lock, so that a stranger\'s request never queues the owner\'s edits', async () => {
      tx['academicYear']!['findUnique']!.mockResolvedValue(null);
      await expect(service.apply({ academicYearId: YEAR, basis: 'a'.repeat(32), items: items() }, asAdmin)).rejects.toMatchObject({ status: 404 });
      expect(lockYearForRegeneration).not.toHaveBeenCalled();
      expect(lockPostsForShares).not.toHaveBeenCalled();
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    });

    it('gives the transaction the time of its writes, under the ceiling: the most a Ta in is let in with (160 writes) is given the ceiling and no more', async () => {
      const refs = Array.from({ length: FILL_MAX_WRITES }, (_, index) => ({ key: `${POST_A}|${TEACHER}|60|${index + 1}`, dayOfWeek: 2, startTime: '09:00' }));
      await expect(service.apply({ academicYearId: YEAR, basis: 'a'.repeat(32), items: refs }, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
      const calls = prisma.withRls.mock.calls as unknown as Array<[unknown, unknown, { timeoutMs: number }]>;
      expect(calls.at(-1)![2]).toEqual({ timeoutMs: FILL_APPLY_CEILING_MS });
      await service.apply({ academicYearId: YEAR, basis: await basisNow(), items: items() }, asAdmin);
      expect((prisma.withRls.mock.calls as unknown as Array<[unknown, unknown, { timeoutMs: number }]>).at(-1)![2]).toEqual({ timeoutMs: applyTimeoutMs(2) });
    });

    it('refuses before it begins a Ta in of more than 160 writes, bricks and moved lessons together: 400 BOARD_FILL_TOO_MANY with the two figures flat, and no transaction', async () => {
      // 131 bricks and 30 moves are 161 writes, each of them inside its own limit (160 items, 3 moves to an item, 30 moves in all).
      const refs = Array.from({ length: 131 }, (_, index) => ({
        key: `${POST_A}|${TEACHER}|60|${index + 1}`,
        dayOfWeek: 2,
        startTime: '09:00',
        ...(index < 30 ? { moves: [{ lessonId: `lesson-${index}`, dayOfWeek: 3, startTime: '10:00' }] } : {}),
      }));
      const callsBefore = prisma.withRls.mock.calls.length;
      const refused = await service.apply({ academicYearId: YEAR, basis: 'a'.repeat(32), items: refs as never }, asAdmin).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(BadRequestException);
      expect((refused as BadRequestException).getResponse()).toMatchObject({ code: 'BOARD_FILL_TOO_MANY', params: { asked: 161, max: FILL_MAX_WRITES, kind: 'WRITES' } });
      expect(prisma.withRls.mock.calls.length).toBe(callsBefore);
    });

    it('refuses more than FILL_MAX_MOVED lessons moved in one Ta in with 400 BOARD_FILL_TOO_MANY_MOVED, in Swedish, the figure flat, and no transaction (g577 L-8)', async () => {
      // 11 bricks with 3 moves each are 33 moves and 44 writes: past the moves' own limit and well inside the writes'.
      const refs = Array.from({ length: 11 }, (_, index) => ({
        key: `${POST_A}|${TEACHER}|60|${index + 1}`,
        dayOfWeek: 2,
        startTime: '09:00',
        moves: [0, 1, 2].map((n) => ({ lessonId: `lesson-${index}-${n}`, dayOfWeek: 3, startTime: '10:00' })),
      }));
      const callsBefore = prisma.withRls.mock.calls.length;
      const refused = await service.apply({ academicYearId: YEAR, basis: 'a'.repeat(32), items: refs as never }, asAdmin).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(BadRequestException);
      expect((refused as BadRequestException).getResponse()).toMatchObject({
        code: 'BOARD_FILL_TOO_MANY_MOVED',
        params: { max: FILL_MAX_MOVED },
        message: 'Ta in flyttar högst 30 lektioner som redan ligger. Ta färre åt gången.',
      });
      expect(prisma.withRls.mock.calls.length).toBe(callsBefore);
    });

    it('answers 409 BOARD_FILL_TIMED_OUT, in words, when the transaction runs out of its time: nothing was written, and fewer at a time is the way on (g523)', async () => {
      const expired = new Prisma.PrismaClientKnownRequestError('Transaction API error: A query cannot be executed on an expired transaction. The timeout for this transaction was 15000 ms.', { code: 'P2028', clientVersion: 'test' });
      tray.writeBrick.mockRejectedValue(expired);
      const refused = await service.apply({ academicYearId: YEAR, basis: await basisNow(), items: items() }, asAdmin).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(ConflictException);
      const body = (refused as ConflictException).getResponse() as { message: string; code: string; params: Record<string, number> };
      expect(body.code).toBe(BOARD_FILL_TIMED_OUT);
      expect(body.params).toEqual({ lessons: 2, seconds: 15 });
      expect(body.message).toMatch(/ingenting skrevs/);
      expect(body.message).toMatch(/färre åt gången/);
    });

    it('answers 409 BOARD_FILL_TIMED_OUT also when the time ran out in the middle of a nested write and what reaches the caller is the guard\'s refusal of the next statement, not P2028: the same timeout is no anonymous 500', async () => {
      tray.writeBrick.mockRejectedValue(Object.assign(new Error(REFUSED_STATEMENT_MESSAGE), { clientVersion: '7.10.0' }));
      const refused = await service.apply({ academicYearId: YEAR, basis: await basisNow(), items: items() }, asAdmin).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(ConflictException);
      expect((refused as ConflictException).getResponse()).toMatchObject({ code: BOARD_FILL_TIMED_OUT, params: { lessons: 2 } });
    });

    it('leaves a connection that never came free to the filter (503 DATABASE_BUSY), and any other failure as it is', async () => {
      const never = new Prisma.PrismaClientKnownRequestError('Unable to start a transaction in the given time.', { code: 'P2028', clientVersion: 'test' });
      tray.writeBrick.mockRejectedValueOnce(never);
      await expect(service.apply({ academicYearId: YEAR, basis: await basisNow(), items: items() }, asAdmin)).rejects.toBe(never);
      const other = new Error('boom');
      tray.writeBrick.mockRejectedValueOnce(other);
      await expect(service.apply({ academicYearId: YEAR, basis: await basisNow(), items: items() }, asAdmin)).rejects.toBe(other);
    });

    it('writes nothing and saves no version when the grundschema is not the one the proposal was made on', async () => {
      const basis = await basisNow();
      tx['masterLesson']!['aggregate']!.mockResolvedValue({ _count: { _all: 11 }, _max: { updatedAt: new Date('2026-11-01T10:00:00Z') } });
      await expect(service.apply({ academicYearId: YEAR, basis, items: items() }, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
      expect(tray.writeBrick).not.toHaveBeenCalled();
    });

    it('is stale for a brick that is no brick of the tray now, and for a brick that cannot be laid on its own', async () => {
      const basis = await basisNow();
      await expect(service.apply({ academicYearId: YEAR, basis, items: [{ key: `${POST_A}|${TEACHER}|60|7`, dayOfWeek: 2, startTime: '09:00' }] }, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
      await expect(service.apply({ academicYearId: YEAR, basis, items: [{ key: keyOf(bricks[2]!), dayOfWeek: 2, startTime: '09:00' }] }, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
      expect(tray.writeBrick).not.toHaveBeenCalled();
    });

    it('refuses a brick named twice before anything is taken', async () => {
      await expect(service.apply({ academicYearId: YEAR, basis: 'x', items: [items()[0]!, items()[0]!] }, asAdmin)).rejects.toBeInstanceOf(BadRequestException);
      expect(enterGrundschemaWrite).not.toHaveBeenCalled();
    });

    it('lets the hand edit\'s own refusal of a time through, which rolls the whole write back', async () => {
      tray.writeBrick.mockRejectedValueOnce(new ConflictException({ code: 'MASTER_LESSON_REFUSED' }));
      await expect(service.apply({ academicYearId: YEAR, basis: await basisNow(), items: items() }, asAdmin)).rejects.toMatchObject({ response: { code: 'MASTER_LESSON_REFUSED' } });
      expect(tray.writeBrick).toHaveBeenCalledTimes(1);
    });
  });

  describe('what lies on the time of a lesson parked by hand (parked-clashes.ts)', () => {
    const L1 = '11111111-1111-4111-8111-111111111111';
    const OWN = '22222222-2222-4222-8222-222222222222';
    const met = [{ code: 'PARKED_ROWS_MET' as const, params: { kind: 'GROUP' as const, lesson: 'Idrott · 7A', count: 43, date: '2026-08-17', explain: 'yes' as const } }];
    const items = () => [
      { key: keyOf(bricks[0]!), dayOfWeek: 2, startTime: '09:00', roomId: null },
      { key: keyOf(bricks[1]!), dayOfWeek: 3, startTime: '10:15' },
    ];
    const basisNow = async (): Promise<string> => (await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin)).basis;
    const parked = (count: number) => tx['academicYear']!['findUnique']!.mockResolvedValue({ id: YEAR, _count: { masterLessons: count } });
    let asked: jest.SpyInstance;
    beforeEach(() => {
      // The first brick is a lesson parked by hand, laid back; the second is a lesson that is not one yet.
      bricks = [brick({ lessonId: OWN }), brick({ nth: 2 })];
      asked = jest.spyOn(parkedClashes, 'parkedRowsWarnings').mockResolvedValue(met);
    });
    afterEach(() => asked.mockRestore());

    it('asks once, after the last write, of the lessons whose published rows moved: the moved ones and the parked one laid back, not the new one', async () => {
      const basis = await basisNow();
      parked(2);
      tx['masterLesson']!['findMany']!.mockResolvedValue([
        { id: L1, isLocked: false, isParked: false, fromPlacement: false, exemptFrom: [], startTime: new Date('1970-01-01T09:00:00Z'), endTime: new Date('1970-01-01T10:00:00Z'), roomId: null, studentGroupId: 'g1', subjectId: 's1', extraGroups: [], participants: [] },
      ]);
      const [first, second] = items();
      const result = await service.apply({ academicYearId: YEAR, basis, items: [{ ...first!, moves: [{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }] }, second!] }, asAdmin);
      expect(asked).toHaveBeenCalledTimes(1);
      expect(asked).toHaveBeenCalledWith(tx, asAdmin, { academicYearId: YEAR, movedLessonIds: [L1, 'lesson-1'] });
      expect(asked.mock.invocationCallOrder[0]!).toBeGreaterThan(tray.writeBrick.mock.invocationCallOrder[1]!);
      expect(result.warnings).toEqual(met);
      expect(tx['academicYear']!['findUnique']!.mock.calls.at(-1)![0].select).toEqual({ id: true, _count: { select: { masterLessons: { where: { isParked: true, schoolId: expect.any(String) } } } } });
    });

    it.each([
      ['a year where the lesson laid back was the only one parked', 1, 'DIRECT', undefined],
      ['Utkast, where the publication asks', 2, 'DRAFT', undefined],
      ['a run\'s pass, which is no one\'s hand', 2, 'DIRECT', { frozen: new Set<string>(), versionId: 'version-of-the-run', record: jest.fn(async () => undefined) }],
    ] as const)('asks nothing in %s', async (_name, count, mode, run) => {
      const basis = await basisNow();
      parked(count);
      (enterGrundschemaWrite as jest.Mock).mockImplementation(async () => mode);
      const result = await service.apply({ academicYearId: YEAR, basis, items: items() }, asAdmin, run);
      expect(asked).not.toHaveBeenCalled();
      expect(result.warnings).toEqual([]);
    });

    it('asks nothing of a Ta in that only lays new lessons, whose rows are not yet in the calendar', async () => {
      bricks = [brick(), brick({ nth: 2 })];
      const basis = await basisNow();
      parked(1);
      await expect(service.apply({ academicYearId: YEAR, basis, items: items() }, asAdmin)).resolves.toMatchObject({ warnings: [] });
      expect(asked).not.toHaveBeenCalled();
    });
  });

  describe('a run of the school\'s own doors (F1, run-options.ts)', () => {
    const L1 = '11111111-1111-4111-8111-111111111111';
    const items = () => [
      { key: keyOf(bricks[0]!), dayOfWeek: 2, startTime: '09:00', roomId: null },
      { key: keyOf(bricks[1]!), dayOfWeek: 3, startTime: '10:15' },
    ];
    const basisNow = async (): Promise<string> => (await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin)).basis;
    const run = (over: Partial<RunWrite> = {}): RunWrite => ({ frozen: new Set(), versionId: 'version-of-the-run', record: jest.fn(async () => undefined), ...over });
    const lookedAtTheYear = (): number => tx.$queryRaw.mock.invocationCallOrder[tx.$queryRaw.mock.calls.findIndex((call: unknown[]) => /md5\(/.test((call[0] as { strings: string[] }).strings.join('?')))]!;

    it('saves no version of its own and answers with the run\'s; records what it wrote in the same transaction, after the last write and before the year is read', async () => {
      const basis = await basisNow();
      const given = run();
      const result = await service.apply({ academicYearId: YEAR, basis, items: items() }, asAdmin, given);
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
      expect(result.versionId).toBe('version-of-the-run');
      expect(given.record).toHaveBeenCalledTimes(1);
      expect(given.record).toHaveBeenCalledWith(tx, { laid: ['lesson-1', 'lesson-2'], moved: [] });
      const recorded = (given.record as jest.Mock).mock.invocationCallOrder[0]!;
      expect(recorded).toBeGreaterThan(tray.writeBrick.mock.invocationCallOrder[1]!);
      expect(recorded).toBeGreaterThan(masters.tellOnce.mock.invocationCallOrder[0]!);
      // What the run takes the year to be after its write includes what its record did (the hand-over to the engine).
      expect(lookedAtTheYear()).toBeGreaterThan(recorded);
    });

    it('enters before it moves or lays anything, and what the run refuses there writes and records nothing (Generera under way)', async () => {
      const basis = await basisNow();
      const refusal = new Error('Generera goes');
      const given = run({ enter: jest.fn(async () => Promise.reject(refusal)) });
      await expect(service.apply({ academicYearId: YEAR, basis, items: items() }, asAdmin, given)).rejects.toBe(refusal);
      expect(given.enter).toHaveBeenCalledWith(tx);
      expect(masters.updateIn).not.toHaveBeenCalled();
      expect(tray.writeBrick).not.toHaveBeenCalled();
      expect(given.record).not.toHaveBeenCalled();
    });

    it('fails as a whole when the record fails: the write and the record are one transaction', async () => {
      const basis = await basisNow();
      const failure = new Error('the run could not record');
      await expect(service.apply({ academicYearId: YEAR, basis, items: items() }, asAdmin, run({ record: jest.fn(async () => Promise.reject(failure)) }))).rejects.toBe(failure);
    });

    it('refuses to move a lesson frozen for the run, as it refuses a locked one, with nothing written and nothing recorded', async () => {
      const basis = await basisNow();
      tx['masterLesson']!['findMany']!.mockResolvedValue([
        { id: L1, isLocked: false, isParked: false, fromPlacement: false, exemptFrom: [], startTime: new Date('1970-01-01T09:00:00Z'), endTime: new Date('1970-01-01T10:00:00Z'), roomId: null, studentGroupId: 'g1', subjectId: 's1', extraGroups: [], participants: [] },
      ]);
      const [first, second] = items();
      const moving = [{ ...first!, moves: [{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }] }, second!];
      const given = run({ frozen: new Set([L1]) });
      const refused = await service.apply({ academicYearId: YEAR, basis, items: moving }, asAdmin, given).catch((error: unknown) => error);
      expect((refused as ConflictException).getResponse()).toMatchObject({ code: BOARD_FILL_STALE });
      expect(masters.updateIn).not.toHaveBeenCalled();
      expect(tray.writeBrick).not.toHaveBeenCalled();
      expect(given.record).not.toHaveBeenCalled();
    });

    it('records the lessons it moved beside the ones it laid, so that the run can hand both over', async () => {
      const basis = await basisNow();
      tx['masterLesson']!['findMany']!.mockResolvedValue([
        { id: L1, isLocked: false, isParked: false, fromPlacement: false, exemptFrom: [], startTime: new Date('1970-01-01T09:00:00Z'), endTime: new Date('1970-01-01T10:00:00Z'), roomId: null, studentGroupId: 'g1', subjectId: 's1', extraGroups: [], participants: [] },
      ]);
      const [first, second] = items();
      const moving = [{ ...first!, moves: [{ lessonId: L1, dayOfWeek: 3, startTime: '10:00' }] }, second!];
      const given = run();
      await service.apply({ academicYearId: YEAR, basis, items: moving }, asAdmin, given);
      expect(masters.updateIn).toHaveBeenCalledTimes(1);
      expect(given.record).toHaveBeenCalledWith(tx, { laid: ['lesson-1', 'lesson-2'], moved: [L1] });
    });

    it('marks what is frozen in the world the proposal searches, and nothing in a proposal with no run', async () => {
      const stands = { id: L1, subjectId: 's1', subjectName: 'Matematik', studentGroupId: 'c1', groupName: '7A', teacherId: null, coTeacherId: null, roomId: null, dayOfWeek: 2, startMinutes: 540, endMinutes: 600, recurrence: 'ALL_WEEKS' as const, startDate: null, endDate: null, isLocked: false, isGenerated: true, extraGroupIds: [], studentIds: [] };
      (readSwapData as jest.Mock).mockResolvedValue({ ...world.data, lessons: [stands], posts: [] });
      const searched = () => ((fillByMoving as jest.Mock).mock.calls.at(-1)![0] as { data: { lessons: Array<{ id: string }> } }).data.lessons.find((lesson) => lesson.id === L1);
      const asks = { academicYearId: YEAR, scope: 'SCHOOL' as const, mayMove: { max: 4 } };
      await service.propose(asks, asAdmin, { frozen: new Set([L1]) });
      expect(searched()).toMatchObject({ frozen: true, isLocked: false });
      await service.propose(asks, asAdmin);
      expect(searched()).not.toHaveProperty('frozen');
    });
  });
});

// The 5 s lock_timeout of the year's lock holds to the COMMIT, where the rule against a double booking takes the year's lesson lock (ML409): the error is the transaction's, thrown by withRls after the body
// has returned, and no catch inside the body sees it (g675 I-3, U18). Held against the database by the probe of this service.
describe('BoardFillService.apply (Ta in), a lock that is not given before the COMMIT', () => {
  const lockTimeout = () =>
    new Prisma.PrismaClientKnownRequestError('canceling statement due to lock timeout', { code: 'P2010', clientVersion: 'test', meta: { driverAdapterError: { cause: { originalCode: '55P03' } } } });
  const failing = (error: unknown) => ({ withRls: jest.fn(async () => { throw error; }) }) as never;

  it('is 409 SCHEDULE_BUSY, not a 500, and another failure goes on as it is', async () => {
    const busy = new BoardFillService(failing(lockTimeout()), {} as never, {} as never, {} as never, {} as never);
    await expect(busy.apply({ academicYearId: 'y', basis: 'b', items: [{ key: 'k', dayOfWeek: 1, startTime: '08:00', roomId: null }] } as never, testUser())).rejects.toMatchObject({ status: 409, response: { code: 'SCHEDULE_BUSY', params: { by: 'OTHER' } } });
    const broken = new Error('connection terminated');
    const other = new BoardFillService(failing(broken), {} as never, {} as never, {} as never, {} as never);
    await expect(other.apply({ academicYearId: 'y', basis: 'b', items: [{ key: 'k', dayOfWeek: 1, startTime: '08:00', roomId: null }] } as never, testUser())).rejects.toBe(broken);
  });
});
