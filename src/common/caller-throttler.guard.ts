import { ExecutionContext, Injectable } from '@nestjs/common';
import { Throttle, ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { TOO_MANY_REQUESTS } from './problems';
import { RateLimitedException } from './rate-limited.exception';

/** Keys the store holds before it first sweeps the idle ones (WindowedThrottlerStorage): a key is a caller and a route, and callers come and go. */
export const SWEEP_ABOVE = 10_000;

/** Counts a request for the address it comes from, whoever is signed in. */
const byAddress = (request: Record<string, unknown>): string => String(request['ip']);

/**
 * A ceiling for everybody at one address, on a route whose own guard already counts per login (SchoolDayThrottlerGuard and the ones like it): a school is one address, so the ceiling is high
 * and only has to stop a flood from many logins.
 */
export const AddressCeiling = (ceiling: { limit: number; ttl: number }): MethodDecorator & ClassDecorator => Throttle({ default: { ...ceiling, getTracker: byAddress } });

/**
 * The global rate limit, per caller and route (app.module.ts): the verified login, or the address where nobody is signed in (the public routes and the integration keys). Every limit a route sets with
 * `@Throttle` is counted the same way.
 *
 * The web and the app call the API from each person's own device, and a school's devices share one address. A limit counted per address is one limit for the whole school: the teachers who save
 * their registers as a lesson starts would use it up for each other. JwtAuthGuard is the first of the global guards, so the login is verified when this one asks for it, and a request it refuses is
 * never counted. Nest hashes the key, so the store holds no login id.
 *
 * It refuses with the same code as the guards of routes that have a limit of their own: TOO_MANY_REQUESTS, and as the one flat param the seconds until the next try is allowed (K2b). Nest's own guard
 * throws a `ThrottlerException` with the sentence "ThrottlerException: Too Many Requests", which the web lists as a log's and says in general words whatever its code; the sentence here is the one of
 * the others, so that the reader gets "try again in N seconds".
 *
 * Nest has set `Retry-After` to the same number before it calls this (the block's own seconds, which is at least one while the block holds).
 */
@Injectable()
export class CallerThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(request: Request & { user?: AuthenticatedUser }): Promise<string> {
    return request.user?.authId ? `login:${request.user.authId}` : byAddress(request as unknown as Record<string, unknown>);
  }

  protected override async throwThrottlingException(_context: ExecutionContext, detail: ThrottlerLimitDetail): Promise<void> {
    throw new RateLimitedException({
      message: 'Too many requests. Try again shortly.',
      code: TOO_MANY_REQUESTS,
      params: { seconds: Math.max(detail.timeToBlockExpire, 1) },
    });
  }
}
