"use client";

import { Loader2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { clearCrisisStorage } from "@/lib/crisis-storage";
import { loadPage } from "@/lib/load-page";
import { readPasswordLink, type PasswordLink } from "@/lib/password-link";
import { isSsoRequired } from "@/lib/school-account";
import { SCHOOL_COOKIE } from "@/lib/school-choice";
import { loadClient, loadLinkClient, warmClient } from "@/utils/supabase/load-client";

type BrowserClient = Awaited<ReturnType<typeof loadClient>>;
type LinkClient = Awaited<ReturnType<typeof loadLinkClient>>;

/** Why the password was not saved. `linkOld`, `linkSpent`, `otherBrowser` and `schoolAccount` end it; the others can be tried again. */
type Problem =
  | "linkOld"
  | "linkSpent"
  | "otherBrowser"
  | "schoolAccount"
  | "notReached"
  | "weak"
  | "characters"
  | "tooLong"
  | "same"
  | "notSaved"
  | "failed";

/** `signedIn`: saved, and this browser is now that person's. `savedOnly`: saved, and they sign in themselves. */
type Outcome = Problem | "signedIn" | "savedOnly";

type AuthFailure = { status?: number; code?: string; message?: string; name?: string; reasons?: string[] };

/** No answer, or one that says nothing about the link. */
const notReached = (error: AuthFailure) => !error.status || error.status === 429 || error.status >= 500;

function redeemProblem(error: AuthFailure): Problem {
  if (isSsoRequired(error)) return "schoolAccount";
  return notReached(error) ? "notReached" : "linkOld";
}

function saveProblem(error: AuthFailure): Problem {
  if (isSsoRequired(error)) return "schoolAccount";
  if (notReached(error)) return "notReached";
  // A project that asks for kinds of characters says `characters`: a longer password would not help.
  if (error.code === "weak_password") return error.reasons?.includes("characters") ? "characters" : "weak";
  // Only the password is sent, so what Auth calls invalid is its length: it takes 72 bytes.
  if (error.code === "validation_failed") return "tooLong";
  if (error.code === "same_password") return "same";
  // Auth's 403 session_not_found reaches here as AuthSessionMissingError, status 400 (@supabase/auth-js, lib/fetch.ts).
  return error.status === 401 || error.status === 403 || error.name === "AuthSessionMissingError" ? "linkOld" : "notSaved";
}

/** What the one before left in this browser is not for the one who is here now. */
function forgetWhoWasHere(before: string | null, now: string): void {
  if (before === null || before === now) return;
  clearCrisisStorage();
  const secure = location.protocol === "https:" ? "; secure" : "";
  document.cookie = `${SCHOOL_COOKIE}=; max-age=0; path=/; samesite=lax${secure}`;
}

/** Signs this browser in as the person whose password was just chosen. */
async function signIn(browser: BrowserClient, linkClient: LinkClient, before: string | null): Promise<boolean> {
  try {
    const { data } = await linkClient.auth.getSession();
    if (!data.session) return false;
    const { error } = await browser.auth.setSession(data.session);
    if (error) return false;
    forgetWhoWasHere(before, data.session.user.id);
    return true;
  } catch {
    return false;
  }
}

/**
 * The browser half of the new-password page. The field is server-rendered and
 * passed in as `children`, the same split as LoginForm.
 *
 * The page changes the password of the person its link is for, and of nobody
 * else. The link (lib/password-link.ts) is read and taken out of the address
 * bar as the page arrives, before any client exists that could act on it, and
 * is redeemed only when somebody presses Save: a mail scanner that opens the
 * page spends nothing of a `token_hash` link. A link is redeemed by a client of
 * its own, whose session is in memory alone, and the password is changed
 * through that client. A `code` is first traded by the browser's own client,
 * which holds its verifier: that signs this browser in as the link's person
 * before the password is changed, also where the change is then refused. A link
 * that does not hold changes nothing, also where somebody is signed in.
 *
 * A link for staff at a school that requires the school account is refused by
 * the access-token hook, either before the browser gets here (the refusal is
 * then in the address) or when the link is redeemed. The form says so and
 * offers no password.
 */
export function UpdatePasswordForm({
  children,
  home,
  loginPath,
  forgotPath,
  submitClassName,
  labels,
}: {
  children: React.ReactNode;
  /** The locale root, which resolves the profile and redirects by role. */
  home: string;
  loginPath: string;
  forgotPath: string;
  submitClassName: string;
  labels: {
    updatePassword: string;
    failed: string;
    linkNeedsSchoolAccount: string;
    linkOld: string;
    linkSpent: string;
    /** A reset asked for on the web in another browser than this one. */
    otherBrowser: string;
    noLink: string;
    forgotPassword: string;
    /** With `{email}` where the address goes. */
    passwordFor: string;
    notReached: string;
    weak: string;
    characters: string;
    tooLong: string;
    same: string;
    notSaved: string;
    saved: string;
    signIn: string;
  };
}) {
  const [link, setLink] = useState<PasswordLink | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [savedOnly, setSavedOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The link as it is now: a traded `code` becomes the session it gave. */
  const current = useRef<PasswordLink | null>(null);
  /** The client that holds the redeemed link's session: a second try redeems nothing. */
  const redeemed = useRef<LinkClient | null>(null);
  /** Who was signed in here when the password was first saved; undefined until asked. */
  const before = useRef<string | null | undefined>(undefined);
  /** A change of password went unanswered: Auth may have made it. */
  const unanswered = useRef(false);

  // Before any effect that could make a client, which would act on the address by itself.
  useLayoutEffect(() => {
    current.current ??= readPasswordLink(window.location.hash, window.location.search);
    if (window.location.hash || window.location.search) {
      window.history.replaceState(window.history.state, "", window.location.pathname);
    }
    setLink(current.current);
  }, []);

  const save = async (password: string): Promise<Outcome> => {
    const browser = await loadClient();
    if (before.current === undefined) before.current = (await browser.auth.getSession()).data.session?.user.id ?? null;

    let linkClient = redeemed.current;
    if (!linkClient) {
      let held = current.current!;
      if (held.kind === "none" || held.kind === "refused") return "linkOld";
      if (held.kind === "code") {
        // The verifier of a reset asked for here lies with the browser's own client, so that one trades the code.
        // It drops the verifier also where the trade fails, so the same link cannot be tried again.
        const { data, error } = await browser.auth.exchangeCodeForSession(held.code);
        if (!data.session) {
          const failure: AuthFailure = error ?? {};
          if (failure.code === "pkce_code_verifier_not_found") return "otherBrowser";
          return notReached(failure) ? "linkSpent" : redeemProblem(failure);
        }
        forgetWhoWasHere(before.current, data.session.user.id);
        held = current.current = { kind: "session", accessToken: data.session.access_token, refreshToken: data.session.refresh_token, email: null };
      }
      linkClient = await loadLinkClient();
      const { data, error } =
        held.kind === "tokenHash"
          ? await linkClient.auth.verifyOtp({ token_hash: held.tokenHash, type: held.type })
          : await linkClient.auth.setSession({ access_token: held.accessToken, refresh_token: held.refreshToken });
      if (error) return redeemProblem(error);
      // The address on the page is read out of a token nothing has checked: an expired one that names the reader, beside
      // another's refresh token, would change that other account's password under the reader's own address.
      if (held.kind === "session" && held.email && data.session?.user.email?.toLowerCase() !== held.email.toLowerCase()) return "linkOld";
      redeemed.current = linkClient;
    }

    const { error } = await linkClient.auth.updateUser({ password });
    // `same_password` after an unanswered change: what was typed is the password already, so the change arrived.
    if (error && !(unanswered.current && error.code === "same_password")) {
      const problem = saveProblem(error);
      unanswered.current ||= problem === "notReached";
      return problem;
    }
    return (await signIn(browser, linkClient, before.current)) ? "signedIn" : "savedOnly";
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get("password") ?? "");
    setProblem(null);
    setBusy(true);

    let outcome: Outcome;
    try {
      outcome = await save(password);
    } catch {
      outcome = "failed";
    }

    // The button stays busy while the next page loads.
    if (outcome === "signedIn") return loadPage(home);
    if (outcome === "savedOnly") setSavedOnly(true);
    else setProblem(outcome);
    setBusy(false);
  };

  const linkClassName = "block text-center text-sm text-primary underline-offset-4 hover:underline";

  if (savedOnly) {
    return (
      <div className="space-y-4">
        <p role="status" className="text-sm">
          {labels.saved}
        </p>
        <a href={loginPath} className={linkClassName}>
          {labels.signIn}
        </a>
      </div>
    );
  }

  const refused = link?.kind === "refused" && !link.schoolAccount;
  const ended = problem === "linkOld" || problem === "linkSpent" || problem === "otherBrowser";
  if (refused || ended || link?.kind === "none") {
    return (
      <div className="space-y-4">
        {link?.kind === "none" ? (
          <p className="text-sm">{labels.noLink}</p>
        ) : (
          <p role="alert" className="text-sm text-destructive">
            {problem === "linkSpent" ? labels.linkSpent : problem === "otherBrowser" ? labels.otherBrowser : labels.linkOld}
          </p>
        )}
        <a href={forgotPath} className={linkClassName}>
          {labels.forgotPassword}
        </a>
      </div>
    );
  }

  const schoolRefused = problem === "schoolAccount" || (link?.kind === "refused" && link.schoolAccount);
  const messages: Partial<Record<Problem, string>> = {
    notReached: labels.notReached,
    weak: labels.weak,
    characters: labels.characters,
    tooLong: labels.tooLong,
    same: labels.same,
    notSaved: labels.notSaved,
    failed: labels.failed,
  };
  const message = problem ? messages[problem] : undefined;
  const email = link?.kind === "session" ? link.email : null;

  return (
    // `post`, so that a submit the script never saw cannot put the password in the address.
    <form method="post" onSubmit={handleSubmit} onFocus={warmClient} className="space-y-4">
      {email ? <p className="text-sm text-muted-foreground">{labels.passwordFor.replace("{email}", () => email)}</p> : null}
      {children}
      {schoolRefused ? (
        <p role="alert" className="text-sm">
          {labels.linkNeedsSchoolAccount}
        </p>
      ) : null}
      {message ? (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      ) : null}
      <button type="submit" className={submitClassName} disabled={busy || link === null || schoolRefused}>
        {busy ? <Loader2 className="animate-spin" /> : null}
        {labels.updatePassword}
      </button>
    </form>
  );
}
