import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchNamingTheSchool } from "./client";

/**
 * Flera skolor per inloggning: the browser's Supabase client lives for the
 * whole tab, so it reads the page's school as each request goes out, and
 * names it to PostgREST alone.
 */
describe("fetchNamingTheSchool", () => {
  const A = "33333333-3333-4333-8333-333333333333";
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("[]"));
  const headersOf = (n: number) => new Headers(fetchMock.mock.calls[n]?.[1]?.headers);
  const sent = () => fetchMock.mock.calls.map((_call, n) => headersOf(n).get("x-school-id"));

  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.head.querySelectorAll('meta[name="rastra-school"]').forEach((meta) => meta.remove());
  });

  it("sends nothing new on a page that names no school", async () => {
    await fetchNamingTheSchool("https://x.supabase.co/rest/v1/Rooms?select=id", { headers: { apikey: "k" } });
    expect(sent()).toEqual([null]);
  });

  it("names the page's school as the request goes out, to PostgREST, keeping the request's own headers", async () => {
    await fetchNamingTheSchool("https://x.supabase.co/rest/v1/Rooms", { headers: { apikey: "k" } });
    const meta = document.createElement("meta");
    meta.name = "rastra-school";
    meta.content = A;
    document.head.append(meta);
    await fetchNamingTheSchool("https://x.supabase.co/rest/v1/Rooms", { headers: { apikey: "k" } });
    await fetchNamingTheSchool(new URL("https://x.supabase.co/rest/v1/Subjects"));
    expect(sent()).toEqual([null, A, A]);
    expect(headersOf(1).get("apikey")).toBe("k");
  });

  it("never names it to Auth", async () => {
    const meta = document.createElement("meta");
    meta.name = "rastra-school";
    meta.content = A;
    document.head.append(meta);
    await fetchNamingTheSchool("https://x.supabase.co/auth/v1/token?grant_type=refresh_token", { method: "POST" });
    expect(sent()).toEqual([null]);
  });

  it("lets the browser keep no answer, on a page that names a school and on one that does not", async () => {
    await fetchNamingTheSchool("https://x.supabase.co/rest/v1/Notifications", { headers: { apikey: "k" } });
    await fetchNamingTheSchool("https://x.supabase.co/auth/v1/user");
    const meta = document.createElement("meta");
    meta.name = "rastra-school";
    meta.content = A;
    document.head.append(meta);
    await fetchNamingTheSchool("https://x.supabase.co/rest/v1/Notifications", { method: "GET" });
    expect(fetchMock.mock.calls.map(([, init]) => init?.cache)).toEqual(["no-store", "no-store", "no-store"]);
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe("GET");
  });

  it("passes the request itself on, on both branches", async () => {
    const init = { method: "POST", headers: { apikey: "k" }, body: "{}", signal: new AbortController().signal };
    await fetchNamingTheSchool("https://x.supabase.co/auth/v1/token?grant_type=password", init);
    const meta = document.createElement("meta");
    meta.name = "rastra-school";
    meta.content = A;
    document.head.append(meta);
    await fetchNamingTheSchool("https://x.supabase.co/rest/v1/rpc/f", init);
    for (const n of [0, 1]) {
      expect(fetchMock.mock.calls[n]?.[1]).toMatchObject({ method: "POST", body: "{}", signal: init.signal });
      expect(headersOf(n).get("apikey")).toBe("k");
    }
  });

  it("asks for a reset without a challenge and keeps nothing, so a refused second request changes nothing", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://x.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    vi.resetModules();
    const { createLinkClient } = await import("./client");
    window.localStorage.clear();
    window.sessionStorage.clear();
    const kept = () => [document.cookie, window.localStorage.length, window.sessionStorage.length];
    const ask = () => createLinkClient().auth.resetPasswordForEmail("ny@skola.example", { redirectTo: "https://app.example.test/sv/update-password" });
    fetchMock.mockResolvedValueOnce(new Response("{}"));

    expect((await ask()).error).toBeNull();
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({ email: "ny@skola.example", code_challenge: null });
    expect(kept()).toEqual(["", 0, 0]);

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error_code: "over_email_send_rate_limit" }), { status: 429 }));
    expect((await ask()).error?.status).toBe(429);
    expect(kept()).toEqual(["", 0, 0]);
    vi.unstubAllEnvs();
  });

  it("is what the client from createClient() sends its requests through", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://x.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    vi.resetModules();
    const { createClient } = await import("./client");
    await createClient().from("Notifications").select("id");
    expect(fetchMock.mock.calls[0]?.[1]?.cache).toBe("no-store");
    vi.unstubAllEnvs();
  });
});
