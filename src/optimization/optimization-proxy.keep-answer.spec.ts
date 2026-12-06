import { Logger } from '@nestjs/common';
import type { HttpService } from '@nestjs/axios';
import type { ConfigService } from '@nestjs/config';
import { testUser } from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import type { AiEngineScheduleResponse } from './interfaces/ai-engine-payload.interface';
import { OptimizationProxyService, storedLessonsOfAnswer, type KeptAnswer } from './optimization-proxy.service';

/*
 * E9 (omgång 15, beslutet ~06:55): the engine's answer is kept in the run's row before the write that can fail (keepAnswer). What is kept, and what is not, is held here at the unit;
 * the database, the killed write and the written answer are scripts/test/probe-motorns-svar.ts.
 */

const YEAR = '44444444-4444-4444-8444-444444444444';
const REAL_REQ = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ANON_REQ = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const REAL_ROOM = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const ANON_ROOM = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const JOB = '99999999-9999-4999-8999-999999999999';
const BASIS_PARTS = { requirements: 'r', preserved: 'p', draft: 'd', rooms: 'o', rules: 'u', rosters: 's' };

const response = (over: Partial<AiEngineScheduleResponse> = {}): AiEngineScheduleResponse =>
  ({
    requestId: 'x',
    status: 'OPTIMAL',
    lessons: [{ requirementId: ANON_REQ, roomId: ANON_ROOM, dayOfWeek: 2, startTime: '08:00:00', endTime: '09:00:00' }],
    conflicts: null,
    ...over,
  }) as AiEngineScheduleResponse;

const prepared = (): never =>
  ({
    academicYearId: YEAR,
    demand: [{ requirementId: REAL_REQ, lessonsPerWeek: 1 }],
    requirementRows: [{ id: REAL_REQ }],
    mirrors: [],
    splitLessons: undefined,
    basis: 'basis-hash',
    basisParts: BASIS_PARTS,
  }) as never;

const anonMaps = (): never => ({ requirementAnonMap: new Map([[REAL_REQ, ANON_REQ]]), roomAnonMap: new Map([[REAL_ROOM, ANON_ROOM]]) }) as never;

describe('OptimizationProxyService.keepAnswer: the engine\'s answer is kept before the write', () => {
  let executed: Array<{ strings: string[]; values: unknown[] }>;
  let withRls: jest.Mock;
  let service: OptimizationProxyService;
  let warn: jest.SpyInstance;
  const keep = (over: Partial<AiEngineScheduleResponse> = {}, lunches: never = null as never) =>
    (service as unknown as { keepAnswer: (...args: unknown[]) => Promise<void> }).keepAnswer(testUser(), JOB, prepared(), response(over), anonMaps(), lunches);

  beforeEach(() => {
    executed = [];
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ mode: 'DRAFT' }]),
      $executeRaw: jest.fn(async (sql: { strings: string[]; values: unknown[] }) => {
        executed.push(sql);
        return 1;
      }),
    };
    withRls = jest.fn(async (_user: unknown, fn: (tx: unknown) => Promise<unknown>) => fn(tx));
    service = new OptimizationProxyService({ withRls } as unknown as PrismaService, { post: jest.fn() } as unknown as HttpService, { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 1000 }) } as unknown as ConfigService);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('stores the lessons in real ids as a candidate stores them, with the mode, the basis and its parts, in one statement of the run\'s own row', async () => {
    await keep({}, [{ studentGroupId: 'g', dayOfWeek: 1, startTime: '11:30:00', endTime: '12:00:00' }] as never);
    expect(withRls).toHaveBeenCalledTimes(1);
    expect(executed).toHaveLength(1);
    expect(executed[0]!.strings.join('?')).toMatch(/UPDATE "OptimizationJobs" SET "answer" = \?::jsonb, "answerStoredAt" = now\(\)\s+WHERE "id" = \?::uuid\s*$/);
    const answer = JSON.parse(executed[0]!.values[0] as string) as KeptAnswer;
    expect(answer).toEqual({
      version: 1,
      academicYearId: YEAR,
      mode: 'DRAFT',
      solverStatus: 'OPTIMAL',
      lessons: [{ requirementId: REAL_REQ, roomId: REAL_ROOM, dayOfWeek: 2, startTime: '08:00', endTime: '09:00' }],
      lunches: [{ studentGroupId: 'g', dayOfWeek: 1, startTime: '11:30:00', endTime: '12:00:00' }],
      basis: 'basis-hash',
      basisParts: BASIS_PARTS,
      // What the run's row says it generated: the lessons the engine placed (g635b).
      lessonsGenerated: 1,
    });
    expect(executed[0]!.values[1]).toBe(JOB);
  });

  it('keeps what the run did with its start beside the answer, and nothing of a start when the run asked for none (g635 F1)', async () => {
    const startedFrom = { source: 'VERSION', versionName: 'Höstterminen', engine: 'USED', offered: 3, used: 3, held: 2, moved: 1, laid: 0, dropped: {} };
    await (service as unknown as { keepAnswer: (...args: unknown[]) => Promise<void> }).keepAnswer(testUser(), JOB, prepared(), response(), anonMaps(), null, startedFrom);
    await keep();
    expect(executed).toHaveLength(2);
    expect((JSON.parse(executed[0]!.values[0] as string) as KeptAnswer).startedFrom).toEqual(startedFrom);
    expect(JSON.parse(executed[1]!.values[0] as string)).not.toHaveProperty('startedFrom');
  });

  it('keeps nothing of a verdict that yields no lessons (INFEASIBLE, TIMEOUT) or of an answer with none, and does not so much as try', async () => {
    for (const over of [{ status: 'INFEASIBLE' as const }, { status: 'TIMEOUT' as const }, { lessons: [] }]) {
      await keep(over);
    }
    expect(withRls).not.toHaveBeenCalled();
    expect(executed).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps nothing the write\'s own guard would refuse: a lesson of a requirement that was not sent, or one lesson too few', async () => {
    await keep({ lessons: [{ requirementId: 'not-sent', roomId: null, dayOfWeek: 1, startTime: '08:00:00', endTime: '09:00:00' }] as never });
    await keep({ lessons: [...response().lessons, { requirementId: ANON_REQ, roomId: null, dayOfWeek: 3, startTime: '08:00:00', endTime: '09:00:00' }] as never });
    expect(withRls).not.toHaveBeenCalled();
    expect(executed).toEqual([]);
  });

  it('is best effort: a store that fails is said in the log by its name, and the run goes on to its write', async () => {
    withRls.mockRejectedValueOnce(Object.assign(new Error('connection with a secret in its text'), { name: 'PrismaClientKnownRequestError' }));
    await expect(keep()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    const said = String(warn.mock.calls[0]![0]);
    expect(said).toContain('PrismaClientKnownRequestError');
    expect(said).not.toContain('secret');
  });
});

describe('storedLessonsOfAnswer: a candidate\'s form', () => {
  it('cuts the clocks to hours and minutes and adds a teacher only where the post has its own', () => {
    expect(
      storedLessonsOfAnswer([
        { requirementId: 'a', roomId: null, dayOfWeek: 1, startTime: '08:00:00', endTime: '08:45:00' },
        { requirementId: 'b', roomId: 'r', dayOfWeek: 2, startTime: '09:10', endTime: '10:00', teacherId: 't' },
      ] as never),
    ).toEqual([
      { requirementId: 'a', roomId: null, dayOfWeek: 1, startTime: '08:00', endTime: '08:45' },
      { requirementId: 'b', roomId: 'r', dayOfWeek: 2, startTime: '09:10', endTime: '10:00', teacherId: 't' },
    ]);
  });
});
