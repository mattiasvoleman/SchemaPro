import { type NextRequest, NextResponse } from "next/server";
import createIntlMiddleware from "next-intl/middleware";
import { routing } from "./i18n/routing";
import { updateSession } from "@/utils/supabase/middleware";
import { embedOriginsOf, embedTokenOf, frameAncestorsOf } from "@/lib/embed-policy";
import { trustedHopsOf, viewerFetchOf } from "@/lib/public-timetable";
import { isPseudonymiseraPath, pseudonymiserarePolicy } from "@/lib/pseudonym-policy";
import { handbookReturn } from "@/lib/handbook";

const intlMiddleware = createIntlMiddleware(routing);

// /tillganglighet: the tillgänglighetsredogörelse, which after the supervising authority's guidance
// nobody should have to sign in to read. /pseudonymisera: the tool a school that is not
// a customer yet uses to take the personal data out of a file before it is sent
// to us (Pseudonymiseraren, X1); it makes no request, and says so to the
// browser with a policy of its own, below.
const PUBLIC_PATHS = ["/login", "/forgot-password", "/update-password", "/auth", "/tillganglighet", "/pseudonymisera"];

/** Whether the request already holds a Supabase session: its auth cookies are named sb-<project>-auth-token, in chunks when long. */
const carriesSession = (request: NextRequest): boolean => request.cookies.getAll().some(({ name }) => name.startsWith("sb-"));

// Next.js 16 renamed the root "middleware" convention to "proxy".
export async function proxy(request: NextRequest) {
  // 0. Schemavisaren (app/v/[token], and /v where a code is typed): public,
  //    locale-free, and never given a cookie — so it returns before next-intl
  //    (which would redirect it under /sv) and before the Supabase session
  //    refresh (which writes auth cookies and sends anyone without a session
  //    to /login). The share link is the secret: noindex and no-referrer keep
  //    it out of search engines and out of the Referer of a link followed off
  //    the page.
  //
  //    One exception, for the viewer for staff (Schemavisarens lägen): a
  //    visitor who ALREADY carries a Supabase session (cookies named sb-…) has
  //    it refreshed here, as on every other page, so that a teacher whose
  //    access token went stale between two visits is not read as a stranger
  //    when the page forwards it (app/v/[token]/read-as-staff.ts). Nobody
  //    without such a cookie gets one: no session is opened, no Set-Cookie is
  //    written. And the frame (/v/<link>/embed) never reads the session at all.
  //
  //    And nobody frames it (20261102090000): frame-ancestors 'none' and
  //    X-Frame-Options: DENY on every viewer page, except /v/<token>/embed,
  //    which the school's own websites may frame when the school has chosen
  //    so (lib/embed-policy.ts asks the gateway which). A gateway that does
  //    not answer leaves the frame closed.
  const pathname = request.nextUrl.pathname;
  if (pathname === "/v" || pathname.startsWith("/v/")) {
    const embedToken = embedTokenOf(pathname);
    const refreshed = !embedToken && carriesSession(request) ? NextResponse.next() : null;
    if (refreshed) {
      try {
        // Writes a rotated session onto the request (so the page reads the new
        // token, not the one already spent) and onto `refreshed`.
        await updateSession(request, refreshed);
      } catch {
        // A refresh that fails (the auth service is down) costs a staff visitor
        // their fallback, never an anonymous one their page.
      }
    }
    // The page's language for the layout's <html lang> (app/v/layout.tsx);
    // always set here, so whatever a browser sent under that name is replaced.
    const forwarded = new Headers(request.headers);
    forwarded.set("x-viewer-lang", request.nextUrl.searchParams.get("lang") === "en" ? "en" : "sv");
    const response = NextResponse.next({ request: { headers: forwarded } });
    for (const cookie of refreshed?.cookies.getAll() ?? []) response.cookies.set(cookie);
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
    response.headers.set("Referrer-Policy", "no-referrer");
    if (embedToken) {
      const base = process.env.PUBLIC_VIEWER_API_BASE_URL ?? process.env.NEXT_PUBLIC_API_BASE_URL ?? "";
      const { headers } = viewerFetchOf(
        base,
        embedToken,
        { target: null, date: null },
        request.headers.get("x-forwarded-for"),
        process.env.PUBLIC_VIEWER_PROXY_KEY,
        trustedHopsOf(process.env.PUBLIC_VIEWER_TRUSTED_HOPS),
      );
      const origins = await embedOriginsOf({ base, token: embedToken, headers });
      const policy = frameAncestorsOf(origins);
      response.headers.set("Content-Security-Policy", policy);
      // A frame the school does not allow is refused as every viewer page is,
      // also by a browser that reads only X-Frame-Options.
      if (policy === "frame-ancestors 'none'") response.headers.set("X-Frame-Options", "DENY");
    } else {
      response.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
      response.headers.set("X-Frame-Options", "DENY");
    }
    return response;
  }

  // 1. Locale detection / redirect / rewrite (next-intl).
  const response = intlMiddleware(request);

  // 2. Refresh the Supabase session; refreshed cookies are written onto the
  //    intl response so both concerns share a single response object.
  const claims = await updateSession(request, response);

  // 3. Gate all non-public routes behind authentication.
  const localeMatch = pathname.match(/^\/(sv|en)(?=\/|$)/);
  const pathWithoutLocale = localeMatch
    ? pathname.slice(localeMatch[0].length) || "/"
    : pathname;
  // A public path is that path and what is under it, not whatever begins with the same letters: a later page called /pseudonymiserare, /loginhjalp or
  // /authors would otherwise be public the day it is made, with no one having decided it.
  const isPublic = PUBLIC_PATHS.some((path) => pathWithoutLocale === path || pathWithoutLocale.startsWith(`${path}/`));

  if (!claims && !isPublic) {
    const locale = localeMatch?.[1] ?? routing.defaultLocale;
    const url = request.nextUrl.clone();
    url.pathname = `/${locale}/login`;
    url.search = "";
    // A handbook is where the sign-in goes back to; the #section stays in the address bar through the redirect.
    const handbook = /^\/handbok\/([a-z]+)$/.exec(pathWithoutLocale)?.[1];
    if (handbookReturn(handbook)) url.searchParams.set("handbok", handbook!);
    return NextResponse.redirect(url);
  }

  // A handbook is the one page behind this gate that is made at build time, and Next says a shared cache may keep such a page for a year.
  // It may carry a refreshed session cookie, and it asked for a sign-in: no shared cache keeps it.
  if (/^\/handbok\//.test(pathWithoutLocale)) response.headers.set("Cache-Control", "private, no-cache");

  // The pseudonymiser's page: the browser itself refuses every request it could make (connect-src 'none', lib/pseudonym-policy.ts), so that
  // "the file never leaves your computer" is something a school's IT can see in the response and not only something we say. No referrer either.
  if (isPseudonymiseraPath(pathname)) {
    response.headers.set("Content-Security-Policy", pseudonymiserarePolicy({ development: process.env.NODE_ENV === "development" }));
    response.headers.set("Referrer-Policy", "no-referrer");
    // Noindex in the header as well as in the page's meta tag, as the viewer's pages have it: a crawler or a link preview that does not read the markup is told too.
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  }

  return response;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - image asset extensions
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
