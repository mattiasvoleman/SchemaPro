// NodeEnv lives beside decorated classes whose metadata needs the polyfill;
// Nest's bootstrap normally loads it first.
import 'reflect-metadata';
import { loadConfiguration } from './configuration';
import { NodeEnv, PushMode, type EnvironmentVariables } from './env.validation';

/*
 * loadConfiguration is the only reader of the environment. What it gets wrong
 * is wrong everywhere at once: the HTTP server and the socket gateway both read
 * `corsOrigins`, and the JWT strategy fetches its signing keys from `jwksUri`.
 */

/** An environment as validateEnv hands it over, with every optional left unset. */
const env = (overrides: Partial<EnvironmentVariables> = {}): EnvironmentVariables =>
  ({
    NODE_ENV: NodeEnv.Production,
    PORT: 4000,
    DATABASE_URL: 'postgresql://user:pass@db.invalid:5432/schemapro',
    JWT_SECRET: 'a-secret-long-enough-to-be-plausible-0000',
    JWT_ISSUER: 'https://project.supabase.invalid/auth/v1',
    AI_ENGINE_URL: 'http://solver:8000',
    AI_ENGINE_API_KEY: 'a-key-long-enough-to-be-plausible-000000',
    AI_ENGINE_TIMEOUT_MS: 15000,
    THROTTLE_TTL_SECONDS: 60,
    THROTTLE_LIMIT: 120,
    ...overrides,
  }) as EnvironmentVariables;

describe('loadConfiguration', () => {
  it('puts every variable where its consumer reads it', () => {
    // Every optional set, so an emptied branch of the tree cannot pass as a
    // run of undefined values.
    const config = loadConfiguration(
      env({
        CORS_ORIGINS: 'https://app.schemapro.example',
        JWT_AUDIENCE: 'authenticated',
        REDIS_URL: 'redis://cache:6379',
        SUPABASE_URL: 'https://project.supabase.invalid',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-key-000000',
      }),
    );

    expect(config).toEqual({
      app: {
        nodeEnv: NodeEnv.Production,
        port: 4000,
        corsOrigins: ['https://app.schemapro.example'],
      },
      database: { url: 'postgresql://user:pass@db.invalid:5432/schemapro' },
      jwt: {
        secret: 'a-secret-long-enough-to-be-plausible-0000',
        issuer: 'https://project.supabase.invalid/auth/v1',
        jwksUri: 'https://project.supabase.invalid/auth/v1/.well-known/jwks.json',
        audience: 'authenticated',
      },
      aiEngine: {
        baseUrl: 'http://solver:8000',
        apiKey: 'a-key-long-enough-to-be-plausible-000000',
        timeoutMs: 15000,
      },
      throttle: { ttlSeconds: 60, limit: 120, redisUrl: 'redis://cache:6379' },
      supabase: {
        url: 'https://project.supabase.invalid',
        serviceRoleKey: 'service-role-key-000000',
      },
      // Unset: nobody has said the project sends through its own SMTP, and no limit is stated.
      authMail: { smtp: 'not-stated', unrecognised: false, perHour: null, unrecognisedLimit: false },
      // Unset: the viewer trusts no forwarded address.
      publicViewer: { proxyKey: undefined },
      // Unset: no school can save a school-account row.
      signIn: { schoolAccounts: false },
      // Unset: push is off, and Expo's own address.
      push: { enabled: false, accessToken: undefined, apiUrl: 'https://exp.host/--/api/v2/push' },
      // Unset: no credential can be sealed; the background tick runs; no loopback.
      ss12000: { secretsKey: undefined, secretsKeyPrevious: undefined, background: true, allowInsecureLocal: false },
      // Unset: the nightly gallring ticks (and removes nothing until a school decides).
      gallring: { background: true },
      // Unset: the whole-school export's job polls for an order every 30 seconds.
      schoolExport: { background: true },
      // Unset: the settling of vikarieförfrågningar ticks.
      coverRequests: { background: true },
      crisis: { background: true },
      // Unset: the nightly absence watch ticks (and watches no school until its administrator turns it on).
      absenceWatch: { background: true },
      // Unset: the kitchen letter ticks (and sends only for a school that turned it on).
      mealLetter: { background: true },
      // Unset: the nightly reporting rate ticks (it counts every school; only the reminders and the weekly notice are switches).
      reportingRate: { background: true },
      // Unset: Kommande's daily summary ticks (and tells nobody until a school turns it on).
      comingDigest: { background: true },
      absenceStats: { background: true },
      pupilChanges: { background: true },
      // Unset: the reminder pass of Kvittens ticks.
      ack: { background: true },
      // Unset: the pass over the leave requests that wait for consent ticks.
      leaveConsent: { background: true },
      // Unset: 30 s a candidate, two runs at once, four workers, the sweep on.
      candidates: { maxSeconds: 30, runsMax: 2, solverWorkers: 4, background: true },
      // Unset: a search may run 15 minutes and asks the engine for one count at a time (the engine counts one at a time for every school).
      staffingSearch: { budgetSeconds: 900, concurrency: 1 },
      // Unset: Lägg ett första schema does not ask the engine first.
      firstSchedule: { engine: false },
    });
  });

  describe('how long the road to the engine holds a silent request (omgång 15, the 2026-11-23 incident)', () => {
    const limitOf = (overrides: Partial<EnvironmentVariables>) => loadConfiguration(env(overrides)).aiEngine.pathIdleLimitSeconds;

    it('is the edge’s five minutes for a public https address: the one the API reached the engine by on 2026-11-23', () => {
      expect(limitOf({ AI_ENGINE_URL: 'https://schemapro-production.up.railway.app' })).toBe(300);
    });

    it('is none for Railway’s private network, localhost and a compose service: no edge sits on the road', () => {
      expect(limitOf({ AI_ENGINE_URL: 'http://schemapro-engine.railway.internal:8080' })).toBeUndefined();
      expect(limitOf({ AI_ENGINE_URL: 'http://localhost:8000' })).toBeUndefined();
      expect(limitOf({ AI_ENGINE_URL: 'http://solver:8000' })).toBeUndefined();
    });

    it('is AI_ENGINE_PATH_IDLE_LIMIT_SECONDS when it is set, and none for 0, whatever the address says', () => {
      expect(limitOf({ AI_ENGINE_URL: 'https://engine.example', AI_ENGINE_PATH_IDLE_LIMIT_SECONDS: 120 })).toBe(120);
      expect(limitOf({ AI_ENGINE_URL: 'https://engine.example', AI_ENGINE_PATH_IDLE_LIMIT_SECONDS: 0 })).toBeUndefined();
      expect(limitOf({ AI_ENGINE_URL: 'http://solver:8000', AI_ENGINE_PATH_IDLE_LIMIT_SECONDS: 120 })).toBe(120);
    });
  });

  it('decodes the SS12000 secrets keys, turns the tick off only for off, and allows loopback only under NODE_ENV=test', () => {
    const key = Buffer.alloc(32, 9).toString('base64');
    const previous = Buffer.alloc(32, 8).toString('base64');
    const on = loadConfiguration(env({ INTEGRATION_SECRETS_KEY: key, INTEGRATION_SECRETS_KEY_PREVIOUS: previous, SS12000_BACKGROUND: 'off' })).ss12000;
    expect(on.secretsKey?.equals(Buffer.alloc(32, 9))).toBe(true);
    expect(on.secretsKeyPrevious?.equals(Buffer.alloc(32, 8))).toBe(true);
    expect(on.background).toBe(false);
    expect(loadConfiguration(env({ SS12000_ALLOW_INSECURE_LOCAL: '1' })).ss12000.allowInsecureLocal).toBe(false);
    expect(loadConfiguration(env({ NODE_ENV: NodeEnv.Test, SS12000_ALLOW_INSECURE_LOCAL: '1' })).ss12000.allowInsecureLocal).toBe(true);
  });

  it('turns the look at open alarms off only for CRISIS_BACKGROUND=off', () => {
    expect(loadConfiguration(env({ CRISIS_BACKGROUND: 'off' })).crisis.background).toBe(false);
    expect(loadConfiguration(env({ CRISIS_BACKGROUND: 'on' })).crisis.background).toBe(true);
  });

  it('turns the vikarieförfrågningar expiry off only for COVER_REQUESTS_BACKGROUND=off', () => {
    expect(loadConfiguration(env({ COVER_REQUESTS_BACKGROUND: 'off' })).coverRequests.background).toBe(false);
    expect(loadConfiguration(env({ COVER_REQUESTS_BACKGROUND: 'on' })).coverRequests.background).toBe(true);
  });

  it('turns the gallring tick off only for GALLRING_BACKGROUND=off', () => {
    expect(loadConfiguration(env({ GALLRING_BACKGROUND: 'off' })).gallring.background).toBe(false);
    expect(loadConfiguration(env({ GALLRING_BACKGROUND: 'on' })).gallring.background).toBe(true);
  });

  it('turns the whole-school export job off only for SCHOOL_EXPORT_BACKGROUND=off', () => {
    expect(loadConfiguration(env({ SCHOOL_EXPORT_BACKGROUND: 'off' })).schoolExport.background).toBe(false);
    expect(loadConfiguration(env({ SCHOOL_EXPORT_BACKGROUND: 'on' })).schoolExport.background).toBe(true);
    expect(loadConfiguration(env({})).schoolExport.background).toBe(true);
  });

  it('turns the absence watch tick off only for ABSENCE_WATCH_BACKGROUND=off', () => {
    expect(loadConfiguration(env({ ABSENCE_WATCH_BACKGROUND: 'off' })).absenceWatch.background).toBe(false);
    expect(loadConfiguration(env({ ABSENCE_WATCH_BACKGROUND: 'on' })).absenceWatch.background).toBe(true);
    expect(loadConfiguration(env({})).absenceWatch.background).toBe(true);
  });

  it('turns the kitchen letter tick off only for MEAL_LETTER_BACKGROUND=off', () => {
    expect(loadConfiguration(env({ MEAL_LETTER_BACKGROUND: 'off' })).mealLetter.background).toBe(false);
    expect(loadConfiguration(env({ MEAL_LETTER_BACKGROUND: 'on' })).mealLetter.background).toBe(true);
    expect(loadConfiguration(env({})).mealLetter.background).toBe(true);
  });

  it('turns the leave consent pass off only for LEAVE_CONSENT_BACKGROUND=off', () => {
    expect(loadConfiguration(env({ LEAVE_CONSENT_BACKGROUND: 'off' })).leaveConsent.background).toBe(false);
    expect(loadConfiguration(env({ LEAVE_CONSENT_BACKGROUND: 'on' })).leaveConsent.background).toBe(true);
    expect(loadConfiguration(env({})).leaveConsent.background).toBe(true);
  });

  it('turns the kvittens reminder pass off only for ACK_BACKGROUND=off', () => {
    expect(loadConfiguration(env({ ACK_BACKGROUND: 'off' })).ack.background).toBe(false);
    expect(loadConfiguration(env({ ACK_BACKGROUND: 'on' })).ack.background).toBe(true);
    expect(loadConfiguration(env({})).ack.background).toBe(true);
  });

  it('turns the planned changes tick off only for PUPIL_CHANGES_BACKGROUND=off', () => {
    expect(loadConfiguration(env({ PUPIL_CHANGES_BACKGROUND: 'off' })).pupilChanges.background).toBe(false);
    expect(loadConfiguration(env({ PUPIL_CHANGES_BACKGROUND: 'on' })).pupilChanges.background).toBe(true);
    expect(loadConfiguration(env({})).pupilChanges.background).toBe(true);
  });

  it('turns the absence stats tick off only for ABSENCE_STATS_BACKGROUND=off', () => {
    expect(loadConfiguration(env({ ABSENCE_STATS_BACKGROUND: 'off' })).absenceStats.background).toBe(false);
    expect(loadConfiguration(env({ ABSENCE_STATS_BACKGROUND: 'on' })).absenceStats.background).toBe(true);
    expect(loadConfiguration(env({})).absenceStats.background).toBe(true);
  });

  it('turns the reporting rate tick off only for REPORTING_RATE_BACKGROUND=off', () => {
    expect(loadConfiguration(env({ REPORTING_RATE_BACKGROUND: 'off' })).reportingRate.background).toBe(false);
    expect(loadConfiguration(env({ REPORTING_RATE_BACKGROUND: 'on' })).reportingRate.background).toBe(true);
    expect(loadConfiguration(env({})).reportingRate.background).toBe(true);
  });

  it('turns push on only for PUSH_NOTIFICATIONS=expo, with the token when set and the URL without its trailing slash', () => {
    expect(loadConfiguration(env({ PUSH_NOTIFICATIONS: PushMode.Off })).push.enabled).toBe(false);
    const on = loadConfiguration(
      env({ PUSH_NOTIFICATIONS: PushMode.Expo, EXPO_ACCESS_TOKEN: 't'.repeat(24), EXPO_PUSH_API_URL: 'https://push.example.invalid/api//' }),
    ).push;
    expect(on).toEqual({ enabled: true, accessToken: 't'.repeat(24), apiUrl: 'https://push.example.invalid/api' });
    expect(loadConfiguration(env({ PUSH_NOTIFICATIONS: PushMode.Expo, EXPO_ACCESS_TOKEN: '', EXPO_PUSH_API_URL: '' })).push).toEqual({
      enabled: true,
      accessToken: undefined,
      apiUrl: 'https://exp.host/--/api/v2/push',
    });
  });

  it('turns school accounts on only for SCHOOL_ACCOUNTS=on', () => {
    expect(loadConfiguration(env({ SCHOOL_ACCOUNTS: 'on' })).signIn).toEqual({ schoolAccounts: true });
    expect(loadConfiguration(env({ SCHOOL_ACCOUNTS: 'off' })).signIn).toEqual({ schoolAccounts: false });
  });

  it('carries the public viewer\'s proxy key when it is set, and treats an empty one as unset', () => {
    const key = 'k'.repeat(40);
    expect(loadConfiguration(env({ PUBLIC_VIEWER_PROXY_KEY: key })).publicViewer).toEqual({ proxyKey: key });
    expect(loadConfiguration(env({ PUBLIC_VIEWER_PROXY_KEY: '' })).publicViewer).toEqual({ proxyKey: undefined });
  });

  describe('corsOrigins', () => {
    it('is empty when CORS_ORIGINS is unset, which allows no browser origin', () => {
      expect(loadConfiguration(env()).app.corsOrigins).toEqual([]);
    });

    it('splits the list and trims the space typed after each comma', () => {
      const { corsOrigins } = loadConfiguration(
        env({
          CORS_ORIGINS: 'https://app.schemapro.example, https://admin.schemapro.example',
        }),
      ).app;

      expect(corsOrigins).toEqual([
        'https://app.schemapro.example',
        'https://admin.schemapro.example',
      ]);
    });

    it('drops the empty entries a doubled or trailing comma leaves', () => {
      // An empty string in the allowlist is not harmless: the adapter and
      // main.ts read a non-empty list as "CORS is on".
      const { corsOrigins } = loadConfiguration(
        env({ CORS_ORIGINS: 'https://a.example,, https://b.example ,' }),
      ).app;

      expect(corsOrigins).toEqual(['https://a.example', 'https://b.example']);
    });

    it('reads a list of nothing but blanks as no allowlist at all', () => {
      expect(
        loadConfiguration(env({ CORS_ORIGINS: ' , ' })).app.corsOrigins,
      ).toEqual([]);
    });
  });

  describe('jwksUri', () => {
    it('strips a trailing slash off the issuer rather than doubling it', () => {
      expect(
        loadConfiguration(env({ JWT_ISSUER: 'https://project.supabase.invalid/auth/v1/' }))
          .jwt.jwksUri,
      ).toBe('https://project.supabase.invalid/auth/v1/.well-known/jwks.json');
    });

    it('strips every trailing slash, not only the last one', () => {
      expect(
        loadConfiguration(env({ JWT_ISSUER: 'https://project.supabase.invalid/auth/v1///' }))
          .jwt.jwksUri,
      ).toBe('https://project.supabase.invalid/auth/v1/.well-known/jwks.json');
    });
  });

  describe('redisUrl', () => {
    it('is absent when REDIS_URL is unset', () => {
      expect(loadConfiguration(env()).throttle.redisUrl).toBeUndefined();
    });

    it('treats an empty REDIS_URL as unset, which is what `REDIS_URL=` in a compose file sends', () => {
      const { throttle } = loadConfiguration(env({ REDIS_URL: '' }));

      expect(throttle).toHaveProperty('redisUrl', undefined);
    });
  });

  // g483 L-2: AUTH_SMTP is the operator's word and nothing else. `custom` in any case is that word; a value that is not it says nothing and
  // is told in the log, and none of them stops the start (env.validation.spec.ts).
  it.each([
    [undefined, 'not-stated', false],
    ['', 'not-stated', false],
    ['  ', 'not-stated', false],
    ['custom', 'custom', false],
    ['Custom', 'custom', false],
    [' custom ', 'custom', false],
    ['true', 'not-stated', true],
    ['1', 'not-stated', true],
    ['builtin', 'not-stated', true],
    ['custom smtp', 'not-stated', true],
  ])('reads AUTH_SMTP %p as %s (unrecognised: %s)', (value, smtp, unrecognised) => {
    expect(loadConfiguration(env({ AUTH_SMTP: value })).authMail).toMatchObject({ smtp, unrecognised });
  });

  // g690 F7: a limit that is no limit is read as none and told in the log; it never stops the start (env.validation.spec.ts).
  it.each([
    [undefined, null, false],
    ['', null, false],
    ['  ', null, false],
    ['30', 30, false],
    [' 30 ', 30, false],
    ['100000', 100000, false],
    ['1', 1, false],
    ['0', null, true],
    ['100001', null, true],
    ['2.5', null, true],
    ['-3', null, true],
    ['many', null, true],
    ['30/h', null, true],
    ['1,000', null, true],
  ])('reads AUTH_EMAIL_LIMIT_PER_HOUR %p as %p (unrecognised: %s)', (value, perHour, unrecognisedLimit) => {
    expect(loadConfiguration(env({ AUTH_EMAIL_LIMIT_PER_HOUR: value })).authMail).toMatchObject({ perHour, unrecognisedLimit });
  });
});
