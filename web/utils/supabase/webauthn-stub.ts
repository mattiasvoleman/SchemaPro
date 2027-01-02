/**
 * What the browser gets in place of auth-js's `lib/webauthn` (next.config.mjs, `turbopack.resolveAlias`, browser condition only).
 *
 * This app has no passkeys and no WebAuthn second factor: sign-in is an e-mail address with a password, or an identity provider. But `GoTrueClient` imports the module for
 * `mfa.webauthn` and builds a `WebAuthnApi` in its constructor, so the module and its error table rode along in every signed-in page's first load, about 3 KB gzipped
 * for something nothing here calls. auth-js reaches these names only from its passkey methods and from a WebAuthn factor's challenge and verify.
 *
 * The stub is constructible, as the constructor requires, and refuses the moment anything uses it, so a day somebody does reach for passkeys they get this message and
 * not an undefined function. utils/supabase/webauthn-stub.test.ts holds the stub to what the installed auth-js imports from the real module.
 */

const REFUSAL =
  "Supabase WebAuthn is not bundled in the browser build: this app has no passkeys. " +
  'Remove the "./lib/webauthn" alias in next.config.mjs if you need it.';

function refuse(): never {
  throw new Error(REFUSAL);
}

export class WebAuthnApi {
  enroll(): never {
    return refuse();
  }
  challenge(): never {
    return refuse();
  }
  verify(): never {
    return refuse();
  }
  authenticate(): never {
    return refuse();
  }
  register(): never {
    return refuse();
  }
}

export const browserSupportsWebAuthn = refuse;
export const createCredential = refuse;
export const getCredential = refuse;
export const deserializeCredentialCreationOptions = refuse;
export const deserializeCredentialRequestOptions = refuse;
export const serializeCredentialCreationResponse = refuse;
export const serializeCredentialRequestResponse = refuse;
export const webAuthnAbortService = { createNewAbortSignal: refuse, cancelCeremony: refuse };
