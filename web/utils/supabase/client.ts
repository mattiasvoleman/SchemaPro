import { createBrowserClient } from "@supabase/ssr";
import { createClient as createMemoryClient } from "@supabase/supabase-js";
import { pageSchool, SCHOOL_HEADER } from "@/lib/school-choice";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

const urlOf = (input: RequestInfo | URL): string =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

/**
 * The browser's fetch for Supabase, which names the school of the page the
 * request is made from to PostgREST (lib/school-choice.ts), read as each
 * request goes out: @supabase/ssr hands back one client per browser tab
 * whatever page made it first, and a client made on /login, where no school
 * is named, lives on into the app after a sign-in that does not reload the
 * page. Only PostgREST's requests carry it, and only on a page of a session
 * with more than one school: Auth's never do.
 *
 * No answer is kept in the browser's HTTP cache: it would lie in the profile of
 * a shared computer after the sign-out. The gateway's answers say so themselves
 * (src/common/http-defaults.ts); Supabase's are not ours to mark.
 */
export const fetchNamingTheSchool: typeof fetch = (input, init) => {
  const school = pageSchool();
  if (!school || !urlOf(input).includes("/rest/v1/")) return fetch(input, { ...init, cache: "no-store" });
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set(SCHOOL_HEADER, school);
  return fetch(input, { ...init, headers, cache: "no-store" });
};

export const createClient = () =>
  createBrowserClient(supabaseUrl!, supabaseKey!, { global: { fetch: fetchNamingTheSchool } });

/**
 * A client for one password link (/update-password), or one request for the
 * mail that carries it (/forgot-password), and nothing else. Its session is
 * kept in memory, never in the cookies the browser's own client reads, so what
 * it changes can only be the person's the link signed it in as: whoever else
 * was signed in here, and whatever another tab writes meanwhile.
 *
 * No PKCE: a reset asked for through it leaves no verifier in the browser, so
 * nothing there can be lost to a second request, and the link is not bound to
 * this browser.
 */
export const createLinkClient = () =>
  createMemoryClient(supabaseUrl!, supabaseKey!, {
    global: { fetch: fetchNamingTheSchool },
    auth: { flowType: "implicit", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "rastra-password-link" },
  });
