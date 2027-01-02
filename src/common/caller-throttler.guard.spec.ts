import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerException, ThrottlerStorageService } from '@nestjs/throttler';
import { AddressCeiling, CallerThrottlerGuard } from './caller-throttler.guard';
import { TOO_MANY_REQUESTS } from './problems';

/*
 * The global limit counts for the login, and for the address where nobody is signed in. It refuses as the guards of the routes with a limit of their own do (K2b): TOO_MANY_REQUESTS with the
 * seconds to wait, the number of `Retry-After`.
 * Nest's own guard calls it through `handleRequest`, so the refusal is made the way a request makes it: from a bucket that is full.
 */
const LIMIT = 2;
function route(): void {}

const contextFor = (headers: Record<string, unknown>, caller: { ip?: string; authId?: string } = {}, handler: () => void = route): ExecutionContext =>
  ({
    getClass: () => class Route {},
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: () => ({ ip: caller.ip ?? '203.0.113.7', headers: {}, ...(caller.authId ? { user: { authId: caller.authId } } : {}) }),
      getResponse: () => ({ header: (name: string, value: unknown) => void (headers[name] = value) }),
    }),
  }) as unknown as ExecutionContext;

const stores: ThrottlerStorageService[] = [];

async function guardWith(): Promise<CallerThrottlerGuard> {
  const options = { throttlers: [{ limit: LIMIT, ttl: 60_000 }] };
  const storage = new ThrottlerStorageService();
  stores.push(storage);
  const guard = new CallerThrottlerGuard(options, storage, new Reflector());
  await guard.onModuleInit();
  return guard;
}

describe('CallerThrottlerGuard', () => {
  // The store keeps a timer per bucket for its ttl; a worker that is left holding them does not exit.
  afterEach(() => {
    for (const storage of stores.splice(0)) storage.onApplicationShutdown();
  });

  it('lets the requests of the limit through and refuses the next with TOO_MANY_REQUESTS and the seconds of Retry-After', async () => {
    const guard = await guardWith();
    const headers: Record<string, unknown> = {};
    const context = contextFor(headers);
    for (let seen = 0; seen < LIMIT; seen += 1) await expect(guard.canActivate(context)).resolves.toBe(true);

    const refused = await guard.canActivate(context).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ThrottlerException);
    const body = (refused as ThrottlerException).getResponse() as { message: string; code: string; params: { seconds: number } };
    expect(body.code).toBe(TOO_MANY_REQUESTS);
    expect(body.message).toBe('Too many requests. Try again shortly.');
    expect(Object.keys(body.params)).toEqual(['seconds']);
    expect(Number.isInteger(body.params.seconds)).toBe(true);
    expect(body.params.seconds).toBeGreaterThanOrEqual(1);
    expect(body.params.seconds).toBeLessThanOrEqual(60);
    // The number the client is told to wait by the header is the one the sentence says.
    expect(Number(headers['Retry-After'])).toBe(body.params.seconds);
  });

  /** How many of `calls` are let through before the first refusal. */
  const passed = async (guard: CallerThrottlerGuard, calls: Array<{ ip?: string; authId?: string }>, handler?: () => void): Promise<boolean[]> => {
    const seen: boolean[] = [];
    for (const caller of calls) seen.push(await guard.canActivate(contextFor({}, caller, handler)).then(() => true, () => false));
    return seen;
  };

  it('counts each login for itself, though they all come from one address', async () => {
    const guard = await guardWith();
    const school = Array.from({ length: 20 }, (_, n) => ({ authId: `login-${n}` }));
    expect(await passed(guard, [...school, ...school])).toEqual(Array(40).fill(true));
    expect(await passed(guard, [{ authId: 'login-3' }, { authId: 'login-20' }])).toEqual([false, true]);
  });

  it('counts one login together, whatever address it comes from', async () => {
    const guard = await guardWith();
    expect(await passed(guard, [{ authId: 'anna', ip: '198.51.100.1' }, { authId: 'anna', ip: '198.51.100.2' }, { authId: 'anna', ip: '198.51.100.3' }])).toEqual([true, true, false]);
  });

  it('counts the address where nobody is signed in, apart from the logins at it', async () => {
    const guard = await guardWith();
    expect(await passed(guard, [{}, {}, {}, { ip: '198.51.100.9' }, { authId: 'anna' }])).toEqual([true, true, false, true, true]);
  });

  it("counts a route's AddressCeiling for the address, whoever is signed in", async () => {
    class Routes {
      @AddressCeiling({ limit: 3, ttl: 60_000 })
      shared(): void {}
    }
    const shared = Routes.prototype.shared;
    const guard = await guardWith();
    const logins = ['a', 'b', 'c', 'd'].map((authId) => ({ authId }));
    expect(await passed(guard, [...logins, { authId: 'e', ip: '198.51.100.9' }], shared)).toEqual([true, true, true, false, true]);
  });
});
