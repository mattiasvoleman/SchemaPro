import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler';
import { TOO_MANY_REQUESTS } from './problems';
import { RateLimitedException } from './rate-limited.exception';

/**
 * The global rate limit, per address (app.module.ts), refusing with the same code as the four guards of routes that have a limit of their own: TOO_MANY_REQUESTS, and as the one flat param the
 * seconds until the next try is allowed (K2b). Nest's own guard throws a `ThrottlerException` with the sentence "ThrottlerException: Too Many Requests", which the web lists as a log's and
 * says in general words whatever its code; the sentence here is the one of the other four, so that the reader gets "try again in N seconds".
 *
 * Nest has set `Retry-After` to the same number before it calls this (the block's own seconds, which is at least one while the block holds).
 */
@Injectable()
export class AddressThrottlerGuard extends ThrottlerGuard {
  protected override async throwThrottlingException(_context: ExecutionContext, detail: ThrottlerLimitDetail): Promise<void> {
    throw new RateLimitedException({
      message: 'Too many requests. Try again shortly.',
      code: TOO_MANY_REQUESTS,
      params: { seconds: Math.max(detail.timeToBlockExpire, 1) },
    });
  }
}
