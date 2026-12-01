import request from 'supertest';
import { createTestApp, type TestHarness } from './utils/test-app';
import { tokenHashOf } from '../src/publication/public-token';
import { OPEN_ROUTES } from '../src/publication/open-routes';
import { MISSES, PER_PERSON, PER_STAFF_LINK } from '../src/publication/viewer-miss-limiter';

/**
 * Schemavisaren over HTTP, without a principal: one identical 404 for every
 * link that does not resolve, the cache and robot headers, the ETag, no
 * cookie, and the two rate limits — per viewer address (trusted from the web
 * server only with its key) and per link. What the document may contain is
 * the database's to decide (app.public_timetable, asserted in the adapter
 * probe against Postgres); here the database is mocked.
 */

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
const OTHER = 'ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ';
const KEY = 'test-viewer-proxy-key-of-at-least-32-chars';
const DOC = {
  kind: 'GROUP',
  title: '7A',
  school: 'Demoskolan',
  week: { from: '2026-10-12', to: '2026-10-18', isoWeek: '2026-W42' },
  days: [{ date: '2026-10-12', lessons: [{ start: '08:00', end: '09:00', subject: 'Matematik', groups: ['7A'], room: 'A101', teachers: [], cancelled: false }], meals: [] }],
};

const ORIGINS = ['https://skolan.example', 'https://www.skolan.example:8443'];
/** A code, as the school hands it out and as a person may type it. */
const CODE = 'K7QM2X9DRT4V8WNB5C3H';
const STAFF = JSON.stringify({ authId: '11111111-1111-4111-8111-111111111111', userId: '22222222-2222-4222-8222-222222222222', schoolId: '33333333-3333-4333-8333-333333333333', role: 'TEACHER' });
const sqlOf = (call: { strings: string[] }) => call.strings.join('?');

describe('the public viewer (e2e)', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();

  beforeEach(async () => {
    // A fresh app per test: the viewer's counters live in its guard.
    harness = await createTestApp();
    harness.tx.$queryRaw.mockImplementation(async (statement: { strings: string[]; values: unknown[] }) => {
      const known = statement.values[0] === tokenHashOf(TOKEN) || statement.values[0] === tokenHashOf(CODE);
      if (statement.strings.join('?').includes('app.public_timetable_embed(')) {
        return [{ origins: known ? ORIGINS : null }];
      }
      return known ? [{ doc: DOC }] : [{ doc: null }];
    });
    // The harness listens once on the loopback (test/utils/test-app.ts). An unlistened server makes supertest open and close an ephemeral
    // port per request, and across the 600 requests below a request can meet another process on that port ("socket hang up", or a 404).
  });
  afterEach(async () => {
    await harness.close();
  });

  it('answers the document with a minute of public cache, noindex, no referrer, an ETag and no cookie', async () => {
    const response = await request(http()).get(`/public/v1/timetables/${TOKEN}`).expect(200);
    expect(response.body).toEqual(DOC);
    expect(response.headers['cache-control']).toBe('public, max-age=60, s-maxage=60');
    expect(response.headers['cache-control']).not.toContain('stale-while-revalidate');
    expect(response.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['etag']).toMatch(/^W\/"/);
    // The database is asked through the viewer's door with the token's hash, never the token.
    expect(harness.tx.$queryRaw.mock.calls[0]![0].values).toEqual([tokenHashOf(TOKEN), null, null]);

    const again = await request(http())
      .get(`/public/v1/timetables/${TOKEN}`)
      .set('If-None-Match', response.headers['etag'] as string)
      .expect(304);
    expect(again.text).toBe('');
  });

  it('answers one identical 404, never cached, for every link that does not resolve', async () => {
    const answers = [];
    for (const path of [
      `/public/v1/timetables/${OTHER}`, // unknown, revoked or switched off: the database says null
      '/public/v1/timetables/short', // malformed: never asked
      `/public/v1/timetables/${TOKEN}?target=not-a-uuid`,
      `/public/v1/timetables/${TOKEN}?date=2026-13-45`,
      // Days V8 rolls over and Postgres refuses (22008): never asked, never a 500.
      `/public/v1/timetables/${TOKEN}?date=2026-02-30`,
      `/public/v1/timetables/${TOKEN}?date=2026-04-31`,
      `/public/v1/timetables/${TOKEN}?date=0000-01-01`,
    ]) {
      answers.push(await request(http()).get(path).expect(404));
    }
    for (const answer of answers) {
      expect(answer.body).toEqual(answers[0]!.body);
      expect(answer.headers['cache-control']).toBe('no-store');
      expect(answer.headers['x-robots-tag']).toBe('noindex, nofollow');
    }
    expect(harness.tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('answers the websites a link may be framed by, kept a minute by the web server alone, with the viewer\'s headers', async () => {
    const response = await request(http()).get(`/public/v1/timetables/${TOKEN}/embed`).expect(200);
    expect(response.body).toEqual({ frameAncestors: ORIGINS });
    expect(response.headers['cache-control']).toBe('private, max-age=60');
    expect(response.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers['set-cookie']).toBeUndefined();
    // The embed door, with the token's hash and nothing else.
    expect(harness.tx.$queryRaw.mock.calls[0]![0].values).toEqual([tokenHashOf(TOKEN)]);
    expect(harness.tx.$queryRaw.mock.calls[0]![0].strings.join('?')).toContain('app.public_timetable_embed(');
    const again = await request(http())
      .get(`/public/v1/timetables/${TOKEN}/embed`)
      .set('If-None-Match', response.headers['etag'] as string)
      .expect(304);
    expect(again.text).toBe('');
  });

  it('answers the viewer\'s one 404 for a link that may not be embedded, is unknown or is malformed', async () => {
    const viewer404 = await request(http()).get(`/public/v1/timetables/${OTHER}`).expect(404);
    for (const path of [`/public/v1/timetables/${OTHER}/embed`, '/public/v1/timetables/short/embed']) {
      const answer = await request(http()).get(path).expect(404);
      expect(answer.body).toEqual(viewer404.body);
      expect(answer.headers['cache-control']).toBe('no-store');
      expect(answer.headers['x-robots-tag']).toBe('noindex, nofollow');
    }
    // The malformed token is never asked about.
    expect(harness.tx.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('passes the target and the date on, as the function takes them', async () => {
    await request(http())
      .get(`/public/v1/timetables/${TOKEN}?target=44444444-4444-4444-8444-444444444444&date=2026-10-14`)
      .expect(200);
    expect(harness.tx.$queryRaw.mock.calls[0]![0].values).toEqual([
      tokenHashOf(TOKEN),
      '44444444-4444-4444-8444-444444444444',
      '2026-10-14',
    ]);
  });

  it('limits each viewer address to 120 a minute, trusting the web server\'s address only with its key', async () => {
    for (let i = 0; i < 120; i++) {
      await request(http()).get(`/public/v1/timetables/${TOKEN}`).set('X-Viewer-Client-Ip', '10.0.0.1').set('X-Viewer-Proxy-Key', KEY).expect(200);
    }
    const limited = await request(http())
      .get(`/public/v1/timetables/${TOKEN}`)
      .set('X-Viewer-Client-Ip', '10.0.0.1')
      .set('X-Viewer-Proxy-Key', KEY)
      .expect(429);
    expect(limited.headers['cache-control']).toBe('no-store');
    // Another family behind the same web server has its own bucket.
    await request(http()).get(`/public/v1/timetables/${TOKEN}`).set('X-Viewer-Client-Ip', '10.0.0.2').set('X-Viewer-Proxy-Key', KEY).expect(200);
    // A spoofed address without the key is the caller's own address — already
    // spent above? No: the trusted ones were keyed by the forwarded address,
    // so the caller's own bucket is fresh, and a wrong key is ignored.
    await request(http()).get(`/public/v1/timetables/${TOKEN}`).set('X-Viewer-Client-Ip', '10.0.0.1').set('X-Viewer-Proxy-Key', 'wrong').expect(200);
  });

  it('limits one link to 600 a minute, whoever reads it', async () => {
    for (let i = 0; i < 600; i++) {
      await request(http())
        .get(`/public/v1/timetables/${TOKEN}`)
        .set('X-Viewer-Client-Ip', `10.1.${Math.floor(i / 100)}.${i % 100}`)
        .set('X-Viewer-Proxy-Key', KEY)
        .expect(200);
    }
    await request(http()).get(`/public/v1/timetables/${TOKEN}`).set('X-Viewer-Client-Ip', '10.9.9.9').set('X-Viewer-Proxy-Key', KEY).expect(429);
    // Another link is its own.
    await request(http()).get(`/public/v1/timetables/${OTHER}`).set('X-Viewer-Client-Ip', '10.9.9.9').set('X-Viewer-Proxy-Key', KEY).expect(404);
  });

  it('takes a code however it is typed, and asks the database for the one canonical spelling\'s hash', async () => {
    for (const typed of [CODE, 'K7QM2-X9DRT-4V8WN-B5C3H', 'k7qm2-x9drt-4v8wn-b5c3h', 'K7QM2%20X9DRT%204V8WN%20B5C3H']) {
      await request(http()).get(`/public/v1/timetables/${typed}`).expect(200);
    }
    const asked = harness.tx.$queryRaw.mock.calls.map((call) => call[0].values[0]);
    expect(new Set(asked)).toEqual(new Set([tokenHashOf(CODE)]));
    expect(asked).toHaveLength(4);
  });

  it('refuses an address that has tried too many links or codes that do not exist, before it asks the database, and costs a hit nothing', async () => {
    const as = (ip: string) => ({ 'X-Viewer-Client-Ip': ip, 'X-Viewer-Proxy-Key': KEY });
    // Hits are free, whatever their number (below the address's own limit).
    for (let i = 0; i < 60; i++) await request(http()).get(`/public/v1/timetables/${TOKEN}`).set(as('10.2.0.1')).expect(200);
    // The storage blocks on the hit past the limit, so the limit and one more are answered.
    for (let i = 0; i <= MISSES.limit; i++) {
      await request(http()).get(`/public/v1/timetables/${OTHER}`).set(as('10.2.0.2')).expect(404);
    }
    const calls = harness.tx.$queryRaw.mock.calls.length;
    // The next is refused, and so is a link that would have resolved: the address is spent.
    const refused = await request(http()).get(`/public/v1/timetables/${OTHER}`).set(as('10.2.0.2')).expect(429);
    expect(refused.headers['cache-control']).toBe('no-store');
    await request(http()).get(`/public/v1/timetables/${TOKEN}`).set(as('10.2.0.2')).expect(429);
    await request(http()).get(`/public/v1/timetables/${TOKEN}/embed`).set(as('10.2.0.2')).expect(429);
    expect(harness.tx.$queryRaw.mock.calls.length).toBe(calls);
    // Another address is its own, and the same program through a spoofed header is not another.
    await request(http()).get(`/public/v1/timetables/${TOKEN}`).set(as('10.2.0.3')).expect(200);
    await request(http()).get(`/public/v1/timetables/${TOKEN}`).set({ 'X-Viewer-Client-Ip': '10.2.0.2', 'X-Viewer-Proxy-Key': 'wrong' }).expect(200);
  });

  it('counts a malformed or embedded miss against the address too', async () => {
    const as = { 'X-Viewer-Client-Ip': '10.3.0.1', 'X-Viewer-Proxy-Key': KEY };
    for (let i = 0; i <= MISSES.limit; i++) {
      const path = i % 3 === 0 ? '/public/v1/timetables/short' : i % 3 === 1 ? `/public/v1/timetables/${OTHER}/embed` : `/public/v1/timetables/${TOKEN}?target=nope`;
      await request(http()).get(path).set(as).expect(404);
    }
    await request(http()).get(`/public/v1/timetables/${TOKEN}`).set(as).expect(429);
  });

  describe('the staff door (a viewer for staff)', () => {
    it('is no open route: nobody gets through it without signing in, and a pupil or a guardian does not either', async () => {
      await request(http()).get(`/api/v1/schemavisaren/${TOKEN}`).expect(401);
      for (const role of ['STUDENT', 'GUARDIAN']) {
        const user = JSON.stringify({ authId: '11111111-1111-4111-8111-111111111111', schoolId: '33333333-3333-4333-8333-333333333333', role });
        await request(http()).get(`/api/v1/schemavisaren/${TOKEN}`).set('x-test-user', user).expect(403);
      }
      expect(harness.tx.$queryRaw).not.toHaveBeenCalled();
    });

    it('asks the staff door as the signed-in person, and keeps what it answers from every cache', async () => {
      const response = await request(http()).get(`/api/v1/schemavisaren/K7QM2-X9DRT-4V8WN-B5C3H?date=2026-10-14`).set('x-test-user', STAFF).expect(200);
      expect(response.body).toEqual(DOC);
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(response.headers['x-robots-tag']).toBe('noindex, nofollow');
      expect(response.headers['set-cookie']).toBeUndefined();
      const [call] = harness.tx.$queryRaw.mock.calls;
      expect(sqlOf(call![0])).toContain('app.public_timetable_staff(');
      expect(call![0].values).toEqual([tokenHashOf(CODE), null, '2026-10-14']);
    });

    it('answers the not-found for what the database will not show, and refuses a person who asks for too many that do not exist', async () => {
      for (let i = 0; i <= MISSES.limit; i++) await request(http()).get(`/api/v1/schemavisaren/${OTHER}`).set('x-test-user', STAFF).expect(404);
      const refused = await request(http()).get(`/api/v1/schemavisaren/${OTHER}`).set('x-test-user', STAFF).expect(429);
      // A refusal is for that caller alone and says when to come back.
      expect(refused.headers['cache-control']).toBe('private, no-store');
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
      await request(http()).get(`/api/v1/schemavisaren/${TOKEN}`).set('x-test-user', STAFF).expect(429);
      // Another person is their own.
      const other = JSON.stringify({ ...JSON.parse(STAFF), userId: '55555555-5555-4555-8555-555555555555' });
      await request(http()).get(`/api/v1/schemavisaren/${TOKEN}`).set('x-test-user', other).expect(200);
    });

    it('keeps a signed-in person to what one person reads in a minute, and counts a read as no miss', async () => {
      // The staff of a school read many weeks: reads are hits, and a read costs the person no miss.
      for (let i = 0; i < PER_PERSON.limit; i++) await request(http()).get(`/api/v1/schemavisaren/${TOKEN}`).set('x-test-user', STAFF).expect(200);
      const refused = await request(http()).get(`/api/v1/schemavisaren/${TOKEN}`).set('x-test-user', STAFF).expect(429);
      expect(refused.headers['cache-control']).toBe('private, no-store');
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
      // Nobody else is slowed by it, and the web server's address is nobody's bucket.
      const other = JSON.stringify({ ...JSON.parse(STAFF), userId: '66666666-6666-4666-8666-666666666666' });
      await request(http()).get(`/api/v1/schemavisaren/${TOKEN}`).set('x-test-user', other).expect(200);
      expect(harness.tx.$queryRaw.mock.calls.length).toBe(PER_PERSON.limit + 1);
    });

    it('keeps one link to what it may be read for through the staff route in a minute, whoever reads it', async () => {
      for (let i = 0; i < PER_STAFF_LINK.limit; i++) {
        const person = JSON.stringify({ ...JSON.parse(STAFF), userId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` });
        await request(http()).get(`/api/v1/schemavisaren/${TOKEN}`).set('x-test-user', person).expect(200);
      }
      const person = JSON.stringify({ ...JSON.parse(STAFF), userId: '77777777-7777-4777-8777-777777777777' });
      await request(http()).get(`/api/v1/schemavisaren/${TOKEN}`).set('x-test-user', person).expect(429);
      // Another link is its own.
      await request(http()).get(`/api/v1/schemavisaren/${CODE}`).set('x-test-user', person).expect(200);
    });

    it('gives the database two seconds at most for it, as it does a visitor, and no JIT: both for the transaction alone, and both actually sent', async () => {
      // `SET` without LOCAL outlives the transaction on the pooled connection, and gives every later request on it two seconds. Prisma's raw queries are lazy, so a statement
      // counts as sent when something awaits it: a line that lost its `await` is never sent, and a mock that records the call alone says it was.
      const sent: string[] = [];
      const before = harness.tx.$executeRaw.getMockImplementation();
      harness.tx.$executeRaw.mockImplementation(((...call: unknown[]) => ({
        then: (resolve: (rows: number) => unknown, reject: (reason: unknown) => unknown) => {
          sent.push((call[0] as unknown as string[]).join('?'));
          return Promise.resolve(0).then(resolve, reject);
        },
      })) as never);
      try {
        await request(http()).get(`/api/v1/schemavisaren/${TOKEN}`).set('x-test-user', STAFF).expect(200);
      } finally {
        if (before) harness.tx.$executeRaw.mockImplementation(before);
      }
      expect(sent).toEqual(expect.arrayContaining(["SET LOCAL statement_timeout = '2s'", 'SET LOCAL jit = off']));
    });
  });

  // An open route is a decision the school made, or a leak. Every route
  // classed VIEWER (src/publication/open-routes.ts) reaches the database only
  // through the door it names, and answers the viewer's one not-found when
  // that door says nothing: a route that showed anything without asking, or
  // asked something else, fails here. The unclassed ones fail in
  // route-guards.e2e-spec.ts.
  it.each(Object.entries(OPEN_ROUTES).filter(([, entry]) => entry.relation === 'VIEWER'))(
    '%s reaches the database only through its door, and gives a visitor nothing when the door says nothing',
    async (key, entry) => {
      const path = key.split(' ')[1]!.replace(':token', OTHER);
      const door = (entry as { door: string }).door;
      harness.tx.$queryRaw.mockImplementation(async () => [{ doc: null, origins: null }]);
      const response = await request(http()).get(path).expect(404);
      expect(response.body).toEqual({ type: 'about:blank', title: 'Not Found', status: 404, detail: 'Schemat finns inte.' });
      expect(response.headers['cache-control']).toBe('no-store');
      const sql = harness.tx.$queryRaw.mock.calls.map((call) => sqlOf(call[0]));
      expect(sql.length).toBeGreaterThan(0);
      for (const statement of sql) expect(statement).toContain(door);
    },
  );
});
