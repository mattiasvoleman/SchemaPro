import { ThrottlerException } from '@nestjs/throttler';
import { TOO_MANY_REQUESTS } from './problems';

/**
 * A throttler's refusal (429) that says what it is: the code TOO_MANY_REQUESTS and, as the one flat param, how many seconds until the next try is allowed.
 *
 * ThrottlerException takes only a string, so what the filter forwards (`code` and flat `params`, http-exception.filter.ts) is read off `getResponse()`, which this class
 * answers with an object. It IS a ThrottlerException: whatever tests or handles one still does, and the `Retry-After` header is the guard's own, set before it throws.
 * The message is Nest's own sentence for a 429, kept apart from the one the web lists as a log's ("ThrottlerException: Too Many Requests": api-error-text.ts says such a
 * sentence in general words whatever its code), so that the web's sentence for the code is the one the reader gets.
 */
export interface RateLimitedBody {
  message: string;
  code: typeof TOO_MANY_REQUESTS;
  params: { seconds: number };
}

export class RateLimitedException extends ThrottlerException {
  constructor(private readonly body: RateLimitedBody) {
    super(body.message);
  }

  override getResponse(): RateLimitedBody {
    return this.body;
  }
}
