/**
 * The link a mail from the school leads to /update-password with. Which of
 * three shapes arrives depends on the mail template and on who asked for it:
 *
 * - `#access_token=…&refresh_token=…`: Supabase's standard templates, for an
 *   invitation and for a reset asked for without PKCE;
 * - `?token_hash=…&type=invite|recovery`: a template that links to this page
 *   itself (DEPLOYMENT §1);
 * - `?code=…`: a reset that this browser asked for with PKCE.
 *
 * When Auth refuses a link it sends the browser here with `error` and its
 * siblings instead, in either place.
 */
export type PasswordLink =
  | { kind: "session"; accessToken: string; refreshToken: string; email: string | null }
  | { kind: "tokenHash"; tokenHash: string; type: "invite" | "recovery" }
  | { kind: "code"; code: string }
  | { kind: "refused"; schoolAccount: boolean }
  | { kind: "none" };

/** The address an access token names, for showing only: nothing here has checked the token. */
function emailInToken(token: string): string | null {
  try {
    const payload = token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(payload), (character) => character.charCodeAt(0));
    const { email } = JSON.parse(new TextDecoder().decode(bytes)) as { email?: unknown };
    // An address and nothing else: this is put on the page out of a token nobody has checked, and may not carry a sentence.
    return typeof email === "string" && email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
  } catch {
    return null;
  }
}

export function readPasswordLink(hash: string, search: string): PasswordLink {
  const fragment = new URLSearchParams(hash.replace(/^#/, ""));
  const query = new URLSearchParams(search);
  const places = [fragment, query];
  if (places.some((place) => place.has("error") || place.has("error_code") || place.has("error_description"))) {
    return { kind: "refused", schoolAccount: places.some((place) => place.get("error_description") === "sso_required") };
  }
  const accessToken = fragment.get("access_token");
  const refreshToken = fragment.get("refresh_token");
  if (accessToken && refreshToken) return { kind: "session", accessToken, refreshToken, email: emailInToken(accessToken) };
  const tokenHash = query.get("token_hash");
  const type = query.get("type");
  if (tokenHash && (type === "invite" || type === "recovery")) return { kind: "tokenHash", tokenHash, type };
  const code = query.get("code");
  return code ? { kind: "code", code } : { kind: "none" };
}
