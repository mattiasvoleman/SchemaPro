import type { PrismaClient } from '@prisma/client';
import { testUser } from '../../test/utils/prisma-mock';
import { pgAdapterSettings } from './pool-config';
import { CONNECTION_WAIT_MS, PrismaService } from './prisma.service';

const AUTH_ID = '11111111-1111-4111-8111-111111111111';
const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';

/**
 * The wrappers are pure plumbing around `this.$transaction`, so the spec
 * builds the service without running the PrismaClient constructor (which
 * builds the pg driver adapter from DATABASE_URL) and stubs $transaction
 * to hand the callback a fake tx. What matters — and what these tests pin —
 * is WHICH session variables each wrapper injects and with WHAT values,
 * because those settings are the entire tenancy model.
 *
 * The constructor has its own block at the end. It needs no database either:
 * pg opens nothing until the first query.
 */
describe('PrismaService', () => {
  let service: PrismaService;
  let executeRaw: jest.Mock;
  let transaction: jest.Mock;
  let tx: { $executeRaw: jest.Mock };

  /** Reconstructs the SQL text of a tagged-template $executeRaw call. */
  const rawSql = (call: unknown[]): string =>
    (call[0] as readonly string[]).join('?');
  /** The interpolated values of a tagged-template $executeRaw call. */
  const rawValues = (call: unknown[]): unknown[] => call.slice(1);

  beforeEach(() => {
    executeRaw = jest.fn().mockResolvedValue(0);
    tx = { $executeRaw: executeRaw };
    transaction = jest.fn((fn: (client: PrismaClient) => Promise<unknown>) =>
      fn(tx as unknown as PrismaClient),
    );
    service = Object.create(PrismaService.prototype) as PrismaService;
    Object.assign(service, { $transaction: transaction });
  });

  describe('withRls', () => {
    it('runs the callback on the transaction client and returns its result', async () => {
      const fn = jest.fn().mockResolvedValue('result');

      await expect(service.withRls(testUser(), fn)).resolves.toBe('result');
      expect(fn).toHaveBeenCalledWith(tx);
    });

    it('injects both JWT claim styles before the callback runs', async () => {
      let executeRawCallsWhenFnRan = -1;
      const fn = jest.fn().mockImplementation(() => {
        executeRawCallsWhenFnRan = executeRaw.mock.calls.length;
        return Promise.resolve(null);
      });

      await service.withRls(testUser({ authId: AUTH_ID }), fn);

      expect(executeRaw).toHaveBeenCalledTimes(1);
      expect(executeRawCallsWhenFnRan).toBe(1);

      const call = executeRaw.mock.calls[0] as unknown[];
      const sql = rawSql(call);
      expect(sql).toContain(`set_config('request.jwt.claims'`);
      expect(sql).toContain(`set_config('request.jwt.claim.sub'`);
      expect(sql).toContain(`set_config('request.jwt.claim.role'`);

      const [claims, sub, role] = rawValues(call);
      expect(sub).toBe(AUTH_ID);
      expect(role).toBe('authenticated');
      expect(JSON.parse(claims as string)).toEqual({
        sub: AUTH_ID,
        role: 'authenticated',
      });
    });

    it("names the principal's own school to the database in the same statement (Flera skolor per inloggning)", async () => {
      await service.withRls(testUser({ authId: AUTH_ID, schoolId: SCHOOL_ID }), () => Promise.resolve(null));

      const call = executeRaw.mock.calls[0] as unknown[];
      expect(rawSql(call)).toContain(`set_config('app.chosen_school_id'`);
      expect(rawValues(call)[3]).toBe(SCHOOL_ID);
    });

    it("names no school for a principal without one, rather than the last request's", async () => {
      await service.withRls(testUser({ schoolId: undefined }), () => Promise.resolve(null));

      expect(rawValues(executeRaw.mock.calls[0] as unknown[])[3]).toBe('');
    });

    it("carries the access-token hook's closed schools inside the claims, and nothing when there are none", async () => {
      const closed = { '44444444-4444-4444-8444-444444444444': 'sso_required' };
      await service.withRls(testUser({ authId: AUTH_ID, closedSchools: closed }), () => Promise.resolve(null));
      await service.withRls(testUser({ authId: AUTH_ID }), () => Promise.resolve(null));

      expect(JSON.parse(rawValues(executeRaw.mock.calls[0] as unknown[])[0] as string)).toEqual({
        sub: AUTH_ID,
        role: 'authenticated',
        rastra_closed_schools: closed,
      });
      expect(JSON.parse(rawValues(executeRaw.mock.calls[1] as unknown[])[0] as string)).not.toHaveProperty(
        'rastra_closed_schools',
      );
    });

    it('sets the PostgreSQL role claim to the literal "authenticated", never the app role', async () => {
      // auth.role() distinguishes anon/authenticated at the DB level; the
      // application role (testUser's default is SCHOOL_ADMIN) must not leak
      // into it.
      await service.withRls(testUser(), () => Promise.resolve(null));

      const values = rawValues(executeRaw.mock.calls[0] as unknown[]);
      expect(values).not.toContain('SCHOOL_ADMIN');
      expect(values[2]).toBe('authenticated');
    });

    describe('the transaction\'s time given to the database\'s statement_timeout', () => {
      it('is in the statement that sets the session: no statement of its own, and the transaction\'s time as the value', async () => {
        await service.withRls(testUser(), () => Promise.resolve(null));

        expect(executeRaw).toHaveBeenCalledTimes(1);
        const call = executeRaw.mock.calls[0] as unknown[];
        expect(rawSql(call)).toContain(`set_config('statement_timeout'`);
        // The last value: after the claims, the role, the sub and the chosen school.
        expect(rawValues(call)[4]).toBe(15_000);
      });

      it('is the route\'s own time where it asked for one (publication, Generera, a mass edit)', async () => {
        await service.withRls(testUser(), () => Promise.resolve(null), { timeoutMs: 120_000 });
        await service.withRls(testUser(), () => Promise.resolve(null), { timeoutMs: 60_000 });

        expect(rawValues(executeRaw.mock.calls[0] as unknown[])[4]).toBe(120_000);
        expect(rawValues(executeRaw.mock.calls[1] as unknown[])[4]).toBe(60_000);
      });

      it('never rises above what the database itself allows (its gate), 0 being no gate: the lower of the two, read in the same statement', async () => {
        await service.withRls(testUser(), () => Promise.resolve(null));

        const sql = rawSql(executeRaw.mock.calls[0] as unknown[]);
        expect(sql).toContain(`current_setting('statement_timeout')`);
        expect(sql).toContain('WHEN gate.ms = 0 THEN');
        expect(sql).toContain('LEAST(gate.ms, gate.own)');
      });

      it('reads the gate from the session\'s own setting and not from pg_settings, which builds a row for every one of the database\'s settings at each call', async () => {
        await service.withRls(testUser(), () => Promise.resolve(null));

        expect(rawSql(executeRaw.mock.calls[0] as unknown[])).not.toContain('pg_settings');
      });

      it('leaves the setting as the session holds it where it cannot read it, and fails nothing for it', async () => {
        await service.withRls(testUser(), () => Promise.resolve(null));

        const sql = rawSql(executeRaw.mock.calls[0] as unknown[]);
        // The cast to an interval is only made for a text of the shapes the database shows a time in; any other keeps the shown text as it is.
        expect(sql).toMatch(/WHEN current_setting\('statement_timeout'\) ~ '\^\(0\|\[0-9\]\+\(ms\|s\|min\|h\|d\)\)\$'\s+THEN/);
        expect(sql).toContain('WHEN gate.ms IS NULL THEN gate.shown');
      });

      it('is local to the transaction (set_config with is_local true), so it does not follow the connection to the next transaction', async () => {
        await service.withRls(testUser(), () => Promise.resolve(null));

        const sql = rawSql(executeRaw.mock.calls[0] as unknown[]);
        expect(sql).toMatch(/set_config\('statement_timeout',[\s\S]*END, true\)/);
      });

      it.each([
        [1500.5, 1501],
        [14_999.000001, 15_000],
        [3_000_000_000, 2_147_483_647],
        [Number.MAX_SAFE_INTEGER, 2_147_483_647],
      ])('gives the database whole milliseconds within its range for a time of %p (a fractional one is a 22P02 that would fail the request): %p', async (timeoutMs, sent) => {
        await service.withRls(testUser(), () => Promise.resolve(null), { timeoutMs });

        expect(rawValues(executeRaw.mock.calls[0] as unknown[])[4]).toBe(sent);
      });

      it.each([[Number.NaN], [0], [-5], [Number.POSITIVE_INFINITY]])('sets no statement_timeout for a time of %p, and still sets the claims', async (timeoutMs) => {
        await service.withRls(testUser(), () => Promise.resolve(null), { timeoutMs }).catch(() => undefined);

        const sql = rawSql(executeRaw.mock.calls[0] as unknown[]);
        expect(sql).toContain(`set_config('request.jwt.claims'`);
        expect(sql).not.toContain('statement_timeout');
      });
    });

    it('defaults the transaction timeout to 15s', async () => {
      await service.withRls(testUser(), () => Promise.resolve(null));

      expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
        maxWait: 10_000,
        timeout: 15_000,
      });
    });

    it('honors a caller-supplied timeout', async () => {
      await service.withRls(testUser(), () => Promise.resolve(null), {
        timeoutMs: 120_000,
      });

      expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
        maxWait: 10_000,
        timeout: 120_000,
      });
    });

    it('propagates a callback rejection', async () => {
      const boom = new Error('boom');

      await expect(
        service.withRls(testUser(), () => Promise.reject(boom)),
      ).rejects.toBe(boom);
    });
  });

  describe('withVerifiedSubject', () => {
    // A batch transaction takes its statements unexecuted, so the fakes are
    // markers the $transaction stub receives in order, and the stub answers
    // with one result per statement.
    let clientExecuteRaw: jest.Mock;

    beforeEach(() => {
      clientExecuteRaw = jest.fn().mockReturnValue('claims-statement');
      transaction.mockImplementation(() => Promise.resolve([0, 'profile']));
      Object.assign(service, { $executeRaw: clientExecuteRaw });
    });

    const lookup = () => 'lookup-statement' as never;

    it('sends the claims and the lookup as one batch, claims first', async () => {
      const query = jest.fn(lookup);

      await expect(service.withVerifiedSubject(AUTH_ID, query)).resolves.toBe(
        'profile',
      );

      expect(query).toHaveBeenCalledWith(service);
      expect(transaction).toHaveBeenCalledTimes(1);
      expect(transaction).toHaveBeenCalledWith(
        ['claims-statement', 'lookup-statement'],
        { maxWait: 10_000, timeout: 15_000 },
      );
    });

    it('gives the batch Prisma 5’s pool wait and withRls’s timeout, not Prisma 7’s 2 s and 5 s', async () => {
      // Every authenticated request goes through here. Left to the client's
      // defaults, a pool busy for two seconds would start refusing logins.
      await service.withVerifiedSubject(AUTH_ID, lookup);

      const [, options] = transaction.mock.calls[0] as unknown[];
      expect(options).toEqual({ maxWait: 10_000, timeout: 15_000 });
    });

    it('injects the verified subject as the sub claim', async () => {
      await service.withVerifiedSubject(AUTH_ID, lookup);

      expect(clientExecuteRaw).toHaveBeenCalledTimes(1);
      const call = clientExecuteRaw.mock.calls[0] as unknown[];
      expect(rawSql(call)).toContain(`set_config('request.jwt.claim.sub'`);
      const [claims, sub, role] = rawValues(call);
      expect(sub).toBe(AUTH_ID);
      expect(role).toBe('authenticated');
      expect(JSON.parse(claims as string)).toEqual({
        sub: AUTH_ID,
        role: 'authenticated',
      });
    });
  });

  describe('queryWithRls', () => {
    let clientExecuteRaw: jest.Mock;

    beforeEach(() => {
      clientExecuteRaw = jest.fn().mockReturnValue('claims-statement');
      transaction.mockImplementation(() => Promise.resolve([0, ['a job']]));
      Object.assign(service, { $executeRaw: clientExecuteRaw });
    });

    it('sends the caller’s claims and the statement as one batch, claims first', async () => {
      const query = jest.fn(() => 'list-statement' as never);

      await expect(
        service.queryWithRls(testUser({ authId: AUTH_ID }), query),
      ).resolves.toEqual(['a job']);

      expect(query).toHaveBeenCalledWith(service);
      expect(transaction).toHaveBeenCalledWith(
        ['claims-statement', 'list-statement'],
        { maxWait: 10_000, timeout: 15_000 },
      );

      const [claims, sub, role] = rawValues(
        clientExecuteRaw.mock.calls[0] as unknown[],
      );
      expect(sub).toBe(AUTH_ID);
      expect(role).toBe('authenticated');
      expect(JSON.parse(claims as string)).toEqual({
        sub: AUTH_ID,
        role: 'authenticated',
      });
    });
  });

  describe('withServiceKeyLookup', () => {
    it('enables only the narrow key-lookup switch, no tenant or subject', async () => {
      const fn = jest.fn().mockResolvedValue('school');

      await expect(service.withServiceKeyLookup(fn)).resolves.toBe('school');
      expect(fn).toHaveBeenCalledWith(tx);

      expect(executeRaw).toHaveBeenCalledTimes(1);
      const call = executeRaw.mock.calls[0] as unknown[];
      expect(rawSql(call)).toContain(
        `set_config('app.service_key_lookup', 'on', true)`,
      );
      // No interpolated values: nothing caller-controlled reaches the setting.
      expect(rawValues(call)).toEqual([]);
      // No timeout of its own — Prisma's default applies — but the wait for a connection is stated.
      expect(transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 10_000 });
    });
  });

  describe('withServicePrincipal', () => {
    it('scopes the transaction to the integration key’s school', async () => {
      const fn = jest.fn().mockResolvedValue(42);

      await expect(service.withServicePrincipal(SCHOOL_ID, fn)).resolves.toBe(42);
      expect(fn).toHaveBeenCalledWith(tx);

      const call = executeRaw.mock.calls[0] as unknown[];
      expect(rawSql(call)).toContain(`set_config('app.service_school_id'`);
      expect(rawValues(call)).toEqual([SCHOOL_ID]);
    });

    it('defaults the transaction timeout to 30s and honors an override', async () => {
      await service.withServicePrincipal(SCHOOL_ID, () => Promise.resolve(null));
      expect(transaction).toHaveBeenLastCalledWith(expect.any(Function), {
        maxWait: 10_000,
        timeout: 30_000,
      });

      await service.withServicePrincipal(
        SCHOOL_ID,
        () => Promise.resolve(null),
        { timeoutMs: 5_000 },
      );
      expect(transaction).toHaveBeenLastCalledWith(expect.any(Function), {
        maxWait: 10_000,
        timeout: 5_000,
      });
    });
  });

  describe('withSystemTransaction', () => {
    it('opens a plain transaction and sets no claim, only the zone', async () => {
      // Documented foot-gun: with no claims set, every RLS predicate is false
      // and queries return zero rows. The wrapper must not sneak any claim in.
      const fn = jest.fn().mockResolvedValue('rows');

      await expect(service.withSystemTransaction(fn)).resolves.toBe('rows');

      expect(fn).toHaveBeenCalledWith(tx);
      expect(executeRaw).toHaveBeenCalledTimes(1);
      expect(rawSql(executeRaw.mock.calls[0] as unknown[])).toBe("SELECT set_config('TimeZone', 'UTC', true)");
      expect(transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 10_000 });
    });
  });

  describe('after the commit', () => {
    const turn = () => new Promise((resolve) => setImmediate(resolve));

    it('runs a withRls transaction’s hooks after it resolves, on a later turn, in order', async () => {
      const order: string[] = [];
      await service.withRls(testUser(), async (client) => {
        expect(service.onCommit(client, async () => void order.push('first'))).toBe(true);
        service.onCommit(client, async () => void order.push('second'));
        order.push('body');
        return null;
      });
      order.push('resolved');
      expect(order).toEqual(['body', 'resolved']);
      await turn();
      await turn();
      expect(order).toEqual(['body', 'resolved', 'first', 'second']);
    });

    it('drops the hooks of a transaction that rolls back', async () => {
      const hook = jest.fn().mockResolvedValue(undefined);
      await expect(
        service.withRls(testUser(), async (client) => {
          service.onCommit(client, hook);
          throw new Error('rolled back');
        }),
      ).rejects.toThrow('rolled back');
      await turn();
      expect(hook).not.toHaveBeenCalled();
    });

    it('swallows a failing hook, sync or async, and still runs the next', async () => {
      const next = jest.fn().mockResolvedValue(undefined);
      await service.withRls(testUser(), async (client) => {
        service.onCommit(client, () => {
          throw new TypeError('sync');
        });
        service.onCommit(client, () => Promise.reject(new RangeError('async')));
        service.onCommit(client, next);
        return null;
      });
      await turn();
      await turn();
      expect(next).toHaveBeenCalledTimes(1);
    });

    it('answers false, and keeps nothing, for a client withRls did not open', async () => {
      const hook = jest.fn();
      expect(service.onCommit(tx as unknown as PrismaClient, hook)).toBe(false);
      expect(service.commitLocal(tx as unknown as PrismaClient, {}, () => 1)).toBeUndefined();
      await service.withServicePrincipal(SCHOOL_ID, async (client) => {
        expect(service.onCommit(client, hook)).toBe(false);
        return null;
      });
      await turn();
      expect(hook).not.toHaveBeenCalled();
    });

    it('keeps state per transaction under a key, made once', async () => {
      const key = {};
      const init = jest.fn(() => ['made']);
      await service.withRls(testUser(), async (client) => {
        const first = service.commitLocal(client, key, init);
        const second = service.commitLocal(client, key, init);
        expect(first).toBe(second);
        return null;
      });
      // A second transaction (a fresh client) starts over.
      const other = { $executeRaw: jest.fn().mockResolvedValue(0) };
      transaction.mockImplementationOnce((fn: (client: PrismaClient) => Promise<unknown>) => fn(other as unknown as PrismaClient));
      await service.withRls(testUser(), async (client) => {
        service.commitLocal(client, key, init);
        return null;
      });
      expect(init).toHaveBeenCalledTimes(2);
    });
  });

  describe('withDeliveryService', () => {
    it('sets no principal, a 5 s statement timeout, and a 10 s transaction', async () => {
      const fn = jest.fn().mockResolvedValue('done');
      await expect(service.withDeliveryService(fn)).resolves.toBe('done');
      expect(fn).toHaveBeenCalledWith(tx);
      expect(executeRaw).toHaveBeenCalledTimes(1);
      expect(rawSql(executeRaw.mock.calls[0])).toBe("SELECT set_config('statement_timeout', '5s', true), set_config('TimeZone', 'UTC', true)");
      expect(transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 10_000, timeout: 10_000 });
    });
  });

  describe('withPublicViewer', () => {
    it('sets no principal, a 2 s statement timeout and no JIT, both sent before anything is read, and a 5 s transaction', async () => {
      // A server with JIT on compiles the door's function, which takes a second of the two it has. CI's database has it off, as production does, so no run against
      // a database can be relied on to see the line go: with it taken out and JIT forced, the viewer's own e2e fell on Postgres 17 (g593) and passed on 16, which CI runs.
      // Prisma's raw queries are lazy: a statement is sent when it is awaited, not when the call is made, so a line that lost its `await` is never sent (measured: SHOW jit
      // answered `on` after it), and a mock that records the call alone says it was. Here a statement counts as sent when something awaits it.
      const sent: string[] = [];
      executeRaw.mockImplementation((...call: unknown[]) => ({
        then: (resolve: (rows: number) => unknown, reject: (reason: unknown) => unknown) => {
          sent.push(rawSql(call));
          return Promise.resolve(0).then(resolve, reject);
        },
      }));
      const before: string[] = [];
      const fn = jest.fn(async () => {
        before.push(...sent);
        return 'document';
      });
      await expect(service.withPublicViewer(fn)).resolves.toBe('document');
      expect(fn).toHaveBeenCalledWith(tx);
      // In either order (nothing depends on it), and no third: a statement that names a principal is what this door must never send.
      expect([...before].sort()).toEqual(["SELECT set_config('statement_timeout', '2s', true), set_config('TimeZone', 'UTC', true)", "SET LOCAL jit = off"]);
      expect(executeRaw).toHaveBeenCalledTimes(2);
      expect(transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 5_000, timeout: 5_000 });
    });
  });

  /**
   * A transaction that finds no free connection in `maxWait` is refused with P2028, and Prisma's
   * default wait is 2 s. A Generera's or a Kontrollera veckan's fetch holds one connection for
   * some forty round trips, so with a pool of one every other request and every job's tick that
   * came in meanwhile was refused (2026-11-23). Every door states the wait, so that none is left
   * with the default.
   */
  describe('the wait for a connection', () => {
    const doors: Array<[string, (service: PrismaService) => Promise<unknown>, number | undefined, number]> = [
      ['withRls', (s) => s.withRls(testUser(), () => Promise.resolve(null)), 15_000, 10_000],
      ['withDeliveryService', (s) => s.withDeliveryService(() => Promise.resolve(null)), 10_000, 10_000],
      ['withServiceKeyLookup', (s) => s.withServiceKeyLookup(() => Promise.resolve(null)), undefined, 10_000],
      ['withServicePrincipal', (s) => s.withServicePrincipal(SCHOOL_ID, () => Promise.resolve(null)), 30_000, 10_000],
      [
        'withHuvudmanKeyPrincipal',
        (s) => s.withHuvudmanKeyPrincipal(AUTH_ID, SCHOOL_ID, () => Promise.resolve(null)),
        30_000,
        10_000,
      ],
      ['withHuvudmanKey', (s) => s.withHuvudmanKey(AUTH_ID, () => Promise.resolve(null)), undefined, 10_000],
      ['withSyncPrincipal', (s) => s.withSyncPrincipal(SCHOOL_ID, () => Promise.resolve(null)), 30_000, 10_000],
      // The one door for callers nobody signed in for: it refuses sooner, as its own transaction does.
      ['withPublicViewer', (s) => s.withPublicViewer(() => Promise.resolve(null)), 5_000, 5_000],
      ['withSystemTransaction', (s) => s.withSystemTransaction(() => Promise.resolve(null)), undefined, 10_000],
    ];

    it.each(doors)('%s states how long it waits, and leaves its timeout as it was', async (_name, open, timeout, maxWait) => {
      await open(service);

      expect(transaction).toHaveBeenCalledTimes(1);
      expect(transaction.mock.calls[0][1]).toEqual({ maxWait, ...(timeout === undefined ? {} : { timeout }) });
    });

    it('is the same wait for the batch doors as for the interactive ones', async () => {
      Object.assign(service, { $executeRaw: jest.fn().mockReturnValue('claims') });
      transaction.mockImplementation(() => Promise.resolve([0, 'row']));
      await service.queryWithRls(testUser(), () => 'statement' as never);

      expect(transaction.mock.calls[0][1]).toMatchObject({ maxWait: CONNECTION_WAIT_MS });
      expect(CONNECTION_WAIT_MS).toBe(10_000);
    });

    it('gives up before pg does for a URL that sets no pool_timeout: the two waits are held to each other (the review of #419, L-3)', () => {
      // Prisma's timer is the one that ends first, so the refusal is its P2028 and the refused call leaves no place in
      // pg's queue. When pg's wait is the longer (`pool_timeout=30`, or 0 for no limit) the call keeps its place, and
      // takes a connection round (BEGIN, one row, ROLLBACK) when one comes free, which keeps the errors going after the
      // long transaction that caused them has ended. DEPLOYMENT.md says to leave pool_timeout out or keep it at 10 or less.
      const pgWait = pgAdapterSettings('postgresql://app:secret@db.example.com:5432/postgres').pool.connectionTimeoutMillis;

      expect(pgWait).toBe(10_000);
      expect(CONNECTION_WAIT_MS).toBeLessThanOrEqual(pgWait as number);
    });

    // The adapter reads a timestamptz as if the session printed it in UTC and writes a Date as UTC wall clock (g706 F-1, g736 F1): each door's first statement puts the transaction in UTC, in the statement
    // it already sends, so that no door costs a statement more (withSystemTransaction has no caller and sends the zone alone).
    it.each(doors)('%s sets the session\'s zone to UTC in its first statement, for the transaction only', async (_name, open) => {
      await open(service);

      expect(rawSql(executeRaw.mock.calls[0] as unknown[])).toContain(`set_config('TimeZone', 'UTC', true)`);
    });

    it('sets the zone in both forms of the claims, with the statement_timeout column and without it, and in the batch doors', async () => {
      await service.withRls(testUser(), () => Promise.resolve(null), { timeoutMs: Number.NaN }).catch(() => undefined);
      const batched = jest.fn().mockReturnValue('claims');
      Object.assign(service, { $executeRaw: batched });
      transaction.mockImplementation(() => Promise.resolve([0, 'row']));
      await service.queryWithRls(testUser(), () => 'statement' as never);
      await service.withVerifiedSubject(AUTH_ID, () => 'lookup' as never);

      for (const call of [executeRaw.mock.calls[0], ...batched.mock.calls]) expect(rawSql(call as unknown[])).toContain(`set_config('TimeZone', 'UTC', true)`);
      expect(batched).toHaveBeenCalledTimes(2);
    });

    // The arm of withServicePrincipal that names a key (the SS12000 v2 provider's, and v1 with a key) is a statement of its own, and the table above reaches only the other one.
    it('sets the zone in the statement of withServicePrincipal that names a key, too', async () => {
      await service.withServicePrincipal(SCHOOL_ID, () => Promise.resolve(null), { keyId: AUTH_ID });

      const sql = rawSql(executeRaw.mock.calls[0] as unknown[]);
      expect(sql).toContain(`set_config('app.service_key_id'`);
      expect(sql).toContain(`set_config('TimeZone', 'UTC', true)`);
    });

    it('has no door that is missing from the table above, and so is left with Prisma\'s 2 s', () => {
      // Every `with…` method of the service is a door. One added tomorrow that the table does not name has not been
      // shown to state its wait, and fails here. withVerifiedSubject is the batch door (BATCH_TRANSACTION_OPTIONS,
      // the test above). Read from the class and not from the source text: Stryker's sandbox instruments
      // prisma.service.ts and breaks the line the text was counted on, which ended the nightly run at its first test.
      const named = Object.getOwnPropertyNames(PrismaService.prototype).filter((name) => /^with[A-Z]/.test(name)).sort();
      const covered = [...doors.map(([name]) => name), 'withVerifiedSubject'].sort();

      expect(named).toEqual(covered);
    });
  });

  describe('lifecycle', () => {
    /** The privilege probe result for a correctly configured deployment. */
    const leastPrivilege = {
      name: 'app_authenticated',
      rolsuper: false,
      rolbypassrls: false,
      unforcedOwnedTables: 0,
    };

    let $connect: jest.Mock;
    let $disconnect: jest.Mock;
    let $queryRaw: jest.Mock;
    let logger: { log: jest.Mock; warn: jest.Mock };

    const boot = (role: Partial<typeof leastPrivilege> | null) => {
      $queryRaw.mockResolvedValue(role ? [{ ...leastPrivilege, ...role }] : []);
      return service.onModuleInit();
    };

    beforeEach(() => {
      $connect = jest.fn().mockResolvedValue(undefined);
      $disconnect = jest.fn().mockResolvedValue(undefined);
      $queryRaw = jest.fn();
      logger = { log: jest.fn(), warn: jest.fn() };
      Object.assign(service, { $connect, $disconnect, $queryRaw, logger });
    });

    it('connects on module init and disconnects at application shutdown, after the HTTP server has drained', async () => {
      await boot({});
      expect($connect).toHaveBeenCalledTimes(1);
      expect(logger.log).toHaveBeenCalledWith('Prisma connected.');

      // Not a destroy hook: those run before Nest closes the HTTP server.
      expect((service as unknown as Record<string, unknown>)['onModuleDestroy']).toBeUndefined();
      await service.onApplicationShutdown();
      expect($disconnect).toHaveBeenCalledTimes(1);
    });

    // Without these the tenancy model is inert: PostgreSQL skips policy
    // evaluation entirely and every query silently returns other schools' rows.
    it('refuses to boot as a role that has BYPASSRLS', async () => {
      await expect(boot({ name: 'postgres', rolbypassrls: true })).rejects.toThrow(
        /"postgres" has the BYPASSRLS attribute/,
      );
      expect(logger.log).not.toHaveBeenCalled();
    });

    it('refuses to boot as a superuser', async () => {
      await expect(boot({ name: 'postgres', rolsuper: true })).rejects.toThrow(
        /"postgres" is a superuser/,
      );
    });

    it('names the variable to change so the message is actionable', async () => {
      await expect(boot({ rolbypassrls: true })).rejects.toThrow(
        /DATABASE_URL.*app_authenticated/s,
      );
    });

    it('says what a bypassing role breaks, and where the owner rights belong instead', async () => {
      // The operator reading this is fixing a deployment whose migrations may
      // need exactly the rights refused here; the message has to say so.
      const message = await boot({ rolbypassrls: true }).then(
        () => '',
        (error: Error) => error.message,
      );

      expect(message).toMatch(/so PostgreSQL skips every row-level-security policy/);
      expect(message).toMatch(/multi-tenant isolation this API relies on is inert/);
      expect(message).toMatch(/see docs\/DEPLOYMENT\.md §3/);
      expect(message).toMatch(
        /keep those credentials in DIRECT_URL, which is not used at runtime\.$/,
      );
    });

    it('refuses to boot when the role cannot be identified', async () => {
      await expect(boot(null)).rejects.toThrow(
        /could not determine which database role/,
      );
      // And says what that leaves unconfirmed, which is the reason to refuse.
      await expect(boot(null)).rejects.toThrow(
        /no way to confirm row-level security applies to its queries\.$/,
      );
    });

    it('boots with a warning when the role owns tables that are not forced', async () => {
      await boot({ name: 'owner_role', unforcedOwnedTables: 26 });

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('owns 26 application table(s)'),
      );
      // And what to do about it.
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringMatching(
          /policies do not apply to it\. DATABASE_URL should use a role that owns nothing \(see docs\/DEPLOYMENT\.md §3\)\.$/,
        ),
      );
      expect(logger.log).toHaveBeenCalledWith('Prisma connected.');
    });

    it('does not warn when the role owns nothing', async () => {
      await boot({});
      expect(logger.warn).not.toHaveBeenCalled();
    });
  });

  describe('construction', () => {
    // Prisma 7 will not construct a client without a driver adapter, and this
    // one is built from DATABASE_URL (test/setup-env.ts sets a fake one).
    it('builds a client from DATABASE_URL without connecting to it', async () => {
      const prisma = new PrismaService();

      // Not toBeInstanceOf. Prisma 7's constructor returns a proxy that is not
      // `instanceof` the subclass, or even PrismaClient (5.22's was both), so
      // what is pinned is that the service's own methods are on what Nest gets.
      expect(prisma.withRls).toBe(PrismaService.prototype.withRls);
      expect(prisma.onModuleInit).toBe(PrismaService.prototype.onModuleInit);
      await expect(prisma.$disconnect()).resolves.toBeUndefined();
    });

    it('reads DATABASE_URL when it is constructed, and refuses one pool-config refuses', () => {
      const configured = process.env.DATABASE_URL;
      process.env.DATABASE_URL = `${configured}?query_timeout=1000`;
      try {
        expect(() => new PrismaService()).toThrow(/query_timeout/);
      } finally {
        process.env.DATABASE_URL = configured;
      }
    });
  });
});
