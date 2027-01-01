import { plainToInstance, Transform } from 'class-transformer';
import {
  IsIn,
  Matches,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  MinLength,
  IsString,
  IsUrl,
  Max,
  Min,
  ValidateIf,
  validateSync,
} from 'class-validator';

/** Unset, or set to nothing (`X=""` in an env file): both mean "not configured". */
const isBlank = (value: unknown): boolean => value === undefined || value === null || value === '';

export enum PushMode {
  Off = 'off',
  Expo = 'expo',
}

export enum NodeEnv {
  Development = 'development',
  Production = 'production',
  Test = 'test',
}

/**
 * Strongly-typed schema for every environment variable the API depends on.
 * Validation runs once at bootstrap; the process refuses to start if a
 * required secret/URL is missing or malformed (fail fast, never hardcode).
 */
export class EnvironmentVariables {
  @IsEnum(NodeEnv)
  NODE_ENV: NodeEnv = NodeEnv.Development;

  // NOTE: numeric fields need explicit `: number` annotations — TypeScript
  // only emits accurate design:type metadata for declared types, and
  // class-transformer's implicit conversion relies on it.
  @IsInt()
  @Min(0)
  @Max(65535)
  PORT: number = 3000;

  @IsOptional()
  @IsString()
  CORS_ORIGINS?: string;

  @IsString()
  @IsNotEmpty()
  DATABASE_URL!: string;

  /**
   * Symmetric key for first-party service tokens (see src/auth). Supabase user
   * tokens are ES256 and verified against the JWKS endpoint instead, so this
   * signs nothing the API issues — it only verifies tokens minted out-of-band,
   * such as the benchmark harness in scripts/bench.
   */
  @IsString()
  @IsNotEmpty()
  JWT_SECRET!: string;

  /**
   * Required: the API derives the JWKS URI from it, so an unset value would
   * mean every Supabase-issued access token fails verification at runtime.
   * Must be `<SUPABASE_URL>/auth/v1`.
   */
  @IsString()
  @IsNotEmpty()
  JWT_ISSUER!: string;

  @IsOptional()
  @IsString()
  JWT_AUDIENCE?: string;

  /*
   * A URL, not merely a non-empty string.
   *
   * `@IsNotEmpty` alone let the literal "undefined" through — which is what an
   * environment variable interpolated from a value that was never set looks
   * like — and the app booted happily. The failure surfaced on the first
   * attempt to generate a schedule, as "AI engine unavailable": axios refuses
   * to parse "undefined/v1/schedule" and throws a TypeError, which is neither a
   * timeout nor an AxiosError and so falls through to the proxy's most generic
   * message. Nothing in it says the URL is the problem, and the obvious next
   * move — is the engine up? — finds an engine that is perfectly healthy.
   *
   * Boot is the right place to notice. A misconfigured deployment should refuse
   * to start rather than run until somebody presses the button that needs it.
   *
   * `require_tld: false` because the engine answers at `localhost` in
   * development and at a bare service name (`http://solver:8000`) inside
   * compose; neither has a dot in it and both are correct.
   *
   * `require_protocol: true` is the half that does the work. Without it
   * validator.js accepts a bare hostname, so "undefined" and "localhost:8000"
   * both passed — and "undefined" is the exact value this rule exists to catch.
   * Found by the test, not by reading the option list.
   */
  @IsString()
  @IsNotEmpty()
  @IsUrl({
    require_tld: false,
    require_protocol: true,
    protocols: ['http', 'https'],
  })
  AI_ENGINE_URL!: string;

  @IsString()
  @IsNotEmpty()
  AI_ENGINE_API_KEY!: string;

  /**
   * OPTIONAL (M1, Tidskedjan): how long the API waits for one call to the engine, in
   * milliseconds. Unset, which is what DEPLOYMENT.md §5 recommends, the API waits
   * as long as the engine says its route can take (GET /api/v1/timing) plus a
   * margin, so nothing is set in two places. Set, it is the wait, the request
   * carries it as its deadline (the engine answers inside it, with a shorter
   * search if it must), and a start in production that finds it shorter than the
   * engine can need is refused with the sentence that says which number to change
   * (EngineTimingService).
   *
   * SET TO NOTHING IS NOT SET (`AI_ENGINE_TIMEOUT_MS=""`, which is what clearing the field in a
   * host's dashboard leaves, as the file's own isBlank says for the other optional variables):
   * the implicit conversion turned "" into 0, which is under the minimum, and the API would not start.
   */
  @Transform(({ value, obj, key }) => (isBlank((obj as Record<string, unknown>)[key]) ? undefined : value))
  @IsOptional()
  @IsInt()
  @Min(1000)
  AI_ENGINE_TIMEOUT_MS?: number;

  /**
   * OPTIONAL (omgång 15, the 2026-11-23 incident): how long the ROAD to the engine holds a request that sends
   * nothing, in seconds. The engine says nothing while it solves, and Railway's edge closes such a request
   * after five minutes: a run that needed more ended at 300 s with "The AI engine returned an error" and no
   * report, whatever the engine's budget said. Unset, the API takes the limit from the address: 300 for a public
   * https address (the edge), none for Railway's private network (`<service>.railway.internal`), localhost and
   * private addresses (src/config/engine-path.ts). Set, it is the limit; 0 says the road holds a silent request
   * as long as it takes. The API holds every wait, and the deadline it sends the engine, to this less 10 s, so
   * that the engine answers (a TIMEOUT with its explanation) before the road closes.
   *
   * 0, or at least 30 s: a limit under half a minute leaves no wait once the margin is taken. Set to nothing
   * is not set, as for AI_ENGINE_TIMEOUT_MS.
   */
  // Blank includes a value of only spaces: implicit conversion makes that a 0, and here 0 is a setting (no limit),
  // which a stray space in a host's dashboard must not be able to turn the clamp off with.
  @Transform(({ value, obj, key }) => {
    const raw = (obj as Record<string, unknown>)[key];
    return isBlank(raw) || (typeof raw === 'string' && raw.trim() === '') ? undefined : value;
  })
  @IsOptional()
  @ValidateIf((_object, value: unknown) => value !== 0)
  @IsInt()
  @Min(30)
  @Max(86_400)
  AI_ENGINE_PATH_IDLE_LIMIT_SECONDS?: number;

  @IsInt()
  @Min(1)
  THROTTLE_TTL_SECONDS: number = 60;

  @IsInt()
  @Min(1)
  THROTTLE_LIMIT: number = 120;

  @IsOptional()
  @IsString()
  REDIS_URL?: string;

  /**
   * Supabase Auth admin access — required only for the user-invite flow
   * (`POST /api/v1/users`). All other endpoints work without it.
   */
  @IsOptional()
  @IsString()
  SUPABASE_URL?: string;

  @IsOptional()
  @IsString()
  SUPABASE_SERVICE_ROLE_KEY?: string;

  /**
   * The public viewer (src/publication/public-timetable.controller.ts): the
   * secret the web server sends with the viewer's own client address
   * (X-Viewer-Proxy-Key beside X-Viewer-Client-Ip), so each family reading a
   * timetable through the web is rate-limited on its own address rather than
   * all of them on the web server's. Unset, the header is ignored and the
   * limit is per caller address. At least 32 characters when set.
   */
  @IsOptional()
  @IsString()
  @MinLength(32)
  PUBLIC_VIEWER_PROXY_KEY?: string;

  /**
   * Push to the mobile app through Expo's push service (src/notifications).
   * `off` — the default, and what an unset variable means — makes push inert:
   * GET /push/config answers {enabled:false}, registration is refused (409
   * PUSH_DISABLED), no Expo request is made, no ticket stored, no receipt
   * checked. `expo` turns it on; see docs/DEPLOYMENT.md for what must exist
   * first (a data processing agreement, EAS credentials, a native build).
   */
  @IsEnum(PushMode)
  PUSH_NOTIFICATIONS: PushMode = PushMode.Off;

  /**
   * Sent as a Bearer token only when set: Expo requires it once "enhanced
   * push security" is enabled for the EAS project, and not otherwise. Empty
   * is unset.
   */
  @ValidateIf((env: EnvironmentVariables) => !isBlank(env.EXPO_ACCESS_TOKEN))
  @IsString()
  @MinLength(20)
  EXPO_ACCESS_TOKEN?: string;

  /**
   * Expo's push API base (…/push/send and …/push/getReceipts beneath it).
   * HTTPS only: a token and every recipient's device token travel in it.
   * Empty, like unset (`EXPO_PUSH_API_URL=""` in .env.example), means Expo's own.
   */
  @ValidateIf((env: EnvironmentVariables) => !isBlank(env.EXPO_PUSH_API_URL))
  @IsUrl({ require_tld: true, require_protocol: true, protocols: ['https'] })
  EXPO_PUSH_API_URL?: string;

  /**
   * The key the SS12000 source's credentials are sealed with (AES-256-GCM,
   * src/integration/ss12000-sync/secret-box.ts): base64 of exactly 32 bytes,
   * `openssl rand -base64 32`. Unset: no credential can be saved (503
   * SS12000_SECRETS_NOT_CONFIGURED) and nothing is ever stored in plaintext.
   * Never in the database, never in a log.
   */
  @ValidateIf((env: EnvironmentVariables) => !isBlank(env.INTEGRATION_SECRETS_KEY))
  @Matches(/^[A-Za-z0-9+/]{43}=$/)
  INTEGRATION_SECRETS_KEY?: string;

  /** The key before the last rotation: still decrypts, never encrypts. Same shape. */
  @ValidateIf((env: EnvironmentVariables) => !isBlank(env.INTEGRATION_SECRETS_KEY_PREVIOUS))
  @Matches(/^[A-Za-z0-9+/]{43}=$/)
  INTEGRATION_SECRETS_KEY_PREVIOUS?: string;

  /**
   * The SS12000 sync's background tick (nightly runs, housekeeping). `on`
   * unless set to `off`; the test setup turns it off, and a scheduled run
   * still happens only for a source whose admin enabled the schedule.
   */
  @IsIn(['on', 'off'])
  SS12000_BACKGROUND: string = 'on';

  /**
   * The nightly gallring (src/gallring/gallring.job.ts). `on` unless set to
   * `off`; the test setup turns it off. A school loses nothing until its
   * admin has recorded a retention period on /admin/dataskydd.
   */
  @IsIn(['on', 'off'])
  GALLRING_BACKGROUND: string = 'on';

  /**
   * The whole-school export's job (src/school-export/school-export.job.ts):
   * every 30 s it takes the oldest order, if any, and builds its file. `on`
   * unless set to `off`; the test setup turns it off. With no order it is one
   * query and one expiry check a pass.
   */
  @IsIn(['on', 'off'])
  SCHOOL_EXPORT_BACKGROUND: string = 'on';

  /**
   * The settling of vikarieförfrågningar (src/cover/cover-requests.job.ts). `on`
   * unless set to `off`; the test setup turns it off. A request past its time
   * cannot be answered either way: the job settles the stored status.
   */
  @IsIn(['on', 'off'])
  COVER_REQUESTS_BACKGROUND: string = 'on';

  /**
   * The look at alarms left open (src/crisis/crisis.job.ts, Krisläge). `on`
   * unless set to `off`; the test setup turns it off. An alarm nobody ended
   * is ended by the pass after 12 hours (a real one) or 3 (an exercise).
   */
  @IsIn(['on', 'off'])
  CRISIS_BACKGROUND: string = 'on';

  /**
   * The nightly absence watch (src/absence-watch/absence-watch.job.ts). `on`
   * unless set to `off`; the test setup turns it off. A school is watched only
   * when its administrator has turned the bevakning on (off until then), so
   * on does nothing for a school that has not.
   */
  @IsIn(['on', 'off'])
  ABSENCE_WATCH_BACKGROUND: string = 'on';

  /**
   * Måltidskollen's daily letter to the kitchen (src/meal-counts/meal-letter.job.ts):
   * a two-minute look at which schools have passed their cut-off today. It sends
   * only for a school whose administrator has turned the letter on and given an
   * address (off until then), so on does nothing for a school that has not. `on`
   * unless set to `off`; the test setup turns it off.
   */
  @IsIn(['on', 'off'])
  MEAL_LETTER_BACKGROUND: string = 'on';

  /**
   * The nightly reporting rate (src/reporting-rate/reporting-rate.job.ts):
   * it stores each teacher's held and reported lessons for the last 90 days
   * for every school with lessons, and sends the reminders and the weekly
   * notice of the schools that turned them on. `on` unless set to `off`; the
   * test setup turns it off.
   */
  @IsIn(['on', 'off'])
  REPORTING_RATE_BACKGROUND: string = 'on';

  /**
   * Kommande's daily summary (src/coming/coming-digest.job.ts): at 17:00 it
   * tells pupils and guardians whose list has changed, for the schools that
   * turned it on. `on` unless set to `off`; the test setup turns it off.
   */
  @IsIn(['on', 'off'])
  COMING_DIGEST_BACKGROUND: string = 'on';

  /**
   * The nightly months' sums of Frånvarostatistik (src/absence-stats/absence-stats.job.ts):
   * it counts the school's and each class's absence by month, without a pupil's
   * id, for every school with lessons. `on` unless set to `off`; the test setup
   * turns it off.
   */
  @IsIn(['on', 'off'])
  ABSENCE_STATS_BACKGROUND: string = 'on';

  /**
   * The planned class changes and ends (src/pupil-changes/pupil-changes.job.ts): every five minutes it makes those whose
   * day has come. `on` unless set to `off`; the test setup turns it off.
   */
  @IsIn(['on', 'off'])
  PUPIL_CHANGES_BACKGROUND: string = 'on';

  /**
   * M15 B: whether *Lägg ett första schema* asks the engine first, for as many of the tray's lessons as go (src/first-schedule/first-schedule.engine.ts, DEPLOYMENT §61). `off`
   * unless set to `on`: with it off the run is the board's own steps alone.
   */
  @IsIn(['on', 'off'])
  FIRST_SCHEDULE_ENGINE: string = 'off';

  /**
   * Kvittens' reminder pass (src/ack/ack.job.ts): once to each guardian who has
   * not confirmed a request whose time the school chose has come. `on` unless
   * set to `off`; the test setup turns it off. A school without kvittens, or
   * with no reminder time, has nothing for it to do.
   */
  @IsIn(['on', 'off'])
  ACK_BACKGROUND: string = 'on';

  /**
   * Ledighetspolicyns pass (src/family/leave-consent.job.ts): once to each guardian
   * who has not answered a request for consent two days after it was filed, and the
   * mentors' notices for a request a custody that ended made clear. `on` unless set to
   * `off`; the test setup turns it off. A school that asks for no consent has nothing for
   * it to do.
   */
  @IsIn(['on', 'off'])
  LEAVE_CONSENT_BACKGROUND: string = 'on';

  /**
   * Schemaförslag (src/optimization/schedule-candidates.service.ts): the solve
   * budget, in seconds, of every candidate, KEEP's included, so the emphases
   * are compared at one budget (the engine takes the smaller of this and its
   * own SOLVER_MAX_TIME_SECONDS). The engine accepts 5..600; the gateway
   * holds it to two minutes, because a run of four is four of these one after
   * another and must finish well inside the half hour after which the sweep
   * gives a run up.
   */
  @IsInt()
  @Min(5)
  @Max(120)
  CANDIDATE_MAX_SECONDS: number = 30;

  /**
   * How many candidate runs may be active at once, across every school the
   * instance serves (app.schedule_candidate_runs_active()). Each is a
   * sequence of solves on the one engine, which has no queue of its own, so
   * the next school is told to wait (409 CANDIDATES_BUSY) instead.
   */
  @IsInt()
  @Min(1)
  @Max(10)
  CANDIDATE_RUNS_MAX: number = 2;

  /**
   * CP-SAT's workers per candidate solve (the engine's search.workers). A
   * Generera solve uses every core; a candidate leaves room for the school
   * that presses Generera meanwhile.
   */
  @IsInt()
  @Min(1)
  @Max(16)
  CANDIDATE_SOLVER_WORKERS: number = 4;

  /**
   * The quarter-hourly sweep of candidate runs (app.schedule_candidates_sweep):
   * a run whose task is gone is marked FAILED, and runs older than a week are
   * deleted. `on` unless set to `off`; the test setup turns it off. Every
   * start sweeps first regardless, so a year is never held by a lost run.
   */
  @IsIn(['on', 'off'])
  CANDIDATES_BACKGROUND: string = 'on';

  /**
   * Lärarval F3 (src/optimization/staffing-search.service.ts): how long a search for the choice of teachers that eases the week
   * may run, in seconds. It is an anytime search (the best state so far is always a valid proposal), so the budget only decides
   * how far it gets: 15 minutes by default, which reaches a local optimum on a year of the size the study measured. It does not
   * count the time the search waits for a Generera run or a schemaförslag run of the year, nor for the engine; a run is ended by the
   * clock after 55 minutes whatever this says (SEARCH_WALL_CLOCK_MAX_MS), before the sweep's own hour.
   */
  @IsInt()
  @Min(60)
  @Max(3600)
  STAFFING_SEARCH_BUDGET_SECONDS: number = 900;

  /**
   * Evaluations a search asks of the engine at once. ONE, and the engine is why: it is shared by every school (production has one
   * replica) and counts one candidate at a time in a gate of its own that cannot be raised (optimization-engine
   * app/api/v1/week_bounds.py): a request beyond it is answered 429 and the search waits, outside its own time. A number above one
   * only pays when the engine has more replicas than one, each with its own gate; with one replica it is waiting in more places.
   */
  @IsInt()
  @Min(1)
  @Max(6)
  STAFFING_SEARCH_CONCURRENCY: number = 1;

  /**
   * "Logga in med skolkonto" (src/sign-in, migration 20261020090000). `off`,
   * the default and what an unset variable means, keeps it inert: no school
   * can save a school-account row (409 SIGN_IN_NOT_AVAILABLE), so with no
   * row /login's lookup answers no provider and deploying the code changes
   * no sign-in. Turn it `on` after the access-token hook and the providers
   * are set up (docs/DEPLOYMENT.md §11). Turning it off later only stops
   * changes; the rows that exist keep working.
   */
  @IsIn(['on', 'off'])
  SCHOOL_ACCOUNTS: string = 'off';

  /**
   * Lets the SS12000 client connect to a loopback address (the tests' TLS
   * mock provider). Refused unless NODE_ENV=test; https is never relaxed.
   */
  @ValidateIf((env: EnvironmentVariables) => !isBlank(env.SS12000_ALLOW_INSECURE_LOCAL))
  @IsIn(['0', '1'])
  SS12000_ALLOW_INSECURE_LOCAL?: string;

  /**
   * OPTIONAL (Första veckan utan operatören): the operator's word that the Supabase Auth project sends its mail through its OWN SMTP
   * (Authentication → SMTP). Every invitation and every password reset is a mail from Supabase Auth, and Supabase's own sender lets
   * two an hour through, so the administrator's start page says whether anybody has said otherwise. The API cannot read the project's
   * setting: the token that does is the operator's own (docs/DEPLOYMENT.md §7.1). `custom` (in any case, with blanks around it), or
   * nothing; blank is nothing. ANY OTHER VALUE IS READ AS NOTHING AND SAID IN THE LOG at start (users/invitation-channel.ts), never a
   * refused start: the variable changes what the page says and nothing the API does, and a refused start is an API that is down.
   */
  @IsOptional()
  @IsString()
  AUTH_SMTP?: string;

  /**
   * OPTIONAL: the project's mail limit an hour, as the operator read it under Authentication → Rate Limits (30 is what a project gets
   * with its own SMTP). The administrator's page says how long a mass invitation takes at it. A whole number from 1 to 100 000, and
   * blank is not set. ANY OTHER VALUE (`30/h`) IS READ AS NOT SET AND SAID IN THE LOG at start, as for AUTH_SMTP: it changes only what
   * a page says, and a refused start is an API that is down.
   */
  @IsOptional()
  @IsString()
  AUTH_EMAIL_LIMIT_PER_HOUR?: string;
}

export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const validated = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });

  const errors = validateSync(validated, {
    skipMissingProperties: false,
    whitelist: false,
  });

  const offendingNames = errors.map((error) => error.property);
  // The loopback escape hatch exists for the test suite alone.
  if (validated.SS12000_ALLOW_INSECURE_LOCAL === '1' && validated.NODE_ENV !== NodeEnv.Test) {
    offendingNames.push('SS12000_ALLOW_INSECURE_LOCAL');
  }

  if (offendingNames.length > 0) {
    // Surface only the offending variable names — never echo secret values.
    const offending = offendingNames.join(', ');
    throw new Error(
      `Invalid or missing environment variables: ${offending}. ` +
        'See .env.example for the required configuration.',
    );
  }

  return validated;
}
