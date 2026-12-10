// The decorators class-validator reads are emitted as metadata, and nothing
// else in this file pulls the polyfill in — Nest's own bootstrap normally does.
import 'reflect-metadata';
import { validateEnv } from './env.validation';

/*
 * The environment is the one input nothing else can guard.
 *
 * A bad value here does not fail a request, it fails the whole deployment —
 * usually much later, and usually somewhere that reads like a different bug.
 * `AI_ENGINE_URL` is the case that prompted these: it was validated as a
 * non-empty string, so the literal "undefined" — what an unset variable
 * interpolates to — passed, the app booted, and the first attempt to generate a
 * schedule answered "AI engine unavailable". Axios cannot parse
 * "undefined/v1/schedule" and throws a TypeError, which is neither a timeout
 * nor an AxiosError and falls through to the proxy's most generic message.
 * Nothing in it points at the URL, and the obvious next move — is the engine
 * up? — finds an engine that is perfectly healthy.
 */

/** The smallest environment that validates, so a test can break one thing. */
const valid = () => ({
  NODE_ENV: 'test',
  PORT: '4000',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
  JWT_SECRET: 'a-secret-long-enough-to-be-plausible-0000',
  JWT_ISSUER: 'https://example.invalid/auth/v1',
  AI_ENGINE_URL: 'http://localhost:8000',
  AI_ENGINE_API_KEY: 'a-key-long-enough-to-be-plausible-000000',
  AI_ENGINE_TIMEOUT_MS: '15000',
  THROTTLE_TTL_SECONDS: '60',
  THROTTLE_LIMIT: '100',
});

describe('validateEnv', () => {
  it('accepts a complete environment', () => {
    expect(() => validateEnv(valid())).not.toThrow();
  });

  describe('AI_ENGINE_URL', () => {
    it.each([
      ['the literal string an unset variable interpolates to', 'undefined'],
      ['a bare host with no protocol', 'localhost:8000'],
      ['a path with no origin', '/v1/schedule'],
      ['a protocol the client cannot speak', 'ftp://engine:8000'],
      ['whitespace that survived a copy-paste', '  '],
    ])('refuses %s', (_label, value) => {
      expect(() => validateEnv({ ...valid(), AI_ENGINE_URL: value })).toThrow(
        /AI_ENGINE_URL/,
      );
    });

    it.each([
      ['localhost in development', 'http://localhost:8000'],
      ['a compose service name, which has no dot in it', 'http://solver:8000'],
      ['a real host over TLS', 'https://engine.schemapro.example'],
    ])('accepts %s', (_label, value) => {
      expect(() => validateEnv({ ...valid(), AI_ENGINE_URL: value })).not.toThrow();
    });
  });

  describe('AI_ENGINE_TIMEOUT_MS (M1: optional, best left unset)', () => {
    const without = () => {
      const { AI_ENGINE_TIMEOUT_MS: _dropped, ...rest } = valid();
      return rest;
    };

    it('may be left out: the API then waits as long as the engine says (EngineTimingService), and there is no default to mistake for a setting', () => {
      const validated = validateEnv(without());

      expect(validated.AI_ENGINE_TIMEOUT_MS).toBeUndefined();
    });

    it('may be set to nothing, which is what clearing the field in a host leaves and is not a setting either (spaces too: they are no 0, and 0 says there is no limit)', () => {
      expect(() => validateEnv({ ...without(), AI_ENGINE_TIMEOUT_MS: undefined })).not.toThrow();
      for (const blank of ['', null]) {
        expect(validateEnv({ ...valid(), AI_ENGINE_TIMEOUT_MS: blank }).AI_ENGINE_TIMEOUT_MS).toBeUndefined();
      }
    });

    it.each([['the docs recommend', '240000'], ['one second, the least', '1000']])('accepts what %s', (_label, value) => {
      expect(validateEnv({ ...valid(), AI_ENGINE_TIMEOUT_MS: value }).AI_ENGINE_TIMEOUT_MS).toBe(Number(value));
    });

    it.each([
      ['under a second', '999'],
      ['not a number', 'soon'],
      ['not a whole number of milliseconds', '1500.5'],
    ])('refuses %s', (_label, value) => {
      expect(() => validateEnv({ ...valid(), AI_ENGINE_TIMEOUT_MS: value })).toThrow(/AI_ENGINE_TIMEOUT_MS/);
    });
  });

  describe('AI_ENGINE_PATH_IDLE_LIMIT_SECONDS (omgång 15: how long the road holds a silent request)', () => {
    it('may be left out: the limit then comes from the address (engine-path.ts)', () => {
      expect(validateEnv(valid()).AI_ENGINE_PATH_IDLE_LIMIT_SECONDS).toBeUndefined();
    });

    it('may be set to nothing, which is what clearing the field in a host leaves and is not a setting either (spaces too: they are no 0, and 0 says there is no limit)', () => {
      for (const blank of ['', ' ', '   ', null, undefined]) {
        expect(validateEnv({ ...valid(), AI_ENGINE_PATH_IDLE_LIMIT_SECONDS: blank }).AI_ENGINE_PATH_IDLE_LIMIT_SECONDS).toBeUndefined();
      }
    });

    it.each([
      ['the edge’s five minutes', '300', 300],
      ['half a minute, the least', '30', 30],
      ['0, which says the road holds a silent request as long as it takes', '0', 0],
      ['a day, the most', '86400', 86_400],
    ])('accepts %s', (_label, value, expected) => {
      expect(validateEnv({ ...valid(), AI_ENGINE_PATH_IDLE_LIMIT_SECONDS: value }).AI_ENGINE_PATH_IDLE_LIMIT_SECONDS).toBe(expected);
    });

    it.each([
      ['under half a minute, which leaves no wait once the margin is taken', '29'],
      ['negative', '-1'],
      ['more than a day', '86401'],
      ['not a number', 'soon'],
      ['not a whole number of seconds', '300.5'],
    ])('refuses %s', (_label, value) => {
      expect(() => validateEnv({ ...valid(), AI_ENGINE_PATH_IDLE_LIMIT_SECONDS: value })).toThrow(/AI_ENGINE_PATH_IDLE_LIMIT_SECONDS/);
    });
  });

  it('names the offending variable and never echoes its value', () => {
    // The message goes to a log an operator reads, and half of these variables
    // are secrets.
    const secret = 'sk-this-must-never-appear-in-any-log-0000';
    expect(() => validateEnv({ ...valid(), AI_ENGINE_API_KEY: '' , JWT_SECRET: secret }))
      .toThrow(/AI_ENGINE_API_KEY/);
    try {
      validateEnv({ ...valid(), AI_ENGINE_API_KEY: '', JWT_SECRET: secret });
    } catch (error) {
      expect((error as Error).message).not.toContain(secret);
    }
  });

  it('refuses an environment missing required variables and names every one of them', () => {
    // A secret nobody copied into a new deployment is the commonest
    // misconfiguration there is; it must not be the one that boots.
    const incomplete: Record<string, unknown> = { ...valid() };
    delete incomplete['DATABASE_URL'];
    delete incomplete['JWT_SECRET'];

    expect(() => validateEnv(incomplete)).toThrow(
      'Invalid or missing environment variables: DATABASE_URL, JWT_SECRET. ' +
        'See .env.example for the required configuration.',
    );
  });

  describe('school accounts', () => {
    it('defaults to off, and takes on and off', () => {
      expect(validateEnv(valid()).SCHOOL_ACCOUNTS).toBe('off');
      expect(validateEnv({ ...valid(), SCHOOL_ACCOUNTS: 'on' }).SCHOOL_ACCOUNTS).toBe('on');
    });

    it('refuses anything else, naming the variable', () => {
      expect(() => validateEnv({ ...valid(), SCHOOL_ACCOUNTS: 'yes' })).toThrow(/SCHOOL_ACCOUNTS/);
    });
  });

  // Första veckan utan operatören: what the operator says of the mail an invitation is.
  describe('the mail of an invitation (AUTH_SMTP, AUTH_EMAIL_LIMIT_PER_HOUR)', () => {
    it.each([
      ['nothing said', {}],
      ['the project\'s own SMTP', { AUTH_SMTP: 'custom' }],
      ['the limit it was given', { AUTH_SMTP: 'custom', AUTH_EMAIL_LIMIT_PER_HOUR: '30' }],
      ['both left blank, as a dashboard that was cleared leaves them', { AUTH_SMTP: '', AUTH_EMAIL_LIMIT_PER_HOUR: '' }],
      // g483 L-2: the variable changes only what a page says, and a refused start is an API that is down. Any value starts the API; what it
      // means is loadConfiguration's (configuration.spec.ts) and the log's (users/invitation-channel.spec.ts).
      ['a word written another way', { AUTH_SMTP: 'Custom' }],
      ['a word with blanks around it', { AUTH_SMTP: ' custom ' }],
      ['a yes in other words', { AUTH_SMTP: 'true' }],
      ['an SMTP word it does not know', { AUTH_SMTP: 'builtin' }],
      ['a limit of only spaces, which is not a limit of 0', { AUTH_EMAIL_LIMIT_PER_HOUR: '  ' }],
    ])('accepts %s', (_label, extra) => {
      expect(() => validateEnv({ ...valid(), ...extra })).not.toThrow();
    });

    it('reads a limit as a number, and a blank one as none', () => {
      expect(validateEnv({ ...valid(), AUTH_EMAIL_LIMIT_PER_HOUR: '30' }).AUTH_EMAIL_LIMIT_PER_HOUR).toBe(30);
      expect(validateEnv({ ...valid(), AUTH_EMAIL_LIMIT_PER_HOUR: '' }).AUTH_EMAIL_LIMIT_PER_HOUR).toBeUndefined();
      expect(validateEnv({ ...valid(), AUTH_SMTP: 'custom' }).AUTH_SMTP).toBe('custom');
    });

    it.each([
      ['a limit of 0', { AUTH_EMAIL_LIMIT_PER_HOUR: '0' }, /AUTH_EMAIL_LIMIT_PER_HOUR/],
      ['a limit that is not a whole number', { AUTH_EMAIL_LIMIT_PER_HOUR: '2.5' }, /AUTH_EMAIL_LIMIT_PER_HOUR/],
      ['a limit that is words', { AUTH_EMAIL_LIMIT_PER_HOUR: 'many' }, /AUTH_EMAIL_LIMIT_PER_HOUR/],
      ['a limit no project has', { AUTH_EMAIL_LIMIT_PER_HOUR: '1000000' }, /AUTH_EMAIL_LIMIT_PER_HOUR/],
    ])('refuses %s', (_label, extra, name) => {
      expect(() => validateEnv({ ...valid(), ...extra })).toThrow(name);
    });
  });

  describe('SS12000 consumer', () => {
    it.each([
      ['a 32-byte base64 key and its predecessor', { INTEGRATION_SECRETS_KEY: Buffer.alloc(32, 1).toString('base64'), INTEGRATION_SECRETS_KEY_PREVIOUS: Buffer.alloc(32, 2).toString('base64') }],
      ['the tick off', { SS12000_BACKGROUND: 'off' }],
      ['the gallring tick off', { GALLRING_BACKGROUND: 'off' }],
      ['the absence watch tick off', { ABSENCE_WATCH_BACKGROUND: 'off' }],
      ['the kitchen letter tick off', { MEAL_LETTER_BACKGROUND: 'off' }],
      ['the whole-school export job off', { SCHOOL_EXPORT_BACKGROUND: 'off' }],
      ['the reporting rate tick off', { REPORTING_RATE_BACKGROUND: 'off' }],
      ['the kvittens reminder pass off', { ACK_BACKGROUND: 'off' }],
      ['the leave consent pass off', { LEAVE_CONSENT_BACKGROUND: 'off' }],
      ['the loopback override under NODE_ENV=test', { NODE_ENV: 'test', SS12000_ALLOW_INSECURE_LOCAL: '1' }],
      ['empty values', { INTEGRATION_SECRETS_KEY: '', SS12000_ALLOW_INSECURE_LOCAL: '' }],
    ])('accepts %s', (_label, extra) => {
      expect(() => validateEnv({ ...valid(), ...extra })).not.toThrow();
    });

    it.each([
      ['a key of 16 bytes', { INTEGRATION_SECRETS_KEY: Buffer.alloc(16, 1).toString('base64') }, /INTEGRATION_SECRETS_KEY/],
      ['a key that is not base64', { INTEGRATION_SECRETS_KEY: 'x'.repeat(44) }, /INTEGRATION_SECRETS_KEY/],
      ['a tick mode it does not know', { SS12000_BACKGROUND: 'maybe' }, /SS12000_BACKGROUND/],
      ['a gallring mode it does not know', { GALLRING_BACKGROUND: 'yes' }, /GALLRING_BACKGROUND/],
      ['an absence watch mode it does not know', { ABSENCE_WATCH_BACKGROUND: 'yes' }, /ABSENCE_WATCH_BACKGROUND/],
      ['a kitchen letter mode it does not know', { MEAL_LETTER_BACKGROUND: 'yes' }, /MEAL_LETTER_BACKGROUND/],
      ['a school export mode it does not know', { SCHOOL_EXPORT_BACKGROUND: 'yes' }, /SCHOOL_EXPORT_BACKGROUND/],
      ['a reporting rate mode it does not know', { REPORTING_RATE_BACKGROUND: 'yes' }, /REPORTING_RATE_BACKGROUND/],
      ['a kvittens mode it does not know', { ACK_BACKGROUND: 'yes' }, /ACK_BACKGROUND/],
      ['a leave consent mode it does not know', { LEAVE_CONSENT_BACKGROUND: 'yes' }, /LEAVE_CONSENT_BACKGROUND/],
      ['the loopback override outside NODE_ENV=test', { NODE_ENV: 'production', SS12000_ALLOW_INSECURE_LOCAL: '1' }, /SS12000_ALLOW_INSECURE_LOCAL/],
    ])('refuses %s, naming it and never echoing the value', (_label, extra, name) => {
      let message = '';
      try {
        validateEnv({ ...valid(), ...extra });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(name);
      for (const value of Object.values(extra)) if (String(value).length > 4) expect(message).not.toContain(String(value));
    });
  });

  describe('push', () => {
    it('is off when nothing is set', () => {
      expect(validateEnv(valid()).PUSH_NOTIFICATIONS).toBe('off');
    });

    it.each([
      ['expo', { PUSH_NOTIFICATIONS: 'expo' }],
      ['an access token of twenty characters', { EXPO_ACCESS_TOKEN: 'x'.repeat(20) }],
      ['an https push URL', { EXPO_PUSH_API_URL: 'https://exp.host/--/api/v2/push' }],
      ['the empty values .env.example ships', { PUSH_NOTIFICATIONS: 'off', EXPO_ACCESS_TOKEN: '', EXPO_PUSH_API_URL: '' }],
    ])('accepts %s', (_label, extra) => {
      expect(() => validateEnv({ ...valid(), ...extra })).not.toThrow();
    });

    it.each([
      ['a mode it does not know', { PUSH_NOTIFICATIONS: 'fcm' }, /PUSH_NOTIFICATIONS/],
      ['a short access token', { EXPO_ACCESS_TOKEN: 'x'.repeat(19) }, /EXPO_ACCESS_TOKEN/],
      ['a push URL over plain http, even to localhost', { EXPO_PUSH_API_URL: 'http://127.0.0.1:9000/push' }, /EXPO_PUSH_API_URL/],
      ['a push URL without a protocol', { EXPO_PUSH_API_URL: 'exp.host/--/api/v2/push' }, /EXPO_PUSH_API_URL/],
    ])('refuses %s', (_label, extra, name) => {
      expect(() => validateEnv({ ...valid(), ...extra })).toThrow(name);
    });
  });
});
