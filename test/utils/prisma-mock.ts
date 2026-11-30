import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';

/**
 * Loose mock of a Prisma transaction client — tests stub what they need. The
 * raw-statement methods are functions, not models (see createTxMock); declared
 * in their own member, they read and assign as a `jest.Mock` rather than as
 * the index signature's model.
 */
export type TxMock = {
  [model: string]: { [method: string]: jest.Mock };
} & {
  $queryRaw: jest.Mock;
  $executeRaw: jest.Mock;
};

export interface PrismaMock {
  onModuleInit: jest.Mock;
  onModuleDestroy: jest.Mock;
  withRls: jest.Mock;
  queryWithRls: jest.Mock;
  withVerifiedSubject: jest.Mock;
  withServiceKeyLookup: jest.Mock;
  withHuvudmanKey: jest.Mock;
  withHuvudmanKeyPrincipal: jest.Mock;
  withServicePrincipal: jest.Mock;
  withSyncPrincipal: jest.Mock;
  withSystemTransaction: jest.Mock;
  withPublicViewer: jest.Mock;
  withDeliveryService: jest.Mock;
  onCommit: jest.Mock;
  commitLocal: jest.Mock;
}

/**
 * Auto-vivifying proxy over a Prisma transaction client: `tx.roomBooking.create`
 * exists as a `jest.Mock` the first time it is touched, so a spec only stubs the
 * calls it actually asserts on. Shared by the unit specs (`src/**\/*.spec.ts`)
 * and the e2e harness so both exercise the same call shapes.
 */
export function createTxMock(): TxMock {
  // Symbol lookups must fall through untouched. Vivifying them hands jest a
  // `jest.Mock` for `Symbol.iterator` / `Symbol.toStringTag`, which makes any
  // `toHaveBeenCalledWith(tx, ...)` assertion die inside the equality check.
  const vivify = <T>(make: (key: string) => T) =>
    new Proxy<Record<string, T>>(
      {},
      {
        get(target, key) {
          if (typeof key !== 'string') {
            return (target as Record<string | symbol, unknown>)[key];
          }
          target[key] = target[key] ?? make(key);
          return target[key];
        },
      },
    );

  // An unstubbed `findMany` resolves to `[]` — an empty table, which is what a
  // fresh database would give. Left as a bare jest.fn() it resolves undefined,
  // and a service that iterates the result dies with "x is not iterable": a
  // crash that says nothing about the code under test, only about the mock.
  // The raw-statement methods are functions on a real client, not models. A
  // grundschema writer's first statement is one (publish-mode.ts), so an
  // unstubbed one answers as an empty result — DIRECT, the default mode —
  // rather than "is not a function". A spec that asserts on raw SQL still
  // replaces them with its own jest.fn(), and one that deletes its own gets
  // this default back on the next touch.
  //
  // The one statement that does answer, as a database would: holdLessonRows (calendar/propagate-template.ts) asks for the rows of a change by id, FOR NO KEY UPDATE, and
  // gets back those that exist. A fresh mock has every row it is asked for, so a spec that runs propagateTemplateChange over a fake client moves the rows it gave and
  // does not meet a lesson "somebody removed meanwhile" it never arranged. A spec that wants one gone answers it itself.
  return vivify((key) =>
    key === '$queryRaw'
      ? jest.fn(async (query?: { strings?: readonly string[]; values?: readonly unknown[] }) =>
          /^\s*SELECT "id" FROM "CalendarLessons" WHERE "id" = ANY\(\?::uuid\[\]\) ORDER BY "id" FOR NO KEY UPDATE\s*$/.test((query?.strings ?? []).join('?'))
            ? (query?.values?.[0] as string[]).map((id) => ({ id }))
            : [],
        )
      : key === '$executeRaw' || key === '$executeRawUnsafe'
        ? jest.fn().mockResolvedValue(0)
        : vivify((method) =>
            method === 'findMany' ? jest.fn().mockResolvedValue([]) : jest.fn(),
          ),
  ) as TxMock;
}

/**
 * The integration key the last withServicePrincipal ran as, per tx: what
 * app.current_service_key_id() reads in the database. An in-memory school
 * that answers a function of the key (ss12000-provider-world's
 * app.service_reads_attendance) asks it here.
 */
const SERVICE_KEYS = new WeakMap<object, string | null>();
export const serviceKeyOf = (tx: TxMock): string | null => SERVICE_KEYS.get(tx) ?? null;

/**
 * A `PrismaService` stand-in whose `withRls` / `withSystemTransaction` invoke
 * the caller's callback with `tx` directly. Services under test therefore run
 * their real transaction bodies without a database. `withRls` also keeps
 * PrismaService's after-commit contract (onCommit, commitLocal).
 */
export function createPrismaMock(tx: TxMock): PrismaMock {
  // Always a promise, as every real method is: callers chain `.catch(...)` on
  // the result (see IntegrationKeyGuard's best-effort lastUsedAt update), and
  // an unstubbed inner call would otherwise hand them `undefined`.
  const run = <T>(fn: (client: PrismaClient) => Promise<T>) =>
    Promise.resolve(fn(tx as unknown as PrismaClient));

  // After-commit hooks, as PrismaService keeps them, but on a stack rather
  // than per client: every transaction here is the same `tx` (26 assertions
  // across the specs say toHaveBeenCalledWith(tx, ...), and a per-call
  // Object.create(tx) would fail them all), so the innermost open withRls is
  // the one a hook belongs to. Its hooks run after its callback resolves, on
  // a later turn as production's do, and are dropped when it throws.
  const scopes: Array<{ hooks: Array<() => Promise<void>>; locals: Map<object, unknown> }> = [];
  const withRls = async <T>(fn: (client: PrismaClient) => Promise<T>): Promise<T> => {
    const scope = { hooks: [] as Array<() => Promise<void>>, locals: new Map<object, unknown>() };
    scopes.push(scope);
    let result: T;
    try {
      result = await fn(tx as unknown as PrismaClient);
    } finally {
      scopes.splice(scopes.lastIndexOf(scope), 1);
    }
    for (const hook of scope.hooks) {
      setImmediate(() => {
        void Promise.resolve().then(hook).catch(() => undefined);
      });
    }
    return result;
  };

  return {
    onModuleInit: jest.fn(),
    onModuleDestroy: jest.fn(),
    withRls: jest.fn(
      <T>(_user: AuthenticatedUser, fn: (client: PrismaClient) => Promise<T>) =>
        withRls(fn),
    ),
    onCommit: jest.fn((_tx: unknown, hook: () => Promise<void>) => {
      const scope = scopes[scopes.length - 1];
      if (!scope) return false;
      scope.hooks.push(hook);
      return true;
    }),
    commitLocal: jest.fn(<T>(_tx: unknown, key: object, init: () => T): T | undefined => {
      const scope = scopes[scopes.length - 1];
      if (!scope) return undefined;
      if (!scope.locals.has(key)) scope.locals.set(key, init());
      return scope.locals.get(key) as T;
    }),
    withDeliveryService: jest.fn(run),
    // The batch helpers take a statement rather than a callback body, but the
    // statement is built from the client they are handed, so `tx` stands in.
    queryWithRls: jest.fn(
      <T>(_user: AuthenticatedUser, fn: (client: PrismaClient) => Promise<T>) =>
        run(fn),
    ),
    withVerifiedSubject: jest.fn(
      <T>(_authId: string, fn: (client: PrismaClient) => Promise<T>) => run(fn),
    ),
    withServiceKeyLookup: jest.fn(run),
    // Huvudman: the key's own transaction, and a school opened for it.
    withHuvudmanKey: jest.fn(<T>(_keyId: string, fn: (client: PrismaClient) => Promise<T>) => run(fn)),
    withHuvudmanKeyPrincipal: jest.fn(
      <T>(_keyId: string, _schoolId: string, fn: (client: PrismaClient) => Promise<T>) => run(fn),
    ),
    withServicePrincipal: jest.fn(
      <T>(_schoolId: string, fn: (client: PrismaClient) => Promise<T>, options?: { keyId?: string }) => {
        SERVICE_KEYS.set(tx, options?.keyId ?? null);
        return run(fn);
      },
    ),
    withSyncPrincipal: jest.fn(
      <T>(_schoolId: string, fn: (client: PrismaClient) => Promise<T>) =>
        run(fn),
    ),
    withSystemTransaction: jest.fn(run),
    withPublicViewer: jest.fn(run),
  };
}

// NOTE: these mocks run the callback directly, so a unit test proves the call
// *shape* and nothing about tenancy. The RLS session variables each real method
// sets are what actually confine a query, and no mock can exercise them —
// see scripts/test/rls-policies.sql for the tests that do.

/** Convenience: a fully-populated principal, overridable per test. */
export function testUser(
  overrides: Partial<AuthenticatedUser> = {},
): AuthenticatedUser {
  // An administrator is a full one unless the test says otherwise, as every
  // administrator became on the day profiles arrived (20261110090000).
  const administrator = (overrides.role ?? 'SCHOOL_ADMIN') === 'SCHOOL_ADMIN';
  return {
    authId: '11111111-1111-4111-8111-111111111111',
    role: 'SCHOOL_ADMIN',
    userId: '22222222-2222-4222-8222-222222222222',
    schoolId: '33333333-3333-4333-8333-333333333333',
    ...(administrator ? { adminProfile: 'FULL', hrRead: false } : {}),
    ...overrides,
  } as AuthenticatedUser;
}
