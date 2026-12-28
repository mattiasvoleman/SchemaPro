import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import type { MasterLessonsService } from '../calendar/master-lessons.service';
import type { PossibleTimesService } from '../calendar/possible-times.service';
import type { ScheduleVersionsService } from '../calendar/schedule-versions.service';
import type { BoardTrayService, TrayBrick } from '../board-tray/board-tray.service';
import type { PrismaService } from '../database/prisma.service';
import { judgeLessons } from '../calendar/lesson-judge';
import { makeWorld } from '../swaps/__fixtures__/swap-world';
import * as breather from '../common/breather';
import { readSwapData } from '../swaps/swap-snapshot';
import { BoardFillService } from './board-fill.service';
import { fillByMoving } from './fill-move';
import { FillReads } from './fill-reads';

/*
 * A proposal ranks every start by a cost that counts a teacher's days and stretch against the limits of their post, which is HR data (access-log.ts: a teacher's
 * day counted against a limit of their post is a read of that post, recorded EMPLOYMENT). Möjliga tider, Vad får plats and the swap search record it; the fill
 * reads the same world and costs the same and recorded nothing.
 */

jest.mock('../swaps/swap-snapshot', () => ({ ...jest.requireActual('../swaps/swap-snapshot'), readSwapData: jest.fn() }));
jest.mock('../calendar/lesson-judge', () => ({ ...jest.requireActual('../calendar/lesson-judge'), judgeLessons: jest.fn() }));
jest.mock('./fill-reads');
jest.mock('./fill-move', () => ({ ...jest.requireActual('./fill-move'), fillByMoving: jest.fn() }));

const YEAR = '99999999-9999-4999-8999-999999999999';
const POST = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LIMITED = '44444444-4444-4444-8444-444444444444';
const FREE = '55555555-5555-4555-8555-555555555555';
const SUBJECT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const brick = (over: Partial<TrayBrick> = {}): TrayBrick => ({
  postId: POST,
  nth: 1,
  partKey: 'p'.repeat(16),
  lessonId: null,
  studentGroupId: 'c1',
  subjectId: SUBJECT,
  teacherId: LIMITED,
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

describe('BoardFillService.propose: the read of a teacher\'s post', () => {
  let tx: TxMock;
  let service: BoardFillService;
  let bricks: TrayBrick[];
  const world = makeWorld({ seed: 3, classes: 3, perClass: 0 });
  const user = { ...testUser(), channel: 'WEB' as const };

  beforeEach(() => {
    tx = createTxMock();
    bricks = [brick(), brick({ nth: 2, teacherId: FREE })];
    const tray = { trayIn: jest.fn(async () => ({ academicYearId: YEAR, bricks, tally: { lessons: 2, laid: 0, placedByRow: 0, left: 2 }, groups: [] })) };
    const possible = {
      worldFactsOf: jest.fn(async () => ({ closedWeeks: null, sharedRooms: new Set<string>() })),
      worldOf: jest.fn(async () => ({ rooms: [], wishes: [], needsOf: () => null })),
    };
    tx['masterLesson']!['aggregate']!.mockResolvedValue({ _count: { _all: 10 }, _max: { updatedAt: new Date('2026-11-01T10:00:00Z') } });
    tx['teachingRequirement']!['aggregate']!.mockResolvedValue({ _count: { _all: 4 }, _max: { updatedAt: new Date('2026-10-01T10:00:00Z') } });
    (readSwapData as jest.Mock).mockReset().mockResolvedValue({ ...world.data, lessons: [], posts: [], postLimited: new Set([LIMITED]) });
    (judgeLessons as jest.Mock).mockReset().mockResolvedValue([{ ok: true, refusals: [], exempted: [], exemptable: false }]);
    service = new BoardFillService(createPrismaMock(tx) as unknown as PrismaService, tray as unknown as BoardTrayService, {} as MasterLessonsService, possible as unknown as PossibleTimesService, {} as ScheduleVersionsService);
  });

  it('records an EMPLOYMENT read of the teachers whose posts carry a limit and whose bricks were costed, and of no one else', async () => {
    const proposal = await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, user);
    expect(proposal.placed.length).toBe(2);
    expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [LIMITED] }]);
  });

  it('asks the judge with the proposal’s breather, for the bricks and for the moves: a set asked about at once is answered from memory, and would hold the event loop', async () => {
    (fillByMoving as jest.Mock).mockImplementation(async (_world, _window, _laid, left, options) => {
      await options.judge([[]], {}, new Set());
      return { placed: [], moved: [], left, cut: false, stats: {} };
    });
    await service.propose({ academicYearId: YEAR, scope: 'SCHOOL', mayMove: { max: 3 } }, user);
    const calls = (judgeLessons as jest.Mock).mock.calls as unknown[][];
    // Two bricks asked one at a time, and the set of moves.
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const call of calls) expect(call[4]).toHaveProperty('breathe', expect.any(Function));
  });

  it('gives the loop back between the steps that build the world, before any planner counts: those are the long stretches outside the loops', async () => {
    const order: string[] = [];
    const spy = jest.spyOn(breather, 'createBreather').mockReturnValue(async () => {
      order.push('pause');
    });
    const possible = (service as unknown as { possible: { worldFactsOf: jest.Mock; worldOf: jest.Mock } }).possible;
    possible.worldFactsOf.mockImplementation(async () => {
      order.push('facts');
      return { closedWeeks: null, sharedRooms: new Set<string>() };
    });
    possible.worldOf.mockImplementation(async () => {
      order.push('world');
      return { rooms: [], wishes: [], needsOf: () => null };
    });
    (FillReads.prototype.warm as jest.Mock).mockImplementation(async () => {
      order.push('warm');
    });
    await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, user);
    spy.mockRestore();
    expect(order.slice(0, 6)).toEqual(['pause', 'facts', 'pause', 'world', 'pause', 'warm']);
  });

  it('records the read of a teacher whose brick the limit of days shuts out of every free time: it was never costed, and the answer says why, with no figure', async () => {
    // One teaching day a week, which is Monday (the lesson that stands), and the teacher is unavailable on Mondays: every free time is a second day.
    const stands = { id: 'L1', subjectId: 's1', subjectName: 's1', studentGroupId: 'c2', groupName: 'C2', teacherId: LIMITED, coTeacherId: null, roomId: null, dayOfWeek: 1, startMinutes: 540, endMinutes: 600, recurrence: 'ALL_WEEKS', startDate: null, endDate: null, isLocked: true, isGenerated: false, extraGroupIds: [], studentIds: [] };
    const monday = { resourceType: 'TEACHER', userId: LIMITED, roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 1, startMinutes: 0, endMinutes: 1440 };
    (readSwapData as jest.Mock).mockResolvedValue({
      ...world.data,
      lessons: [stands],
      posts: [],
      constraints: [monday],
      teacherRules: new Map([[LIMITED, { maxTeachingMinutesPerDay: null, maxTeachingDaysPerWeek: 1, maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null }]]),
      postLimited: new Set([LIMITED]),
    });
    bricks.splice(0, bricks.length, brick());
    const proposal = await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, user);
    expect(proposal.left).toMatchObject([{ reason: 'NO_FREE_START', stoppedBy: ['TEACHER_DAYS'] }]);
    expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [LIMITED] }]);
  });

  it('records nothing when no teacher of a costed brick has a limit on the post', async () => {
    (readSwapData as jest.Mock).mockResolvedValue({ ...world.data, lessons: [], posts: [], postLimited: new Set<string>() });
    await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, user);
    expect(recordedReads(tx)).toEqual([]);
  });

  it('records the read of the post of a teacher whose lesson was moved, too: the day of the lesson that moves is counted against the limit as the brick\'s is ("får flytta")', async () => {
    (fillByMoving as jest.Mock).mockImplementation(async (_world, _window, _laid, left) => ({
      placed: [],
      moved: [{ lessonId: 'L1', subjectId: 's1', studentGroupId: 'c1', teacherId: LIMITED, forBrick: 'k', from: { dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: null }, to: { dayOfWeek: 3, startMinutes: 540, endMinutes: 600, roomId: null } }],
      left,
      cut: false,
      stats: {},
    }));
    // The teacher with a limit has no brick in this proposal: only the lesson that moved is his.
    bricks.splice(0, bricks.length, brick({ nth: 2, teacherId: FREE }));
    await service.propose({ academicYearId: YEAR, scope: 'SCHOOL', mayMove: { max: 3 } }, user);
    expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [LIMITED] }]);
  });
  it('records the read of the post of the CO-TEACHER of a lesson that was moved, too: the move is costed with both of the lesson\'s teachers, and the swap search records both (g567)', async () => {
    const CO_LIMITED = '66666666-6666-4666-8666-666666666666';
    (readSwapData as jest.Mock).mockResolvedValue({
      ...world.data,
      lessons: [{ id: 'L1', subjectId: 's1', subjectName: 's1', studentGroupId: 'c1', groupName: 'C1', teacherId: FREE, coTeacherId: CO_LIMITED, roomId: null, dayOfWeek: 2, startMinutes: 540, endMinutes: 600, recurrence: 'ALL_WEEKS', startDate: null, endDate: null, isLocked: false, isGenerated: true, extraGroupIds: [], studentIds: [] }],
      posts: [],
      postLimited: new Set([CO_LIMITED]),
    });
    (fillByMoving as jest.Mock).mockImplementation(async (_world, _window, _laid, left) => ({
      placed: [],
      moved: [{ lessonId: 'L1', subjectId: 's1', studentGroupId: 'c1', teacherId: FREE, forBrick: 'k', from: { dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: null }, to: { dayOfWeek: 3, startMinutes: 540, endMinutes: 600, roomId: null } }],
      left,
      cut: false,
      stats: {},
    }));
    bricks.splice(0, bricks.length, brick({ nth: 2, teacherId: FREE }));
    await service.propose({ academicYearId: YEAR, scope: 'SCHOOL', mayMove: { max: 3 } }, user);
    expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [CO_LIMITED] }]);
  });

  it('records the read of a teacher whose brick the judge refused and the move round then had no time for: it was costed, and the first round ranked its starts by the limit (g546)', async () => {
    // The clock stands still, and the proposal's time is none: the plan lays what it can (a clock that does not move has not run out), the move round finds its time spent for every brick
    // it is given, and the brick of the teacher with the limit is TIME. It was refused by the judge first, so it was costed.
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      (fillByMoving as jest.Mock).mockImplementation(jest.requireActual('./fill-move').fillByMoving);
      (judgeLessons as jest.Mock).mockImplementation(async (_tx, _masters, _world, items: Array<{ candidate: { teacherId: string | null } }>) =>
        items.map((item) => ({ ok: item.candidate.teacherId !== LIMITED, refusals: [], exempted: [], exemptable: false })),
      );
      service.budgetMs = 0;
      const proposal = await service.propose({ academicYearId: YEAR, scope: 'SCHOOL', mayMove: { max: 3 } }, user);
      expect(proposal.left.map((entry) => entry.reason)).toEqual(['TIME']);
      expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [LIMITED] }]);
    } finally {
      clock.mockRestore();
    }
  });
});
