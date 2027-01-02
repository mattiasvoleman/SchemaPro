import { Injectable } from '@nestjs/common';
import { PerLoginThrottlerGuard } from '../users/per-login-throttler.guard';

/**
 * Per login, the reads of a run a minute (GET /api/v1/first-schedule). The timetable page asks every three seconds while a run goes, one question a tab, so a scheduler with
 * seven tabs open asks 140 times a minute. Six hundred is thirty tabs.
 *
 * The global limit of 120 a login would refuse the seventh tab, and the panel would then show a picture that no longer moves. So this keys on the verified login with a limit of its own, and the
 * controller gives the route a high ceiling per address (PER_ADDRESS_RUN_READS, AddressCeiling), for a school is one address.
 */
export const PER_LOGIN_RUN_READS = { limit: 600, ttl: 60_000 };
/** Per address, for this route alone: high, because it is the school's address and not a person. */
export const PER_ADDRESS_RUN_READS = { limit: 6000, ttl: 60_000 };

@Injectable()
export class FirstScheduleThrottlerGuard extends PerLoginThrottlerGuard {
  protected override readonly limits = PER_LOGIN_RUN_READS;
  protected override readonly route = 'first-schedule';
}
