import { Logger } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaPgWithEndedTransactionGuard } from './ended-transaction-guard';
import { createPgAdapter, pgAdapterSettings, poolErrorLogging, poolTimeoutWarning, timeZoneWarning } from './pool-config';
import { CONNECTION_WAIT_MS } from './prisma.service';

/** docker-compose.yml's API connection, which the latency gate sizes at 25. */
const COMPOSE_URL =
  'postgresql://app_authenticated:app_authenticated_local@db:5432/schemapro?schema=public&connection_limit=25';

/** The Supabase pooler string docs/DEPLOYMENT.md §3 documents. */
const PRODUCTION_SHAPED_URL =
  'postgresql://app_authenticated.abcdefgh:s3cret-password@aws-0-eu-central-1.pooler.supabase.com:6543/postgres?schema=public&pgbouncer=true&connection_limit=1';

const BARE_URL = 'postgresql://app_authenticated:s3cret-password@db:5432/schemapro';

/**
 * Exact objects throughout. The pool options are the whole contract with pg,
 * and an assertion that only looks for the keys it knows would keep passing
 * while something like a client-side query timeout was added beside them.
 */
describe('pgAdapterSettings', () => {
  it('sizes the pool from connection_limit and keeps Prisma 5’s timeouts', () => {
    expect(pgAdapterSettings(COMPOSE_URL)).toEqual({
      pool: {
        connectionString: COMPOSE_URL,
        max: 25,
        connectionTimeoutMillis: 10_000,
        idleTimeoutMillis: 300_000,
      },
      schema: 'public',
    });
  });

  it('keeps the documented production pool at one connection', () => {
    expect(pgAdapterSettings(PRODUCTION_SHAPED_URL)).toEqual({
      pool: {
        connectionString: PRODUCTION_SHAPED_URL,
        max: 1,
        connectionTimeoutMillis: 10_000,
        idleTimeoutMillis: 300_000,
      },
      schema: 'public',
    });
  });

  it('leaves the pool size to pg when the URL sets no connection_limit', () => {
    const settings = pgAdapterSettings(BARE_URL);

    expect(settings).toEqual({
      pool: {
        connectionString: BARE_URL,
        connectionTimeoutMillis: 10_000,
        idleTimeoutMillis: 300_000,
      },
      schema: 'public',
    });
    // toEqual treats an undefined property as absent; pg does not, since
    // `max: undefined` would still be spread over its defaults.
    expect(Object.keys(settings.pool)).not.toContain('max');
  });

  it('reads pool_timeout in seconds', () => {
    expect(
      pgAdapterSettings(`${BARE_URL}?pool_timeout=30`).pool.connectionTimeoutMillis,
    ).toBe(30_000);
  });

  it('keeps pool_timeout=0 meaning no limit, as it did in Prisma 5', () => {
    expect(
      pgAdapterSettings(`${BARE_URL}?pool_timeout=0`).pool.connectionTimeoutMillis,
    ).toBe(0);
  });

  it('uses the schema the URL names', () => {
    expect(pgAdapterSettings(`${BARE_URL}?schema=other`).schema).toBe('other');
  });

  describe('refuses', () => {
    it('a URL that sets query_timeout, and says why', () => {
      expect(() => pgAdapterSettings(`${COMPOSE_URL}&query_timeout=1000`)).toThrow(
        /^Refusing to start: DATABASE_URL sets query_timeout\..*row-level-security claims still set for the next\./s,
      );
    });

    it.each([undefined, ''])('a missing DATABASE_URL (%p)', (url) => {
      expect(() => pgAdapterSettings(url)).toThrow(
        'DATABASE_URL is not set, so there is no database to build the connection pool for.',
      );
    });

    it.each(['0', 'abc', '2.5', '-3', ''])('connection_limit=%p', (value) => {
      expect(() => pgAdapterSettings(`${BARE_URL}?connection_limit=${value}`)).toThrow(
        'DATABASE_URL sets connection_limit to something other than a whole number of at least 1.',
      );
    });

    it.each(['-1', 'ten', '1.5'])('pool_timeout=%p', (value) => {
      expect(() => pgAdapterSettings(`${BARE_URL}?pool_timeout=${value}`)).toThrow(
        'DATABASE_URL sets pool_timeout to something other than a whole number of at least 0.',
      );
    });

    it('without repeating the URL, which carries the password', () => {
      for (const url of [
        `${BARE_URL}?connection_limit=0`,
        `${BARE_URL}?pool_timeout=-1`,
        `${BARE_URL}?query_timeout=1`,
      ]) {
        expect(() => pgAdapterSettings(url)).toThrow(
          expect.objectContaining({
            message: expect.not.stringContaining('s3cret-password'),
          }),
        );
      }
    });
  });
});

describe('poolTimeoutWarning (g424 L-3)', () => {
  const warn = (url: string): string | null => poolTimeoutWarning(pgAdapterSettings(url));

  it('is silent for a URL with no pool_timeout and for one of 1 to 10 seconds', () => {
    expect(warn(BARE_URL)).toBeNull();
    expect(warn(COMPOSE_URL)).toBeNull();
    expect(warn(`${BARE_URL}?pool_timeout=1`)).toBeNull();
    expect(warn(`${BARE_URL}?pool_timeout=10`)).toBeNull();
  });

  it('speaks for a wait longer than the API gives a call, which keeps a place the call has left', () => {
    expect(warn(`${BARE_URL}?pool_timeout=11`)).toMatch(/above 10 seconds/);
    expect(warn(`${BARE_URL}?pool_timeout=30`)).toMatch(/Leave pool_timeout out of the URL/);
  });

  it('speaks for no limit, which is the longest wait there is', () => {
    expect(warn(`${BARE_URL}?pool_timeout=0`)).toMatch(/to 0, which is no limit/);
  });

  it('does not echo the value', () => {
    expect(warn(`${BARE_URL}?pool_timeout=3600`)).not.toContain('3600');
  });

  it('is held to the wait the API itself states: the default is that wait', () => {
    // The two numbers are one decision in two files (pool-config.ts cannot import prisma.service.ts, which imports it).
    expect(pgAdapterSettings(BARE_URL).pool.connectionTimeoutMillis).toBe(CONNECTION_WAIT_MS);
  });
});

describe('createPgAdapter', () => {
  let logError: jest.SpyInstance;
  let logWarn: jest.SpyInstance;

  beforeEach(() => {
    logError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    logWarn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    logError.mockRestore();
    logWarn.mockRestore();
  });

  /** An error the way pg raises one: a code, and a message naming the server. */
  const pgError = (code: unknown) =>
    Object.assign(
      new Error('connection to db:5432 as app_authenticated terminated unexpectedly'),
      { code },
    );

  it('builds a PrismaPg adapter without connecting', () => {
    expect(createPgAdapter(COMPOSE_URL)).toBeInstanceOf(PrismaPg);
  });

  it('guards every transaction against statements sent after its end', () => {
    expect(createPgAdapter(COMPOSE_URL)).toBeInstanceOf(PrismaPgWithEndedTransactionGuard);
  });

  it('refuses what the settings refuse', () => {
    expect(() => createPgAdapter(`${COMPOSE_URL}&query_timeout=1`)).toThrow(
      /query_timeout/,
    );
  });

  it('logs an idle pooled connection’s failure by code, never by pg’s message', async () => {
    // connect() builds the pg.Pool, which opens nothing until a query asks.
    const driver = await createPgAdapter(COMPOSE_URL).connect();
    try {
      driver.underlyingDriver().emit('error', pgError('ECONNRESET'));
    } finally {
      await driver.dispose();
    }

    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith(
      'An idle pooled database connection failed and left the pool (code: ECONNRESET).',
    );
  });

  it('warns once at start for a pool_timeout the API does not hold to, and says nothing for one it does (g424 L-3)', () => {
    createPgAdapter(COMPOSE_URL);
    createPgAdapter(`${COMPOSE_URL}&pool_timeout=10`);
    expect(logWarn).not.toHaveBeenCalled();
    createPgAdapter(`${COMPOSE_URL}&pool_timeout=30`);
    expect(logWarn).toHaveBeenCalledTimes(1);
    expect(logWarn.mock.calls[0]![0]).toMatch(/pool_timeout above 10 seconds/);
  });

  it('logs the warning and nothing of the URL beside it: not the password, the host or the value (g424 L-3)', () => {
    createPgAdapter(`${COMPOSE_URL}&pool_timeout=3600`);
    expect(logWarn).toHaveBeenCalledTimes(1);
    // The line is the function's own text, as it stands; a message that carried the URL (or a part of it) along would differ from it.
    expect(logWarn.mock.calls[0]).toEqual([poolTimeoutWarning(pgAdapterSettings(`${COMPOSE_URL}&pool_timeout=3600`))]);
    const said = JSON.stringify(logWarn.mock.calls);
    for (const secret of ['app_authenticated_local', '@db', 'schema=public', '3600']) expect(said).not.toContain(secret);
  });

  it('hands the adapter the transaction-connection logger too', () => {
    // The adapter attaches this to a connection only once a transaction holds
    // one, which takes a live server; what can be pinned without one is that
    // the adapter was given it.
    const adapter = createPgAdapter(COMPOSE_URL) as unknown as {
      options: { schema: string; onConnectionError: unknown; onPoolError: unknown };
    };

    expect(adapter.options).toEqual({
      schema: 'public',
      onPoolError: poolErrorLogging.onPoolError,
      onConnectionError: poolErrorLogging.onConnectionError,
    });
  });

  it('logs a transaction connection’s failure by code, never by pg’s message', () => {
    poolErrorLogging.onConnectionError(pgError('57P01'));

    expect(logError).toHaveBeenCalledWith(
      'A database connection failed while it held a transaction (code: 57P01).',
    );
  });

  it.each([undefined, 57, 'not a code; DROP', ''])(
    'writes none for a code that is not one (%p)',
    (code) => {
      poolErrorLogging.onPoolError(pgError(code));

      expect(logError).toHaveBeenCalledWith(
        'An idle pooled database connection failed and left the pool (code: none).',
      );
    },
  );
});

describe('timeZoneWarning (g706 avsnitt 2, g612 L-1)', () => {
  it('is silent for every name PostgreSQL gives UTC, and for a session that says nothing', () => {
    for (const zone of ['UTC', 'Etc/UTC', 'UCT', 'Etc/UCT', 'Universal', 'Zulu', 'Etc/Zulu', 'Greenwich', 'GMT', 'Etc/GMT', 'GMT0', 'Etc/GMT+0', 'Etc/GMT-0', 'utc']) {
      expect(timeZoneWarning(zone)).toBeNull();
    }
    expect(timeZoneWarning(undefined)).toBeNull();
    expect(timeZoneWarning(null)).toBeNull();
    expect(timeZoneWarning('')).toBeNull();
  });

  it('speaks for every other zone, the ones that measured wrong through the adapter included, and for one with a daylight saving that sits at +0 for half the year', () => {
    for (const zone of ['Asia/Tokyo', 'America/St_Johns', 'Europe/London', 'Etc/GMT+1', 'Etc/GMT-5', 'GMT+1', 'Mars/UTC']) {
      expect(timeZoneWarning(zone)).toContain(`"${zone}"`);
    }
  });

  it('says what it breaks and what to do, and is cut where the zone is long', () => {
    const warning = timeZoneWarning('Asia/Tokyo')!;
    expect(warning).toMatch(/not UTC/);
    expect(warning).toMatch(/matches no row and says nothing/);
    expect(warning).toMatch(/ALTER ROLE \.\.\. SET TimeZone TO 'UTC'/);
    expect(timeZoneWarning('X'.repeat(500))).toContain(`"${'X'.repeat(64)}"`);
    expect(timeZoneWarning('X'.repeat(500))).not.toContain('X'.repeat(65));
  });
});
