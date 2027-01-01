import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UpdatePasswordForm } from "./update-password-form";

/**
 * /update-password against the real Supabase libraries: each of the links a
 * mail can lead here with, a link that does not hold, and a browser where
 * somebody else is signed in. Auth itself is a stand-in behind `fetch`, and
 * what it keeps is what these tests are about: whose password each
 * `PUT /auth/v1/user` changed.
 *
 * Rendered without an intl provider for the same reason as
 * login-form.test.tsx.
 */

const AUTH = vi.hoisted(() => {
  const url = "https://auth.example.test";
  process.env.NEXT_PUBLIC_SUPABASE_URL = url;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "publishable-test-key";
  return url;
});

// A link from a mail opens a fresh page: no client is left from before. @supabase/ssr otherwise keeps one per tab, and here the file is one tab.
vi.mock("@supabase/ssr", async (importOriginal) => {
  const real = await importOriginal<typeof import("@supabase/ssr")>();
  const create = real.createBrowserClient as unknown as (url: string, key: string, options: object) => unknown;
  return { ...real, createBrowserClient: (url: string, key: string, options: object) => create(url, key, { ...options, isSingleton: false }) };
});

const pages = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/load-page", () => ({ loadPage: pages.load }));

interface Person {
  readonly id: string;
  readonly email: string;
}
/** The person the link is for, and somebody who was signed in on the same computer. */
const LINKED: Person = { id: "00000000-0000-4000-8000-00000000000a", email: "ny.lärare@skola.example" };
const OTHER: Person = { id: "00000000-0000-4000-8000-00000000000b", email: "rektor@skola.example" };

const seconds = () => Math.floor(Date.now() / 1000);
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
let serial = 0;
/** A token of the shape Auth gives: the client reads its claims, only the stand-in decides whether it holds. */
const accessToken = (person: Person, expires = seconds() + 3600) =>
  `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: person.id, email: person.email, aud: "authenticated", exp: expires, n: ++serial })}.c2ln`;
const userOf = (person: Person) => ({ id: person.id, email: person.email, aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" });

const auth = {
  access: new Map<string, Person>(),
  refresh: new Map<string, Person>(),
  spent: new Set<string>(),
  passwords: new Map<string, string>(),
  /** Whose password was changed, in order. The oracle of this file. */
  changed: [] as string[],
  calls: [] as string[],
  /** Auth's answer to the next request of one `METHOD path`, in place of the stand-in's. */
  answerOnce: null as { to: string; status: number; code: string } | null,
  /** A path that does not answer at all, as when the network is gone. */
  down: null as string | null,
  /** Auth's refusal of the next password, when set. */
  weakOnce: false,
  /** Why it calls that password weak. */
  weakReasons: ["pwned"] as string[],
  /** The session behind the access token has been ended since it was given. */
  sessionGone: false,
  /** The next change is made, and its answer is lost on the way back. */
  loseAnswer: false,
  /** The next link is redeemed with an answer that carries no session. */
  noSession: false,
  /** GET /user stops answering once a password has been changed: the hand-over to the browser then fails. */
  dropAfterChange: false,
  /** What the page itself has asked to be ended as it was left. */
  ended: [] as { token: string; scope: string | null; apikey: string | null }[],
};

function session(person: Person) {
  const access_token = accessToken(person);
  const refresh_token = `refresh-${++serial}`;
  auth.access.set(access_token, person);
  auth.refresh.set(refresh_token, person);
  return { access_token, refresh_token, expires_in: 3600, expires_at: seconds() + 3600, token_type: "bearer", user: userOf(person) };
}

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, error_code: string, msg: string) => answer(status, { code: status, error_code, msg });
const schoolAccountOnly = () => refusal(403, "unknown", "sso_required");

async function standIn(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input instanceof Request ? input.url : input));
  const method = init?.method ?? "GET";
  const route = `${url.pathname.replace("/auth/v1", "")}${url.searchParams.get("grant_type") ? `:${url.searchParams.get("grant_type")}` : ""}`;
  auth.calls.push(`${method} ${route}`);
  if (auth.down === route) throw new TypeError("fetch failed");
  if (auth.answerOnce?.to === `${method} ${route}`) {
    const { status, code } = auth.answerOnce;
    auth.answerOnce = null;
    return refusal(status, code, code);
  }
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : {};
  const bearer = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
  const person = auth.access.get(bearer);

  if (route === "/verify") {
    if (body.token_hash === "school-account") return schoolAccountOnly();
    if (!body.token_hash?.startsWith("good-") || auth.spent.has(body.token_hash)) return refusal(403, "otp_expired", "Email link is invalid or has expired");
    auth.spent.add(body.token_hash);
    const none = auth.noSession;
    auth.noSession = false;
    return answer(200, none ? userOf(LINKED) : session(LINKED));
  }
  if (route === "/token:pkce") {
    if (body.auth_code === "school-account") return schoolAccountOnly();
    if (body.auth_code !== "good-code") return refusal(404, "flow_state_not_found", "invalid flow state, no valid flow state found");
    return answer(200, session(LINKED));
  }
  if (route === "/token:refresh_token") {
    if (body.refresh_token === "school-account") return schoolAccountOnly();
    const owner = auth.refresh.get(body.refresh_token ?? "");
    return owner ? answer(200, session(owner)) : refusal(400, "refresh_token_not_found", "Invalid Refresh Token: Refresh Token Not Found");
  }
  if (route === "/recover") return answer(200, {});
  if (route === "/logout") {
    if (init?.keepalive) auth.ended.push({ token: bearer, scope: url.searchParams.get("scope"), apikey: new Headers(init.headers).get("apikey") });
    return new Response(null, { status: 204 });
  }
  if (route === "/user") {
    if (method === "GET" && auth.dropAfterChange && auth.changed.length > 0) throw new TypeError("fetch failed");
    if (!person) return refusal(403, "bad_jwt", "invalid JWT");
    if (method === "PUT") {
      if (auth.sessionGone) return refusal(403, "session_not_found", "Session from session_id claim in JWT does not exist");
      if (auth.weakOnce) {
        auth.weakOnce = false;
        return answer(422, { code: 422, error_code: "weak_password", msg: "Password is known to be weak", weak_password: { reasons: auth.weakReasons } });
      }
      if (body.password && auth.passwords.get(person.id) === body.password) return refusal(422, "same_password", "New password should be different from the old password.");
      auth.passwords.set(person.id, body.password ?? "");
      auth.changed.push(person.id);
      if (auth.loseAnswer) {
        auth.loseAnswer = false;
        throw new TypeError("fetch failed");
      }
    }
    return answer(200, userOf(person));
  }
  return refusal(404, "not_found", `no stand-in for ${route}`);
}

/** This browser's own client, as the rest of the web makes it. */
async function browserClient() {
  const { createClient } = await import("@/utils/supabase/client");
  return createClient();
}

async function signInAs(person: Person) {
  const { error } = await (await browserClient()).auth.setSession(session(person));
  expect(error).toBeNull();
}

const signedInNow = async () => (await (await browserClient()).auth.getSession()).data.session?.user.id ?? null;

const SCHOOL = "rastra_school=11111111-1111-4111-8111-111111111111";
/** What the one signed in before has in this browser. */
function leaveThings() {
  window.localStorage.setItem("rastra.crisis.list", "pupils");
  document.cookie = `${SCHOOL}; path=/`;
}
const things = () => ({ crisis: window.localStorage.getItem("rastra.crisis.list"), school: document.cookie.includes(SCHOOL) });

const labels = {
  updatePassword: "Uppdatera lösenord",
  failed: "Något gick fel",
  linkNeedsSchoolAccount: "Din skola kräver att personal loggar in med skolkonto.",
  linkOld: "Länken är för gammal eller redan använd.",
  linkSpent: "Länken går bara att använda en gång.",
  otherBrowser: "Länken gäller bara i den webbläsare där återställningen begärdes.",
  noLink: "Lösenord väljs via länken i ett mejl.",
  forgotPassword: "Glömt lösenordet?",
  passwordFor: "Lösenordet gäller {email}.",
  notRedeemed: "Inloggningen svarade inte, så lösenordet är inte sparat.",
  notReached: "Inloggningen svarade inte, så vi vet inte om lösenordet sparades.",
  confirm: "Lösenordet gäller {email}. Tryck en gång till.",
  confirmOther: "Lösenordet gäller {email}, men {other} är inloggad. Tryck en gång till.",
  confirmUnnamed: "Lösenordet gäller {email}, men ett annat konto är inloggat. Tryck en gång till.",
  weak: "Lösenordet är för lätt att gissa.",
  characters: "Lösenordet saknar en teckentyp som krävs.",
  tooLong: "Lösenordet är för långt.",
  same: "Det är samma lösenord som förut.",
  notSaved: "Lösenordet sparades inte.",
  saved: "Lösenordet är uppdaterat.",
  signIn: "Logga in",
};

const form = () => (
  <UpdatePasswordForm home="/sv" loginPath="/sv/login" forgotPath="/sv/forgot-password" submitClassName="btn" labels={labels}>
    <label htmlFor="password">Nytt lösenord</label>
    <input id="password" name="password" type="password" />
  </UpdatePasswordForm>
);

/** Opens the page the way a link from a mail does: a new load of it, with what the link carries. */
function open(carried: string) {
  window.history.replaceState(null, "", `/sv/update-password${carried}`);
  return render(form());
}

async function save(password = "ett-långt-nytt-lösenord") {
  const user = userEvent.setup();
  const field = screen.getByLabelText("Nytt lösenord");
  await user.clear(field);
  await user.type(field, password);
  await user.click(screen.getByRole("button", { name: "Uppdatera lösenord" }));
}

const question = (other?: Person) =>
  (other ? labels.confirmOther.replace("{other}", other.email) : labels.confirm).replace("{email}", LINKED.email);

/** The second press, which answers the question the first one put. */
async function agree() {
  await screen.findByText(/Tryck en gång till\.$/);
  await userEvent.setup().click(screen.getByRole("button", { name: "Uppdatera lösenord" }));
}

/** For a link that names no address, and wherever somebody else is signed in: the first press asks, the second changes. */
async function saveAndAgree(password?: string) {
  await save(password);
  await agree();
}

const fragmentOf = (tokens: { access_token: string; refresh_token: string }, type = "invite") =>
  `#access_token=${tokens.access_token}&expires_in=3600&refresh_token=${tokens.refresh_token}&token_type=bearer&type=${type}`;

/** Each link Auth and the mail templates can give, as it holds and as it does not. */
const LINKS = [
  {
    name: "a standard template's link, the session after the #",
    asksWithNobodyHere: false,
    good: async () => fragmentOf(session(LINKED)),
    bad: async () => fragmentOf({ access_token: accessToken(LINKED), refresh_token: "never-issued" }),
  },
  {
    name: "a template that links to the page with a token_hash",
    asksWithNobodyHere: true,
    good: async () => "?token_hash=good-invite&type=invite",
    bad: async () => "?token_hash=used-up&type=recovery",
  },
  {
    name: "a reset asked for in this browser, with a code",
    asksWithNobodyHere: false,
    good: async () => {
      await (await browserClient()).auth.resetPasswordForEmail(LINKED.email);
      return "?code=good-code";
    },
    bad: async () => {
      await (await browserClient()).auth.resetPasswordForEmail(LINKED.email);
      return "?code=old-code";
    },
  },
] as const;

beforeEach(() => {
  auth.access.clear();
  auth.refresh.clear();
  auth.spent.clear();
  auth.changed.length = 0;
  auth.calls.length = 0;
  auth.down = null;
  auth.answerOnce = null;
  auth.weakOnce = false;
  auth.weakReasons = ["pwned"];
  auth.sessionGone = false;
  auth.loseAnswer = false;
  auth.noSession = false;
  auth.passwords.clear();
  auth.dropAfterChange = false;
  auth.ended.length = 0;
  pages.load.mockReset();
  vi.stubGlobal("fetch", vi.fn(standIn));
  for (const entry of document.cookie.split("; ").filter(Boolean)) document.cookie = `${entry.split("=")[0]}=; max-age=0; path=/`;
  window.localStorage.clear();
});

afterEach(() => vi.unstubAllGlobals());

describe.each(LINKS)("$name", ({ good, bad, asksWithNobodyHere }) => {
  it("is taken out of the address at once, and nothing is asked of Auth before the password is saved", async () => {
    const carried = await good();
    auth.calls.length = 0;
    open(carried);

    await waitFor(() => expect(screen.getByRole("button")).toBeEnabled());
    expect(window.location.search + window.location.hash).toBe("");
    expect(auth.calls).toEqual([]);
  });

  it("changes the password of the person it is for, signs them in and loads the start page", async () => {
    open(await good());

    await save();
    if (asksWithNobodyHere) {
      // No address has been shown yet: it is now, and nothing is changed until the next press.
      expect(await screen.findByText(question())).toHaveFocus();
      expect(auth.changed).toEqual([]);
      expect(await signedInNow()).toBe(null);
      await agree();
    }

    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));
    expect(auth.changed).toEqual([LINKED.id]);
    expect(await signedInNow()).toBe(LINKED.id);
  });

  it("changes only theirs where somebody else is signed in, and nothing of that person's follows along", async () => {
    await signInAs(OTHER);
    leaveThings();
    open(await good());

    await save();

    expect(await screen.findByText(question(OTHER))).toHaveFocus();
    expect(auth.changed).toEqual([]);
    expect(await signedInNow()).toBe(OTHER.id);
    expect(things()).toEqual({ crisis: "pupils", school: true });
    await agree();
    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));
    expect(auth.changed).toEqual([LINKED.id]);
    expect(await signedInNow()).toBe(LINKED.id);
    expect(things()).toEqual({ crisis: null, school: false });
  });

  it("changes nothing when it does not hold, and says it is too old or used", async () => {
    open(await bad());

    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.linkOld);
    expect(auth.changed).toEqual([]);
    expect(pages.load).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Nytt lösenord")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: labels.forgotPassword })).toHaveAttribute("href", "/sv/forgot-password");
  });

  it("changes nothing when it does not hold and somebody else is signed in, who stays so", async () => {
    await signInAs(OTHER);
    leaveThings();
    open(await bad());

    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.linkOld);
    expect(auth.changed).toEqual([]);
    expect(await signedInNow()).toBe(OTHER.id);
    expect(things()).toEqual({ crisis: "pupils", school: true });
  });
});

describe("what the page says and does besides", () => {
  it("shows the address the link is for, where the link names one", async () => {
    open(fragmentOf(session(LINKED), "recovery"));

    expect(await screen.findByText(`Lösenordet gäller ${LINKED.email}.`)).toBeInTheDocument();
  });

  it("changes nothing for a link that names one person and redeems as another", async () => {
    await signInAs(OTHER);
    // An expired token is never checked: setSession goes by the refresh token beside it.
    const theirs = session(LINKED);
    open(fragmentOf({ access_token: accessToken(OTHER, seconds() - 60), refresh_token: theirs.refresh_token }));
    expect(await screen.findByText(`Lösenordet gäller ${OTHER.email}.`)).toBeInTheDocument();

    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.linkOld);
    expect(auth.changed).toEqual([]);
    expect(await signedInNow()).toBe(OTHER.id);
    expect(pages.load).not.toHaveBeenCalled();
  });

  it.each([
    "#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired",
    "?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired",
  ])("changes nothing for a link Auth refused on the way here (%s)", async (carried) => {
    await signInAs(OTHER);
    open(carried);

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.linkOld);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText(/Email link/)).not.toBeInTheDocument();
    expect(auth.changed).toEqual([]);
    expect(await signedInNow()).toBe(OTHER.id);
  });

  it.each(["#error=access_denied&error_code=&error_description=sso_required", "?error=access_denied&error_description=sso_required"])(
    "says a link the school-account rule refused needs the school account, and offers no password (%s)",
    async (carried) => {
      open(carried);

      expect(await screen.findByRole("alert")).toHaveTextContent(labels.linkNeedsSchoolAccount);
      expect(screen.getByRole("button", { name: "Uppdatera lösenord" })).toBeDisabled();
    },
  );

  it.each([
    ["a token_hash", async () => "?token_hash=school-account&type=recovery"],
    ["a session whose token has run out", async () => fragmentOf({ access_token: accessToken(LINKED, seconds() - 60), refresh_token: "school-account" })],
    [
      "a code",
      async () => {
        await (await browserClient()).auth.resetPasswordForEmail(LINKED.email);
        return "?code=school-account";
      },
    ],
  ])("says the same when the rule refuses %s as it is redeemed", async (_, carried) => {
    await signInAs(OTHER);
    open(await carried());

    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.linkNeedsSchoolAccount);
    expect(screen.getByRole("button", { name: "Uppdatera lösenord" })).toBeDisabled();
    expect(auth.changed).toEqual([]);
  });

  it.each(["", "?token_hash=good-invite&type=signup", "#access_token=alone"])(
    "offers no password without a link, also to somebody signed in (%j)",
    async (carried) => {
      await signInAs(OTHER);
      open(carried);

      expect(await screen.findByText(labels.noLink)).toBeInTheDocument();
      expect(screen.queryByLabelText("Nytt lösenord")).not.toBeInTheDocument();
      expect(screen.getByRole("link", { name: labels.forgotPassword })).toHaveAttribute("href", "/sv/forgot-password");
      expect(auth.changed).toEqual([]);
    },
  );

  it("redeems the link once, and a second try is still theirs after another tab has signed somebody else back in", async () => {
    auth.weakOnce = true;
    open("?token_hash=good-invite&type=invite");
    await saveAndAgree("lösenord123");
    expect(await screen.findByRole("alert")).toHaveTextContent(labels.weak);
    expect(screen.getByLabelText("Nytt lösenord")).toHaveFocus();

    await signInAs(OTHER);
    await save();
    // Somebody is signed in now, whom the first question could not name.
    expect(await screen.findByText(question(OTHER))).toHaveFocus();
    await agree();

    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));
    expect(auth.calls.filter((call) => call === "POST /verify")).toHaveLength(1);
    expect(auth.changed).toEqual([LINKED.id]);
  });

  it("says the link is spent, not that it may be tried again, when its session has been ended", async () => {
    auth.sessionGone = true;
    open("?token_hash=good-invite&type=invite");

    await saveAndAgree();

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.linkOld);
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(auth.changed).toEqual([]);
  });

  it("keeps the link when Auth does not answer, and saves on the next try", async () => {
    auth.down = "/verify";
    open("?token_hash=good-invite&type=invite");
    await save();
    expect(await screen.findByRole("alert")).toHaveTextContent(labels.notRedeemed);
    expect(auth.changed).toEqual([]);

    auth.down = null;
    await saveAndAgree();

    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));
    expect(auth.changed).toEqual([LINKED.id]);
  });

  it("goes on when a change whose answer was lost turns out to have been made", async () => {
    auth.loseAnswer = true;
    open("?token_hash=good-invite&type=invite");
    await saveAndAgree();
    expect(await screen.findByRole("alert")).toHaveTextContent(labels.notReached);

    await save();

    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));
    expect(auth.changed).toEqual([LINKED.id]);
  });

  it.each([429, 500])("keeps the link when Auth answers %i, which says nothing about it", async (status) => {
    auth.answerOnce = { to: "POST /verify", status, code: "over_request_rate_limit" };
    open("?token_hash=good-invite&type=invite");
    await save();
    expect(await screen.findByRole("alert")).toHaveTextContent(labels.notRedeemed);

    await saveAndAgree();

    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));
    expect(auth.changed).toEqual([LINKED.id]);
  });

  it.each([
    [403, "bad_jwt", "linkOld"],
    [422, "same_password", "same"],
  ] as const)("says what a %i %s to the change means", async (status, code, sentence) => {
    auth.answerOnce = { to: "PUT /user", status, code };
    open("?token_hash=good-invite&type=invite");

    await saveAndAgree();

    expect(await screen.findByRole("alert")).toHaveTextContent(labels[sentence]);
    expect(auth.changed).toEqual([]);
  });

  it("says what kind of character is missing, not that a longer password would do", async () => {
    auth.weakOnce = true;
    auth.weakReasons = ["length", "characters"];
    open("?token_hash=good-invite&type=invite");

    await saveAndAgree();

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.characters);
    expect(screen.queryByText(labels.weak)).not.toBeInTheDocument();
    expect(auth.changed).toEqual([]);
    await save();
    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));
  });

  it("says a password Auth calls invalid is too long, and keeps the link for a shorter one", async () => {
    auth.answerOnce = { to: "PUT /user", status: 400, code: "validation_failed" };
    open("?token_hash=good-invite&type=invite");

    await saveAndAgree("å".repeat(40));

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.tooLong);
    expect(auth.changed).toEqual([]);
    await save();
    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));
    expect(auth.calls.filter((call) => call === "POST /verify")).toHaveLength(1);
  });

  it("leaves a person's own things where the link is for the one already signed in", async () => {
    await signInAs(LINKED);
    leaveThings();
    open("?token_hash=good-invite&type=recovery");

    await save();

    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));
    expect(things()).toEqual({ crisis: "pupils", school: true });
  });

  async function codeWithOtherSignedIn() {
    await signInAs(OTHER);
    leaveThings();
    await (await browserClient()).auth.resetPasswordForEmail(LINKED.email);
    open("?code=good-code");
  }

  it("keeps whoever was signed in until the password has changed, also where a code signed the link's person in", async () => {
    auth.weakOnce = true;
    await codeWithOtherSignedIn();

    await saveAndAgree();

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.weak);
    expect(auth.changed).toEqual([]);
    expect(await signedInNow()).toBe(OTHER.id);
    expect(things()).toEqual({ crisis: "pupils", school: true });
    await save();
    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));
    expect(await signedInNow()).toBe(LINKED.id);
    expect(things()).toEqual({ crisis: null, school: false });
  });

  it("forgets the one before where they cannot be put back after a code, and asks nothing about them", async () => {
    await codeWithOtherSignedIn();
    auth.answerOnce = { to: "GET /user", status: 403, code: "session_not_found" };

    await save();

    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));
    expect(await signedInNow()).toBe(LINKED.id);
    expect(things()).toEqual({ crisis: null, school: false });
    expect(auth.changed).toEqual([LINKED.id]);
  });

  it("tries once more where putting the one before back got no answer", async () => {
    await codeWithOtherSignedIn();
    auth.answerOnce = { to: "GET /user", status: 500, code: "unexpected_failure" };

    await save();

    expect(await screen.findByText(question(OTHER))).toBeInTheDocument();
    expect(await signedInNow()).toBe(OTHER.id);
    expect(things()).toEqual({ crisis: "pupils", school: true });
    expect(auth.changed).toEqual([]);
  });

  /** A link after the # whose token names no address that can be shown. */
  function fragmentWithoutAddress() {
    const access_token = `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: LINKED.id, aud: "authenticated", exp: seconds() + 3600 })}.c2ln`;
    auth.access.set(access_token, LINKED);
    return fragmentOf({ access_token, refresh_token: session(LINKED).refresh_token });
  }
  const CARRIED = {
    "a named # link": async () => fragmentOf(session(LINKED)),
    "a # link without an address": async () => fragmentWithoutAddress(),
    "a token_hash": async () => "?token_hash=good-invite&type=recovery",
    "a code": async () => {
      await (await browserClient()).auth.resetPasswordForEmail(LINKED.email);
      return "?code=good-code";
    },
  };

  it.each([
    ["a named # link", "nobody", false],
    ["a named # link", "its own person", false],
    ["a named # link", "somebody else", true],
    ["a # link without an address", "nobody", true],
    ["a # link without an address", "its own person", false],
    ["a # link without an address", "somebody else", true],
    ["a token_hash", "nobody", true],
    ["a token_hash", "its own person", false],
    ["a token_hash", "somebody else", true],
    ["a code", "nobody", false],
    ["a code", "its own person", false],
    ["a code", "somebody else", true],
  ] as const)("with %s and %s signed in, asks before changing: %s", async (kind, who, asks) => {
    if (who !== "nobody") await signInAs(who === "its own person" ? LINKED : OTHER);
    open(await CARRIED[kind]());

    await save();

    if (asks) {
      expect(await screen.findByText(question(who === "somebody else" ? OTHER : undefined))).toBeInTheDocument();
      expect(auth.changed).toEqual([]);
      await agree();
    }
    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));
    expect(auth.changed).toEqual([LINKED.id]);
  });

  it("says that another account is signed in where that one has no address to name", async () => {
    await signInAs({ id: OTHER.id, email: "" });
    open("?token_hash=good-invite&type=recovery");

    await save();

    expect(await screen.findByText(labels.confirmUnnamed.replace("{email}", LINKED.email))).toBeInTheDocument();
    expect(auth.changed).toEqual([]);
    await agree();
    await waitFor(() => expect(auth.changed).toEqual([LINKED.id]));
  });

  it("asks again where somebody has signed in since the question was put, and leaves nothing of theirs", async () => {
    open("?token_hash=good-invite&type=invite");
    await save();
    await screen.findByText(question());
    await signInAs(OTHER);
    leaveThings();

    await userEvent.setup().click(screen.getByRole("button", { name: "Uppdatera lösenord" }));

    expect(await screen.findByText(question(OTHER))).toHaveFocus();
    expect(auth.changed).toEqual([]);
    await agree();
    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));
    expect(things()).toEqual({ crisis: null, school: false });
  });

  /** The kept session's access token has run out, as after an hour on the page. */
  function expireKeptSession() {
    const name = "sb-auth-auth-token";
    const raw = document.cookie.split("; ").find((pair) => pair.startsWith(`${name}=base64-`))!.slice(`${name}=base64-`.length);
    const kept = JSON.parse(Buffer.from(raw, "base64url").toString()) as object;
    document.cookie = `${name}=base64-${Buffer.from(JSON.stringify({ ...kept, expires_at: 1 })).toString("base64url")}; path=/`;
  }

  it("does not take a session whose renewal got no answer for nobody being signed in", async () => {
    await signInAs(OTHER);
    leaveThings();
    expireKeptSession();
    auth.down = "/token:refresh_token";
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      open(fragmentOf(session(LINKED)));

      await save();
      // auth-js tries the renewal again and again for half a minute.
      await act(() => vi.advanceTimersByTimeAsync(40_000));

      expect(await screen.findByRole("alert")).toHaveTextContent(labels.notRedeemed);
      expect(auth.changed).toEqual([]);
      auth.down = null;
      // And keeps the failure for a minute.
      await act(() => vi.advanceTimersByTimeAsync(70_000));
      await save();
      expect(await screen.findByText(question(OTHER))).toBeInTheDocument();
      expect(auth.changed).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says the link no longer holds where redeeming it gives no session to name", async () => {
    auth.noSession = true;
    open("?token_hash=good-invite&type=recovery");

    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.linkOld);
    expect(screen.queryByText(/gäller \./)).not.toBeInTheDocument();
    expect(auth.changed).toEqual([]);
  });

  it("saves once when the button is pressed twice", async () => {
    open(fragmentOf(session(LINKED)));
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Nytt lösenord"), "ett-långt-nytt-lösenord");

    await user.dblClick(screen.getByRole("button", { name: "Uppdatera lösenord" }));

    await waitFor(() => expect(pages.load).toHaveBeenCalled());
    expect(auth.calls.filter((call) => call === "PUT /user")).toHaveLength(1);
  });

  it("does not let the second click of a double click answer the question", async () => {
    open("?token_hash=good-invite&type=invite");
    await save();
    await screen.findByText(question());
    const button = screen.getByRole("button", { name: "Uppdatera lösenord" });
    await waitFor(() => expect(button).toBeEnabled());

    fireEvent.click(button, { detail: 2 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(auth.changed).toEqual([]);

    fireEvent.click(button, { detail: 1 });
    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));
    expect(auth.calls.filter((call) => call === "POST /verify")).toHaveLength(1);
    expect(auth.calls.filter((call) => call === "PUT /user")).toHaveLength(1);
  });

  it("tells Next's router of the clean address too, with no state of its own", async () => {
    // As under Next: the entry carries the router's state. The page's first cleaning keeps it; a second call, with none,
    // is the one the router takes the address from.
    window.history.replaceState({ __NA: true }, "", "/sv/update-password?token_hash=good-invite&type=invite");
    const replaced = vi.spyOn(window.history, "replaceState");
    render(form());

    await waitFor(() => expect(replaced).toHaveBeenCalledWith(null, "", "/sv/update-password"));
    replaced.mockRestore();
  });

  it("keeps the link when the effect that reads it runs twice, as in StrictMode", async () => {
    window.history.replaceState(null, "", "/sv/update-password?token_hash=good-invite&type=invite");
    render(<StrictMode>{form()}</StrictMode>);

    await saveAndAgree();

    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));
    expect(auth.changed).toEqual([LINKED.id]);
  });

  it("says a reset asked for in another browser has to be asked for again here", async () => {
    await signInAs(OTHER);
    open("?code=good-code");

    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.otherBrowser);
    expect(screen.getByRole("link", { name: labels.forgotPassword })).toHaveAttribute("href", "/sv/forgot-password");
    expect(auth.changed).toEqual([]);
    expect(await signedInNow()).toBe(OTHER.id);
  });

  it("says a code cannot be tried again when its trade got no answer", async () => {
    await (await browserClient()).auth.resetPasswordForEmail(LINKED.email);
    auth.down = "/token:pkce";
    open("?code=good-code");

    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.linkSpent);
    expect(auth.changed).toEqual([]);
  });

  it("says the password is saved, and asks them to sign in, when this browser cannot be handed over", async () => {
    auth.dropAfterChange = true;
    await signInAs(OTHER);
    open("?token_hash=good-invite&type=invite");

    await saveAndAgree();

    expect(await screen.findByRole("status")).toHaveTextContent(labels.saved);
    expect(screen.getByRole("status")).toHaveFocus();
    expect(screen.getByRole("link", { name: labels.signIn })).toHaveAttribute("href", "/sv/login");
    expect(auth.changed).toEqual([LINKED.id]);
    expect(pages.load).not.toHaveBeenCalled();
  });

  it("says something went wrong when the client cannot load", async () => {
    const loader = await import("@/utils/supabase/load-client");
    const broken = vi.spyOn(loader, "loadClient").mockRejectedValueOnce(new Error("chunk failed to load"));
    open("?token_hash=good-invite&type=invite");

    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.failed);
    expect(auth.changed).toEqual([]);
    broken.mockRestore();
  });

  it("is sent by post, with its button off, until the script has read the link", () => {
    // What the server sends, which is all the browser has until the script has run.
    const sent = document.createElement("div");
    sent.innerHTML = renderToStaticMarkup(form());

    expect(sent.querySelector("form")!.method).toBe("post");
    expect(sent.querySelector("button")!.disabled).toBe(true);
  });
});

describe("leaving the page", () => {
  const leave = () => act(async () => void window.dispatchEvent(new Event("pagehide")));
  const ready = () => waitFor(() => expect(screen.getByRole("button")).toBeEnabled());
  const endedTokens = () => auth.ended.map((request) => request.token);
  const ownerOfEnded = () => auth.ended.map((request) => auth.access.get(request.token)?.id);

  it("ends the session of a link after the #, once, also where nothing was pressed", async () => {
    const tokens = session(LINKED);
    open(fragmentOf(tokens));
    await ready();
    expect(auth.calls).toEqual([]);

    await leave();
    await leave();

    expect(auth.calls).toEqual(["POST /logout"]);
    expect(auth.ended).toEqual([{ token: tokens.access_token, scope: "local", apikey: "publishable-test-key" }]);
  });

  it.each([
    ["a token_hash nobody has pressed Save with", "?token_hash=good-invite&type=invite"],
    ["a code nobody has pressed Save with", "?code=good-code"],
    ["a link Auth refused", "#error=access_denied&error_code=otp_expired"],
    ["no link", ""],
  ])("sends nothing for %s", async (_name, carried) => {
    open(carried);
    await act(async () => {});

    await leave();

    expect(auth.calls).toEqual([]);
  });

  it("sends nothing where redeeming gave no session", async () => {
    open("?token_hash=used-up&type=recovery");
    await save();
    await screen.findByText(labels.linkOld);

    await leave();

    expect(auth.ended).toEqual([]);
  });

  it("ends the session a token_hash has given", async () => {
    open("?token_hash=good-invite&type=invite");
    await save();
    await screen.findByText(question());

    await leave();

    expect(ownerOfEnded()).toEqual([LINKED.id]);
  });

  it("ends a code's session where somebody else is the browser's again, and not theirs", async () => {
    await signInAs(OTHER);
    await (await browserClient()).auth.resetPasswordForEmail(LINKED.email);
    open("?code=good-code");
    await save();
    await screen.findByText(question(OTHER));

    await leave();

    expect(ownerOfEnded()).toEqual([LINKED.id]);
    expect(await signedInNow()).toBe(OTHER.id);
  });

  it("leaves a code's session where it is the browser's own, also after a password that was refused", async () => {
    await (await browserClient()).auth.resetPasswordForEmail(LINKED.email);
    auth.weakOnce = true;
    open("?code=good-code");
    await save();
    await screen.findByText(labels.weak);

    await leave();

    expect(auth.ended).toEqual([]);
    expect(await signedInNow()).toBe(LINKED.id);
  });

  it("leaves the session the browser has been signed in with, as the next page loads", async () => {
    open(fragmentOf(session(LINKED)));
    await save();
    await waitFor(() => expect(pages.load).toHaveBeenCalledWith("/sv"));

    await leave();

    expect(auth.ended).toEqual([]);
    expect(await signedInNow()).toBe(LINKED.id);
  });

  it("ends it where the password was saved but this browser could not be signed in", async () => {
    auth.dropAfterChange = true;
    open(fragmentOf(session(LINKED)));
    await save();
    await screen.findByText(labels.saved);

    await leave();

    expect(ownerOfEnded()).toEqual([LINKED.id]);
  });

  it("names the token the session has now, not the one the link came with", async () => {
    const tokens = session(LINKED);
    const old = accessToken(LINKED, seconds() - 60);
    auth.weakOnce = true;
    open(fragmentOf({ access_token: old, refresh_token: tokens.refresh_token }));
    await save();
    await screen.findByText(labels.weak);
    const renewed = [...auth.access.keys()].at(-1)!;
    expect(renewed).not.toBe(old);

    const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * 3600 * 1000);
    auth.weakOnce = true;
    await save("ett-annat-långt-lösenord");
    await waitFor(() => expect([...auth.access.keys()].at(-1)).not.toBe(renewed));
    await screen.findByText(labels.weak);
    later.mockRestore();
    const again = [...auth.access.keys()].at(-1)!;

    await leave();

    expect(endedTokens()).toEqual([again]);
  });

  it("does not end it for an effect React runs twice or for the form going, only for the page being left", async () => {
    window.history.replaceState(null, "", `/sv/update-password${fragmentOf(session(LINKED))}`);
    const view = render(<StrictMode>{form()}</StrictMode>);
    await ready();
    expect(auth.ended).toEqual([]);

    await leave();
    expect(auth.ended).toHaveLength(1);

    view.unmount();
    open(fragmentOf(session(LINKED))).unmount();
    await leave();
    expect(auth.ended).toHaveLength(1);
  });

  it.each([
    ["before anything was pressed", false],
    ["after the question", true],
  ])("says the link no longer holds when the page is brought back %s, and asks nothing of Auth", async (_name, pressed) => {
    await signInAs(OTHER);
    open(fragmentOf(session(LINKED)));
    await ready();
    if (pressed) {
      await save();
      await screen.findByText(question(OTHER));
    }
    await leave();
    auth.calls.length = 0;

    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.linkOld);
    expect(auth.calls).toEqual([]);
    expect(auth.changed).toEqual([]);
  });
});

describe("the ways out of the page", () => {
  it("are ordinary links: a next/link navigation gives no pagehide, and the link's session would stay live", () => {
    for (const file of ["page.tsx", "update-password-form.tsx", "../layout.tsx"]) {
      expect(readFileSync(join(__dirname, file), "utf8")).not.toMatch(/from "next\/link"|from "@\/i18n\/navigation"/);
    }
  });
});
