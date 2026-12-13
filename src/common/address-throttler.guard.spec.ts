import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerException, ThrottlerStorageService } from '@nestjs/throttler';
import { AddressThrottlerGuard } from './address-throttler.guard';
import { TOO_MANY_REQUESTS } from './problems';

/*
 * The global per-address limit refuses as the guards of the routes with a limit of their own do (K2b): TOO_MANY_REQUESTS with the seconds to wait, the number of `Retry-After`.
 * Nest's own guard calls it through `handleRequest`, so the refusal is made the way a request makes it: from a bucket that is full.
 */
const LIMIT = 2;

const contextFor = (headers: Record<string, unknown>): ExecutionContext =>
  ({
    getClass: () => class Route {},
    getHandler: () => function handler() {},
    switchToHttp: () => ({
      getRequest: () => ({ ip: '203.0.113.7', headers: {} }),
      getResponse: () => ({ header: (name: string, value: unknown) => void (headers[name] = value) }),
    }),
  }) as unknown as ExecutionContext;

const stores: ThrottlerStorageService[] = [];

async function guardWith(): Promise<AddressThrottlerGuard> {
  const options = { throttlers: [{ limit: LIMIT, ttl: 60_000 }] };
  const storage = new ThrottlerStorageService();
  stores.push(storage);
  const guard = new AddressThrottlerGuard(options, storage, new Reflector());
  await guard.onModuleInit();
  return guard;
}

describe('AddressThrottlerGuard', () => {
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
});
