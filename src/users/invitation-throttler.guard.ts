import { Injectable } from '@nestjs/common';
import { PerLoginThrottlerGuard } from './per-login-throttler.guard';

/**
 * Per login, a part of the mass invitation a minute (POST /api/v1/users/invitations): the web sends a hundred people in parts of
 * twenty, one part at a time, and a part is a few seconds of Supabase calls, so a run is a part every five seconds or so. Thirty a
 * minute is six times that, and a second tab or a second administrator is still far under it.
 *
 * Not per address: a school is one address, for the web calls the API from every person's browser and a whole school's staff sit behind
 * one NAT, so a run of fifteen parts would use the limit up for every other administrator of the school. This keys on the verified
 * login, and the controller gives the route a high ceiling per address (PER_ADDRESS_INVITATIONS, AddressCeiling).
 */
export const PER_LOGIN_INVITATIONS = { limit: 30, ttl: 60_000 };
/** Per address, for this route alone: high, because it is the school's address and not a person. */
export const PER_ADDRESS_INVITATIONS = { limit: 1200, ttl: 60_000 };

@Injectable()
export class InvitationThrottlerGuard extends PerLoginThrottlerGuard {
  protected override readonly limits = PER_LOGIN_INVITATIONS;
  protected override readonly route = 'users/invitations';
}
