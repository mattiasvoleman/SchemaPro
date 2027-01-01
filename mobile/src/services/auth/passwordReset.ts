import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import { withinTime } from '../answerLimit';
import { assertSecureBaseUrl } from '../network/secureUrl';
import { passwordResetClient } from '../supabase';
import type { Locale } from '../../i18n';

/**
 * "Glömt lösenordet?": asks the sign-in service to mail a link to the web's page for a new password, the same request
 * as the web's /forgot-password makes.
 *
 * EVERY ANSWER OF THE SERVER READS THE SAME, a refusal too (also the limit on mails): one that read differently would
 * say which addresses have an account. Only where no answer came is that said, which tells nothing about the address.
 */

/** The web's address, which the mail's link goes to; null where the build has none, or one that is not secure. */
export function webAddress(): string | null {
  const raw = process.env['EXPO_PUBLIC_WEB_URL'];
  if (!raw) return null;
  try {
    const url = assertSecureBaseUrl(raw, 'EXPO_PUBLIC_WEB_URL');
    return /^https?:/i.test(url) ? url.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}

export type ResetOutcome = 'answered' | 'noAnswer';

export async function requestPasswordReset(email: string, locale: Locale): Promise<ResetOutcome> {
  const web = webAddress();
  if (web === null) return 'noAnswer';
  try {
    const { error } = await withinTime((signal) =>
      passwordResetClient(signal).auth.resetPasswordForEmail(email, { redirectTo: `${web}/${locale}/update-password` }),
    );
    // Status 0 is auth-js's "the request got no answer"; a gateway's 502 to 504 is an answer.
    return error && isAuthRetryableFetchError(error) && !error.status ? 'noAnswer' : 'answered';
  } catch {
    return 'noAnswer';
  }
}
