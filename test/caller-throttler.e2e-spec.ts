import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Role } from '../src/auth/enums/role.enum';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

/**
 * The global limit per caller (CallerThrottlerGuard, K2b) as the app boots it: the class AppModule provides as APP_GUARD, last of the global guards, through the real filter.
 * The unit spec calls `canActivate` on a made-up context; this is the request. What it holds: the limits and the headers of Nest's own guard (a route's own `@Throttle`, the global ceiling, a
 * `@SkipThrottle()`), the key (the login, and the address where nobody is signed in), the order (a request the guards before it refuse is not counted), and the refusal: 429 with TOO_MANY_REQUESTS and `params.seconds`
 * equal to `Retry-After`, the one flat param.
 */
describe('The global limit per caller (e2e)', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();
  // POST week-check/choice is throttled at three a minute by its own @Throttle (week-check.controller.ts): the guard refuses the fourth before the body is read, and a body that is not a body is a 400 that no service answers.
  const ROUTE = '/api/v1/optimization/week-check/choice';
  const ROUTE_LIMIT = 3;
  const GLOBAL_CEILING = Number(process.env['THROTTLE_LIMIT'] ?? 1000);
  const login = (n: number) => asUser({ authId: `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}` });
  const admin = login(1);
  const ask = (from: string, as: string | null = admin) => {
    const call = request(http()).post(ROUTE).set('x-forwarded-for', from).send({});
    return as === null ? call : call.set('x-test-user', as);
  };

  beforeAll(async () => {
    harness = await createTestApp({ throttle: true });
    // main.ts trusts the one proxy in front of the API; the harness is asked from the loopback, so the address is the one a spec names.
    (harness.app as NestExpressApplication).set('trust proxy', 1);
  });
  afterAll(async () => {
    await harness.close();
  });

  it("counts a route's own limit per login, with the headers of Nest's guard, and refuses the next request with the code, the seconds, and Retry-After as the same number", async () => {
    const seen: Array<{ status: number; limit: string; remaining: string }> = [];
    for (let i = 0; i < ROUTE_LIMIT; i++) {
      const answered = await ask('198.51.100.10');
      seen.push({ status: answered.status, limit: String(answered.headers['x-ratelimit-limit']), remaining: String(answered.headers['x-ratelimit-remaining']) });
      expect(Number(answered.headers['x-ratelimit-reset'])).toBeGreaterThanOrEqual(1);
    }
    expect(seen).toEqual([
      { status: 400, limit: '3', remaining: '2' },
      { status: 400, limit: '3', remaining: '1' },
      { status: 400, limit: '3', remaining: '0' },
    ]);

    const refused = await ask('198.51.100.10').expect(429);
    expect(refused.body).toMatchObject({ status: 429, code: 'TOO_MANY_REQUESTS', detail: 'Too many requests. Try again shortly.' });
    expect(Object.keys(refused.body.params)).toEqual(['seconds']);
    expect(Number.isInteger(refused.body.params.seconds)).toBe(true);
    expect(refused.body.params.seconds).toBeGreaterThanOrEqual(1);
    expect(refused.body.params.seconds).toBeLessThanOrEqual(60);
    expect(refused.body.params.seconds).toBe(Number(refused.headers['retry-after']));
    // A refused request is not a counted one: none of the counting headers are on it.
    expect(refused.headers['x-ratelimit-limit']).toBeUndefined();
  });

  it('keys on the login: it is refused from another address too, and another login at the same address is not', async () => {
    await ask('198.51.100.11').expect(429);
    const colleague = await ask('198.51.100.10', login(2));
    expect(colleague.status).toBe(400);
    expect(colleague.headers['x-ratelimit-remaining']).toBe('2');
  });

  it('lets a whole school save their registers at once from one address', async () => {
    const teacher = (n: number) => asUser({ role: Role.TEACHER, authId: `00000000-0000-4000-8000-${(1000 + n).toString(16).padStart(12, '0')}` });
    // A body that is not a register is a 400 that no service answers, counted all the same.
    const save = (n: number) => request(http()).post('/api/v1/attendance/report').set('x-forwarded-for', '198.51.100.20').set('x-test-user', teacher(n)).send({});
    for (let n = 0; n < 90; n++) {
      const answered = await save(n);
      expect([answered.status, answered.headers['x-ratelimit-limit'], answered.headers['x-ratelimit-remaining']]).toEqual([400, '60', '59']);
    }
  });

  it('counts the address where nobody is signed in', async () => {
    const lookup = (from: string) => request(http()).get('/public/v1/sign-in-methods/okand.example').set('x-forwarded-for', from);
    harness.tx.$queryRaw.mockResolvedValue([{ provider: null }]);
    const first = await lookup('198.51.100.30').expect(200);
    const second = await lookup('198.51.100.30').expect(200);
    const elsewhere = await lookup('198.51.100.31').expect(200);
    const left = (answered: request.Response) => Number(answered.headers['x-ratelimit-remaining']);
    expect([left(second), left(elsewhere)]).toEqual([left(first) - 1, left(first)]);
  });

  it('is last of the global guards: a request the guards before it refuse is not counted, and one they let through still is', async () => {
    const teacher = asUser({ role: Role.TEACHER, authId: '00000000-0000-4000-8000-000000000003' });
    for (let i = 0; i < ROUTE_LIMIT + 2; i++) {
      const refused = await ask('198.51.100.12', teacher);
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('ACTION_NOT_PERMITTED');
      expect(refused.headers['x-ratelimit-limit']).toBeUndefined();
    }
    for (let i = 0; i < ROUTE_LIMIT + 2; i++) {
      const unsigned = await ask('198.51.100.12', null);
      expect(unsigned.status).toBe(401);
      expect(unsigned.headers['x-ratelimit-limit']).toBeUndefined();
    }
    const first = await ask('198.51.100.12', login(3));
    expect([first.status, first.headers['x-ratelimit-remaining']]).toEqual([400, '2']);
  });

  it('gives a route without a limit of its own the global ceiling, and a @SkipThrottle() route none', async () => {
    const counted = await request(http()).get('/api/v1/utilisation?from=2027-02-07&to=2027-02-01').set('x-forwarded-for', '198.51.100.13').set('x-test-user', admin).expect(400);
    expect(counted.headers['x-ratelimit-limit']).toBe(String(GLOBAL_CEILING));
    const probe = await request(http()).get('/health').set('x-forwarded-for', '198.51.100.13').expect(200);
    expect(probe.headers['x-ratelimit-limit']).toBeUndefined();
  });
});
