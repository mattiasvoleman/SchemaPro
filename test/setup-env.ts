// Runs before any module is imported (jest `setupFiles`), because
// `ConfigModule.forRoot` validates the environment at import time.
// Values are obviously fake — the Prisma layer and AI engine are mocked.
/*
 * Pinned, because a test about a school's timezone is only a test where the
 * SERVER's differs from it.
 *
 * Nothing set TZ, so the suite ran in whatever the machine happened to be. On a
 * developer's Mac in Europe/Stockholm the date assertions bit; on a CI runner,
 * which is UTC, several of them compared a value to itself and passed whatever
 * the code did — including the ones written to catch a purge that trims "today"
 * in UTC instead of in the school's day. Vitest already pins UTC on the web
 * side (vitest.config.ts) for the same reason.
 *
 * UTC and not Europe/Stockholm: the school fixtures ARE Europe/Stockholm, so a
 * server that agrees with them proves nothing.
 *
 * SET IN THE npm SCRIPT, NOT HERE. Assigning process.env.TZ in `setupFiles`
 * looks like it works and does not: Node resolves the zone on first use and
 * jest's own bootstrap has already touched Date by the time this file runs, so
 * `process.env.TZ` read back as 'UTC' while Intl still answered
 * Europe/Stockholm. Measured, after pinning it here and believing the green
 * suite. The scripts in package.json carry `TZ=UTC` in front of `jest`, which
 * is before the process exists at all.
 */
process.env['NODE_ENV'] = 'test';
process.env['PORT'] = '4000';
process.env['DATABASE_URL'] = 'postgresql://test:test@localhost:5432/test';
process.env['JWT_SECRET'] = 'test-secret-not-used-by-the-fake-guard';
process.env['JWT_ISSUER'] = 'https://test.invalid/auth/v1';
process.env['AI_ENGINE_URL'] = 'http://localhost:65535';
process.env['AI_ENGINE_API_KEY'] = 'test-key';
process.env['AI_ENGINE_TIMEOUT_MS'] = '15000';
process.env['THROTTLE_TTL_SECONDS'] = '60';
process.env['THROTTLE_LIMIT'] = '1000';
// "Logga in med skolkonto" is off unless a deployment turns it on; the suite
// tests it on, and sign-in.e2e-spec.ts boots one app with it off.
process.env['SCHOOL_ACCOUNTS'] = 'on';
// The public viewer trusts X-Viewer-Client-Ip only beside this key.
process.env['PUBLIC_VIEWER_PROXY_KEY'] = 'test-viewer-proxy-key-of-at-least-32-chars';
// The SS12000 sync (src/integration/ss12000-sync): no background tick in
// tests — a spec that asserts the scheduler drives its tick itself — a test
// key for the credentials' encryption (32 bytes, base64; obviously not a
// production key), and loopback allowed for the TLS mock provider, which
// env.validation refuses outside NODE_ENV=test.
process.env['SS12000_BACKGROUND'] = 'off';
// The nightly gallring (src/gallring): no background tick in tests either; a
// spec drives GallringJob.tick itself.
process.env['GALLRING_BACKGROUND'] = 'off';
// The whole-school export's job (src/school-export): no 30-second poll in
// tests; a spec drives SchoolExportJob.tick itself.
process.env['SCHOOL_EXPORT_BACKGROUND'] = 'off';
// The vikarieförfrågningar's settling (src/cover/cover-requests.job.ts): no
// 5-minute tick in tests; a spec drives CoverRequestsJob.tick itself.
process.env['COVER_REQUESTS_BACKGROUND'] = 'off';
process.env['CRISIS_BACKGROUND'] = 'off';
// The nightly absence watch (src/absence-watch): no tick in tests either; a
// spec drives AbsenceWatchJob.tick itself.
process.env['ABSENCE_WATCH_BACKGROUND'] = 'off';
// Måltidskollen's letter (src/meal-counts): no tick in tests either; a spec drives
// MealLetterJob.tick itself.
process.env['MEAL_LETTER_BACKGROUND'] = 'off';
// The nightly reporting rate (src/reporting-rate): no tick in tests either; a
// spec drives ReportingRateJob.tick itself.
process.env['REPORTING_RATE_BACKGROUND'] = 'off';
// Kommande's daily summary (src/coming/coming-digest.job.ts): no tick in tests either.
process.env['COMING_DIGEST_BACKGROUND'] = 'off';
// The nightly months' sums of Frånvarostatistik (src/absence-stats): no tick in
// tests either; a spec drives AbsenceStatsJob.tick itself.
process.env['ABSENCE_STATS_BACKGROUND'] = 'off';
// The planned class changes and ends (src/pupil-changes): no tick in tests either; a spec drives PupilChangesJob.tick itself.
process.env['PUPIL_CHANGES_BACKGROUND'] = 'off';
// Kvittens' reminder pass: a spec drives AckJob.tick itself.
process.env['ACK_BACKGROUND'] = 'off';
// Ledighetspolicyn's pass over the requests that wait for consent: no tick in tests either; a spec
// drives LeaveConsentJob.tick itself.
process.env['LEAVE_CONSENT_BACKGROUND'] = 'off';
// The schemaförslag sweep (src/optimization/schedule-candidates.service.ts):
// no quarter-hourly tick either; a spec drives sweep() and tick() itself.
process.env['CANDIDATES_BACKGROUND'] = 'off';
process.env['SS12000_ALLOW_INSECURE_LOCAL'] = '1';
process.env['INTEGRATION_SECRETS_KEY'] = Buffer.alloc(32, 7).toString('base64');
