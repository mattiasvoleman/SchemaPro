import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { AuthMailConfig } from '../config/configuration';
import { AUTH_EMAIL_LIMIT_UNRECOGNISED, AUTH_SMTP_UNRECOGNISED, InvitationChannelService } from './invitation-channel';
import type { SupabaseAdminService } from './supabase-admin.service';

describe('InvitationChannelService', () => {
  const service = (mail: AuthMailConfig | undefined, configured = true) =>
    new InvitationChannelService(
      { get: (key: string) => (key === 'authMail' ? mail : undefined) } as unknown as ConfigService,
      { isConfigured: configured } as unknown as SupabaseAdminService,
    );
  const channel = (mail: AuthMailConfig | undefined, configured = true) => service(mail, configured).read();
  const said = (over: Partial<AuthMailConfig> = {}): AuthMailConfig => ({ smtp: 'not-stated', unrecognised: false, perHour: null, unrecognisedLimit: false, ...over });

  it('says what the operator said: its own SMTP, and the limit', () => {
    expect(channel(said({ smtp: 'custom', perHour: 30 }))).toEqual({ configured: true, smtp: 'CUSTOM', perHour: 30 });
    expect(channel(said({ smtp: 'custom' }))).toEqual({ configured: true, smtp: 'CUSTOM', perHour: null });
  });

  it('says that nobody has said, which is what an unset variable is, and does not guess that Supabase\'s own sender is not in use', () => {
    expect(channel(said())).toEqual({ configured: true, smtp: 'NOT_STATED', perHour: null });
    expect(channel(undefined)).toEqual({ configured: true, smtp: 'NOT_STATED', perHour: null });
  });

  it('says that no invitation can go where the API has no way to make a login', () => {
    expect(channel(said({ smtp: 'custom', perHour: 30 }), false).configured).toBe(false);
  });

  // g483 L-2: an AUTH_SMTP that is not `custom` does not stop the start; the log says that the mail is read as not set, once, at start.
  it('says in the log at start that an AUTH_SMTP it does not know is read as not set, and never writes the value', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      service(said({ unrecognised: true })).onModuleInit();
      expect(warn.mock.calls).toEqual([[AUTH_SMTP_UNRECOGNISED]]);
      expect(AUTH_SMTP_UNRECOGNISED).toContain('read as not set');
    } finally {
      warn.mockRestore();
    }
  });

  it('says in the log at start that a mail limit that is no limit is read as not set, and never writes the value', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      service(said({ unrecognisedLimit: true })).onModuleInit();
      expect(warn.mock.calls).toEqual([[AUTH_EMAIL_LIMIT_UNRECOGNISED]]);
      expect(AUTH_EMAIL_LIMIT_UNRECOGNISED).toContain('read as not set');
    } finally {
      warn.mockRestore();
    }
  });

  it.each([
    ['custom', said({ smtp: 'custom' })],
    ['unset', said()],
    ['nothing configured', undefined],
  ])('says nothing at start when AUTH_SMTP is %s', (_label, mail) => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      service(mail).onModuleInit();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
