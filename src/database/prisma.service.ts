import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import type { Prisma, PrismaPromise } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { createPgAdapter } from './pool-config';

/**
 * How long a transaction may wait for one of the pool's connections before it
 * is refused, for every door below.
 *
 * Prisma gives an interactive transaction 2 s to get a connection unless it
 * is told otherwise, and a transaction that finds none in that time fails with
 * P2028 "Unable to start a transaction in the given time". With a pool of one
 * that is the whole API: whatever holds the connection for two seconds refuses
 * every other request, and every background job's tick, that arrives meanwhile.
 * A Generera's and a Kontrollera veckan's fetch of a school's week does: some
 * forty round trips to the database in one transaction, which is four seconds
 * at 100 ms a round trip. That is what the real school's first Generera did
 * (2026-11-23, 26 s of 500s), and scripts/test/probe-anslutningar.ts runs it
 * against a pool of 1, 3 and 10.
 *
 * 10 s is the wait Prisma 5 gave a batch (its pool's `pool_timeout`), and what
 * the batch helpers have stated since the move to Prisma 7. It equals pg's own
 * wait for a connection (pool-config.ts), and Prisma's timer starts first, so
 * the refusal is Prisma's P2028 and not pg's plain "timeout exceeded when
 * trying to connect". The exception filter answers either as a 503
 * (pool-wait.ts), because it is a busy server and not a bug.
 */
export const CONNECTION_WAIT_MS = 10_000;

/**
 * The public viewer's door is for anonymous callers: under a full pool it
 * refuses after 5 s, as its transaction does, where a school's own requests
 * wait 10. It is not the only door that opens for someone nobody has signed
 * in: `withServiceKeyLookup` looks a key up before it is verified, and waits
 * the 10 s like the rest (the review of #419, L-4).
 */
const PUBLIC_VIEWER_WAIT_MS = 5_000;

/**
 * The batch helpers' transaction options, stated rather than inherited.
 *
 * Prisma 5 gave a batch no wait limit and no timeout of its own: it queued on
 * the pool's 10 s `pool_timeout` and then ran for as long as its statements
 * took. Prisma 7 applies its interactive defaults to a batch as well — 2 s to
 * get a connection, 5 s to finish — and withVerifiedSubject is a batch on
 * every authenticated request, so a busy pool would start refusing logins
 * after two seconds. CONNECTION_WAIT_MS is the old wait; 15 s is withRls's own
 * timeout.
 */
const BATCH_TRANSACTION_OPTIONS = { maxWait: CONNECTION_WAIT_MS, timeout: 15_000 } as const;

/**
 * What one `withRls` transaction carries beside its client: the hooks that run
 * once it has committed, and state a service keeps for the length of the
 * transaction (the notification outbox). Keyed by the transaction client in a
 * module-level WeakMap, so it needs no constructor (the spec builds the
 * service with Object.create) and is gone with the client.
 */
interface CommitScope {
  hooks: Array<() => Promise<void>>;
  locals: Map<object, unknown>;
}

const COMMIT_SCOPES = new WeakMap<object, CommitScope>();
const commitLogger = new Logger('PrismaService');

/**
 * What a transaction says about the session beside its subject (Flera skolor
 * per inloggning, src/auth/school-choice.ts): the school the request is
 * about, and the schools the access-token hook closed for it.
 */
export interface SubjectSession {
  school?: string;
  closedSchools?: Readonly<Record<string, string>>;
}

/** A resolved principal's session: its own row's school, and the hook's claim. */
function sessionOf(user: AuthenticatedUser): SubjectSession {
  return {
    ...(user.schoolId ? { school: user.schoolId } : {}),
    ...(user.closedSchools ? { closedSchools: user.closedSchools } : {}),
  };
}

/** The most the database's statement_timeout takes, in milliseconds (a 32-bit integer). */
const MAX_STATEMENT_TIMEOUT_MS = 2_147_483_647;

/**
 * A transaction's own time as the whole milliseconds `statement_timeout` takes, or undefined where it names none that is a time (not a
 * number, or none): Prisma accepts a fractional time, and `set_config` of "1500.5" is a 22P02 that would fail the request that
 * set the claims.
 */
export function statementTimeoutOf(timeoutMs: number | undefined): number | undefined {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return undefined;
  return Math.min(MAX_STATEMENT_TIMEOUT_MS, Math.ceil(timeoutMs));
}

/** The connecting role's RLS-relevant privileges, read from `pg_roles`. */
interface ConnectionRole {
  name: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
  unforcedOwnedTables: number;
}

/** Schedules a committed transaction's hooks, each on its own, after the current turn. */
function runAfterCommit(scope: CommitScope): void {
  for (const hook of scope.hooks) {
    setImmediate(() => {
      Promise.resolve()
        .then(hook)
        .catch((error: unknown) =>
          commitLogger.warn(`An after-commit hook failed [${error instanceof Error ? error.name : 'unknown'}]`),
        );
    });
  }
}

/**
 * Global PrismaService with RLS-aware transaction helper.
 *
 * ## Security design
 *
 * The PostgreSQL RLS policies evaluate `auth.uid()` and `auth.role()`, which
 * read from:
 *   - `current_setting('request.jwt.claim.sub', true)`  — subject / authId
 *   - `current_setting('request.jwt.claim.role', true)` — role string
 *
 * (The migration also accepts the full JSON blob via `request.jwt.claims`,
 * but injecting individual claims is cheaper and avoids any JSON parsing
 * inside every policy evaluation.)
 *
 * A login has one Users row per school (Flera skolor per inloggning,
 * 20261204090000), and app.current_user_id() picks the row a request names.
 * Every transaction here names the school the gateway resolved
 * (`app.chosen_school_id`, src/auth/school-choice.ts), so the database answers
 * for exactly the row JwtStrategy found, and forwards the access-token hook's
 * `rastra_closed_schools` claim, so a school the session may not enter stays
 * shut below the API too.
 *
 * `withRls()` opens a transaction, sets those session variables with
 * `SET LOCAL` (scoped to the transaction, not the connection), runs the
 * caller-supplied queries, then commits. This guarantees:
 *   1. Every single application query goes through RLS, because the connection
 *      role is `app_authenticated` (a non-owner) — set via `DATABASE_URL`.
 *      `onModuleInit` verifies this against the catalog on every boot rather
 *      than trusting it, because a role that bypasses RLS turns every policy
 *      below into a silent no-op instead of an error.
 *   2. The session variables are never visible across requests even when the
 *      same pooled connection is reused (SET LOCAL is transaction-scoped).
 *   3. No PII or JWT claims are written to application logs; only the
 *      anonymous traceId / request path are logged by the exception filter.
 *
 * ## Isolation: READ COMMITTED, and on purpose
 *
 * None of the helpers below passes an isolation level to `$transaction`, so
 * they run at the server's default, which PostgreSQL ships as READ COMMITTED:
 * `SHOW transaction_isolation` inside a transaction opened the way `withRls`
 * opens one reads "read committed" on the local stack. This comment called the
 * transaction serializable from the first commit; nothing ever made it so.
 *
 * It is not made so now either. At SERIALIZABLE, PostgreSQL aborts whichever
 * transaction a concurrent commit has made stale with SQLSTATE 40001, which
 * Prisma surfaces as P2034. Nothing here retries; `rethrowPrismaError` answers
 * P2034 with a 409 WRITE_CONFLICT that says to try again (a deadlock is the
 * same code), but a service that does not route its errors through it, and
 * the exception filter, would hand a concurrent edit READ COMMITTED lets
 * through — two PATCHes to different fields of one row, say — back as a 500
 * for whichever request lost. The code
 * that does guard a race is written for READ COMMITTED too: room optimisation's
 * apply takes an advisory lock and then reads, and the availability-constraint,
 * frame-time, lunch-serving, rast, room-rule, user and academic-year PATCHes
 * read the row they merge against under a row lock. Both rely on the waiting
 * transaction seeing what the other one committed. Under SERIALIZABLE its
 * snapshot predates that commit, and the wait ends in a serialization failure
 * instead. Other PATCHes that merge against their stored row read it without a
 * lock.
 *
 * What that asks of a caller: a read inside `withRls` holds nothing still. A
 * rule checked on a read and trusted by a later write needs the row locked
 * (`SELECT ... FOR UPDATE`), an advisory lock taken before the read, or a
 * constraint that states the rule where the write lands.
 *
 * Which row lock. PostgreSQL takes FOR KEY SHARE on a row for every insert
 * whose foreign key points at it, held until that insert's transaction ends,
 * and FOR UPDATE conflicts with it. On a row other tables reference, a PATCH
 * reading it FOR UPDATE waits out any transaction writing rows that point at
 * it, and holds that transaction up in turn: a run writing a teacher's
 * lessons, or anything year-scoped. FOR NO KEY UPDATE is the lock an UPDATE
 * that changes no unique-indexed column takes anyway, so it queues a second
 * PATCH exactly as the write would and leaves those inserts alone. The user,
 * academic-year and room-rule PATCHes take it. Nothing references the four
 * tables whose PATCHes take FOR UPDATE, so there the two locks behave alike.
 *
 * A write that only needs a row to stay as it read it takes FOR SHARE. A lov,
 * a teaching requirement and a timplan upload measure their dates against the
 * academic year and read it FOR SHARE (readYearBoundsForShare): that conflicts
 * with the year PATCH's FOR NO KEY UPDATE, so one of the two waits for the
 * other, and with neither FOR SHARE nor FOR KEY SHARE, so periods saved into
 * one year do not queue behind each other or behind their own inserts.
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly logger = new Logger(PrismaService.name);

  /**
   * Prisma 7 has no engine of its own to read DATABASE_URL: the client needs a
   * driver adapter, and this is pg's pool built from that same variable — sized,
   * timed and checked in pool-config.ts. Nothing connects here; onModuleInit's
   * $connect does, and then checks the role before anything else runs.
   */
  constructor() {
    super({ adapter: createPgAdapter(process.env.DATABASE_URL) });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    await this.assertRlsIsEnforceable();
    this.logger.log('Prisma connected.');
  }

  /**
   * Refuses to start unless PostgreSQL will actually apply the policies this
   * class depends on.
   *
   * The privileges are read from the catalog rather than parsed out of the
   * connection string, because the string only says which role was requested,
   * not what that role is allowed to do. Either `rolsuper` or `rolbypassrls`
   * makes PostgreSQL skip policy evaluation altogether, so tenancy silently
   * stops being enforced — queries keep succeeding and simply return rows
   * belonging to other schools. Failing to boot is the only honest response:
   * this is a misconfiguration, not a runtime condition to degrade through.
   */
  private async assertRlsIsEnforceable(): Promise<void> {
    const [role] = await this.$queryRaw<ConnectionRole[]>`
      SELECT current_user::text AS name,
             r.rolsuper,
             r.rolbypassrls,
             (SELECT count(*)::int
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = 'public'
                 AND c.relkind = 'r'
                 AND NOT c.relforcerowsecurity
                 AND c.relowner = r.oid) AS "unforcedOwnedTables"
        FROM pg_roles r
       WHERE r.rolname = current_user
    `;

    if (!role) {
      throw new Error(
        'Refusing to start: could not determine which database role the API ' +
          'connects as, so there is no way to confirm row-level security ' +
          'applies to its queries.',
      );
    }

    if (role.rolsuper || role.rolbypassrls) {
      throw new Error(
        `Refusing to start: the database role "${role.name}" ` +
          `${role.rolsuper ? 'is a superuser' : 'has the BYPASSRLS attribute'}, ` +
          'so PostgreSQL skips every row-level-security policy and the ' +
          'multi-tenant isolation this API relies on is inert. Point ' +
          'DATABASE_URL at the least-privilege "app_authenticated" role — see ' +
          'docs/DEPLOYMENT.md §3. Migrations legitimately need owner rights, ' +
          'so keep those credentials in DIRECT_URL, which is not used at runtime.',
      );
    }

    // Ownership is the other way policies stop applying: PostgreSQL exempts a
    // table's owner unless the table is FORCE ROW LEVEL SECURITY. This warns
    // instead of throwing because, unlike the attributes above, it depends on
    // per-table FORCE and the API owning tables is unusual enough that a hard
    // failure here would more likely be a false alarm than a real finding.
    if (role.unforcedOwnedTables > 0) {
      this.logger.warn(
        `The database role "${role.name}" owns ${role.unforcedOwnedTables} ` +
          'application table(s) that are not FORCE ROW LEVEL SECURITY, so ' +
          'policies do not apply to it. DATABASE_URL should use a role that ' +
          'owns nothing (see docs/DEPLOYMENT.md §3).',
      );
    }
  }

  /**
   * The last thing a shutdown does. Not onModuleDestroy: Nest runs those
   * before it closes the HTTP server, and $disconnect rolls back every
   * interactive transaction still open, so a request in flight at SIGTERM
   * (an apply, a Generera write) would fail instead of finishing inside the
   * platform's drain. Shutdown hooks run after the server has closed, which
   * waits for those requests; the modules' own destroy hooks, which may still
   * write (a schemaförslag run marked interrupted), run before both.
   */
  async onApplicationShutdown(): Promise<void> {
    await this.$disconnect();
    this.logger.log('Prisma disconnected.');
  }

  /**
   * Execute `fn` inside a transaction where the PostgreSQL session variables
   * required by the RLS helper functions are set for the duration of the
   * transaction.
   *
   * Every service that accesses data on behalf of a specific user MUST use
   * this method rather than calling `this.<model>.*` directly.
   *
   * The transaction runs at READ COMMITTED, so a read in `fn` holds nothing
   * still for a later write — see "Isolation" on the class.
   *
   * @param user   The authenticated principal from `request.user`.
   * @param fn     Async callback receiving the transaction client.
   */
  async withRls<T>(
    user: AuthenticatedUser,
    fn: (tx: PrismaClient) => Promise<T>,
    options?: { timeoutMs?: number },
  ): Promise<T> {
    const scope: CommitScope = { hooks: [], locals: new Map() };
    const timeoutMs = options?.timeoutMs ?? 15_000;
    const result = await this.interactive(
      async (tx) => {
        COMMIT_SCOPES.set(tx, scope);
        await this.claimsFor(tx, user.authId, sessionOf(user), timeoutMs);
        return fn(tx as unknown as PrismaClient);
      },
      timeoutMs,
    );
    runAfterCommit(scope);
    return result;
  }

  /**
   * Runs `hook` once the `withRls` transaction `tx` belongs to has COMMITTED,
   * on a later turn of the event loop so the response is never held for it;
   * a rolled-back transaction drops its hooks unrun. A hook's failure is
   * logged by name and swallowed: nothing after a commit can undo it.
   *
   * Answers false for a client no `withRls` opened (a service principal's,
   * the public viewer's, a plain transaction): the caller decides what that
   * means, and must never run the work before a commit instead.
   */
  onCommit(tx: PrismaClient, hook: () => Promise<void>): boolean {
    const scope = COMMIT_SCOPES.get(tx);
    if (!scope) return false;
    scope.hooks.push(hook);
    return true;
  }

  /**
   * State kept for the length of one `withRls` transaction under `key`,
   * created by `init` on first use; undefined outside one. NotificationsService
   * keeps its outbox here, so every notice of one transaction is delivered by
   * one hook.
   */
  commitLocal<T>(tx: PrismaClient, key: object, init: () => T): T | undefined {
    const scope = COMMIT_SCOPES.get(tx);
    if (!scope) return undefined;
    if (!scope.locals.has(key)) scope.locals.set(key, init());
    return scope.locals.get(key) as T;
  }

  /**
   * The delivery's door (NotificationDeliveryService, PushReceiptsService): a
   * transaction with no principal — RLS answers nothing in it — and a 5 s
   * statement_timeout, in which the only things worth doing are the
   * SECURITY DEFINER delivery functions (app.delivery_opt_outs, app.push_*),
   * each of which takes its school as an argument the gateway decided.
   * Shaped like withPublicViewer.
   */
  async withDeliveryService<T>(fn: (tx: PrismaClient) => Promise<T>): Promise<T> {
    return this.interactive(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('statement_timeout', '5s', true), set_config('TimeZone', 'UTC', true)`;
        return fn(tx as unknown as PrismaClient);
      },
      10_000,
    );
  }

  /**
   * The statement that puts a subject's claims on the current transaction.
   *
   * Both claim styles are set so every auth.uid()/auth.role() variant works:
   * Supabase's helpers read `request.jwt.claims` (JSON) while older builds and
   * the plain-PostgreSQL fallback read the individual claim settings.
   * set_config(..., true) is transaction-local — the values are never visible
   * across requests even when a pooled connection is reused.
   *
   * Beside them the school the request is about, `app.chosen_school_id`
   * (empty when it names none: the login's oldest row), and the hook's
   * closed schools inside the claims JSON, which is where the database reads
   * them (app.closed_schools).
   *
   * Given `timeoutMs` (the transaction's own time), the same statement also
   * sets the transaction's `statement_timeout` to it, and never above what the
   * database already allows (its own gate, 0 being none): a statement that
   * runs past the time the transaction has is cancelled by the database at
   * that time, instead of running on while the transaction's expiry waits
   * behind it with its locks. `set_config(…, true)` is `SET LOCAL`: it ends
   * with the transaction and does not follow the connection to the next one.
   * It costs no statement: it is one more column of this one.
   *
   * The same statement, as every door's first one, sets the transaction's
   * `TimeZone` to UTC. @prisma/adapter-pg reads a `timestamptz` as if the
   * session had printed it in UTC (it replaces the offset) and writes a Date
   * as UTC wall clock with no zone, so in a session of any other zone an
   * instant read is off by the zone's offset, and one read and handed back as
   * ISO text is compared with the wrong hours (g706 F-1, g736 F1). Set here,
   * transaction-local, it holds through a pooler in transaction mode, which
   * a startup parameter or a session `SET` would not.
   *
   * Returned unexecuted, so it can open an interactive transaction's callback
   * or lead a batch.
   */
  private claimsFor(
    client: Pick<PrismaClient, '$executeRaw'>,
    authId: string,
    session: SubjectSession = {},
    timeoutMs?: number,
  ): PrismaPromise<number> {
    const claims = JSON.stringify({
      sub: authId,
      role: 'authenticated',
      ...(session.closedSchools ? { rastra_closed_schools: session.closedSchools } : {}),
    });
    const statementMs = statementTimeoutOf(timeoutMs);
    if (statementMs !== undefined) {
      // The database's own gate is read from the setting the session already holds, as text (`current_setting`), and read as a number
      // here: `pg_settings` builds a row for each of the some 380 settings the database has at every call (measured: 0.45-0.5 ms of executor time and 0.26 ms
      // of planning for this one column, against 0.004 ms for this) and filters them afterwards. The setting is shown as `0` or as whole
      // `ms`, `s`, `min`, `h` or `d` and nothing else (convert_int_from_base_unit); anything this does not read as one of those leaves
      // `statement_timeout` as the session holds it (what it was before this column), and never fails the statement that sets the claims.
      return client.$executeRaw`
        SELECT
          set_config('request.jwt.claims', ${claims}, true),
          set_config('request.jwt.claim.sub', ${authId}, true),
          set_config('request.jwt.claim.role', ${'authenticated'}, true),
          set_config('app.chosen_school_id', ${session.school ?? ''}, true),
          set_config('TimeZone', 'UTC', true),
          set_config('statement_timeout',
            CASE WHEN gate.ms IS NULL THEN gate.shown
                 WHEN gate.ms = 0 THEN gate.own::text
                 ELSE LEAST(gate.ms, gate.own)::text END, true)
        FROM (
          SELECT current_setting('statement_timeout') AS shown,
                 ${statementMs}::bigint AS own,
                 CASE WHEN current_setting('statement_timeout') ~ '^(0|[0-9]+(ms|s|min|h|d))$'
                      THEN (extract(epoch FROM current_setting('statement_timeout')::interval) * 1000)::bigint END AS ms
        ) AS gate
      `;
    }
    return client.$executeRaw`
      SELECT
        set_config('request.jwt.claims', ${claims}, true),
        set_config('request.jwt.claim.sub', ${authId}, true),
        set_config('request.jwt.claim.role', ${'authenticated'}, true),
        set_config('app.chosen_school_id', ${session.school ?? ''}, true),
        set_config('TimeZone', 'UTC', true)
    `;
  }

  /**
   * Resolves a principal's own profile during authentication, before a
   * full `AuthenticatedUser` exists.
   *
   * `authId` MUST already be a cryptographically verified subject claim — the
   * caller has checked the JWT signature, issuer, audience and expiry. Given
   * that, injecting the claim grants exactly the access the token holder
   * already has (the `users_self_select` policy, `id = app.current_user_id()`).
   * It is not a privilege escalation, and it is not a bypass.
   *
   * This exists because `withSystemTransaction` cannot be used here — see the
   * warning on that method.
   *
   * ## A batch transaction, not an interactive one
   *
   * This runs on every authenticated request, and it is exactly two
   * statements: the claims, then one lookup. An interactive transaction — the
   * callback form `withRls` uses — takes each statement through the client
   * runtime on its own, plus a step to open the transaction and one to commit
   * it, with an open-transaction entry and a timeout timer held for the
   * duration and a proxied transaction client built in JS. A batch hands the
   * client both statements at once, and @prisma/adapter-pg runs BEGIN, the
   * claims, the lookup and COMMIT on one pooled pg connection, in that order.
   * How long it may wait for that connection is BATCH_TRANSACTION_OPTIONS.
   *
   * Postgres receives the same statements in the same transaction: the claims
   * still end at COMMIT, and the lookup still reads the database on every
   * request, so a deactivated account is still refused on the next one. That
   * is also why `query` returns a PrismaPromise instead of being awaited in a
   * callback — the lookup has to reach the client unexecuted, behind the
   * claims. scripts/test/prisma-adapter-probe.ts asserts both against Postgres.
   */
  async withVerifiedSubject<T>(
    authId: string,
    query: (client: PrismaClient) => PrismaPromise<T>,
    session: SubjectSession = {},
  ): Promise<T> {
    return this.batchUnderClaims(authId, query, session);
  }

  /**
   * One statement on behalf of `user`, under their claims: the batch form of
   * `withRls` for a handler whose whole database work is a single query — a
   * list, a lookup by id.
   *
   * `withRls(user, (tx) => tx.job.findMany(...))` and
   * `queryWithRls(user, (db) => db.job.findMany(...))` put the same statements
   * in the same transaction: BEGIN, the claims, the query, COMMIT. The second
   * skips the interactive transaction's extra round trips — see
   * withVerifiedSubject. Its wait and timeout are BATCH_TRANSACTION_OPTIONS
   * rather than a caller's choice, which a single statement does not need.
   *
   * Anything that reads and then decides, writes, or awaits between statements
   * still belongs in `withRls`: a batch is fixed before the first statement runs.
   */
  async queryWithRls<T>(
    user: AuthenticatedUser,
    query: (client: PrismaClient) => PrismaPromise<T>,
  ): Promise<T> {
    return this.batchUnderClaims(user.authId, query, sessionOf(user));
  }

  /** BEGIN, the claims, `query`, COMMIT — handed to the client as one batch. */
  private async batchUnderClaims<T>(
    authId: string,
    query: (client: PrismaClient) => PrismaPromise<T>,
    session: SubjectSession,
  ): Promise<T> {
    const [, result] = await this.$transaction(
      [this.claimsFor(this, authId, session), query(this)],
      BATCH_TRANSACTION_OPTIONS,
    );
    return result;
  }

  /**
   * Resolves an `X-API-Key` to the school that owns it, before any tenant
   * context exists.
   *
   * This is the one integration operation that cannot be tenant-scoped: the
   * tenant is what it is trying to discover. The matching policies
   * (`integration_keys_service_lookup` / `_touch`) therefore grant the
   * narrowest thing that works — SELECT and UPDATE on non-revoked rows of
   * `IntegrationApiKeys`, and nothing else. Once the school is known, callers
   * must switch to `withServicePrincipal`.
   */
  async withServiceKeyLookup<T>(
    fn: (tx: PrismaClient) => Promise<T>,
  ): Promise<T> {
    return this.interactive(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.service_key_lookup', 'on', true), set_config('TimeZone', 'UTC', true)`;
      return fn(tx as unknown as PrismaClient);
    });
  }

  /**
   * Execute `fn` as the SS12000 integration service acting for one school.
   *
   * `schoolId` MUST come from a verified integration key (see
   * `IntegrationKeyGuard`), never from request input. The service-principal
   * policies then constrain every statement to that tenant, so a query that
   * forgets its own `where: { schoolId }` returns nothing rather than leaking
   * across schools — the database enforces what the service layer intends.
   *
   * `set_config(..., true)` is transaction-local, so the principal cannot
   * outlive the transaction or leak onto a pooled connection.
   *
   * `keyId` (the SS12000 v2.0 provider, 20261014130000) also sets
   * `app.service_key_id`, which the subscription arms name: a key reads and
   * writes its own subscriptions only. Like `schoolId` it MUST come from the
   * verified key. Without it — every v1 call — the statement is the one it
   * always was.
   */
  async withServicePrincipal<T>(
    schoolId: string,
    fn: (tx: PrismaClient) => Promise<T>,
    options?: { timeoutMs?: number; keyId?: string },
  ): Promise<T> {
    const keyId = options?.keyId;
    return this.interactive(
      async (tx) => {
        if (keyId === undefined) {
          await tx.$executeRaw`
          SELECT set_config('app.service_school_id', ${schoolId}, true),
                 set_config('TimeZone', 'UTC', true)
        `;
        } else {
          await tx.$executeRaw`
          SELECT set_config('app.service_school_id', ${schoolId}, true),
                 set_config('app.service_key_id', ${keyId}, true),
                 set_config('TimeZone', 'UTC', true)
        `;
        }
        return fn(tx as unknown as PrismaClient);
      },
      options?.timeoutMs ?? 30_000,
    );
  }

  /**
   * Execute `fn` as one school's SS12000 service principal for a huvudman's
   * key (Huvudman, 20261212090000): app.huvudman_key_opens_school sets the
   * school's app.service_school_id beside app.service_huvudman_key_id, and
   * only when the key is live and its huvudman owns the school (HM403
   * otherwise, with nothing set). So the key never opens more than that one
   * school in a transaction, and every service arm holds it there as it holds
   * a school's own key. No app.service_key_id: that names a school's key.
   *
   * `keyId` MUST come from a verified huvudman key (Ss12000V2Guard), and
   * `schoolId` from app.huvudman_key_schools() for it.
   */
  async withHuvudmanKeyPrincipal<T>(
    keyId: string,
    schoolId: string,
    fn: (tx: PrismaClient) => Promise<T>,
    options?: { timeoutMs?: number },
  ): Promise<T> {
    return this.interactive(
      async (tx) => {
        await tx.$executeRaw`SELECT app.huvudman_key_opens_school(${keyId}::uuid, ${schoolId}::uuid), set_config('TimeZone', 'UTC', true)`;
        return fn(tx as unknown as PrismaClient);
      },
      options?.timeoutMs ?? 30_000,
    );
  }

  /**
   * A transaction naming a huvudman's key and no school
   * (app.service_huvudman_key_id alone): in it app.huvudman_key_schools()
   * and app.huvudman_key_owner() answer for the key, and no row of any
   * school is readable. `keyId` MUST come from a verified huvudman key.
   */
  async withHuvudmanKey<T>(keyId: string, fn: (tx: PrismaClient) => Promise<T>): Promise<T> {
    return this.interactive(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.service_huvudman_key_id', ${keyId}, true), set_config('TimeZone', 'UTC', true)`;
      return fn(tx as unknown as PrismaClient);
    });
  }

  /**
   * Execute `fn` as the SS12000 SYNC acting for one school (migrations
   * 20261014090000–20261014110000): the run that reads the school's source,
   * writes its diff and, when the admin enabled it, auto-applies the safe
   * changes. There is no person behind it — the nightly run has none, and a
   * manual run's fetch happens after its 202 — so no claims are set, only
   * `app.sync_school_id`.
   *
   * `schoolId` MUST come from a source row the gateway read, never from
   * request input. The sync arms hold every statement to that school, and
   * the guards narrow what it may write (users: names, class, deactivation
   * of a pupil or guardian; the source: its cursors) and refuse it every
   * DELETE. Transaction-local, like the service principal's setting.
   */
  async withSyncPrincipal<T>(
    schoolId: string,
    fn: (tx: PrismaClient) => Promise<T>,
    options?: { timeoutMs?: number },
  ): Promise<T> {
    return this.interactive(
      async (tx) => {
        await tx.$executeRaw`
          SELECT set_config('app.sync_school_id', ${schoolId}, true),
                 set_config('TimeZone', 'UTC', true)
        `;
        return fn(tx as unknown as PrismaClient);
      },
      options?.timeoutMs ?? 30_000,
    );
  }

  /**
   * The public viewer's door (Publicering, 20261011120000): a transaction
   * with no principal at all — RLS answers nothing in it — and a 2 s
   * statement_timeout, in which the only thing worth doing is calling
   * app.public_timetable(), the SECURITY DEFINER function that decides what
   * a share link may see. The timeout bounds what an anonymous caller can
   * make the database do per request.
   *
   * JIT is off in it: a door that builds a pupil's week (20270118090000) plans
   * a function of several CTEs whose estimated cost clears jit_above_cost
   * on a database nobody has ANALYZEd yet, and compiling it took 1.3 s to
   * run 30 ms of query, a second of the 2 s the door is given. The doors are
   * short statements; nothing in them is worth compiling.
   */
  async withPublicViewer<T>(fn: (tx: PrismaClient) => Promise<T>): Promise<T> {
    return this.interactive(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('statement_timeout', '2s', true), set_config('TimeZone', 'UTC', true)`;
        await tx.$executeRaw`SET LOCAL jit = off`;
        return fn(tx as unknown as PrismaClient);
      },
      5_000,
      PUBLIC_VIEWER_WAIT_MS,
    );
  }

  /**
   * Execute `fn` inside a plain transaction with no RLS session variables set.
   *
   * ## This does NOT bypass row-level security
   *
   * It was previously documented as bypassing row-level filtering. It does
   * not, and cannot: the API connects as `app_authenticated`, a non-owner, and
   * every table has `relrowsecurity = true`, so PostgreSQL applies policies to
   * every statement regardless of which helper opened the transaction.
   *
   * What actually happens is worse than a bypass — with no claims set,
   * `auth.uid()` returns NULL, every policy predicate evaluates false, and
   * queries silently return **zero rows** instead of erroring. That made
   * authentication fail closed for every user with "No active user profile is
   * linked to this account", because `JwtStrategy` used this method to load
   * the profile it needs to build the principal.
   *
   * There is no remaining caller for which this method is correct. Use:
   *
   *   `withRls`                — a request on behalf of an authenticated user
   *   `withVerifiedSubject`    — identity bootstrap from a verified JWT subject
   *   `withServiceKeyLookup`   — resolving an X-API-Key to its school
   *   `withServicePrincipal`   — the SS12000 service acting for one school
   *
   * It is kept only so that any future call site is an explicit, reviewable
   * choice rather than an accident. If you are reaching for it, one of the four
   * above is almost certainly what you want.
   */
  async withSystemTransaction<T>(
    fn: (tx: PrismaClient) => Promise<T>,
  ): Promise<T> {
    return this.interactive(async (tx) => {
      // No claim, but the zone like every other door's: the adapter's reading of a timestamptz needs UTC (claimsFor).
      await tx.$executeRaw`SELECT set_config('TimeZone', 'UTC', true)`;
      return fn(tx as unknown as PrismaClient);
    });
  }

  /**
   * Every interactive door's one way into `$transaction`, so that none of them
   * is left with Prisma's 2 s wait for a connection (CONNECTION_WAIT_MS).
   * `timeout` is the transaction's own, and left to Prisma's 5 s where a door
   * gives none; `maxWait` is how long it may wait for a connection first.
   */
  private interactive<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
    timeout?: number,
    maxWait: number = CONNECTION_WAIT_MS,
  ): Promise<T> {
    return this.$transaction(fn, { maxWait, ...(timeout === undefined ? {} : { timeout }) });
  }
}
