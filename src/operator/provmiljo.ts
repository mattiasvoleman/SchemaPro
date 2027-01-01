/*
 * Provmiljön (Q3b): det som är rent beslut i skriptet som startar den, så att det går att pröva utan Docker (scripts/provmiljo/provmiljo.ts gör resten: startar, väntar och skriver).
 *
 * En människa som ska lägga en årskurs och en hel skola på brädet (docs/provplan-forsta-schemat.md) ska kunna öppna det utan oss. Miljön är en lokal Supabase (databasen, inloggningen
 * och PostgREST, som webben talar med), Rastras gateway, motorn och webben, med demoskolan och Provskolan och en inloggning för schemaläggaren i var och en. Allt står på den egna datorn,
 * på adresser bara den når, med påhittade personer och utan mejl, push eller någon tjänst utanför.
 */

/** Allt som är fast i miljön: namn, portar och det som gateway och motor delar. Portarna är inte Supabases egna (54321–54329), så en egen `supabase start` krockar inte. */
export const PROVMILJO = {
  /** `project_id` i scripts/provmiljo/supabase/config.toml: Supabases containrar heter efter det (supabase_db_rastra-provmiljo). */
  supabaseProject: 'rastra-provmiljo',
  ports: { web: 3000, api: 4000, engine: 8000, supabaseApi: 54421, supabaseDb: 54422 },
  solverImage: 'rastra-provmiljo-solver',
  solverContainer: 'rastra-provmiljo-solver',
  /** Delas av gateway och motor (AI_ENGINE_API_KEY och motorns API_KEY, minst 32 tecken); ingen hemlighet, miljön står på en dators egen adress. */
  engineKey: 'local-provmiljo-shared-key-0000000000',
  /** API-rollens lösenord (docs/DEPLOYMENT.md §3, och scripts/db-init/01-roles.sql för compose-stacken): gäller bara den här databasen. */
  apiRole: { name: 'app_authenticated', password: 'app_authenticated_local' },
  /** Motorns tid för en lösning. Provet lägger med brädets egna tjänster; motorn frågas bara av *Fråga motorn* och *Generera*, och en minut räcker för ett prov. */
  solverMaxSeconds: 60,
} as const;

/** Etiketten Supabase CLI sätter på varje container och volym den gör, med projektets id: det som skiljer en körnings volymer från varje annan Supabase på datorn. */
export const SUPABASE_PROJECT_LABEL = 'com.supabase.cli.project';

/**
 * Projektets id i en `config.toml`: raden `project_id = "…"` före första tabellen. Datorn kan ha andras lokala Supabase (användarens egna, med egna volymer), och en körning som
 * startade eller raderade under ett annat id än miljöns egna skulle röra deras data.
 */
export function projectIdOf(configToml: string): string | null {
  for (const line of configToml.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) return null;
    const match = /^\s*project_id\s*=\s*"([^"]*)"\s*(#.*)?$/.exec(line);
    if (match) return match[1] ?? null;
  }
  return null;
}

/** Vägrar allt som inte är miljöns eget projekt: skriptet startar, stoppar och raderar bara under `PROVMILJO.supabaseProject`. */
export function assertOwnProject(configToml: string): void {
  const found = projectIdOf(configToml);
  if (found !== PROVMILJO.supabaseProject) {
    throw new Error(
      `Supabase-konfigurationen har projekt-id ${found === null ? '(inget)' : `"${found}"`}, och miljön kör bara under "${PROVMILJO.supabaseProject}". Andra projekt-id på datorn är någon annans lokala Supabase med egna volymer, och dem rör miljön aldrig.`,
    );
  }
}

/**
 * De volymer `down --rensa` får radera, vid namn: de Docker listar med projektets etikett, och bara om varje namn är Supabase CLI:s för just det här projektet
 * (`supabase_<tjänst>_rastra-provmiljo`). Ett namn som inte är det stoppar raderingen helt: ingenting raderas då, och inget annat än listan avgör vad som tas bort.
 */
export function ownVolumeNames(listed: readonly string[]): string[] {
  const names = listed.map((name) => name.trim()).filter((name) => name.length > 0);
  const own = new RegExp(`^supabase_[a-z_]+_${PROVMILJO.supabaseProject.replace(/[-]/g, '\\-')}$`);
  const foreign = names.filter((name) => !own.test(name));
  if (foreign.length > 0) {
    throw new Error(`Docker listade en volym som inte är miljöns egen (${foreign.join(', ')}). Ingenting raderas.`);
  }
  return names;
}

/**
 * Miljön för varje `supabase`-anrop: processens egen, men utan en enda `SUPABASE_*`, och utan användningsstatistik (DO_NOT_TRACK).
 *
 * Supabase CLI (2.115, prövat) låter `SUPABASE_PROJECT_ID` i miljön gå före `project_id` i config.toml, och läser `.env*` i projektmappen (`--workdir`) och i `supabase/` under den (läst i CLI:ns egen källa; inte i
 * den katalog den körs från, men en annan version kan göra det, och därför körs den därifrån också).
 * Vakten (`assertOwnProject`) läser bara filen: utan det här kunde den godkänna `rastra-provmiljo` medan CLI:n startade, stoppade och pekade `status` mot en annan lokal Supabase på datorn.
 */
export function supabaseCliEnvironment(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && !/^SUPABASE_/i.test(name)) kept[name] = value;
  }
  return { ...kept, DO_NOT_TRACK: '1' };
}

/** De filer i en katalog som Supabase CLI läser miljövariabler ur (`.env`, `.env.local` …; inte exempelfilen; utan hänsyn till skiftläge, för macOS och Windows öppnar `.ENV` som `.env`). Projektmappen ska inte ha någon: de kan byta projekt-id under vakten. */
export function envFilesIn(names: readonly string[]): string[] {
  return names.filter((name) => /^\.env(\..+)?$/i.test(name) && name.toLowerCase() !== '.env.example');
}

/**
 * Det en pid-fil håller: processens id och när den startade. Ett id ensamt säger inget efter en omstart av datorn, eller när som helst efter att processen gått: det kan vara någon annans
 * process nu, och `down` (eller ett nytt `up`) skickade den SIGTERM.
 */
export function pidRecord(pid: number, startedAt: string): string {
  return `${pid} ${startedAt.trim()}`;
}

export function parsePidRecord(text: string): { pid: number; startedAt: string } | null {
  const match = /^(\d+)\s+(\S.*)$/.exec(text.trim());
  if (!match) return null;
  const pid = Number(match[1]);
  return Number.isSafeInteger(pid) && pid > 0 ? { pid, startedAt: match[2]!.trim() } : null;
}

/** Den process vi startade, och ingen annan som fått samma id: den startade när pid-filen skrevs (`ps -o lstart=`). */
export function isSameProcess(record: { startedAt: string }, startedNow: string | null): boolean {
  return startedNow !== null && startedNow.trim() === record.startedAt;
}

/** Lägsta Node som repot kräver (`engines` i package.json). */
export const NODE_MINIMUM = [24, 0] as const;

export function nodeVersionOk(version: string): boolean {
  const match = /^v?(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > NODE_MINIMUM[0] || (major === NODE_MINIMUM[0] && minor >= NODE_MINIMUM[1]);
}

/** Det `supabase status -o json` ger, i de namn miljön använder. */
export interface SupabaseStatus {
  apiUrl: string;
  dbUrl: string;
  publishableKey: string;
  secretKey: string;
  jwtSecret: string;
}

/**
 * Läser svaret av `supabase status -o json`. Äldre CLI ger ANON_KEY och SERVICE_ROLE_KEY (JWT) och nyare också PUBLISHABLE_KEY och SECRET_KEY: de nya går först, eftersom
 * webben och gatewayen är skrivna mot dem, och de gamla räcker annars. Ett svar som saknar något säger vilket, och aldrig vad nyckeln är.
 */
export function parseSupabaseStatus(text: string): SupabaseStatus {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text) as Record<string, unknown>;
  } catch {
    throw new Error('`supabase status -o json` svarade inte med JSON. Är Supabase igång? Starta med `npm run provmiljo -- up`.');
  }
  const pick = (...names: string[]): string => {
    for (const name of names) {
      const value = parsed[name];
      if (typeof value === 'string' && value.length > 0) return value;
    }
    throw new Error(`\`supabase status\` saknar ${names.join(' eller ')}. Uppdatera Supabase CLI (docs/provmiljo.md) och starta om miljön.`);
  };
  return {
    apiUrl: pick('API_URL'),
    dbUrl: pick('DB_URL'),
    publishableKey: pick('PUBLISHABLE_KEY', 'ANON_KEY'),
    secretKey: pick('SECRET_KEY', 'SERVICE_ROLE_KEY'),
    jwtSecret: pick('JWT_SECRET'),
  };
}

/** Tabellägarens uppkoppling: Prismas migreringar och fröna (DIRECT_URL, docs/DEPLOYMENT.md §2). Databasen heter `postgres` i Supabase. */
export function ownerUrl(status: SupabaseStatus): string {
  const url = new URL(status.dbUrl);
  url.searchParams.set('schema', 'public');
  return url.toString();
}

/** API-rollens uppkoppling: den som radsäkerheten gäller för (docs/DEPLOYMENT.md §3). */
export function apiRoleUrl(status: SupabaseStatus): string {
  const url = new URL(status.dbUrl);
  url.username = PROVMILJO.apiRole.name;
  url.password = PROVMILJO.apiRole.password;
  url.searchParams.set('schema', 'public');
  url.searchParams.set('connection_limit', '10');
  return url.toString();
}

/**
 * Nattjobben och bakgrundsjobben som gatewayen kör av sig själv. I en provmiljö ska inget ändras utan att människan gjort det: ingen gallring, inget mejlutskick, ingen synk. Leveransköns egen
 * tick (`notice-delivery`) har ingen strömbrytare och går kvar; den skickar inget, eftersom varken mejl eller push är inställda.
 */
export const BACKGROUND_SWITCHES = [
  'GALLRING_BACKGROUND',
  'CANDIDATES_BACKGROUND',
  'SS12000_BACKGROUND',
  'REPORTING_RATE_BACKGROUND',
  'MEAL_LETTER_BACKGROUND',
  'ACK_BACKGROUND',
  'ABSENCE_WATCH_BACKGROUND',
  'SCHOOL_EXPORT_BACKGROUND',
  'LEAVE_CONSENT_BACKGROUND',
  'COVER_REQUESTS_BACKGROUND',
  'PUPIL_CHANGES_BACKGROUND',
  'ABSENCE_STATS_BACKGROUND',
  'COMING_DIGEST_BACKGROUND',
  'CRISIS_BACKGROUND',
] as const;

/** Gatewayens miljö (docs/DEPLOYMENT.md §4–§5, i det som behövs): lokal inloggning, API-rollen, motorn och inga bakgrundsjobb. */
export function apiEnvironment(status: SupabaseStatus): Record<string, string> {
  return {
    NODE_ENV: 'development',
    PORT: String(PROVMILJO.ports.api),
    DATABASE_URL: apiRoleUrl(status),
    JWT_ISSUER: `${status.apiUrl}/auth/v1`,
    JWT_SECRET: status.jwtSecret,
    JWT_AUDIENCE: 'authenticated',
    CORS_ORIGINS: `http://localhost:${PROVMILJO.ports.web}`,
    SUPABASE_URL: status.apiUrl,
    SUPABASE_SERVICE_ROLE_KEY: status.secretKey,
    AI_ENGINE_URL: `http://127.0.0.1:${PROVMILJO.ports.engine}`,
    AI_ENGINE_API_KEY: PROVMILJO.engineKey,
    PUSH_NOTIFICATIONS: 'off',
    // What would send anything out of the computer or to a service of someone's: left unset these come from the shell, and from a `.env` in the repository's root, which Nest reads for every
    // variable that is not set (the gateway is started from there). A blank reads as unset in every one of them: the mailer asks `Boolean(process.env.RESEND_API_KEY)`, and configuration.ts and env.validation.ts take a blank REDIS_URL and Expo value as none.
    RESEND_API_KEY: '',
    REDIS_URL: '',
    EXPO_ACCESS_TOKEN: '',
    EXPO_PUSH_API_URL: '',
    ...Object.fromEntries(BACKGROUND_SWITCHES.map((name) => [name, 'off'])),
  };
}

/** Webbens miljö. Värdena bakas in när webben byggs, så ett byte av dem kräver ett nytt bygge (`webBuildKey`). */
export function webEnvironment(status: SupabaseStatus): Record<string, string> {
  return {
    NEXT_PUBLIC_SUPABASE_URL: status.apiUrl,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: status.publishableKey,
    NEXT_PUBLIC_API_BASE_URL: `http://localhost:${PROVMILJO.ports.api}`,
  };
}

/** Det webbygget hör ihop med: byggs om när det ändras. Nyckeln själv skrivs aldrig ut, bara ett avtryck av den. */
export function webBuildKey(environment: Record<string, string>): string {
  return Object.keys(environment)
    .sort()
    .map((name) => `${name}=${environment[name]}`)
    .join('\n');
}

export type SchoolKey = 'demo' | 'provskolan';

/** Skolorna miljön har, och vad skripten och texterna kallar dem. Slug och domän är fröets egna (prisma/seed.ts, prisma/seed-provskola.ts). */
export const SCHOOLS: Readonly<Record<SchoolKey, { slug: string; name: string; domain: string }>> = {
  demo: { slug: 'demo-skola', name: 'Demo Skola', domain: 'demo-skola.example.com' },
  provskolan: { slug: 'provskolan', name: 'Provskolan', domain: 'provskolan.example.com' },
};

export interface LoginSpec {
  school: SchoolKey;
  /** Adressen i Supabase och på personens rad i skolan: fröets domän, som ingen brevlåda finns bakom. */
  email: string;
  firstName: string;
  lastName: string;
}

/**
 * En inloggning för schemaläggaren i varje skola: en person med profilen schemaläggare (handbokens 2.2), som skriver Planering, Schemaläggning, Publicering och Drift och alltså
 * kan göra allt i provplanen. Fröets egna administratör (`admin@…`) har ingen inloggning och får ingen.
 */
export const LOGINS: readonly LoginSpec[] = [
  { school: 'demo', email: `schemalaggare@${SCHOOLS.demo.domain}`, firstName: 'Sofia', lastName: 'Schemaläggare' },
  { school: 'provskolan', email: `schemalaggare@${SCHOOLS.provskolan.domain}`, firstName: 'Sofia', lastName: 'Schemaläggare' },
];

/** Tecken som inte förväxlas när någon läser eller läser upp dem: inga 0/O, 1/l/I. */
const PASSWORD_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Ett lösenord för en lokal inloggning: tre grupper om fyra tecken, delade med bindestreck, så att en skärmläsare läser dem som tre ord. `random` ger n slumpbyte. */
export function newPassword(random: (bytes: number) => Uint8Array): string {
  const groups: string[] = [];
  for (let group = 0; group < 3; group += 1) {
    const bytes = random(4);
    groups.push(Array.from(bytes, (byte) => PASSWORD_ALPHABET[byte % PASSWORD_ALPHABET.length]).join(''));
  }
  return groups.join('-');
}

/** Det som sparas om inloggningarna mellan körningar (utanför git: `.provmiljo/inloggningar.json`). */
export interface SavedLogin {
  school: SchoolKey;
  email: string;
  password: string;
}

/** Sparade lösenord för de inloggningar som finns, och ett nytt för varje som saknas; ett som inte längre ska finnas tas bort. */
export function loginsWithPasswords(saved: readonly SavedLogin[], random: (bytes: number) => Uint8Array): SavedLogin[] {
  return LOGINS.map((spec) => {
    const found = saved.find((login) => login.email === spec.email && login.school === spec.school && login.password.length >= 12);
    return found ?? { school: spec.school, email: spec.email, password: newPassword(random) };
  });
}

/** Texten som säger var miljön finns och hur man loggar in. Lösenorden skrivs här, för miljön är lokal och lösenorden gäller bara den. */
export function describeEnvironment(logins: readonly SavedLogin[]): string[] {
  const lines = [
    '',
    `Webben:  http://localhost:${PROVMILJO.ports.web}  (öppna den här, på samma dator)`,
    `Logga in som schemaläggare, i den skola du ska prova:`,
  ];
  for (const login of logins) {
    lines.push(`  ${SCHOOLS[login.school].name.padEnd(11)} ${login.email}   lösenord ${login.password}`);
  }
  lines.push(
    '',
    'Demoskolan är för del A (en årskurs) och Provskolan för del B (hela skolan) i docs/provplan-forsta-schemat.md.',
    'Allt är påhittat och står på den här datorn; ingenting skickas härifrån.',
    'Ställ skolorna i startläget före ett prov:  npm run provmiljo -- startlage',
    'Stäng miljön:                               npm run provmiljo -- down',
  );
  return lines;
}
