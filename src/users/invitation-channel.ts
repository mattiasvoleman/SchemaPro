import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthMailConfig } from '../config/configuration';
import { SupabaseAdminService } from './supabase-admin.service';

/** What the administrator's start page says of how an invitation reaches the person: GET /api/v1/users/invitation-channel. */
export interface InvitationChannelView {
  /** False where the API has no way to make a login (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are not set): no invitation can go. */
  configured: boolean;
  /**
   * What the operator has said of the project's sender (AUTH_SMTP): its own SMTP, or nothing. Supabase's own sender lets two an hour
   * through, so "nothing said" is the one the page warns about. The API cannot read the project's setting (the token that does is the
   * operator's, docs/DEPLOYMENT.md §7.1), and does not pretend to.
   */
  smtp: 'CUSTOM' | 'NOT_STATED';
  /** The project's mail limit an hour, as the operator said it (AUTH_EMAIL_LIMIT_PER_HOUR), or null. */
  perHour: number | null;
}

/** What the log says when AUTH_SMTP holds something that is not `custom`. The value is not written: an operator can paste a secret into a variable. */
export const AUTH_SMTP_UNRECOGNISED =
  'AUTH_SMTP is set to a value that is not `custom`, so it is read as not set: the start page says that nobody has said the project has its own SMTP. Set it to `custom` or remove it (docs/DEPLOYMENT.md §5).';

/** The same for a mail limit that is no limit (`30/h`). */
export const AUTH_EMAIL_LIMIT_UNRECOGNISED =
  'AUTH_EMAIL_LIMIT_PER_HOUR is set to a value that is not a whole number from 1 to 100000, so it is read as not set: the start page does not say how long a mass invitation takes. Set it to a number or remove it (docs/DEPLOYMENT.md §5).';

@Injectable()
export class InvitationChannelService implements OnModuleInit {
  private readonly logger = new Logger(InvitationChannelService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly supabaseAdmin: SupabaseAdminService,
  ) {}

  onModuleInit(): void {
    const mail = this.config.get<AuthMailConfig>('authMail');
    if (mail?.unrecognised) this.logger.warn(AUTH_SMTP_UNRECOGNISED);
    if (mail?.unrecognisedLimit) this.logger.warn(AUTH_EMAIL_LIMIT_UNRECOGNISED);
  }

  read(): InvitationChannelView {
    const mail = this.config.get<AuthMailConfig>('authMail');
    return {
      configured: this.supabaseAdmin.isConfigured,
      smtp: mail?.smtp === 'custom' ? 'CUSTOM' : 'NOT_STATED',
      perHour: mail?.perHour ?? null,
    };
  }
}
