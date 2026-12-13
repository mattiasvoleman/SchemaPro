import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The module captures NEXT_PUBLIC_API_BASE_URL at import time, so every test
// re-imports it after stubbing the environment.
const getSessionMock = vi.hoisted(() => vi.fn());
vi.mock("@/utils/supabase/client", () => ({
  createClient: vi.fn(() => ({ auth: { getSession: getSessionMock } })),
}));

const fetchMock = vi.fn();

const loadApi = async () => await import("./api");

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** An error body exactly as the gateway's HttpExceptionFilter renders one. */
const problemResponse = (
  status: number,
  title: string,
  detail: string,
  instance: string,
  code?: string,
) =>
  new Response(
    JSON.stringify({
      type: "about:blank",
      title,
      status,
      detail,
      instance,
      traceId: "5f0c7a52-3d1e-4b8a-9a37-2f1b6c1d9e04",
      ...(code ? { code } : {}),
    }),
    { status, headers: { "Content-Type": "application/problem+json" } },
  );

describe("api client", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://api.test");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    getSessionMock.mockReset();
    getSessionMock.mockResolvedValue({
      data: { session: { access_token: "tok-1" } },
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("asks for the code table with a request, also one that succeeds (K2d)", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));
    const { api } = await loadApi();
    const { loadProblemCodes, problemCodeTable } = await import("@/lib/problem-code-loader");
    expect(problemCodeTable()).toBeNull();
    await api.get("/lessons");
    // The fetch under way is the request's: nothing asks a second time.
    await loadProblemCodes();
    expect(problemCodeTable()).not.toBeNull();
  });

  it("throws a refusal with a code once the code table is there, so that its sentence can be said at once (K2d)", async () => {
    let release = () => {};
    const chunk = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.doMock("@/lib/problem-codes", async () => {
      await chunk;
      return { PROBLEM_CODES: { LATER: [] } };
    });
    try {
      fetchMock.mockResolvedValue(problemResponse(409, "Conflict", "Refused.", "/lessons", "LATER"));
      const { api } = await loadApi();
      const { problemCodeTable } = await import("@/lib/problem-code-loader");
      let thrown: unknown = null;
      const request = api.get("/lessons").catch((error: unknown) => {
        thrown = error;
      });
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(thrown).toBeNull();
      release();
      await request;
      expect(thrown).toMatchObject({ status: 409, code: "LATER" });
      expect(problemCodeTable()).toEqual({ LATER: [] });
    } finally {
      vi.doUnmock("@/lib/problem-codes");
    }
  });

  it("GETs against the configured base URL with a bearer token and no body", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));
    const { api } = await loadApi();

    await expect(api.get("/lessons")).resolves.toEqual({ ok: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("https://api.test/lessons");
    expect(init.method).toBe("GET");
    expect(init.headers).toEqual({ Authorization: "Bearer tok-1" });
    // No body and no Content-Type on a body-less request.
    expect("body" in init).toBe(false);
  });

  it("POSTs a JSON body with a Content-Type header", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: "new" }, 201));
    const { api } = await loadApi();

    await expect(api.post("/lessons", { subjectId: "s1" })).resolves.toEqual({ id: "new" });

    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("https://api.test/lessons");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      Authorization: "Bearer tok-1",
      "Content-Type": "application/json",
    });
    expect(init.body).toBe(JSON.stringify({ subjectId: "s1" }));
  });

  it("omits body and Content-Type for a body-less POST", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));
    const { api } = await loadApi();

    await api.post("/solver/run");

    const [, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(init.headers).toEqual({ Authorization: "Bearer tok-1" });
    expect("body" in init).toBe(false);
  });

  it("maps patch and delete onto the matching HTTP methods", async () => {
    // A fresh Response per call: a body can only be read once.
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({})));
    const { api } = await loadApi();

    await api.patch("/lessons/1", { note: "x" });
    await api.delete("/lessons/1");

    expect((fetchMock.mock.calls[0]![1] as RequestInit).method).toBe("PATCH");
    expect((fetchMock.mock.calls[1]![1] as RequestInit).method).toBe("DELETE");
  });

  it("resolves undefined for a 204 response without touching the body", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    const { api } = await loadApi();
    await expect(api.delete("/lessons/1")).resolves.toBeUndefined();
  });

  it("resolves undefined for a 200 with an empty body, which is how Nest answers a handler that returns null", async () => {
    // GET /staffing-policy for a school that has never saved its row. Taking
    // this for a failed read kept the card's Spara off for good.
    fetchMock.mockResolvedValue(new Response("", { status: 200 }));
    const { api } = await loadApi();
    await expect(api.get("/api/v1/staffing-policy")).resolves.toBeUndefined();
  });

  it("still parses a JSON null, and rejects a body that is not JSON", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(null));
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 200 }));
    const { api } = await loadApi();
    await expect(api.get("/a")).resolves.toBeNull();
    await expect(api.get("/b")).rejects.toThrow(SyntaxError);
  });

  it("rejects with a 401 ApiError before fetching when there is no session", async () => {
    getSessionMock.mockResolvedValue({ data: { session: null } });
    const { api, ApiError } = await loadApi();

    const error = await api.get("/lessons").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      name: "ApiError",
      status: 401,
      message: "Not authenticated.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("prefers the problem `detail` field when mapping an error response", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: "Room is double-booked." }, 409));
    const { api } = await loadApi();
    await expect(api.post("/lessons", {})).rejects.toMatchObject({
      status: 409,
      message: "Room is double-booked.",
    });
  });

  it("falls back to the `message` field when there is no detail", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ message: "Forbidden." }, 403));
    const { api } = await loadApi();
    await expect(api.get("/admin")).rejects.toMatchObject({
      status: 403,
      message: "Forbidden.",
    });
  });

  it("carries the gateway's error code beside the message", async () => {
    // Two different 409s come back from the room optimisation, and only the
    // code tells a stale proposal from a clash.
    fetchMock.mockResolvedValue(
      problemResponse(
        409,
        "Conflict",
        "Grundschemat har ändrats sedan förslaget beräknades. Beräkna ett nytt förslag.",
        "/api/v1/optimization/rooms/apply",
        "ROOM_PROPOSAL_STALE",
      ),
    );
    const { api } = await loadApi();
    await expect(api.post("/api/v1/optimization/rooms/apply", {})).rejects.toMatchObject({
      status: 409,
      message: "Grundschemat har ändrats sedan förslaget beräknades. Beräkna ett nytt förslag.",
      code: "ROOM_PROPOSAL_STALE",
    });
  });

  it("carries a coded refusal's params, so the reader can write the sentence itself", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          type: "about:blank",
          title: "Conflict",
          status: 409,
          detail: "Läraren saknar behörighet i Matematik för åk 7–9.",
          instance: "/api/v1/teaching-requirements/r1",
          code: "STAFF_TEACHER_NOT_QUALIFIED",
          params: { role: "TEACHER", subject: "Matematik", grades: "7–9" },
        }),
        { status: 409, headers: { "Content-Type": "application/problem+json" } },
      ),
    );
    const { api } = await loadApi();
    await expect(api.patch("/api/v1/teaching-requirements/r1", {})).rejects.toMatchObject({
      status: 409,
      code: "STAFF_TEACHER_NOT_QUALIFIED",
      params: { role: "TEACHER", subject: "Matematik", grades: "7–9" },
    });
  });

  it("drops params that are not an object, and leaves them empty when absent", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ status: 409, detail: "x", code: "C", params: ["a"] }), {
        status: 409,
      }),
    );
    const { api } = await loadApi();
    const error = await api.get("/x").catch((caught: unknown) => caught);
    expect((error as { params?: unknown }).params).toBeUndefined();
  });

  it("leaves the code empty when the body has none", async () => {
    fetchMock.mockResolvedValue(problemResponse(403, "Forbidden", "Forbidden resource", "/admin"));
    const { api } = await loadApi();
    const error = await api.get("/admin").catch((caught: unknown) => caught);
    expect((error as { code?: string }).code).toBeUndefined();
  });

  it("keeps a generic HTTP message for a non-JSON error body", async () => {
    fetchMock.mockResolvedValue(new Response("<html>oops</html>", { status: 502 }));
    const { api } = await loadApi();
    await expect(api.get("/lessons")).rejects.toMatchObject({
      status: 502,
      message: "HTTP 502",
    });
  });

  it("carries the sentences of a DTO's 400 as `problems`, and leaves `message` the constant detail", async () => {
    // The gateway's HttpExceptionFilter answers a ValidationPipe refusal with
    // the constant detail and the sentences in errors.body; api.ts used to drop them.
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          type: "about:blank",
          title: "Bad Request",
          status: 400,
          detail: "One or more fields failed validation.",
          instance: "/api/v1/scope-assessments",
          errors: { body: ["Nivån kan vara högst 1500 timmar.", "Anteckningen kan inte innehålla nolltecken (U+0000)."] },
        }),
        { status: 400, headers: { "Content-Type": "application/problem+json" } },
      ),
    );
    const { api } = await loadApi();
    const error = await api.put("/api/v1/scope-assessments", {}).catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      status: 400,
      // The csv import dialog tells this constant from a sentence of its own.
      message: "One or more fields failed validation.",
      problems: ["Nivån kan vara högst 1500 timmar.", "Anteckningen kan inte innehålla nolltecken (U+0000)."],
    });
  });

  it("carries the method of a refused request, so that a refused read is not told as something that was not saved", async () => {
    const refusal = () =>
      new Response(JSON.stringify({ title: "Bad Request", status: 400, detail: "One or more fields failed validation.", errors: { body: ["from must be YYYY-MM-DD."] } }), {
        status: 400,
        headers: { "Content-Type": "application/problem+json" },
      });
    fetchMock.mockImplementation(() => Promise.resolve(refusal()));
    const { api } = await loadApi();
    expect(await api.get("/api/v1/absence-stats").catch((caught: unknown) => caught)).toMatchObject({ status: 400, method: "GET" });
    expect(await api.put("/api/v1/scope-assessments", {}).catch((caught: unknown) => caught)).toMatchObject({ status: 400, method: "PUT" });
    expect(await api.delete("/api/v1/rooms/1").catch((caught: unknown) => caught)).toMatchObject({ method: "DELETE" });
  });

  it("keeps at most a hundred sentences, so that the count the reader is told is the count there is, and only strings, and leaves them out when there are none", async () => {
    const many = Array.from({ length: 120 }, (_, index) => `fel ${index}`);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ status: 400, detail: "x", errors: { body: [...many, 7, ""] } }), { status: 400 }));
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ status: 400, detail: "x", errors: { body: [] } }), { status: 400 }));
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ status: 400, detail: "x", errors: ["a"] }), { status: 400 }));
    const { api } = await loadApi();
    const first = (await api.get("/a").catch((caught: unknown) => caught)) as { problems?: string[] };
    const second = (await api.get("/b").catch((caught: unknown) => caught)) as { problems?: string[] };
    const third = (await api.get("/c").catch((caught: unknown) => caught)) as { problems?: string[] };
    expect(first.problems).toEqual(many.slice(0, 100));
    expect(second.problems).toBeUndefined();
    expect(third.problems).toBeUndefined();
  });

  it("names a request that got no answer, so the reader is told the server was not reached", async () => {
    // fetch rejects with a bare TypeError offline, with the gateway down, or on a refused connection.
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { api, ApiError } = await loadApi();
    const error = await api.get("/lessons").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, code: "CLIENT_NETWORK_FAILURE", message: "Failed to fetch" });
  });

  it("lets a cancelled request stay the AbortError the caller asked for", async () => {
    const controller = new AbortController();
    controller.abort();
    const aborted = new DOMException("The operation was aborted.", "AbortError");
    fetchMock.mockRejectedValue(aborted);
    const { api } = await loadApi();
    await expect(api.post("/dry-run", {}, controller.signal)).rejects.toBe(aborted);
    // And an AbortError the signal does not account for is still not a network failure.
    await expect(api.post("/dry-run", {})).rejects.toBe(aborted);
  });

  it("strips a trailing slash from the base URL rather than building a double slash", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://api.test/");
    vi.resetModules();
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));
    const { api } = await loadApi();

    await api.post("/api/v1/academic-years", { name: "2026/2027" });

    const [url] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("https://api.test/api/v1/academic-years");
  });

  it("rejects with status 0 when the base URL is not configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "");
    vi.resetModules();
    const { api } = await loadApi();

    await expect(api.get("/lessons")).rejects.toMatchObject({
      status: 0,
      message: "NEXT_PUBLIC_API_BASE_URL is not configured.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    // The config check fires before the auth lookup.
    expect(getSessionMock).not.toHaveBeenCalled();
  });

  it("exposes ApiError as an Error subclass", async () => {
    const { ApiError } = await loadApi();
    const error = new ApiError(418, "teapot");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("ApiError");
    expect(error.status).toBe(418);
    expect(error.message).toBe("teapot");
  });

  /*
   * Flera skolor per inloggning: a page of a session with more than one
   * school names its school to the gateway (lib/school-choice.ts), and a
   * school no longer the person's draws the page again.
   */
  describe("the school a request is about", () => {
    const A = "33333333-3333-4333-8333-333333333333";
    const B = "44444444-4444-4444-8444-444444444444";
    const nameThePage = (school: string) => {
      const meta = document.createElement("meta");
      meta.name = "rastra-school";
      meta.content = school;
      document.head.append(meta);
    };
    const withReload = () => {
      const reload = vi.fn();
      const original = window.location;
      Object.defineProperty(window, "location", { configurable: true, value: { ...original, reload } });
      return { reload, restore: () => Object.defineProperty(window, "location", { configurable: true, value: original }) };
    };

    afterEach(() => {
      document.head.querySelectorAll('meta[name="rastra-school"]').forEach((meta) => meta.remove());
    });

    it("names the page's school, and another of the person's when a read asks for it", async () => {
      nameThePage(A);
      fetchMock.mockImplementation(async () => jsonResponse([]));
      const { api } = await loadApi();

      await api.get("/api/v1/family/children");
      await api.get("/api/v1/family/children", { school: B });
      await api.post("/lessons", {});

      const headers = fetchMock.mock.calls.map((call) => (call[1] as RequestInit).headers as Record<string, string>);
      expect(headers.map((h) => h["x-school-id"])).toEqual([A, B, A]);
    });

    it("reloads the page on SCHOOL_NOT_AVAILABLE, and only on a page that names a school", async () => {
      const { reload, restore } = withReload();
      try {
        fetchMock.mockImplementation(async () =>
          problemResponse(403, "Forbidden", "Du har ingen aktiv roll på den skolan just nu.", "/x", "SCHOOL_NOT_AVAILABLE"),
        );
        const { api } = await loadApi();
        await expect(api.get("/x")).rejects.toMatchObject({ code: "SCHOOL_NOT_AVAILABLE" });
        expect(reload).not.toHaveBeenCalled();
        nameThePage(A);
        await expect(api.get("/x")).rejects.toMatchObject({ code: "SCHOOL_NOT_AVAILABLE" });
        expect(reload).toHaveBeenCalledTimes(1);
        fetchMock.mockImplementation(async () => problemResponse(403, "Forbidden", "Nej.", "/x", "AREA_NOT_YOURS"));
        await expect(api.get("/x")).rejects.toMatchObject({ code: "AREA_NOT_YOURS" });
        expect(reload).toHaveBeenCalledTimes(1);
      } finally {
        restore();
      }
    });

    it("does not reload when a read at another of the person's schools is refused, only when the page's own is", async () => {
      // The guardian's card asks each other school (lib/api `school`); one the
      // hook closed answers SCHOOL_NOT_AVAILABLE, and a reload would ask it again.
      const { reload, restore } = withReload();
      try {
        fetchMock.mockImplementation(async () =>
          problemResponse(403, "Forbidden", "Du har ingen aktiv roll på den skolan just nu.", "/x", "SCHOOL_NOT_AVAILABLE"),
        );
        const { api } = await loadApi();
        nameThePage(A);
        await expect(api.get("/x", { school: B })).rejects.toMatchObject({ code: "SCHOOL_NOT_AVAILABLE", status: 403 });
        expect(reload).not.toHaveBeenCalled();
        await expect(api.get("/x", { school: A })).rejects.toMatchObject({ code: "SCHOOL_NOT_AVAILABLE" });
        expect(reload).toHaveBeenCalledTimes(1);
      } finally {
        restore();
      }
    });
  });
});
