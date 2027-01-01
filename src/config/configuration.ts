import { pathIdleLimitSecondsOf } from './engine-path';
import { EnvironmentVariables, NodeEnv, PushMode } from './env.validation';

export interface AppConfig {
  nodeEnv: NodeEnv;
  port: number;
  corsOrigins: string[];
}

export interface DatabaseConfig {
  url: string;
}

export interface JwtConfig {
  secret: string;
  issuer: string;
  jwksUri: string;
  audience?: string;
}

export interface AiEngineConfig {
  baseUrl: string;
  apiKey: string;
  /**
   * AI_ENGINE_TIMEOUT_MS when it was SET, else undefined (M1, Tidskedjan): the
   * API then waits as long as the engine says its route can take, counted from
   * GET /api/v1/timing (engine-timing.ts waitMsFor), and 120 s for an engine
   * that says nothing.
   */
  timeoutMs?: number;
  /**
   * How long the road to the engine holds a request that sends nothing, in seconds, or undefined when it holds
   * it as long as it takes (omgång 15, src/config/engine-path.ts): AI_ENGINE_PATH_IDLE_LIMIT_SECONDS when it
   * was set (0 is none), else what the address says: 300 for a public https address, none for the private
   * network, localhost and private addresses. The API holds every wait, and the deadline it sends the engine,
   * to this less a margin (engine-timing.ts clampToPath).
   */
  pathIdleLimitSeconds?: number;
}

export interface ThrottleConfig {
  ttlSeconds: number;
  limit: number;
  redisUrl?: string;
}

export interface SupabaseAdminConfig {
  url?: string;
  serviceRoleKey?: string;
}

/** What the operator has said of the mail an invitation is (AUTH_SMTP, AUTH_EMAIL_LIMIT_PER_HOUR): the administrator's start page tells it. */
export interface AuthMailConfig {
  /** `custom`: the project sends through its own SMTP. `not-stated`: nobody has said, and Supabase's own sender lets two an hour through. */
  smtp: 'custom' | 'not-stated';
  /** AUTH_SMTP is set, and to something that is not `custom`: read as `not-stated`, and said in the log once at start. */
  unrecognised: boolean;
  perHour: number | null;
  /** AUTH_EMAIL_LIMIT_PER_HOUR is set, and to something that is no whole number from 1 to 100 000: read as not set, and said in the log once at start. */
  unrecognisedLimit: boolean;
}

/** "Logga in med skolkonto": SCHOOL_ACCOUNTS=on. Off, no school-account row can be saved. */
export interface SignInConfig {
  schoolAccounts: boolean;
}

export interface PublicViewerConfig {
  /** Undefined: X-Viewer-Client-Ip is never trusted. */
  proxyKey?: string;
}

export interface PushConfig {
  /** PUSH_NOTIFICATIONS=expo. False: nothing about push leaves the process. */
  enabled: boolean;
  /** Bearer for Expo's enhanced push security; undefined sends none. */
  accessToken?: string;
  /** Without a trailing slash: `${apiUrl}/send`, `${apiUrl}/getReceipts`. */
  apiUrl: string;
}

export interface Ss12000Config {
  /** INTEGRATION_SECRETS_KEY, decoded; undefined: credentials cannot be saved. */
  secretsKey?: Buffer;
  secretsKeyPrevious?: Buffer;
  /** The background tick (SS12000_BACKGROUND, default on). */
  background: boolean;
  /** Loopback allowed for the client: SS12000_ALLOW_INSECURE_LOCAL=1 under NODE_ENV=test only. */
  allowInsecureLocal: boolean;
}

export interface GallringConfig {
  /** The nightly gallring tick (GALLRING_BACKGROUND, default on). */
  background: boolean;
}

export interface SchoolExportConfig {
  /** The whole-school export's 30-second job (SCHOOL_EXPORT_BACKGROUND, default on). */
  background: boolean;
}

export interface CoverRequestsConfig {
  /** The 5-minute settling of vikarieförfrågningar (COVER_REQUESTS_BACKGROUND, default on). */
  background: boolean;
}

export interface CrisisConfig {
  /** The quarter-hourly look at alarms left open (CRISIS_BACKGROUND, default on). */
  background: boolean;
}

export interface AbsenceWatchConfig {
  /** The nightly absence watch (ABSENCE_WATCH_BACKGROUND, default on). */
  background: boolean;
}

export interface MealLetterConfig {
  /** The daily letter to the kitchen (MEAL_LETTER_BACKGROUND, default on). */
  background: boolean;
}

export interface ReportingRateConfig {
  /** The nightly reporting rate (REPORTING_RATE_BACKGROUND, default on). */
  background: boolean;
}

export interface ComingDigestConfig {
  /** Kommande's daily summary (COMING_DIGEST_BACKGROUND, default on). */
  background: boolean;
}

export interface PupilChangesConfig {
  /** The 5-minute pass that makes the planned class changes and ends whose day has come (PUPIL_CHANGES_BACKGROUND, default on). */
  background: boolean;
}

export interface AbsenceStatsConfig {
  /** The nightly months' sums of Frånvarostatistik (ABSENCE_STATS_BACKGROUND, default on). */
  background: boolean;
}

export interface AckConfig {
  /** The reminder pass of Kvittens (ACK_BACKGROUND, default on). */
  background: boolean;
}

export interface LeaveConsentConfig {
  /** The pass over the leave requests that wait for every guardian's consent (LEAVE_CONSENT_BACKGROUND, default on). */
  background: boolean;
}

export interface FirstScheduleConfig {
  /** *Lägg ett första schema* asks the engine first (FIRST_SCHEDULE_ENGINE, default off). */
  engine: boolean;
}

/** Schemaförslag (src/optimization/schedule-candidates.service.ts). */

export interface CandidatesConfig {
  /** CANDIDATE_MAX_SECONDS: the solve budget of every candidate, KEEP's included, 5..120 (30). */
  maxSeconds: number;
  /** CANDIDATE_RUNS_MAX: active runs across schools, 1..10 (2). */
  runsMax: number;
  /** CANDIDATE_SOLVER_WORKERS: CP-SAT workers per candidate solve, 1..16 (4). */
  solverWorkers: number;
  /** The quarter-hourly sweep (CANDIDATES_BACKGROUND, default on). */
  background: boolean;
}

/** Lärarval F3 (src/optimization/staffing-search.service.ts). */
export interface StaffingSearchConfig {
  /** STAFFING_SEARCH_BUDGET_SECONDS: how long a search may run, 60..3600 (900). */
  budgetSeconds: number;
  /** STAFFING_SEARCH_CONCURRENCY: evaluations asked of the engine at once, 1..6 (1: the engine counts one at a time for every school). */
  concurrency: number;
}

export const DEFAULT_STAFFING_SEARCH_CONFIG: Readonly<StaffingSearchConfig> = {
  budgetSeconds: 900,
  concurrency: 1,
};

/** The defaults env.validation states, for a caller handed an environment without them. */
export const DEFAULT_CANDIDATES_CONFIG: Readonly<CandidatesConfig> = {
  maxSeconds: 30,
  runsMax: 2,
  solverWorkers: 4,
  background: true,
};

export const DEFAULT_EXPO_PUSH_API_URL = 'https://exp.host/--/api/v2/push';

export interface Configuration {
  app: AppConfig;
  database: DatabaseConfig;
  jwt: JwtConfig;
  aiEngine: AiEngineConfig;
  throttle: ThrottleConfig;
  supabase: SupabaseAdminConfig;
  authMail: AuthMailConfig;
  publicViewer: PublicViewerConfig;
  signIn: SignInConfig;
  push: PushConfig;
  ss12000: Ss12000Config;
  gallring: GallringConfig;
  schoolExport: SchoolExportConfig;
  coverRequests: CoverRequestsConfig;
  crisis: CrisisConfig;
  absenceWatch: AbsenceWatchConfig;
  mealLetter: MealLetterConfig;
  reportingRate: ReportingRateConfig;
  comingDigest: ComingDigestConfig;
  absenceStats: AbsenceStatsConfig;
  pupilChanges: PupilChangesConfig;
  ack: AckConfig;
  leaveConsent: LeaveConsentConfig;
  candidates: CandidatesConfig;
  staffingSearch: StaffingSearchConfig;
  firstSchedule: FirstScheduleConfig;
}

/** AUTH_EMAIL_LIMIT_PER_HOUR as a limit: a whole number from 1 to 100 000, blank as none; anything else is none, and said. */
function authEmailLimitOf(value: string | undefined): Pick<AuthMailConfig, 'perHour' | 'unrecognisedLimit'> {
  const word = (value ?? '').trim();
  const limit = Number(word);
  const stands = word !== '' && Number.isInteger(limit) && limit >= 1 && limit <= 100_000;
  return { perHour: stands ? limit : null, unrecognisedLimit: word !== '' && !stands };
}

/** AUTH_SMTP as the operator's word: `custom` in any case and with blanks around it; anything else is no word at all. */
function authSmtpOf(value: string | undefined): Pick<AuthMailConfig, 'smtp' | 'unrecognised'> {
  const word = (value ?? '').trim().toLowerCase();
  return { smtp: word === 'custom' ? 'custom' : 'not-stated', unrecognised: word !== '' && word !== 'custom' };
}

/**
 * Maps the validated environment into a nested, strongly-typed config tree.
 * Consumers read these via `ConfigService.get<...>('app' | 'jwt' | ...)`,
 * so no part of the app ever touches `process.env` directly.
 */
export function loadConfiguration(env: EnvironmentVariables): Configuration {
  return {
    app: {
      nodeEnv: env.NODE_ENV,
      port: env.PORT,
      corsOrigins: (env.CORS_ORIGINS ?? '')
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0),
    },
    database: {
      url: env.DATABASE_URL,
    },
    jwt: {
      secret: env.JWT_SECRET,
      issuer: env.JWT_ISSUER,
      // Supabase publishes its rotating ES256 signing keys under the issuer,
      // which is why JWT_ISSUER is required rather than optional.
      jwksUri: `${env.JWT_ISSUER.replace(/\/+$/, '')}/.well-known/jwks.json`,
      audience: env.JWT_AUDIENCE,
    },
    aiEngine: {
      baseUrl: env.AI_ENGINE_URL,
      apiKey: env.AI_ENGINE_API_KEY,
      timeoutMs: env.AI_ENGINE_TIMEOUT_MS,
      pathIdleLimitSeconds: pathIdleLimitSecondsOf(env.AI_ENGINE_URL, env.AI_ENGINE_PATH_IDLE_LIMIT_SECONDS),
    },
    throttle: {
      ttlSeconds: env.THROTTLE_TTL_SECONDS,
      limit: env.THROTTLE_LIMIT,
      redisUrl: env.REDIS_URL && env.REDIS_URL.length > 0 ? env.REDIS_URL : undefined,
    },
    supabase: {
      url: env.SUPABASE_URL,
      serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
    },
    authMail: {
      ...authSmtpOf(env.AUTH_SMTP),
      ...authEmailLimitOf(env.AUTH_EMAIL_LIMIT_PER_HOUR),
    },
    publicViewer: {
      proxyKey: env.PUBLIC_VIEWER_PROXY_KEY && env.PUBLIC_VIEWER_PROXY_KEY.length > 0 ? env.PUBLIC_VIEWER_PROXY_KEY : undefined,
    },
    signIn: {
      schoolAccounts: env.SCHOOL_ACCOUNTS === 'on',
    },
    push: {
      enabled: env.PUSH_NOTIFICATIONS === PushMode.Expo,
      accessToken: env.EXPO_ACCESS_TOKEN && env.EXPO_ACCESS_TOKEN.length > 0 ? env.EXPO_ACCESS_TOKEN : undefined,
      apiUrl: (env.EXPO_PUSH_API_URL && env.EXPO_PUSH_API_URL.length > 0 ? env.EXPO_PUSH_API_URL : DEFAULT_EXPO_PUSH_API_URL).replace(/\/+$/, ''),
    },
    ss12000: {
      secretsKey: env.INTEGRATION_SECRETS_KEY ? Buffer.from(env.INTEGRATION_SECRETS_KEY, 'base64') : undefined,
      secretsKeyPrevious: env.INTEGRATION_SECRETS_KEY_PREVIOUS ? Buffer.from(env.INTEGRATION_SECRETS_KEY_PREVIOUS, 'base64') : undefined,
      background: env.SS12000_BACKGROUND !== 'off',
      allowInsecureLocal: env.SS12000_ALLOW_INSECURE_LOCAL === '1' && env.NODE_ENV === NodeEnv.Test,
    },
    gallring: {
      background: env.GALLRING_BACKGROUND !== 'off',
    },
    schoolExport: {
      background: env.SCHOOL_EXPORT_BACKGROUND !== 'off',
    },
    coverRequests: {
      background: env.COVER_REQUESTS_BACKGROUND !== 'off',
    },
    crisis: {
      background: env.CRISIS_BACKGROUND !== 'off',
    },
    absenceWatch: {
      background: env.ABSENCE_WATCH_BACKGROUND !== 'off',
    },
    mealLetter: {
      background: env.MEAL_LETTER_BACKGROUND !== 'off',
    },
    reportingRate: {
      background: env.REPORTING_RATE_BACKGROUND !== 'off',
    },
    comingDigest: {
      background: env.COMING_DIGEST_BACKGROUND !== 'off',
    },
    absenceStats: {
      background: env.ABSENCE_STATS_BACKGROUND !== 'off',
    },
    pupilChanges: {
      background: env.PUPIL_CHANGES_BACKGROUND !== 'off',
    },
    ack: {
      background: env.ACK_BACKGROUND !== 'off',
    },
    leaveConsent: {
      background: env.LEAVE_CONSENT_BACKGROUND !== 'off',
    },
    firstSchedule: {
      engine: env.FIRST_SCHEDULE_ENGINE === 'on',
    },
    candidates: {
      maxSeconds: env.CANDIDATE_MAX_SECONDS ?? DEFAULT_CANDIDATES_CONFIG.maxSeconds,
      runsMax: env.CANDIDATE_RUNS_MAX ?? DEFAULT_CANDIDATES_CONFIG.runsMax,
      solverWorkers: env.CANDIDATE_SOLVER_WORKERS ?? DEFAULT_CANDIDATES_CONFIG.solverWorkers,
      background: env.CANDIDATES_BACKGROUND !== 'off',
    },
    staffingSearch: {
      budgetSeconds: env.STAFFING_SEARCH_BUDGET_SECONDS ?? DEFAULT_STAFFING_SEARCH_CONFIG.budgetSeconds,
      concurrency: env.STAFFING_SEARCH_CONCURRENCY ?? DEFAULT_STAFFING_SEARCH_CONFIG.concurrency,
    },
  };
}
