import { ConflictException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import {
  GENERATE_STALE,
  GenerateStaleAtWrite,
  generateStale,
  grundschemaBeingRewritten,
  lockApplyYearKey,
  lunchDayBusy,
  scheduleBusy,
  lockLunchDays,
  lockYearsOfLessonsForGrundschemaEdit,
  lockYearForCandidateApply,
  lockYearForRegeneration,
  lockYearForSolveStart,
  lockYearMasters,
  SCHEDULE_BUSY,
  SCHEDULE_CANDIDATE_BUSY,
  SCHEDULE_CANDIDATE_STALE,
  scheduleCandidateStale,
} from './regeneration-lock';

const YEAR = '44444444-4444-4444-8444-444444444444';

/** 55P03 as @prisma/adapter-pg hands a lock_timeout over. */
const lockTimeout = () =>
  new Prisma.PrismaClientKnownRequestError('canceling statement due to lock timeout', {
    code: 'P2010',
    clientVersion: '7',
    meta: { driverAdapterError: { cause: { originalCode: '55P03' } } },
  });

/** The SQL text of a tagged-template $executeRaw call, its values as `?`. */
const rawSql = (call: unknown[]): string => (call[0] as readonly string[]).join('?');

const clientWith = (executeRaw: jest.Mock, queryRaw: jest.Mock = jest.fn().mockResolvedValue([])) =>
  ({ $executeRaw: executeRaw, $queryRaw: queryRaw }) as unknown as PrismaClient;

/** The body a ConflictException answers with. */
const bodyOf = (error: unknown): Record<string, unknown> =>
  (error as ConflictException).getResponse() as Record<string, unknown>;

describe('the year’s start lock (Generera’s POST jobs and a candidate start)', () => {
  it('waits at most 5 s for the year’s own key, a different one from the rewrite’s', async () => {
    const executeRaw = jest.fn().mockResolvedValue(0);

    await lockYearForSolveStart(clientWith(executeRaw), YEAR, SCHEDULE_BUSY);

    expect(executeRaw.mock.calls.map(rawSql)).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      "SELECT pg_advisory_xact_lock(hashtext('grundschema-solve-start'), hashtext(?::uuid::text))",
    ]);
    expect(executeRaw.mock.calls[1]!.slice(1)).toEqual([YEAR]);
  });

  it('answers a wait past the 5 s under the code its caller names', async () => {
    const executeRaw = jest.fn().mockResolvedValueOnce(0).mockRejectedValueOnce(lockTimeout());

    const error = await lockYearForSolveStart(clientWith(executeRaw), YEAR, 'CANDIDATES_RUNNING').catch(
      (thrown: unknown) => thrown,
    );

    expect(bodyOf(error)).toMatchObject({ code: 'CANDIDATES_RUNNING' });
  });
});

describe('a block card’s share of its years’ regeneration lock', () => {
  it('reads the years in the lock’s own statement, under the caller’s RLS, and answers a wait past 5 s with SCHEDULE_BUSY', async () => {
    const executeRaw = jest.fn().mockResolvedValue(0);
    await lockYearsOfLessonsForGrundschemaEdit(clientWith(executeRaw), ['l-1', 'l-2']);
    expect(executeRaw.mock.calls.map(rawSql)).toEqual([
      'SELECT app.lock_years_for_grundschema_edit(ARRAY(SELECT DISTINCT "academicYearId" FROM "MasterLessons" WHERE "id" = ANY(?::uuid[])))',
    ]);
    expect(executeRaw.mock.calls[0]!.slice(1)).toEqual([['l-1', 'l-2']]);

    const timedOut = jest.fn().mockRejectedValueOnce(lockTimeout());
    const error = await lockYearsOfLessonsForGrundschemaEdit(clientWith(timedOut), ['l-1']).catch((thrown: unknown) => thrown);
    expect(bodyOf(error)).toMatchObject({ code: SCHEDULE_BUSY });
  });
});

describe('the room and staffing applies’ own year keys', () => {
  it('waits at most 5 s for the key and puts the transaction’s lock_timeout back after it', async () => {
    const executeRaw = jest.fn().mockResolvedValue(0);
    const queryRaw = jest.fn().mockResolvedValue([{ previous: '0' }]);

    await lockApplyYearKey(clientWith(executeRaw, queryRaw), 'room-optimization', YEAR);

    expect(executeRaw.mock.calls.map(rawSql)).toEqual([
      "SELECT set_config('lock_timeout', '5s', true)",
      'SELECT pg_advisory_xact_lock(hashtext(?), hashtext(?::uuid::text))',
      "SELECT set_config('lock_timeout', ?, true)",
    ]);
    expect(executeRaw.mock.calls[1]!.slice(1)).toEqual(['room-optimization', YEAR]);
    expect(executeRaw.mock.calls[2]!.slice(1)).toEqual(['0']);
  });

  it('answers 409 SCHEDULE_BUSY when a schemaförslag apply holds the key past the 5 s', async () => {
    const executeRaw = jest.fn().mockResolvedValueOnce(0).mockRejectedValueOnce(lockTimeout());
    const queryRaw = jest.fn().mockResolvedValue([{ previous: '0' }]);

    const error = await lockApplyYearKey(clientWith(executeRaw, queryRaw), 'staffing-proposal', YEAR).catch(
      (thrown: unknown) => thrown,
    );

    expect(bodyOf(error)).toMatchObject({ code: SCHEDULE_BUSY });
  });
});

describe('the year’s regeneration lock', () => {
  it('waits at most 5 s, then takes the year’s exclusive lock with the year bound as a value', async () => {
    const executeRaw = jest.fn().mockResolvedValue(0);

    await lockYearForRegeneration(clientWith(executeRaw), YEAR);

    expect(executeRaw.mock.calls.map(rawSql)).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      "SELECT pg_advisory_xact_lock(hashtext('grundschema-regenerate'), hashtext(?::uuid::text))",
    ]);
    // A parameter, never text spliced into the statement.
    expect(executeRaw.mock.calls[1]!.slice(1)).toEqual([YEAR]);
  });

  it('answers 409 SCHEDULE_BUSY when another rewrite holds the year past the 5 s', async () => {
    const executeRaw = jest.fn().mockResolvedValueOnce(0).mockRejectedValueOnce(lockTimeout());

    const error = await lockYearForRegeneration(clientWith(executeRaw), YEAR).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ConflictException);
    expect(bodyOf(error)).toMatchObject({ code: SCHEDULE_BUSY });
  });

  it('answers under the code the caller names', async () => {
    const executeRaw = jest.fn().mockResolvedValueOnce(0).mockRejectedValueOnce(lockTimeout());

    const error = await lockYearForRegeneration(clientWith(executeRaw), YEAR, SCHEDULE_CANDIDATE_BUSY).catch(
      (thrown: unknown) => thrown,
    );

    expect(bodyOf(error)).toMatchObject({ code: SCHEDULE_CANDIDATE_BUSY });
  });

  it('passes any other failure on as it is', async () => {
    const broken = new Error('connection reset');
    const executeRaw = jest.fn().mockRejectedValue(broken);

    await expect(lockYearForRegeneration(clientWith(executeRaw), YEAR)).rejects.toBe(broken);
  });

  it('takes an apply’s three locks in one order: regeneration, rooms, staffing', async () => {
    const executeRaw = jest.fn().mockResolvedValue(0);

    await lockYearForCandidateApply(clientWith(executeRaw), YEAR);

    // The order is the deadlock argument: nothing else takes two of these, so
    // two holders always meet them the same way round.
    expect(executeRaw.mock.calls.map(rawSql)).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      "SELECT pg_advisory_xact_lock(hashtext('grundschema-regenerate'), hashtext(?::uuid::text))",
      "SELECT pg_advisory_xact_lock(hashtext('room-optimization'), hashtext(?::uuid::text))",
      "SELECT pg_advisory_xact_lock(hashtext('staffing-proposal'), hashtext(?::uuid::text))",
    ]);
  });

  it('answers an apply that waits out a room or staffing apply with SCHEDULE_CANDIDATE_BUSY', async () => {
    const executeRaw = jest
      .fn()
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0)
      .mockRejectedValueOnce(lockTimeout());

    const error = await lockYearForCandidateApply(clientWith(executeRaw), YEAR).catch((thrown: unknown) => thrown);

    expect(bodyOf(error)).toMatchObject({ code: SCHEDULE_CANDIDATE_BUSY });
  });

  it('locks every master lesson of the year FOR UPDATE, in id order, and hands back their ids', async () => {
    const queryRaw = jest.fn().mockResolvedValue([{ id: 'a' }, { id: 'b' }]);

    const ids = await lockYearMasters(clientWith(jest.fn(), queryRaw), YEAR);

    expect(ids).toEqual(['a', 'b']);
    const statement = queryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(statement.text).toBe(
      'SELECT "id"::text AS "id" FROM "MasterLessons" WHERE "academicYearId" = $1::uuid ORDER BY "id" FOR UPDATE',
    );
    expect(statement.values).toEqual([YEAR]);
  });

  it('answers a row lock held past the 5 s with SCHEDULE_CANDIDATE_BUSY', async () => {
    const queryRaw = jest.fn().mockRejectedValue(lockTimeout());

    const error = await lockYearMasters(clientWith(jest.fn(), queryRaw), YEAR).catch((thrown: unknown) => thrown);

    expect(bodyOf(error)).toMatchObject({ code: SCHEDULE_CANDIDATE_BUSY });
  });

  it('says what changed under a stale candidate, and which refusal the draft now meets', () => {
    expect(bodyOf(scheduleCandidateStale(['preserved', 'draft'], 'BLOCK_PARTLY_LOCKED_SUMMARY'))).toEqual({
      message: expect.any(String),
      code: SCHEDULE_CANDIDATE_STALE,
      changed: ['preserved', 'draft'],
      refusalCode: 'BLOCK_PARTLY_LOCKED_SUMMARY',
      // What reaches the browser: the problem filter forwards flat params only.
      params: { changed: 'preserved,draft', refusalCode: 'BLOCK_PARTLY_LOCKED_SUMMARY' },
    });
    expect(bodyOf(scheduleCandidateStale([]))).toMatchObject({ changed: [], refusalCode: null, params: {} });
  });

  it('names a generate that lost its draft under it', () => {
    expect(generateStale().getStatus()).toBe(409);
    expect(bodyOf(generateStale())).toMatchObject({ code: GENERATE_STALE });
    // The field checks name nothing: the body is what it always was.
    expect(bodyOf(generateStale())).not.toHaveProperty('params');
  });

  it('names the basis parts a generate was refused for, as flat params the problem filter forwards', () => {
    expect(bodyOf(generateStale(['preserved', 'rules']))).toMatchObject({
      code: GENERATE_STALE,
      message: expect.any(String),
      params: { changed: 'preserved,rules' },
    });
    expect(bodyOf(generateStale(['rules']))).toEqual({
      message: expect.any(String),
      code: GENERATE_STALE,
      params: { changed: 'rules' },
    });
  });

  it('names the refusal the school met instead, when the write’s own read of it was refused', () => {
    expect(bodyOf(generateStale([], 'BLOCK_PARTLY_LOCKED_SUMMARY'))).toMatchObject({
      code: GENERATE_STALE,
      params: { refusalCode: 'BLOCK_PARTLY_LOCKED_SUMMARY' },
    });
    expect(bodyOf(generateStale([], 'BLOCK_PARTLY_LOCKED_SUMMARY'))).not.toHaveProperty('params.changed');
    expect(bodyOf(generateStale(['rules'], 'X'))).toMatchObject({ params: { changed: 'rules', refusalCode: 'X' } });
  });

  describe('a refusal by the write’s own read of the school (GenerateStaleAtWrite)', () => {
    it('answers as generateStale does, byte for byte, and is a 409 like it', () => {
      for (const [changed, refusalCode] of [
        [['preserved', 'rules'], null],
        [[], 'BLOCK_PARTLY_LOCKED_SUMMARY'],
        [['rules'], 'X'],
      ] as [string[], string | null][]) {
        const refused = new GenerateStaleAtWrite(changed, refusalCode, []);

        expect(refused).toBeInstanceOf(ConflictException);
        expect(refused.getStatus()).toBe(409);
        expect(refused.getResponse()).toEqual(generateStale(changed, refusalCode).getResponse());
      }
    });

    it('carries the posts its read read, which the rolled-back transaction could not log', () => {
      const refused = new GenerateStaleAtWrite(['rules'], null, ['teacher-a', 'teacher-b']);

      expect(refused.employmentReads).toEqual(['teacher-a', 'teacher-b']);
      // And they are not in what the school is told.
      expect(JSON.stringify(refused.getResponse())).not.toContain('teacher-a');
    });
  });
});

describe('the sentence of a grundschema that is being rewritten (g553)', () => {
  it('names the mass edit among the writers that hold the year (a hand edit that meets one is told so, E5b g544 L-6) and keeps its code', () => {
    const body = bodyOf(grundschemaBeingRewritten()) as { message: string; code: string };
    expect(body.code).toBe(SCHEDULE_BUSY);
    expect(body.message).toContain('en ändring av flera lektioner görs');
    expect(body.message).toContain('ett schemaförslag tillämpas');
    expect(body.message).toContain('Ta in skriver');
    expect(body.message).toContain('Generera sparar');
    expect(body.message).toContain('en version återställs');
  });
});

describe('what holds the grundschema when a write gives up waiting, said flat (g568b L-6)', () => {
  // The web has a sentence for each value, in both languages, and falls back to `message` for one it does not know; the filter forwards only the code and flat params.
  it.each([
    ['another run or write of the year', () => scheduleBusy(), 'RUN'],
    ['another change that holds the lesson or the lunch window’s day', () => lunchDayBusy(), 'LESSON'],
    ['one of the writers of many lessons', () => grundschemaBeingRewritten(), 'EDIT'],
  ])('says by `%s`: params.by is %s', (_what, thrown, by) => {
    const body = bodyOf(thrown()) as { code: string; params: Record<string, unknown> };
    expect(body.code).toBe(SCHEDULE_BUSY);
    expect(body.params).toEqual({ by });
  });

  it('keeps the other busy code of a candidate run, which has its own sentences, and sends the same `by` beside it', () => {
    const body = bodyOf(scheduleBusy(SCHEDULE_CANDIDATE_BUSY)) as { code: string; params: Record<string, unknown> };
    expect(body.code).toBe(SCHEDULE_CANDIDATE_BUSY);
    expect(body.params).toEqual({ by: 'RUN' });
  });
});

describe('the lunch day’s lock (g557 L-3, g568: one statement)', () => {
  it('is ONE statement however many weekdays: the timeout read, set, every lock, and the timeout put back (no separate read, set or restore)', async () => {
    const executeRaw = jest.fn().mockResolvedValue(0);
    const queryRaw = jest.fn().mockResolvedValue([]);

    await lockLunchDays(clientWith(executeRaw, queryRaw), YEAR, [4, 1, 3, 1]);

    expect(executeRaw).toHaveBeenCalledTimes(1);
    expect(queryRaw).not.toHaveBeenCalled();
    const sql = rawSql(executeRaw.mock.calls[0]!);
    expect(sql).toContain("current_setting('lock_timeout')");
    expect(sql).toContain("set_config('lock_timeout', '5s', true)");
    expect(sql).toContain("pg_advisory_xact_lock(hashtext('grundschema-lunch-day')");
    expect(sql).toMatch(/set_config\('lock_timeout', min\(locked\.p\), true\) FROM locked/);
    // the year, and the weekdays once each in ascending order: the one order whoever asks
    expect(executeRaw.mock.calls[0]!.slice(1)).toEqual([[], YEAR, [1, 3, 4]]);
  });

  it('holds the lessons\' rows FOR NO KEY UPDATE in id order after the timeout is set and before the first weekday\'s lock (the order a card\'s move and a swap hold them in)', async () => {
    const executeRaw = jest.fn().mockResolvedValue(0);
    await lockLunchDays(clientWith(executeRaw), YEAR, [1], ['b-lesson', 'a-lesson', 'b-lesson']);
    const sql = rawSql(executeRaw.mock.calls[0]!);
    expect(sql.indexOf("set_config('lock_timeout', '5s', true)")).toBeLessThan(sql.indexOf('FOR NO KEY UPDATE'));
    expect(sql.indexOf('FOR NO KEY UPDATE')).toBeLessThan(sql.indexOf('pg_advisory_xact_lock'));
    expect(sql).toMatch(/ORDER BY m\."id" FOR NO KEY UPDATE/);
    expect(executeRaw.mock.calls[0]!.slice(1)).toEqual([['a-lesson', 'b-lesson'], YEAR, [1]]);
  });

  it('takes the locks in the array\'s order (ORDER BY the ordinal) so that two requests with several weekdays meet them in one order', async () => {
    const executeRaw = jest.fn().mockResolvedValue(0);
    await lockLunchDays(clientWith(executeRaw), YEAR, [5, 2]);
    expect(rawSql(executeRaw.mock.calls[0]!)).toMatch(/WITH ORDINALITY AS d\(day, n\)\s+ORDER BY d\.n/);
  });

  it('asks nothing when there is no weekday', async () => {
    const executeRaw = jest.fn();
    await lockLunchDays(clientWith(executeRaw), YEAR, []);
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it('answers a wait past the 5 s with SCHEDULE_BUSY and a sentence about the lunch window, not about a rewrite of the year, and any other error as it came', async () => {
    const busy = await lockLunchDays(clientWith(jest.fn().mockRejectedValue(lockTimeout())), YEAR, [1]).catch((thrown: unknown) => thrown);
    expect(bodyOf(busy)).toMatchObject({ code: SCHEDULE_BUSY, message: expect.stringContaining('lunchfönstret') });
    // it is said of a wait at a lesson's row as well as at the weekday: the sentence names both (g568b)
    expect(String(bodyOf(busy)['message'])).toContain('lektionen');
    expect(String(bodyOf(busy)['message'])).not.toMatch(/schemaförslag|Generera sparar|version återställs/);
    const boom = new Error('boom');
    await expect(lockLunchDays(clientWith(jest.fn().mockRejectedValue(boom)), YEAR, [1])).rejects.toBe(boom);
  });
});
