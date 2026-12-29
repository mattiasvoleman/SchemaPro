import { Logger } from '@nestjs/common';
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import * as accessLog from '../access-log/access-log';
import type { BoardTrayService, TrayBrick } from '../board-tray/board-tray.service';
import type { PrismaService } from '../database/prisma.service';
import type { OptimizationProxyService } from '../optimization/optimization-proxy.service';
import { readSwapData } from '../swaps/swap-snapshot';
import { FILL_MAX_BRICKS } from './dto/fill.dto';
import { AskEngineService, askJudgeTimeoutMs, BOARD_FILL_ASK_BUSY, BOARD_FILL_ASK_CANNOT_HOLD, BOARD_FILL_ASK_ENGINE_FAULT, BOARD_FILL_ASK_TOO_MANY, BOARD_FILL_ASK_WEEK_REFUSED, FILL_ASK_KEEP_ROUNDS, FILL_ASK_MAX_BRICKS, FILL_ASK_SECONDS, CANCEL_AHEAD_MS } from './ask-engine.service';
import { BOARD_FILL_STALE, type BoardFillService } from './board-fill.service';

/*
 * FRÅGA MOTORN, the service (E7b): what it reads, what it sends the engine and what it makes of the answer, with the fill's service, the tray and the proxy faked. The pure halves have their own
 * specs (ask-pins.spec.ts, ask-engine.spec.ts); scripts/test/probe-fraga-motorn.ts holds the whole of it against real Postgres and the real engine.
 */

jest.mock('../swaps/swap-snapshot', () => ({ ...jest.requireActual('../swaps/swap-snapshot'), readSwapData: jest.fn() }));

const YEAR = '99999999-9999-4999-8999-999999999999';
const POST = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ANON_POST = 'anon-post';
const GROUP = 'c1';
const SUBJECT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const asAdmin = testUser();

const brick = (nth: number, over: Partial<TrayBrick> = {}): TrayBrick =>
  ({ postId: POST, nth, partKey: 'p'.repeat(16), lessonId: null, studentGroupId: GROUP, subjectId: SUBJECT, teacherId: 'T', coTeacherId: null, minutes: 60, recurrence: 'ALL_WEEKS', startDate: null, endDate: null, blockId: null, cannotPlace: null, possibleTimes: null, ...over }) as TrayBrick;
const keyOf = (entry: TrayBrick): string => `${entry.postId}|${entry.teacherId ?? '-'}|${entry.minutes}|${entry.nth}`;
const clockDate = (hours: number): Date => new Date(Date.UTC(1970, 0, 1, hours));

/** A post of three lessons a week: one stands (Monday 08:00-09:00), and the brick is one of the two missing. */
const requirement = { id: ANON_POST, subjectId: 's', studentGroupId: 'g', teacherId: 't', lessonsPerWeek: 3, minutesPerLesson: 60, minutesBefore: 0, minutesAfter: 0, studentGroupSize: 25, minGradeLevel: null, maxGradeLevel: null, requiredRoomType: null, coTeacherId: null };
const prepared = {
  ready: true as const,
  requestId: 'r',
  payload: { requestId: 'r', academicYearId: YEAR, requirements: [requirement], placements: { lessons: [], requirements: [] }, previousLessons: [{ requirementId: ANON_POST, dayOfWeek: 1, startTime: '08:00:00' }], fixedLessons: [] },
  storedRules: null,
  anonMaps: { requirementAnonMap: new Map([[POST, ANON_POST]]), roomAnonMap: new Map<string, string>() },
  requirementRows: [{ id: POST, subjectId: SUBJECT, studentGroupId: GROUP, recurrence: 'ALL_WEEKS', startDate: null, endDate: null }],
};
const standing = [{ id: 'L1', studentGroupId: GROUP, subjectId: SUBJECT, roomId: null, dayOfWeek: 1, startTime: clockDate(8), endTime: clockDate(9), recurrence: 'ALL_WEEKS', startDate: null, endDate: null }];

describe('AskEngineService', () => {
  let tx: TxMock;
  let service: AskEngineService;
  let tray: { trayIn: jest.Mock };
  let fill: { bricksAsked: jest.Mock; basisOf: jest.Mock; judgeLaid: jest.Mock };
  let proxy: { prepareSchedule: jest.Mock; callAiEngine: jest.Mock; realiseConflicts: jest.Mock };
  const bricks = [brick(1)];

  beforeEach(() => {
    tx = createTxMock();
    tx['optimizationJob']!['findFirst']!.mockResolvedValue(null);
    tx['masterLesson']!['findMany']!.mockResolvedValue(standing);
    (readSwapData as jest.Mock).mockReset().mockResolvedValue({ academicYearId: YEAR, schoolId: 's', basis: 'CURRENT', gradeNumbering: 'NIOARIG', lessons: [], lunch: null });
    tray = { trayIn: jest.fn(async () => ({ bricks })) };
    fill = {
      bricksAsked: jest.fn(() => bricks),
      basisOf: jest.fn(async () => 'basis-1'),
      judgeLaid: jest.fn(async (_tx: unknown, _data: unknown, _bricks: unknown, laid: Array<{ key: string; dayOfWeek: number; startMinutes: number; endMinutes: number; roomId: string | null }>) => ({
        placed: laid.map((entry) => ({ key: entry.key, dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes, roomId: entry.roomId })),
        refused: [],
      })),
    };
    proxy = { prepareSchedule: jest.fn(async () => prepared), callAiEngine: jest.fn(), realiseConflicts: jest.fn((conflicts) => conflicts) };
    service = new AskEngineService(createPrismaMock(tx) as unknown as PrismaService, tray as unknown as BoardTrayService, fill as unknown as BoardFillService, proxy as unknown as OptimizationProxyService);
  });

  const laid = (day: number, from: string, to: string) => ({ requirementId: ANON_POST, roomId: null, dayOfWeek: day, startTime: from, endTime: to });
  const heldLesson = laid(1, '08:00:00', '09:00:00');
  const dto = { academicYearId: YEAR, scope: 'CLASS' as const, studentGroupId: GROUP };

  it('sends the engine the week with the lesson that stands held and the brick open, in twenty seconds, with no hint and no explanation of förläggningar, and answers LAID with what the judge let through', async () => {
    proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [heldLesson, laid(3, '10:00:00', '11:00:00')] });
    const answer = await service.ask(dto, asAdmin);
    const [path, payload, , options] = proxy.callAiEngine.mock.calls[0]!;
    expect(path).toBe('/v1/schedule');
    expect(options).toEqual({ timeoutMs: 45_000, signal: expect.any(AbortSignal) });
    expect(payload.requirements).toEqual([expect.objectContaining({ id: ANON_POST, lessonsPerWeek: 2, pinnedLessons: [{ dayOfWeek: 1, startTime: '08:00:00', endTime: '09:00:00' }, null] })]);
    expect(payload.search).toEqual({ maxSeconds: FILL_ASK_SECONDS });
    expect(payload.previousLessons).toEqual([]);
    expect('placements' in payload).toBe(false);
    expect(answer).toMatchObject({ answeredBy: 'ENGINE', outcome: 'LAID', status: 'OPTIMAL', basis: 'basis-1', asked: 1, moved: [] });
    expect(answer.placed.map((entry) => [entry.key, entry.dayOfWeek, entry.startMinutes])).toEqual([[keyOf(bricks[0]!), 3, 600]]);
    expect(answer.stats.held).toBe(1);
  });

  it('reads the day rules of the teachers of the bricks, though none of their lessons stands: a school filled from nothing is ranked with the limits of its teachers (g567 L-9)', async () => {
    tray.trayIn.mockResolvedValue({ bricks: [{ ...bricks[0]!, teacherId: 'T1', coTeacherId: 'T2' }, { ...bricks[0]!, teacherId: 'T1', coTeacherId: null }] });
    proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [heldLesson, laid(3, '10:00:00', '11:00:00')] });
    await service.ask(dto, asAdmin);
    // Two worlds are read, the one the question is put to the engine from and the judge's, and both are given the teachers of the bricks (the judge's from the tray as it stands then).
    expect(readSwapData).toHaveBeenCalledTimes(2);
    for (const call of (readSwapData as jest.Mock).mock.calls) expect(call[3]).toEqual({ alsoTeacherIds: ['T1', 'T2'] });
    // The judge's world is read from the tray the judge reads, not from the first one.
    tray.trayIn.mockReset().mockResolvedValueOnce({ bricks: [{ ...bricks[0]!, teacherId: 'T1', coTeacherId: null }] }).mockResolvedValueOnce({ bricks: [{ ...bricks[0]!, teacherId: 'T9', coTeacherId: null }] });
    (readSwapData as jest.Mock).mockClear();
    await service.ask(dto, asAdmin);
    expect((readSwapData as jest.Mock).mock.calls.map((call) => call[3])).toEqual([{ alsoTeacherIds: ['T1'] }, { alsoTeacherIds: ['T9'] }]);
  });

  it('gives the judge\'s transaction a time that grows with the bricks it judges, and holds the most a question may ask about at 20 ms a statement (g570: it was the 15 s every transaction has, which ran out between 60 and 70 bricks)', async () => {
    const times: Array<number | undefined> = [];
    const prisma = createPrismaMock(tx);
    const real = prisma.withRls.bind(prisma);
    (prisma as unknown as { withRls: unknown }).withRls = async (user: unknown, fn: (client: unknown) => Promise<unknown>, options?: { timeoutMs?: number }) => {
      times.push(options?.timeoutMs);
      return await (real as (u: unknown, f: (c: unknown) => Promise<unknown>) => Promise<unknown>)(user, fn);
    };
    proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [heldLesson, laid(3, '10:00:00', '11:00:00')] });
    const timed = new AskEngineService(prisma as unknown as PrismaService, tray as unknown as BoardTrayService, fill as unknown as BoardFillService, proxy as unknown as OptimizationProxyService);
    await timed.ask(dto, asAdmin);
    // The first transaction reads the week and is over before the engine is called; the second is the judge's, and is told how many bricks it judges.
    expect(times).toHaveLength(2);
    expect(times[1]).toBe(askJudgeTimeoutMs(1));
    // Measured at pg (probe-fraga-motorn.ts, (fm-i)): about 60 statements and nine for each brick, and a statement is 20 ms at the production database. The time is at least half as much again.
    expect(askJudgeTimeoutMs(1)).toBeGreaterThanOrEqual(15_000);
    expect(askJudgeTimeoutMs(FILL_MAX_BRICKS)).toBeGreaterThanOrEqual((60 + 9 * FILL_MAX_BRICKS) * 20 * 1.5);
    expect(askJudgeTimeoutMs(FILL_MAX_BRICKS)).toBeGreaterThan(askJudgeTimeoutMs(FILL_MAX_BRICKS - 1));
  });

  it('writes nothing, and holds no lock: the week is read in a transaction that is over before the engine is called', async () => {
    let engineCalledWhileOpen = false;
    const prisma = createPrismaMock(tx);
    let open = 0;
    const real = prisma.withRls.bind(prisma);
    (prisma as unknown as { withRls: unknown }).withRls = async (user: unknown, fn: (client: unknown) => Promise<unknown>) => {
      open += 1;
      try {
        return await (real as (u: unknown, f: (c: unknown) => Promise<unknown>) => Promise<unknown>)(user, fn);
      } finally {
        open -= 1;
      }
    };
    proxy.callAiEngine.mockImplementation(async () => {
      engineCalledWhileOpen = open > 0;
      return { status: 'OPTIMAL', lessons: [heldLesson, laid(3, '10:00:00', '11:00:00')] };
    });
    const guarded = new AskEngineService(prisma as unknown as PrismaService, tray as unknown as BoardTrayService, fill as unknown as BoardFillService, proxy as unknown as OptimizationProxyService);
    await guarded.ask(dto, asAdmin);
    expect(engineCalledWhileOpen).toBe(false);
    for (const model of Object.values(tx)) for (const [name, fn] of Object.entries(model as Record<string, jest.Mock>)) {
      if (/^(create|update|delete|upsert)/.test(name)) expect(fn).not.toHaveBeenCalled();
    }
  });

  it('answers UNDECIDED when the engine ran out of time, with nothing placed, and never as a proof', async () => {
    proxy.callAiEngine.mockResolvedValue({ status: 'TIMEOUT', lessons: [] });
    const answer = await service.ask(dto, asAdmin);
    expect(answer).toMatchObject({ outcome: 'UNDECIDED', status: 'TIMEOUT', placed: [], blockers: [] });
    expect(fill.judgeLaid).not.toHaveBeenCalled();
  });

  it.each(['TIMEOUT', 'INFEASIBLE'] as const)('is stale, and says neither "impossible" nor "could not decide", when the week moved while the engine worked and it answered %s (g570 L-2)', async (status) => {
    proxy.callAiEngine.mockResolvedValue({ status, lessons: [], ...(status === 'INFEASIBLE' ? { conflicts: { summary: 's', summaryCode: 'S', summaryParams: {}, conflicts: [] } } : {}) });
    fill.basisOf.mockResolvedValueOnce('basis-1').mockResolvedValueOnce('basis-2');
    await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
  });

  it('answers NOT_ASKED, and not OPTIMAL, when nothing was put to the engine (g570 L-6)', async () => {
    fill.bricksAsked.mockReturnValue([]);
    await expect(service.ask(dto, asAdmin)).resolves.toMatchObject({ outcome: 'LAID', status: 'NOT_ASKED', placed: [] });
    expect(proxy.callAiEngine).not.toHaveBeenCalled();
  });

  it('answers IMPOSSIBLE when the engine proved it, naming the lesson that stands in the way and the other lines of the proof as they are', async () => {
    const line = { code: 'PLACED_LESSON_IN_THE_WAY_ANY_ROOM', params: { requirement: ANON_POST, day: 1, start: '08:00', end: '09:00' } };
    const other = { category: 'TEACHER', code: 'TEACHER_OVERBOOKED', params: { x: 1 }, requirementIds: [] };
    const conflicts = { summary: 's', summaryCode: 'S', summaryParams: {}, conflicts: [line, other] };
    proxy.callAiEngine.mockResolvedValue({ status: 'INFEASIBLE', lessons: [], conflicts });
    const answer = await service.ask(dto, asAdmin);
    expect(answer.outcome).toBe('IMPOSSIBLE');
    expect(answer.blockers).toEqual([{ lessonId: 'L1', studentGroupId: GROUP, subjectId: SUBJECT, dayOfWeek: 1, startMinutes: 480, endMinutes: 540 }]);
    expect(answer.conflicts.map((entry) => entry.code)).toEqual(['TEACHER_OVERBOOKED']);
    expect(answer.placed).toEqual([]);
  });

  it('gives the judge a time of the bricks the engine laid and not the 15 s floor: twelve bricks have more than the floor', async () => {
    const twelve = Array.from({ length: 12 }, (_, index) => brick(index + 1));
    fill.bricksAsked.mockReturnValue(twelve);
    tray.trayIn.mockImplementation(async () => ({ bricks: twelve }));
    proxy.prepareSchedule.mockResolvedValue({ ...prepared, payload: { ...prepared.payload, requirements: [{ ...requirement, lessonsPerWeek: 13 }] } });
    proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [heldLesson, ...Array.from({ length: 12 }, (_, index) => laid(1 + (index % 5), `${String(8 + Math.floor(index / 5)).padStart(2, '0')}:00:00`, `${String(9 + Math.floor(index / 5)).padStart(2, '0')}:00:00`))] });
    const times: Array<number | undefined> = [];
    const prisma = createPrismaMock(tx);
    const real = prisma.withRls.bind(prisma);
    (prisma as unknown as { withRls: unknown }).withRls = async (user: unknown, fn: (client: unknown) => Promise<unknown>, options?: { timeoutMs?: number }) => {
      times.push(options?.timeoutMs);
      return await (real as (u: unknown, f: (c: unknown) => Promise<unknown>) => Promise<unknown>)(user, fn);
    };
    const timed = new AskEngineService(prisma as unknown as PrismaService, tray as unknown as BoardTrayService, fill as unknown as BoardFillService, proxy as unknown as OptimizationProxyService);
    await timed.ask(dto, asAdmin);
    expect(times[1]).toBe(askJudgeTimeoutMs(12));
    expect(times[1]).toBeGreaterThan(15_000);
  });

  it('asks the database whether Generera is pending or running, the two states of a job that is in progress (OptimizationJobs)', async () => {
    proxy.callAiEngine.mockResolvedValue({ status: 'TIMEOUT', lessons: [] });
    await service.ask(dto, asAdmin);
    expect(tx['optimizationJob']!['findFirst']).toHaveBeenCalledWith({ where: { academicYearId: YEAR, status: { in: ['PENDING', 'RUNNING'] } }, select: { id: true } });
  });

  it('refuses an answer that does not hold against the question, 502, and proposes nothing of it: a lesson that stood is not where it stood', async () => {
    proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [laid(2, '08:00:00', '09:00:00'), laid(3, '10:00:00', '11:00:00')] });
    await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({ status: 502, response: { code: BOARD_FILL_ASK_ENGINE_FAULT } });
    expect(fill.judgeLaid).not.toHaveBeenCalled();
  });

  it('logs the faults of an answer that does not hold by kind and number, and never by the key of a brick, which is a post\'s and a teacher\'s id (g570 L-10)', async () => {
    const logged: string[] = [];
    jest.spyOn(Logger.prototype, 'error').mockImplementation((message: unknown) => void logged.push(String(message)));
    proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [laid(2, '08:00:00', '09:00:00'), laid(3, '10:00:00', '11:00:00')] });
    const refusal = (await service.ask(dto, asAdmin).catch((error: unknown) => error)) as { status: number; response: { params: { faults: number } } };
    expect(refusal).toMatchObject({ status: 502 });
    const line = logged.find((entry) => entry.includes('does not hold'))!;
    expect(line).toMatch(/faults=\w+x\d+/);
    // The numbers by kind add up to the faults the 502 reports: a kind counted twice or not at all would not (g700 avs. 4, A13).
    const counted = [...line.slice(line.indexOf('faults=')).matchAll(/\w+x(\d+)/g)].map((match) => Number(match[1]));
    expect(counted.reduce((sum, count) => sum + count, 0)).toBe(refusal.response.params.faults);
    for (const brick of bricks) expect(line).not.toContain(brick.postId);
    jest.restoreAllMocks();
  });

  it('counts a kind that repeats once for each time it does, so that the numbers by kind still add up to the faults (g700 A13, g719 finding 3)', async () => {
    const logged: string[] = [];
    jest.spyOn(Logger.prototype, 'error').mockImplementation((message: unknown) => void logged.push(String(message)));
    // Two bricks of the post that the engine gives no place: the same kind twice.
    const two = [brick(1), brick(2)];
    tray.trayIn.mockResolvedValue({ bricks: two });
    fill.bricksAsked.mockReturnValue(two);
    proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [heldLesson] });
    const refusal = (await service.ask(dto, asAdmin).catch((error: unknown) => error)) as { status: number; response: { params: { faults: number } } };
    expect(refusal).toMatchObject({ status: 502 });
    const line = logged.find((entry) => entry.includes('does not hold'))!;
    const counts = Object.fromEntries([...line.slice(line.indexOf('faults=')).matchAll(/(\w+)x(\d+)/g)].map((match) => [match[1], Number(match[2])]));
    expect(counts['BRICK_WITHOUT_PLACE']).toBe(2);
    expect(Object.values(counts).reduce((sum, count) => sum + count, 0)).toBe(refusal.response.params.faults);
    jest.restoreAllMocks();
  });

  it('is stale, as Ta in is, when the grundschema changed while the engine worked: nothing is proposed of an answer to another week', async () => {
    proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [heldLesson, laid(3, '10:00:00', '11:00:00')] });
    fill.basisOf.mockResolvedValueOnce('basis-1').mockResolvedValueOnce('basis-2');
    await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
  });

  it('gives the judge\'s refusals per brick, and the places it refused are not placed', async () => {
    proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [heldLesson, laid(3, '10:00:00', '11:00:00')] });
    fill.judgeLaid.mockResolvedValue({ placed: [], refused: [{ brick: bricks[0], refusals: [{ reason: 'LUNCH', params: { className: '7A' } }] }] });
    const answer = await service.ask(dto, asAdmin);
    expect(answer.outcome).toBe('LAID');
    expect(answer.placed).toEqual([]);
    expect(answer.refused.map((entry) => [entry.brick.key, entry.refusals[0]!.reason])).toEqual([[keyOf(bricks[0]!), 'LUNCH']]);
  });

  it('records the read of the post of a teacher whose days the judge refused a brick at, and of no one for another no', async () => {
    const recorded = jest.spyOn(accessLog, 'recordRead').mockResolvedValue();
    proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [heldLesson, laid(3, '10:00:00', '11:00:00')] });
    (readSwapData as jest.Mock).mockResolvedValue({ academicYearId: YEAR, schoolId: 's', basis: 'CURRENT', gradeNumbering: 'NIOARIG', lessons: [], lunch: null, postLimited: new Set(['T1', 'T2']) });
    const refusedAt = (reason: string) => fill.judgeLaid.mockResolvedValue({ placed: [], refused: [{ brick: { ...bricks[0]!, teacherId: 'T1', coTeacherId: 'T3' }, refusals: [{ reason, params: {} }] }] });
    refusedAt('TEACHER_DAY_MINUTES');
    await service.ask(dto, asAdmin);
    expect(recorded).not.toHaveBeenCalled();
    refusedAt('TEACHER_DAYS');
    await service.ask(dto, asAdmin);
    // T3 has no post with a limit: nothing of theirs was read.
    expect(recorded.mock.calls.map((call) => [call[1], [...(call[2] as Iterable<string>)]])).toEqual([['EMPLOYMENT', ['T1']]]);
    recorded.mockRestore();
  });

  describe('bricks held where a proposal put them (the question about what the fill left over)', () => {
    const two = [brick(1), brick(2)];
    const hold = [{ key: keyOf(two[0]!), dayOfWeek: 2, startTime: '10:00', roomId: null }];

    beforeEach(() => {
      fill.bricksAsked.mockReturnValue(two);
    });

    it('holds the brick as a lesson that stands and asks about the other: the post sends both places, one pinned, and the answer says which were held', async () => {
      proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [heldLesson, laid(2, '10:00:00', '11:00:00'), laid(4, '09:00:00', '10:00:00')] });
      const answer = await service.ask({ ...dto, hold }, asAdmin);
      const payload = proxy.callAiEngine.mock.calls[0]![1];
      expect(payload.requirements[0]).toMatchObject({ lessonsPerWeek: 3 });
      expect(payload.requirements[0].pinnedLessons).toEqual([
        { dayOfWeek: 1, startTime: '08:00:00', endTime: '09:00:00' },
        { dayOfWeek: 2, startTime: '10:00:00', endTime: '11:00:00' },
        null,
      ]);
      expect(answer).toMatchObject({ outcome: 'LAID', asked: 2, holding: [keyOf(two[0]!)] });
      // Only the brick that was asked about is the engine's; the held one is not placed again.
      expect(answer.placed.map((entry) => entry.key)).toEqual([keyOf(two[1]!)]);
      // The judge is told the held brick stands where it was held.
      expect(fill.judgeLaid.mock.calls[0]![4]).toEqual([{ key: keyOf(two[0]!), dayOfWeek: 2, startMinutes: 600, endMinutes: 660, roomId: null }]);
    });

    it('says no longer held a brick the judge refuses after all: the page takes in what is named as held and no more', async () => {
      proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [heldLesson, laid(2, '10:00:00', '11:00:00'), laid(4, '09:00:00', '10:00:00')] });
      fill.judgeLaid.mockResolvedValueOnce({ placed: [], refused: [{ brick: two[0]!, refusals: [{ reason: 'RAST_BEFORE', params: { className: 'C1', rast: 'Rasten' } }] }] });
      const answer = await service.ask({ ...dto, hold }, asAdmin);
      expect(answer.holding).toEqual([]);
      expect(answer.refused.map((entry) => entry.brick.key)).toEqual([keyOf(two[0]!)]);
    });

    it('names a held brick in the proof by its key, so that the page can say "the lessons the fill laid stand in the way"', async () => {
      const line = { code: 'PLACED_LESSON_IN_THE_WAY_ANY_ROOM', params: { requirement: ANON_POST, day: 2, start: '10:00', end: '11:00' } };
      proxy.callAiEngine.mockResolvedValue({ status: 'INFEASIBLE', lessons: [], conflicts: { summary: 's', summaryCode: 'S', summaryParams: {}, conflicts: [line] } });
      const answer = await service.ask({ ...dto, hold }, asAdmin);
      expect(answer.outcome).toBe('IMPOSSIBLE');
      expect(answer.blockers).toEqual([{ lessonId: null, brickKey: keyOf(two[0]!), studentGroupId: GROUP, subjectId: SUBJECT, dayOfWeek: 2, startMinutes: 600, endMinutes: 660 }]);
    });

    it('lets the judge see a held brick stand for the length it has: a brick of 90 minutes held at 10:00 stands until 11:30 (g570)', async () => {
      const long = brick(1, { minutes: 90 });
      fill.bricksAsked.mockReturnValue([long, brick(2, { minutes: 90 })]);
      tray.trayIn.mockImplementation(async () => ({ bricks: [long, brick(2, { minutes: 90 })] }));
      proxy.prepareSchedule.mockResolvedValue({ ...prepared, payload: { ...prepared.payload, requirements: [{ ...requirement, lessonsPerWeek: 3, minutesPerLesson: 90 }] } });
      proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [{ ...heldLesson, startTime: '08:00:00', endTime: '09:30:00' }, laid(2, '10:00:00', '11:30:00'), laid(3, '10:00:00', '11:30:00')] });
      tx['masterLesson']!['findMany']!.mockResolvedValue([{ ...standing[0]!, endTime: new Date(Date.UTC(1970, 0, 1, 9, 30)) }]);
      await service.ask({ ...dto, hold: [{ key: keyOf(long), dayOfWeek: 2, startTime: '10:00', roomId: null }] }, asAdmin);
      const stood = fill.judgeLaid.mock.calls[0]![4] as Array<{ key: string; dayOfWeek: number; startMinutes: number; endMinutes: number }>;
      expect(stood).toEqual([{ key: keyOf(long), dayOfWeek: 2, startMinutes: 600, endMinutes: 690, roomId: null }]);
    });

    it('is stale when a held brick is not one of the selection, or is named twice: the page read another picture', async () => {
      await expect(service.ask({ ...dto, hold: [{ ...hold[0]!, key: `${POST}|T|60|9` }] }, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
      await expect(service.ask({ ...dto, hold: [hold[0]!, hold[0]!] }, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
      expect(proxy.callAiEngine).not.toHaveBeenCalled();
    });

    it('is stale when the proposal the bricks are held from was made on another grundschema than the one now, before the engine is woken: a held place is a place of that week (g570)', async () => {
      // The proposal's basis is `basis-1`, which is what the tray reads now: the question is asked. Another basis, and a lesson has been laid on the places since.
      proxy.callAiEngine.mockResolvedValue({ status: 'TIMEOUT', lessons: [] });
      await expect(service.ask({ ...dto, hold, basis: 'basis-1'.padEnd(32, '0') }, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_STALE } });
      expect(proxy.callAiEngine).not.toHaveBeenCalled();
      fill.basisOf.mockResolvedValue('0'.repeat(32));
      await expect(service.ask({ ...dto, hold, basis: '0'.repeat(32) }, asAdmin)).resolves.toMatchObject({ outcome: 'UNDECIDED' });
      // No hold, no basis to hold it to: a question about the scope alone has no proposal behind it.
      await expect(service.ask({ ...dto, basis: 'f'.repeat(32) }, asAdmin)).resolves.toMatchObject({ outcome: 'UNDECIDED' });
    });

    it('counts the held bricks against the limit too, since Ta in takes in what was held and what the engine laid together', async () => {
      const many = Array.from({ length: FILL_ASK_MAX_BRICKS + 1 }, (_, index) => brick(index + 1));
      const holdOne = [{ key: keyOf(many[0]!), dayOfWeek: 2, startTime: '10:00', roomId: null }];
      proxy.callAiEngine.mockResolvedValue({ status: 'TIMEOUT', lessons: [] });
      fill.bricksAsked.mockReturnValue(many);
      await expect(service.ask({ ...dto, hold: holdOne }, asAdmin)).rejects.toMatchObject({
        status: 400,
        response: { code: BOARD_FILL_ASK_TOO_MANY, params: { asked: FILL_ASK_MAX_BRICKS + 1, max: FILL_ASK_MAX_BRICKS } },
      });
      expect(proxy.callAiEngine).not.toHaveBeenCalled();
      fill.bricksAsked.mockReturnValue(many.slice(0, FILL_ASK_MAX_BRICKS));
      await expect(service.ask({ ...dto, hold: holdOne }, asAdmin)).resolves.toMatchObject({ outcome: 'UNDECIDED' });
    });
  });

  describe('before the engine is woken', () => {
    it('refuses more bricks than Ta in takes in, with the two figures flat', async () => {
      const many = Array.from({ length: FILL_ASK_MAX_BRICKS + 1 }, (_, index) => brick(index + 1));
      fill.bricksAsked.mockReturnValue(many);
      await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({ status: 400, response: { code: BOARD_FILL_ASK_TOO_MANY, params: { asked: FILL_ASK_MAX_BRICKS + 1, max: FILL_ASK_MAX_BRICKS } } });
      expect(proxy.callAiEngine).not.toHaveBeenCalled();
    });

    it('refuses more bricks NAMED than a question holds before anything is read or held (g697 L-6), with the same two figures, and takes exactly as many', async () => {
      const refs = (count: number) => Array.from({ length: count }, (_, index) => ({ postId: POST, teacherId: '44444444-4444-4444-8444-444444444444', minutes: 60, nth: index + 1 }));
      const asked = { academicYearId: YEAR, scope: 'BRICKS' as const };
      await expect(service.ask({ ...asked, bricks: refs(FILL_ASK_MAX_BRICKS + 1) }, asAdmin)).rejects.toMatchObject({
        status: 400,
        response: { code: BOARD_FILL_ASK_TOO_MANY, params: { asked: FILL_ASK_MAX_BRICKS + 1, max: FILL_ASK_MAX_BRICKS } },
      });
      expect(tx['optimizationJob']!['findFirst']).not.toHaveBeenCalled();
      expect(fill.bricksAsked).not.toHaveBeenCalled();
      // The most it holds goes on to be read, as before.
      fill.bricksAsked.mockReturnValue([]);
      await service.ask({ ...asked, bricks: refs(FILL_ASK_MAX_BRICKS) }, asAdmin).catch(() => undefined);
      expect(fill.bricksAsked).toHaveBeenCalled();
    });

    it('refuses more bricks HELD than a question holds before anything is read, with the same two figures, and lets the most it holds go on to be read (g700 F3)', async () => {
      const held = (count: number) => Array.from({ length: count }, (_, index) => ({ key: `${POST}|44444444-4444-4444-8444-444444444444|60|${index + 1}`, dayOfWeek: 2, startTime: '09:00' }));
      await expect(service.ask({ ...dto, hold: held(FILL_ASK_MAX_BRICKS + 1), basis: 'a1'.repeat(16) }, asAdmin)).rejects.toMatchObject({
        status: 400,
        response: { code: BOARD_FILL_ASK_TOO_MANY, params: { asked: FILL_ASK_MAX_BRICKS + 1, max: FILL_ASK_MAX_BRICKS } },
      });
      expect(tx['optimizationJob']!['findFirst']).not.toHaveBeenCalled();
      expect(fill.bricksAsked).not.toHaveBeenCalled();
      fill.bricksAsked.mockReturnValue([]);
      await service.ask({ ...dto, hold: held(FILL_ASK_MAX_BRICKS), basis: 'a1'.repeat(16) }, asAdmin).catch(() => undefined);
      expect(fill.bricksAsked).toHaveBeenCalled();
    });

    it('reads no list of bricks for a scope that names none: a class asked with a long `bricks` beside it is asked as a class (the guard is the scope BRICKS\'s)', async () => {
      const refs = Array.from({ length: FILL_ASK_MAX_BRICKS + 1 }, (_, index) => ({ postId: POST, teacherId: '44444444-4444-4444-8444-444444444444', minutes: 60, nth: index + 1 }));
      proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [heldLesson, laid(3, '10:00:00', '11:00:00')] });
      await expect(service.ask({ ...dto, bricks: refs }, asAdmin)).resolves.toMatchObject({ outcome: 'LAID', status: 'OPTIMAL' });
    });

    it('refuses a question while Generera runs, and says so', async () => {
      tx['optimizationJob']!['findFirst']!.mockResolvedValue({ id: 'job' });
      await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({ status: 409, response: { code: BOARD_FILL_ASK_BUSY, params: { reason: 'GENERATE' } } });
      expect(proxy.prepareSchedule).not.toHaveBeenCalled();
    });

    it('keeps a lesson that stands as a lock when its post has no place of its length, tells the proxy so, and asks the engine the rest (E7b: not a refusal)', async () => {
      tx['masterLesson']!['findMany']!.mockResolvedValue([{ ...standing[0]!, endTime: new Date(Date.UTC(1970, 0, 1, 8, 45)) }]);
      // With L1 kept the post asks for the two lessons that are left: the brick and one more.
      const demandAfter = { ...requirement, lessonsPerWeek: 2 };
      proxy.prepareSchedule.mockImplementation(async (_tx: unknown, _year: unknown, _user: unknown, options: { alsoKeepLessonIds?: string[] }) =>
        options.alsoKeepLessonIds?.length ? { ...prepared, payload: { ...prepared.payload, requirements: [demandAfter] } } : prepared,
      );
      proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [laid(3, '10:00:00', '11:00:00')] });
      const answer = await service.ask(dto, asAdmin);
      expect(proxy.prepareSchedule.mock.calls.map((call) => call[3])).toEqual([{ requestId: expect.any(String), alsoKeepLessonIds: [] }, { requestId: expect.any(String), alsoKeepLessonIds: ['L1'] }]);
      // The week after the keeping asks the engine for the brick only: its other place is a place nobody asked for, and the answer is read against that.
      const payload = proxy.callAiEngine.mock.calls[0]![1];
      expect(payload.requirements).toEqual([expect.objectContaining({ id: ANON_POST, lessonsPerWeek: 1 })]);
      expect(answer).toMatchObject({ outcome: 'LAID', stats: { fixed: 1, fixedBy: { NO_PLACE: 1 } } });
      expect(answer.placed.map((entry) => entry.dayOfWeek)).toEqual([3]);
    });

    it('counts what it keeps by why, so that the page and the measurements can say it: a lesson of a length the post has no place for, and one that belongs to no post of the week', async () => {
      tx['masterLesson']!['findMany']!.mockResolvedValue([{ ...standing[0]!, endTime: new Date(Date.UTC(1970, 0, 1, 8, 45)) }, { ...standing[0]!, id: 'L2', subjectId: 'a-subject-no-post-has' }]);
      proxy.prepareSchedule.mockImplementation(async (_tx: unknown, _year: unknown, _user: unknown, options: { alsoKeepLessonIds?: string[] }) =>
        options.alsoKeepLessonIds?.length ? { ...prepared, payload: { ...prepared.payload, requirements: [{ ...requirement, lessonsPerWeek: 2 }] } } : prepared,
      );
      proxy.callAiEngine.mockResolvedValue({ status: 'OPTIMAL', lessons: [laid(3, '10:00:00', '11:00:00')] });
      const answer = await service.ask(dto, asAdmin);
      expect(answer.stats).toMatchObject({ fixed: 2, fixedBy: { NO_POST: 1, NO_PLACE: 1 } });
      expect(proxy.prepareSchedule.mock.calls.at(-1)![3].alsoKeepLessonIds.sort()).toEqual(['L1', 'L2']);
    });

    it('keeps every lesson of a post that has more standing than it asks for, in one round: keeping one of them leaves one too many of the rest, all the way down', async () => {
      // Three lessons stand for a post that asks for two. Whichever is kept, the other two are one too many for what is left of the post: only keeping all of them ends it.
      const day = (n: number) => ({ ...standing[0]!, id: `L${n}`, dayOfWeek: n });
      tx['masterLesson']!['findMany']!.mockResolvedValue([day(1), day(2), day(3)]);
      proxy.prepareSchedule.mockImplementation(async (_tx: unknown, _year: unknown, _user: unknown, options: { alsoKeepLessonIds?: string[] }) =>
        options.alsoKeepLessonIds?.length ? { ...prepared, payload: { ...prepared.payload, requirements: [] } } : { ...prepared, payload: { ...prepared.payload, requirements: [{ ...requirement, lessonsPerWeek: 2 }] } },
      );
      const answer = await service.ask(dto, asAdmin);
      expect(proxy.prepareSchedule).toHaveBeenCalledTimes(2);
      expect([...proxy.prepareSchedule.mock.calls[1]![3].alsoKeepLessonIds].sort()).toEqual(['L1', 'L2', 'L3']);
      expect(answer.stats).toMatchObject({ fixed: 3, fixedBy: { MORE_THAN_ASKED: 3 } });
      // The brick belongs to a post the week no longer asks of: it is said so, and the engine is not asked about it.
      expect(answer.notAsked).toHaveLength(1);
      expect(proxy.callAiEngine).not.toHaveBeenCalled();
      // Nothing was put to the engine, so it is not said to have answered OPTIMAL (g570 L-6, the second of its two returns).
      expect(answer).toMatchObject({ outcome: 'LAID', status: 'NOT_ASKED', placed: [] });
    });

    it('says a week that does not settle, naming how many are left, when keeping lessons keeps leaving others over', async () => {
      // Five posts of a lesson each; every round one more post goes out of the week, so the lesson of it has no post, and the rounds never end.
      const ids = ['L1', 'L2', 'L3', 'L4', 'L5'];
      const posts = ids.map((id, index) => ({ id: `post-${index}`, subjectId: `subject-${index}`, studentGroupId: GROUP, recurrence: 'ALL_WEEKS', startDate: null, endDate: null }));
      tx['masterLesson']!['findMany']!.mockResolvedValue(ids.map((id, index) => ({ ...standing[0]!, id, subjectId: `subject-${index}` })));
      proxy.prepareSchedule.mockImplementation(async (_tx: unknown, _year: unknown, _user: unknown, options: { alsoKeepLessonIds?: string[] }) => {
        const kept = options.alsoKeepLessonIds?.length ?? 0;
        // Round r drops post r from the week's requirements: its lesson is then NOT_IN_WEEK, and the next round drops the next.
        const inWeek = posts.filter((_post, index) => index !== kept);
        return {
          ...prepared,
          payload: { ...prepared.payload, requirements: inWeek.map((post) => ({ ...requirement, id: `anon-${post.id}` })) },
          anonMaps: { ...prepared.anonMaps, requirementAnonMap: new Map(posts.map((post) => [post.id, `anon-${post.id}`])) },
          requirementRows: posts,
        };
      });
      await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({ status: 409, response: { code: BOARD_FILL_ASK_CANNOT_HOLD, params: { reason: 'DOES_NOT_SETTLE' } } });
      expect(proxy.prepareSchedule).toHaveBeenCalledTimes(FILL_ASK_KEEP_ROUNDS);
      expect(proxy.callAiEngine).not.toHaveBeenCalled();
    });

    it('says a week the engine would refuse once the lessons are kept, naming the refusal, and asks nothing of the engine', async () => {
      tx['masterLesson']!['findMany']!.mockResolvedValue([{ ...standing[0]!, endTime: new Date(Date.UTC(1970, 0, 1, 8, 45)) }]);
      proxy.prepareSchedule.mockImplementation(async (_tx: unknown, _year: unknown, _user: unknown, options: { alsoKeepLessonIds?: string[] }) =>
        options.alsoKeepLessonIds?.length ? { ready: false as const, requestId: 'r', academicYearId: YEAR, refusalCode: 'BLOCK_PARTLY_LOCKED', refusal: {} } : prepared,
      );
      await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({ status: 409, response: { code: BOARD_FILL_ASK_CANNOT_HOLD, params: { reason: 'REFUSED', refusal: 'BLOCK_PARTLY_LOCKED', lessons: 1 } } });
      expect(proxy.callAiEngine).not.toHaveBeenCalled();
    });

    it('refuses a proposal whose brick has no place of its length in its post, before the engine: a brick cannot be kept as a lesson, it has no row', async () => {
      const two = [brick(1, { minutes: 45 }), brick(2)];
      fill.bricksAsked.mockReturnValue(two);
      // The post's three places are all of 60 minutes: the held brick of 45 has none.
      await expect(service.ask({ ...dto, hold: [{ key: keyOf(two[0]!), dayOfWeek: 2, startTime: '10:00', roomId: null }] }, asAdmin)).rejects.toMatchObject({
        status: 409,
        response: { code: BOARD_FILL_ASK_CANNOT_HOLD, params: { reason: 'PROPOSAL', lessons: 1 } },
      });
      expect(proxy.callAiEngine).not.toHaveBeenCalled();
    });

    describe('the lunch, which the gateway can count before the engine is asked (g557, class-lunch.ts)', () => {
      const lesson = (id: string, group: string, start: number, end: number, over: Record<string, unknown> = {}) => ({
        id, subjectId: 's', subjectName: 'Matematik', studentGroupId: group, groupName: group, teacherId: `t-${id}`, coTeacherId: null, roomId: null, dayOfWeek: 1, startMinutes: start, endMinutes: end,
        recurrence: 'ALL_WEEKS', startDate: null, endDate: null, isLocked: false, isGenerated: true, extraGroupIds: [], studentIds: [], ...over,
      });
      const worldWith = (lessons: Array<ReturnType<typeof lesson>>) => ({
        academicYearId: YEAR, schoolId: 's', basis: 'CURRENT', gradeNumbering: 'NIOARIG', lessons, sittings: [], constraints: [], posts: [], blocks: [], frames: [], holds: [], placementLocks: [], servings: [],
        groups: [{ id: '7A', name: '7A', kind: 'CLASS', halfOfId: null, replacesSubjectId: null, gradeLevel: 7 }],
        rosters: {
          membersByGroup: new Map([['7A', new Set(['p1'])]]),
          groupsByStudent: new Map([['p1', new Set(['7A'])]]),
          homeMembers: [{ id: 'p1', studentGroupId: '7A' }],
          homeClassOf: new Map([['p1', '7A']]),
          gradeOfGroup: new Map([['7A', 7]]),
          halfPairs: [],
          unplacedShare: new Map(),
        },
        // Window 11:00-12:30, a break of 30 minutes.
        lunch: { start: 660, end: 750, minutes: 30 },
      });
      const handLock = lesson('H', '7A', 660, 720, { isLocked: true, isGenerated: false });
      const at1200 = (id = 'L1') => ({ ...standing[0]!, id, startTime: new Date(Date.UTC(1970, 0, 1, 12)), endTime: new Date(Date.UTC(1970, 0, 1, 12, 30)) });

      it('refuses, naming the class, the day and the lessons, when keeping lessons takes a class\'s only break: the engine would refuse the week before it searched', async () => {
        // 7A has a lock 11:00-12:00; the lesson that stands at 12:00-12:30 has no place of its length in its post (the post's are 60 minutes), so it is kept, and with it no break is left.
        tx['masterLesson']!['findMany']!.mockResolvedValue([at1200()]);
        (readSwapData as jest.Mock).mockResolvedValue(worldWith([handLock, lesson('L1', '7A', 720, 750)]));
        proxy.prepareSchedule.mockImplementation(async (_tx: unknown, _year: unknown, _user: unknown, options: { alsoKeepLessonIds?: string[] }) =>
          options.alsoKeepLessonIds?.length ? { ...prepared, payload: { ...prepared.payload, requirements: [{ ...requirement, lessonsPerWeek: 2 }] } } : prepared,
        );
        await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({
          status: 409,
          response: { code: BOARD_FILL_ASK_CANNOT_HOLD, params: { reason: 'LUNCH', className: '7A', dayOfWeek: 1, lessons: 1, named: 'Matematik 7A 12:00–12:30' } },
        });
        expect(proxy.callAiEngine).not.toHaveBeenCalled();
      });

      it('lets the same lesson through when the class keeps a break without it: a lesson kept that leaves the class its break is no refusal', async () => {
        // The lock is 11:00-11:30, so 11:30-12:00 stays free with the lesson at 12:00-12:30 kept.
        tx['masterLesson']!['findMany']!.mockResolvedValue([at1200()]);
        (readSwapData as jest.Mock).mockResolvedValue(worldWith([{ ...handLock, endMinutes: 690 }, lesson('L1', '7A', 720, 750)]));
        proxy.prepareSchedule.mockImplementation(async (_tx: unknown, _year: unknown, _user: unknown, options: { alsoKeepLessonIds?: string[] }) =>
          options.alsoKeepLessonIds?.length ? { ...prepared, payload: { ...prepared.payload, requirements: [{ ...requirement, lessonsPerWeek: 2 }] } } : prepared,
        );
        proxy.callAiEngine.mockResolvedValue({ status: 'TIMEOUT', lessons: [] });
        await expect(service.ask(dto, asAdmin)).resolves.toMatchObject({ outcome: 'UNDECIDED', stats: { fixed: 1 } });
      });

      it('refuses too when keeping a lesson puts a lock on a meal the school placed: the break is there, and the engine refuses the week all the same (LUNCH_PLACEMENT_COLLIDES, g570)', async () => {
        // The lock 11:00-11:30 leaves 11:30-12:00 free, and the school placed the class's meal at 12:00. The lesson that stands at 12:00-12:30 has no place of its length: it is kept, and the meal lies on a lock.
        tx['masterLesson']!['findMany']!.mockResolvedValue([at1200()]);
        (readSwapData as jest.Mock).mockResolvedValue({ ...worldWith([{ ...handLock, endMinutes: 690 }, lesson('L1', '7A', 720, 750)]), sittings: [{ studentGroupId: '7A', dayOfWeek: 1, startMinutes: 720, placed: true, startDate: null, endDate: null }] });
        proxy.prepareSchedule.mockImplementation(async (_tx: unknown, _year: unknown, _user: unknown, options: { alsoKeepLessonIds?: string[] }) =>
          options.alsoKeepLessonIds?.length ? { ...prepared, payload: { ...prepared.payload, requirements: [{ ...requirement, lessonsPerWeek: 2 }] } } : prepared,
        );
        await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({ status: 409, response: { code: BOARD_FILL_ASK_CANNOT_HOLD, params: { reason: 'LUNCH', className: '7A', dayOfWeek: 1 } } });
        expect(proxy.callAiEngine).not.toHaveBeenCalled();
      });

      it('counts a förläggning with a room as the lock it is, no lesson standing for it: a week it takes the last break of is the week\'s own refusal (g568 M-5)', async () => {
        // The lock 11:00-12:00 and a förläggning 12:00-12:30 that nothing is written from: the engine is sent the row, and refuses the week before it searches.
        (readSwapData as jest.Mock).mockResolvedValue({ ...worldWith([handLock]), placementLocks: [{ id: 'row:r', dayOfWeek: 1, startMinutes: 720, endMinutes: 750, groupIds: ['7A'] }] });
        await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({
          status: 409,
          response: { code: BOARD_FILL_ASK_WEEK_REFUSED, params: { refusal: 'LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK', className: '7A', dayOfWeek: 1 } },
        });
        expect(proxy.callAiEngine).not.toHaveBeenCalled();
      });

      it('calls a week the school already leaves a class no break in the week\'s own refusal, as Generera says it, and not the question\'s', async () => {
        // Two hand-made locks, 11:00-12:00 and 12:00-12:30: no break before anything is kept.
        (readSwapData as jest.Mock).mockResolvedValue(worldWith([handLock, lesson('H2', '7A', 720, 750, { isLocked: true, isGenerated: false })]));
        await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({
          status: 409,
          response: { code: BOARD_FILL_ASK_WEEK_REFUSED, params: { refusal: 'LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK', className: '7A', dayOfWeek: 1 } },
        });
        expect(proxy.callAiEngine).not.toHaveBeenCalled();
      });
    });

    it('asks nothing of the engine for bricks the tray cannot lay, and says what it did not ask about', async () => {
      const blocked = brick(1, { cannotPlace: 'BLOCK' });
      fill.bricksAsked.mockReturnValue([blocked]);
      const answer = await service.ask(dto, asAdmin);
      expect(proxy.callAiEngine).not.toHaveBeenCalled();
      expect(answer.left.map((entry) => entry.reason)).toEqual(['BLOCK']);
      expect(answer.placed).toEqual([]);
    });
  });

  describe('one question at a time for a school', () => {
    it('refuses a second question while the first is with the engine, and lets the next one in when it has answered or failed', async () => {
      let release: (value: unknown) => void = () => undefined;
      proxy.callAiEngine.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
      const first = service.ask(dto, asAdmin);
      await new Promise((resolve) => setImmediate(resolve));
      await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({ status: 409, response: { code: BOARD_FILL_ASK_BUSY, params: { reason: 'ANOTHER_QUESTION' } } });
      release({ status: 'TIMEOUT', lessons: [] });
      await first;
      proxy.callAiEngine.mockRejectedValueOnce(new Error('engine down'));
      await expect(service.ask(dto, asAdmin)).rejects.toThrow('engine down');
      proxy.callAiEngine.mockResolvedValueOnce({ status: 'TIMEOUT', lessons: [] });
      await expect(service.ask(dto, asAdmin)).resolves.toMatchObject({ outcome: 'UNDECIDED' });
    });

    it('lets two schools ask at once', async () => {
      let release: (value: unknown) => void = () => undefined;
      proxy.callAiEngine.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
      const first = service.ask(dto, asAdmin);
      await new Promise((resolve) => setImmediate(resolve));
      proxy.callAiEngine.mockResolvedValueOnce({ status: 'TIMEOUT', lessons: [] });
      await expect(service.ask(dto, testUser({ schoolId: '88888888-8888-4888-8888-888888888888' }))).resolves.toMatchObject({ outcome: 'UNDECIDED' });
      release({ status: 'TIMEOUT', lessons: [] });
      await first;
    });
  });

  // Avbryt in the web aborts its request (abortsWhenClientGone): the school's one question must not be held for an answer nobody will read (g711 M1).
  describe('a caller who goes before the answer', () => {
    const tick = () => new Promise((resolve) => setImmediate(resolve));
    /** An engine call that is answered, or refused, when the test says so: the proxy ends an aborted call, the test decides when. */
    const heldCall = () => {
      let answer: (value: unknown) => void = () => undefined;
      let fail: (error: unknown) => void = () => undefined;
      proxy.callAiEngine.mockImplementationOnce(() => new Promise((resolve, reject) => { answer = resolve; fail = reject; }));
      return { answer: (value: unknown) => answer(value), fail: (error: unknown) => fail(error) };
    };

    it('lets go of the school\'s question at once, while the call to the engine is still to end, and hands the engine call the signal', async () => {
      const gone = new AbortController();
      const call = heldCall();
      const first = service.ask(dto, asAdmin, gone.signal);
      const ended = expect(first).rejects.toThrow('engine call ended');
      await tick();
      const options = proxy.callAiEngine.mock.calls[0]![3] as { timeoutMs: number; signal: AbortSignal };
      expect([options.timeoutMs, options.signal.aborted]).toEqual([45_000, false]);
      await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_ASK_BUSY } });

      gone.abort();

      // The engine call's signal is the question's own, which the caller's going aborts.
      expect(options.signal.aborted).toBe(true);
      proxy.callAiEngine.mockResolvedValueOnce({ status: 'TIMEOUT', lessons: [] });
      await expect(service.ask(dto, asAdmin)).resolves.toMatchObject({ outcome: 'UNDECIDED' });
      call.fail(new Error('engine call ended'));
      await ended;
    });

    it('does not let go of the question asked after it when it ends', async () => {
      const gone = new AbortController();
      const firstCall = heldCall();
      const first = service.ask(dto, asAdmin, gone.signal);
      const ended = expect(first).rejects.toThrow('engine call ended');
      await tick();
      gone.abort();
      const secondCall = heldCall();
      const second = service.ask(dto, asAdmin);
      await tick();

      firstCall.fail(new Error('engine call ended'));
      await ended;

      await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_ASK_BUSY } });
      secondCall.answer({ status: 'TIMEOUT', lessons: [] });
      await second;
    });

    const ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const colleague = testUser({ userId: '44444444-4444-4444-8444-444444444444', authId: '55555555-5555-4555-8555-555555555555' });
    const otherSchool = testUser({ schoolId: '88888888-8888-4888-8888-888888888888' });

    /** A question with the id ID on its way at the engine, and what says whether it was let go of. */
    const asked = async (gone?: AbortSignal) => {
      const call = heldCall();
      const first = service.ask(dto, asAdmin, gone, ID);
      const ended = expect(first).rejects.toThrow('engine call ended');
      await tick();
      const { signal } = proxy.callAiEngine.mock.calls[0]![3] as { signal: AbortSignal };
      return { signal, end: async () => { call.fail(new Error('engine call ended')); await ended; } };
    };

    it('lets go of the question Avbryt names, when its own asker names it, and says which road told', async () => {
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const question = await asked();

      service.cancel(ID, asAdmin);

      expect(question.signal.aborted).toBe(true);
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/avbröts av den som frågade \[by=cancel, elapsedMs=\d+\]/));
      proxy.callAiEngine.mockResolvedValueOnce({ status: 'TIMEOUT', lessons: [] });
      await expect(service.ask(dto, asAdmin)).resolves.toMatchObject({ outcome: 'UNDECIDED' });
      await question.end();
      log.mockRestore();
    });

    it('says the connection told when it did', async () => {
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const gone = new AbortController();
      const question = await asked(gone.signal);
      gone.abort();
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/\[by=close, elapsedMs=\d+\]/));
      await question.end();
      log.mockRestore();
    });

    it.each([
      ['another administrator of the school, with the same id', colleague, ID],
      ['its asker with another id', asAdmin, 'cccccccc-0000-4000-8000-000000000000'],
      ['the same user in another school', otherSchool, ID],
    ])('leaves the question alone for %s', async (_who, user, id) => {
      const question = await asked();

      service.cancel(id, user);

      expect(question.signal.aborted).toBe(false);
      await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_ASK_BUSY } });
      await question.end();
    });

    it('takes no question for an Avbryt that got here before it, once, and only the asker\'s own with that id', async () => {
      service.cancel(ID, asAdmin);
      proxy.callAiEngine.mockResolvedValue({ status: 'TIMEOUT', lessons: [] });
      // Another's question with the id, and another id of the asker's, are not the one that was cancelled.
      await expect(service.ask(dto, colleague, undefined, ID)).resolves.toMatchObject({ outcome: 'UNDECIDED' });
      await expect(service.ask(dto, asAdmin, undefined, 'cccccccc-0000-4000-8000-000000000000')).resolves.toMatchObject({ outcome: 'UNDECIDED' });
      tray.trayIn.mockClear();

      await expect(service.ask(dto, asAdmin, undefined, ID)).rejects.toMatchObject({ status: 499 });
      expect(tray.trayIn).not.toHaveBeenCalled();
      await expect(service.ask(dto, asAdmin, undefined, ID)).resolves.toMatchObject({ outcome: 'UNDECIDED' });
    });

    it('forgets an Avbryt that came first after a minute', async () => {
      const now = jest.spyOn(Date, 'now');
      now.mockReturnValue(1_000_000);
      service.cancel(ID, asAdmin);
      now.mockReturnValue(1_000_000 + CANCEL_AHEAD_MS);
      proxy.callAiEngine.mockResolvedValueOnce({ status: 'TIMEOUT', lessons: [] });
      await expect(service.ask(dto, asAdmin, undefined, ID)).resolves.toMatchObject({ outcome: 'UNDECIDED' });
      now.mockRestore();
    });

    it('leaves the question of an older page, which gave no id, alone: no id is the same as none that Avbryt can name', async () => {
      const call = heldCall();
      const first = service.ask(dto, asAdmin);
      const ended = expect(first).rejects.toThrow('engine call ended');
      await tick();
      const { signal } = proxy.callAiEngine.mock.calls[0]![3] as { signal: AbortSignal };

      service.cancel(ID, asAdmin);

      expect(signal.aborted).toBe(false);
      await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_ASK_BUSY } });
      call.fail(new Error('engine call ended'));
      await ended;
    });

    it('names no question for a principal without a user id: two of them are not one user', async () => {
      const nobody = testUser({ userId: undefined as never });
      expect(() => service.cancel(ID, nobody)).toThrow(expect.objectContaining({ status: 403 }));
    });

    it('forgets the Avbryts that came first and were never asked for when the next one comes, so that what it remembers does not grow with the calls', () => {
      const now = jest.spyOn(Date, 'now');
      const ahead = (service as unknown as { cancelledAhead: Map<string, number> }).cancelledAhead;
      now.mockReturnValue(2_000_000);
      for (let n = 0; n < 50; n += 1) service.cancel(`cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`, asAdmin);
      expect(ahead.size).toBe(50);

      now.mockReturnValue(2_000_000 + CANCEL_AHEAD_MS);
      service.cancel(ID, asAdmin);

      expect(ahead.size).toBe(1);
      now.mockRestore();
    });

    it('does not read the week again for a caller who has gone between the rounds of holding it', async () => {
      const gone = new AbortController();
      tray.trayIn.mockImplementationOnce(async () => {
        gone.abort();
        return { bricks };
      });
      await expect(service.ask(dto, asAdmin, gone.signal)).rejects.toMatchObject({ status: 499 });
      expect(proxy.prepareSchedule).not.toHaveBeenCalled();
    });

    it('takes no question and reads nothing for a caller who has already gone', async () => {
      const gone = new AbortController();
      gone.abort();
      await expect(service.ask(dto, asAdmin, gone.signal)).rejects.toMatchObject({ status: 499 });
      expect(tray.trayIn).not.toHaveBeenCalled();
      proxy.callAiEngine.mockResolvedValueOnce({ status: 'TIMEOUT', lessons: [] });
      await expect(service.ask(dto, asAdmin)).resolves.toMatchObject({ outcome: 'UNDECIDED' });
    });

    it('does not ask the engine when the caller goes while the week is read', async () => {
      const gone = new AbortController();
      tray.trayIn.mockImplementationOnce(async () => {
        gone.abort();
        return { bricks };
      });
      await expect(service.ask(dto, asAdmin, gone.signal)).rejects.toMatchObject({ status: 499 });
      expect(proxy.callAiEngine).not.toHaveBeenCalled();
    });

    it('does not judge an answer to nobody', async () => {
      const gone = new AbortController();
      proxy.callAiEngine.mockImplementationOnce(async () => {
        gone.abort();
        return { status: 'OPTIMAL', lessons: [heldLesson, laid(3, '10:00:00', '11:00:00')] };
      });
      await expect(service.ask(dto, asAdmin, gone.signal)).rejects.toMatchObject({ status: 499 });
      expect(fill.judgeLaid).not.toHaveBeenCalled();
    });

    it('says nothing, and lets go of nothing, when the caller goes after its question has ended', async () => {
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const gone = new AbortController();
      proxy.callAiEngine.mockResolvedValueOnce({ status: 'TIMEOUT', lessons: [] });
      await service.ask(dto, asAdmin, gone.signal);
      // Another question for the school is on its way when the first one's connection closes (the answer was written, the close came after).
      const call = heldCall();
      const second = service.ask(dto, asAdmin);
      await tick();
      log.mockClear();

      gone.abort();

      expect(log).not.toHaveBeenCalledWith(expect.stringContaining('avbröts'));
      await expect(service.ask(dto, asAdmin)).rejects.toMatchObject({ response: { code: BOARD_FILL_ASK_BUSY } });
      call.answer({ status: 'TIMEOUT', lessons: [] });
      await second;
      log.mockRestore();
    });
  });
});

describe('the most a question takes is what Ta in takes in', () => {
  it('is no more than Ta in\'s limit: what the engine lays is taken in by Ta in, whose DTO refuses more than FILL_MAX_BRICKS items, so a question of 100 that laid 91 could not be taken in', () => {
    expect(FILL_ASK_MAX_BRICKS).toBeLessThanOrEqual(FILL_MAX_BRICKS);
  });

  it('is a number of its own, the 80 the engine\'s twenty seconds and the judge\'s time are measured for (E7c: FILL_MAX_BRICKS is 160, a question is not), and the page holds the same (board-fill.contract.test.ts)', () => {
    expect(FILL_ASK_MAX_BRICKS).toBe(80);
  });
});
