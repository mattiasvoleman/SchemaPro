"use client";

import type { Session } from "@supabase/supabase-js";
import { Loader2 } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
  | "notRedeemed"
  | "notReached"
  | "weak"
  | "characters"
  | "tooLong"
  | "same"
  | "notSaved"
  | "failed";

/** `signedIn`: saved, and this browser is now that person's. `savedOnly`: saved, and they sign in themselves. `asked`: nothing changed yet. */
type Outcome = Problem | "signedIn" | "savedOnly" | "asked";

/** Whose password the next press changes, and who is signed in here where that is somebody else. */
type Question = { email: string; other: string | null };

type AuthFailure = { status?: number; code?: string; message?: string; name?: string; reasons?: string[] };

/** No answer, or one that says nothing about the link. */
const notReached = (error: AuthFailure) => !error.status || error.status === 429 || error.status >= 500;

function redeemProblem(error: AuthFailure): Problem {
  if (isSsoRequired(error)) return "schoolAccount";
  return notReached(error) ? "notRedeemed" : "linkOld";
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

/** Trading a `code` signed this browser in as its person: the one who was here stays signed in until the password is changed. */
async function putBack(browser: BrowserClient, previous: Session | null, now: string): Promise<Session | null> {
  if (!previous || previous.user.id === now) return previous;
  const restore = () => browser.auth.setSession({ access_token: previous.access_token, refresh_token: previous.refresh_token });
  let { error } = await restore();
  // Once more where there was no answer: otherwise the one before is signed out though nothing has been changed.
  if (error && notReached(error)) ({ error } = await restore());
  if (!error) return previous;
  // Nobody else is signed in now (the browser stayed the link's person's, or Auth said the earlier session had been
  // ended and the client signed out), and what the one before left is not theirs.
  forgetWhoWasHere(previous.user.id, now);
  return null;
}

/**
 * Ends the link's session at Auth, as the page is left. A plain request: no client has to be loaded for it, and
 * `keepalive` lets it arrive after the page has gone. Auth takes it only with a token that has not expired.
 */
function endLinkSession(accessToken: string): void {
  void fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/logout?scope=local`, {
    method: "POST",
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, authorization: `Bearer ${accessToken}` },
    keepalive: true,
  }).catch(() => {});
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
 * which holds its verifier; whoever was signed in is put back at once, and
 * where nobody was, the browser stays signed in as the link's person. A link
 * that does not hold changes nothing, also where somebody is signed in.
 *
 * Where somebody other than the link's person is signed in here, the first
 * press redeems the link and says whose password it is; the second changes it.
 * So too for a `token_hash` link, and for one after the # that names no address,
 * unless its person is the one signed in: nothing before the press has said
 * whose it is, and it may be anybody's. A `code` is one this browser asked for.
 * Whoever was signed in stays so until the password has been changed.
 *
 * Leaving the page ends the link's session, unless the browser has become
 * signed in with it: a link after the # stays in the browser's history, and
 * would otherwise still hold there. Nothing is sent for a link that has given
 * no session: a `token_hash` or a `code` that nobody has pressed Save with.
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
    /** A `code` link opened in another browser than the one that asked for it. */
    otherBrowser: string;
    noLink: string;
    forgotPassword: string;
    /** With `{email}` where the address goes. */
    passwordFor: string;
    /** The link could not be redeemed: the password is certainly not saved. */
    notRedeemed: string;
    /** The change got no answer: it may have been made. */
    notReached: string;
    /** With `{email}`. */
    confirm: string;
    /** With `{email}` and `{other}`. */
    confirmOther: string;
    /** With `{email}`: somebody else is signed in, whose account has no address to name. */
    confirmUnnamed: string;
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
  const [question, setQuestion] = useState<Question | null>(null);
  /** The link as it is now: a traded `code` becomes the session it gave. */
  const current = useRef<PasswordLink | null>(null);
  /** The client that holds the redeemed link's session: a second try redeems nothing. */
  const redeemed = useRef<LinkClient | null>(null);
  /** The question, once it has been put: the next press answers it. */
  const asked = useRef<Question | null>(null);
  /** The address held a link, which has been taken out of it. */
  const stripped = useRef(false);
  /** A change of password went unanswered: Auth may have made it. */
  const unanswered = useRef(false);
  /** The access token of the link's session, while that session is not this browser's own: leaving the page ends it. */
  const toEnd = useRef<string | null>(null);
  /** The page has been left and that session ended: brought back by Back, it has no link any more. */
  const gone = useRef(false);

  // Before any effect that could make a client, which would act on the address by itself.
  useLayoutEffect(() => {
    if (!current.current) {
      current.current = readPasswordLink(window.location.hash, window.location.search);
      if (current.current.kind === "session") toEnd.current = current.current.accessToken;
    }
    if (window.location.hash || window.location.search) {
      window.history.replaceState(window.history.state, "", window.location.pathname);
      stripped.current = true;
    }
    setLink(current.current);
  }, []);

  // `pagehide`, not a cleanup of an effect: React also runs those while the page stays.
  useLayoutEffect(() => {
    const leave = () => {
      if (!toEnd.current) return;
      endLinkSession(toEnd.current);
      toEnd.current = null;
      gone.current = true;
    };
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, []);

  // Next's router keeps a copy of the address of its own, and writes it back on a refresh. It learns of the clean one
  // only from a replaceState without its state, after it has taken over that function, in an effect that runs after ours.
  useEffect(() => {
    if (!stripped.current) return;
    const again = setTimeout(() => window.history.replaceState(null, "", window.location.pathname), 0);
    return () => clearTimeout(again);
  }, []);

  // What takes the form's place, or asks before a change, takes the focus too: it is read, and Tab goes on from there.
  const takeFocus = useCallback((node: HTMLElement | null) => node?.focus(), []);

  const save = async (password: string): Promise<Outcome> => {
    if (gone.current) return "linkOld";
    const browser = await loadClient();
    // Asked at every press: another tab may have signed somebody in or out since the last one.
    const kept = await browser.auth.getSession();
    // A renewal that got no answer leaves the session in the browser and gives none here: that is not "nobody".
    if (kept.error && notReached(kept.error)) return unanswered.current ? "notReached" : "notRedeemed";
    let previous = kept.data.session;

    let linkClient = redeemed.current;
    if (!linkClient) {
      let held = current.current!;
      if (held.kind === "none" || held.kind === "refused") return "linkOld";
      if (held.kind === "code") {
        // The verifier of a `code` lies with the browser's own client, so that one trades it.
        // It drops the verifier also where the trade fails, so the same link cannot be tried again.
        const { data, error } = await browser.auth.exchangeCodeForSession(held.code);
        if (!data.session) {
          const failure: AuthFailure = error ?? {};
          if (failure.code === "pkce_code_verifier_not_found") return "otherBrowser";
          return notReached(failure) ? "linkSpent" : redeemProblem(failure);
        }
        held = current.current = { kind: "session", accessToken: data.session.access_token, refreshToken: data.session.refresh_token, email: null };
        previous = await putBack(browser, previous, data.session.user.id);
        // The browser is somebody else's again, so the link's session is this page's alone.
        if (previous && previous.user.id !== data.session.user.id) toEnd.current = data.session.access_token;
      }
      linkClient = await loadLinkClient();
      const { data, error } =
        held.kind === "tokenHash"
          ? await linkClient.auth.verifyOtp({ token_hash: held.tokenHash, type: held.type })
          : await linkClient.auth.setSession({ access_token: held.accessToken, refresh_token: held.refreshToken });
      if (error) return redeemProblem(error);
      // A `code` was traded by the browser's own client: whose its session is has been settled above.
      if (link?.kind !== "code") toEnd.current = data.session?.access_token ?? toEnd.current;
      // The address on the page is read out of a token nothing has checked: an expired one that names the reader, beside
      // another's refresh token, would change that other account's password under the reader's own address.
      if (held.kind === "session" && held.email && data.session?.user.email?.toLowerCase() !== held.email.toLowerCase()) return "linkOld";
      redeemed.current = linkClient;
    }

    const linked = (await linkClient.auth.getSession()).data.session;
    // The client may have renewed it since it was redeemed.
    if (linked && toEnd.current) toEnd.current = linked.access_token;
    const person = linked?.user;
    // Without an address there is nothing to say whose password it is.
    if (!person?.email) return "linkOld";
    const here = previous?.user;
    const other = here && here.id !== person.id ? (here.email ?? "") : null;
    const unnamed = link?.kind === "tokenHash" || (link?.kind === "session" && link.email === null);
    // Asked again where somebody else is signed in now than when the question was put.
    if ((other !== null || (unnamed && here?.id !== person.id)) && asked.current?.other !== other) {
      asked.current = { email: person.email, other };
      return "asked";
    }

    const { error } = await linkClient.auth.updateUser({ password });
    // `same_password` after an unanswered change: what was typed is the password already, so the change arrived.
    if (error && !(unanswered.current && error.code === "same_password")) {
      const problem = saveProblem(error);
      unanswered.current ||= problem === "notReached";
      return problem;
    }
    if (!(await signIn(browser, linkClient, here?.id ?? null))) return "savedOnly";
    // The session is the browser's own now, and stays when the next page is loaded.
    toEnd.current = null;
    return "signedIn";
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const password = String(new FormData(form).get("password") ?? "");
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
    else if (outcome === "asked") setQuestion(asked.current);
    else {
      setProblem(outcome);
      // The button lost the focus while it was off.
      form.querySelector<HTMLInputElement>('input[name="password"]')?.focus();
    }
    setBusy(false);
  };

  const linkClassName = "block text-center text-sm text-primary underline-offset-4 hover:underline";

  if (savedOnly) {
    return (
      <div className="space-y-4">
        <p ref={takeFocus} tabIndex={-1} role="status" className="text-sm outline-none">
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
          <p ref={takeFocus} tabIndex={-1} className="text-sm outline-none">
            {labels.noLink}
          </p>
        ) : (
          <p ref={takeFocus} tabIndex={-1} role="alert" className="text-sm text-destructive outline-none">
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
    notRedeemed: labels.notRedeemed,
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
  const asks = question
    ? (question.other === null ? labels.confirm : question.other ? labels.confirmOther : labels.confirmUnnamed).replace(/\{(email|other)\}/g, (_, name) =>
        String(question[name as keyof Question]),
      )
    : null;

  return (
    // `post`, so that a submit the script never saw cannot put the password in the address.
    <form method="post" onSubmit={handleSubmit} onFocus={warmClient} className="space-y-4">
      {email && !asks ? <p className="text-sm text-muted-foreground">{labels.passwordFor.replace("{email}", () => email)}</p> : null}
      {children}
      {asks ? (
        // A question that has changed is a new one, and takes the focus again.
        <p key={asks} ref={takeFocus} tabIndex={-1} className="text-sm outline-none">
          {asks}
        </p>
      ) : null}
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
      <button
        type="submit"
        className={submitClassName}
        disabled={busy || link === null || schoolRefused}
        // The second click of a double click would answer the question before it has been read.
        onClick={(event) => {
          if (event.detail > 1) event.preventDefault();
        }}
      >
        {busy ? <Loader2 className="animate-spin" /> : null}
        {labels.updatePassword}
      </button>
    </form>
  );
}
