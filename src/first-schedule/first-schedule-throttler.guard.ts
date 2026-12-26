import { Injectable } from '@nestjs/common';
import { PerLoginThrottlerGuard } from '../users/per-login-throttler.guard';

/**
 * Per login, the reads of a run a minute (GET /api/v1/first-schedule). The timetable page asks every three seconds while a run goes, one question a tab, so a scheduler with
 * seven tabs open asks 140 times a minute. Six hundred is thirty tabs.
 *
 * The global limit of 120 is PER ADDRESS, and a school is one address: seven tabs, or two schedulers with a few each, were refused, and the panel then showed a picture
 * that no longer moved (memory throttle-per-login-not-per-address). The controller gives the global guard a ceiling of its own for the route (PER_ADDRESS_RUN_READS),
 * and this keys on the verified login.
 */
export const PER_LOGIN_RUN_READS = { limit: 600, ttl: 60_000 };
/** Per address, the global ThrottlerGuard's bucket for this route alone: high, because it is the school's address and not a person. */
export const PER_ADDRESS_RUN_READS = { limit: 6000, ttl: 60_000 };

@Injectable()
export class FirstScheduleThrottlerGuard extends PerLoginThrottlerGuard {
  protected override readonly limits = PER_LOGIN_RUN_READS;
  protected override readonly route = 'first-schedule';
}
