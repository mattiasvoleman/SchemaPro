import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { localePath } from "@/i18n/paths";
import { routing } from "@/i18n/routing";
import { HANDBOOK_RETURN_COOKIE, handbookReturn } from "@/lib/handbook";
import { ssoReasonFor } from "@/lib/school-account";
import { createClient } from "@/utils/supabase/server";

/**
 * Where a school-account sign-in comes back (PKCE): Supabase Auth has
 * signed the person in with Entra ID or Google and sends the browser here
 * with `?code=`, which is exchanged for a session together with the
 * verifier the sign-in page's Supabase client left in a cookie. The session
 * cookies are written onto the redirect.
 *
 * Success goes to the locale root, which resolves the profile and sends the
 * person to their role's home, or to /no-profile when the account has none;
 * or, when a handbook asked for the sign-in (login-form.tsx's cookie), to it.
 * Anything else goes back to /login with `?sso=<reason>`, one of a fixed set
 * the page has a sentence for (lib/school-account.ts):
 *
 *   - Auth's own refusal arrives on this URL (error_code, else error), most
 *     often signup_disabled: the school account's address matched no invited
 *     person, since public signups are off.
 *   - The access-token hook's refusal arrives as the exchange's error message
 *     (sso_identity_not_allowed, sso_not_enabled).
 *
 * Every redirect target is a fixed path of this app; nothing from the query
 * is ever a destination, and the cookie can name one of the three handbooks
 * and a section of it, no more (lib/handbook.ts handbookReturn).
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ locale: string }> }) {
  const { locale: asked } = await params;
  const locale = (routing.locales as readonly string[]).includes(asked) ? asked : routing.defaultLocale;
  const query = request.nextUrl.searchParams;
  const wanted = request.cookies.get(HANDBOOK_RETURN_COOKIE)?.value;
  // A handbook that asked for the sign-in is still asked for after a refusal: the sign-in page reads ?handbok= again, and the #section.
  const back = (reason: string) => {
    const url = new URL(`${localePath(locale, "/login")}?sso=${reason}`, request.url);
    const [path, section] = handbookReturn(wanted)?.split("#") ?? [];
    if (path) url.searchParams.set("handbok", path.split("/").pop()!);
    if (section) url.hash = section;
    return NextResponse.redirect(url, 303);
  };

  const code = query.get("code");
  if (!code) {
    return back(ssoReasonFor(query.get("error_code") || query.get("error")));
  }

  let failure: string | null;
  try {
    const supabase = createClient(await cookies());
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    // The hook's code is the message; any other refusal (an expired flow, a
    // missing verifier cookie) is prose, which reads as "failed".
    failure = error ? ssoReasonFor(error.message) : null;
  } catch {
    failure = ssoReasonFor(null);
  }
  if (failure) return back(failure);

  const response = NextResponse.redirect(new URL(localePath(locale, handbookReturn(wanted) ?? "/"), request.url), 303);
  if (wanted !== undefined) response.cookies.delete(HANDBOOK_RETURN_COOKIE);
  return response;
}
