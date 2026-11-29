import { lockAnswers } from '../../test/utils/room-lock-rows';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import type { MasterLessonsService } from '../calendar/master-lessons.service';
import type { PossibleTimesService } from '../calendar/possible-times.service';
import type { ScheduleVersionsService } from '../calendar/schedule-versions.service';
import type { BoardTrayService, TrayBrick } from '../board-tray/board-tray.service';
import type { PrismaService } from '../database/prisma.service';
import * as accessLog from '../access-log/access-log';
import { judgeLessons } from '../calendar/lesson-judge';
import { lockYearForRegeneration } from '../optimization/regeneration-lock';
import { enterGrundschemaWrite } from '../publication/publish-mode';
import { lockPostForShares } from '../resources/requirement-shares';
import { makeWorld } from '../swaps/__fixtures__/swap-world';
import { readSwapData } from '../swaps/swap-snapshot';
import { BOARD_FILL_STALE, BOARD_FILL_TIMED_OUT, BoardFillService, FILL_APPLY_CEILING_MS, applyTimeoutMs } from './board-fill.service';

/*
 * LÄGG DET SOM GÅR, the service (E7a): what it reads and what it writes, with the tray, the judge and the world faked. The planner has its own spec
 * (fill-plan.spec.ts); the database probe (scripts/test/probe-lagg-det-som-gar.ts) holds the whole of it against real Postgres.
 */

jest.mock('../swaps/swap-snapshot', () => ({ ...jest.requireActual('../swaps/swap-snapshot'), readSwapData: jest.fn() }));
jest.mock('../calendar/lesson-judge', () => ({ ...jest.requireActual('../calendar/lesson-judge'), judgeLessons: jest.fn() }));
jest.mock('../publication/publish-mode', () => ({ ...jest.requireActual('../publication/publish-mode'), enterGrundschemaWrite: jest.fn() }));
jest.mock('../optimization/regeneration-lock', () => ({ ...jest.requireActual('../optimization/regeneration-lock'), lockYearForRegeneration: jest.fn() }));
jest.mock('../resources/requirement-shares', () => ({ ...jest.requireActual('../resources/requirement-shares'), lockPostForShares: jest.fn() }));
jest.mock('./fill-reads');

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

describe('the time a Ta in is given (g517 L-4)', () => {
  it('grows with the lessons, from 15 s, and stops at a ceiling that lies well under the 300 s the edge lets a silent request live', () => {
    expect(applyTimeoutMs(1)).toBe(15_000);
    expect(applyTimeoutMs(10)).toBe(16_000);
    expect(applyTimeoutMs(100)).toBe(70_000);
    // Up to the DTO's 600 lessons it never passes the ceiling, and the ceiling is under the edge with a margin of minutes.
    for (let lessons = 1; lessons <= 600; lessons += 1) expect(applyTimeoutMs(lessons)).toBeLessThanOrEqual(FILL_APPLY_CEILING_MS);
    expect(applyTimeoutMs(600)).toBe(FILL_APPLY_CEILING_MS);
    expect(FILL_APPLY_CEILING_MS).toBeLessThanOrEqual(150_000);
    expect(FILL_APPLY_CEILING_MS).toBeLessThan(300_000);
  });
});

describe('BoardFillService', () => {
  let tx: TxMock;
  let prisma: ReturnType<typeof createPrismaMock>;
  let service: BoardFillService;
  let tray: { trayIn: jest.Mock; writeBrick: jest.Mock };
  let versions: { snapshotInTransaction: jest.Mock };
  let possible: { worldFactsOf: jest.Mock; worldOf: jest.Mock };
  let bricks: TrayBrick[];
  const world = makeWorld({ seed: 3, classes: 3, perClass: 0 });
  const order: string[] = [];
  const asAdmin = testUser();

  beforeEach(() => {
    order.length = 0;
    tx = createTxMock();
    bricks = [brick(), brick({ nth: 2 }), brick({ postId: POST_B, studentGroupId: 'c2', teacherId: null, cannotPlace: 'NO_TEACHER' })];
    tray = {
      trayIn: jest.fn(async () => ({ academicYearId: YEAR, bricks, tally: { lessons: 3, laid: 0, placedByRow: 0, left: 3 }, groups: [] })),
      writeBrick: jest.fn(async (_tx: unknown, entry: TrayBrick) => ({ lesson: { id: `lesson-${entry.nth}`, isLocked: true, warnings: [] }, noRoom: true })),
    };
    versions = { snapshotInTransaction: jest.fn(async () => (order.push('version'), { id: 'version-1' })) };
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
    tx['academicYear']!['findUnique']!.mockResolvedValue({ id: YEAR });
    (lockPostForShares as jest.Mock).mockReset().mockImplementation(async (_tx: unknown, postId: string) => void order.push(`post:${postId === POST_A ? 'A' : 'B'}`));
    prisma = createPrismaMock(tx);
    service = new BoardFillService(
      prisma as unknown as PrismaService,
      tray as unknown as BoardTrayService,
      {} as MasterLessonsService,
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

  describe('apply (Ta in)', () => {
    const items = () => [
      { key: keyOf(bricks[0]!), dayOfWeek: 2, startTime: '09:00', roomId: null },
      { key: keyOf(bricks[1]!), dayOfWeek: 3, startTime: '10:15' },
    ];
    const basisNow = async (): Promise<string> => (await service.propose({ academicYearId: YEAR, scope: 'SCHOOL' }, asAdmin)).basis;

    it('takes the school\'s mode, the year\'s lock (exclusive: one Ta in at a time) and the posts\' locks in id order, reads the tray under them, saves a version, and then writes each lesson', async () => {
      const dto = { academicYearId: YEAR, basis: await basisNow(), items: items() };
      const result = await service.apply(dto, asAdmin);
      expect(order).toEqual(['mode', 'year', 'post:A', 'version']);
      expect(versions.snapshotInTransaction).toHaveBeenCalledWith(tx, YEAR, 'Före påfyllning', asAdmin);
      expect(tray.writeBrick).toHaveBeenCalledTimes(2);
      expect(tray.writeBrick.mock.calls[0]).toEqual([tx, bricks[0], { academicYearId: YEAR, postId: POST_A, dayOfWeek: 2, startTime: '09:00', roomId: null, ownLessonIds: new Set(), roomLocks: [] }, asAdmin]);
      expect(tray.writeBrick.mock.calls[1]![2]).toMatchObject({ dayOfWeek: 3, startTime: '10:15', roomId: null });
      expect(result).toEqual({
        academicYearId: YEAR,
        versionId: 'version-1',
        laid: [
          { key: keyOf(bricks[0]!), lessonId: 'lesson-1', created: true, noRoom: true },
          { key: keyOf(bricks[1]!), lessonId: 'lesson-2', created: true, noRoom: true },
        ],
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
      expect(lockPostForShares).not.toHaveBeenCalled();
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    });

    it('gives the transaction the time of its lessons, under the ceiling: a Ta in of 600 lessons does not ask for 370 s', async () => {
      const refs = Array.from({ length: 600 }, (_, index) => ({ key: `${POST_A}|${TEACHER}|60|${index + 1}`, dayOfWeek: 2, startTime: '09:00' }));
      await expect(service.apply({ academicYearId: YEAR, basis: 'a'.repeat(32), items: refs }, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
      const calls = prisma.withRls.mock.calls as unknown as Array<[unknown, unknown, { timeoutMs: number }]>;
      expect(calls.at(-1)![2]).toEqual({ timeoutMs: FILL_APPLY_CEILING_MS });
      await service.apply({ academicYearId: YEAR, basis: await basisNow(), items: items() }, asAdmin);
      expect((prisma.withRls.mock.calls as unknown as Array<[unknown, unknown, { timeoutMs: number }]>).at(-1)![2]).toEqual({ timeoutMs: applyTimeoutMs(2) });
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
});
