import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * K2d: a refusal that has a code is thrown once the table of codes has come (lib/problem-code-loader.ts), so that whoever catches it can say its sentence at once.
 * lib/api.test.ts holds that for api.ts; the three fetchers of a file and the read of a run have a wait of their own, and this holds each of them: without the wait the
 * refusal is thrown at once, the table is not there, and the reader gets the gateway's own sentence (in Swedish on an English page).
 */
const session = vi.hoisted(() => ({ data: { session: { access_token: "tok" } } }));
vi.mock("@/utils/supabase/client", () => ({ createClient: () => ({ auth: { getSession: async () => session } }) }));
vi.mock("@/lib/school-choice", () => ({ pageSchool: () => "school-1", schoolHeaders: () => ({}) }));
const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api }));

/** The table's chunk, held until `release()`. */
function heldChunk() {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.doMock("@/lib/problem-codes", async () => {
    await held;
    return { PROBLEM_CODES: { LATER: [] } };
  });
  return release;
}

const refusal = () => new Response(JSON.stringify({ detail: "Refused.", code: "LATER" }), { status: 409, headers: { "Content-Type": "application/problem+json" } });
const settled = async (promise: Promise<unknown>) => {
  let state: "pending" | "resolved" | "rejected" = "pending";
  promise.then(
    () => (state = "resolved"),
    () => (state = "rejected"),
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  return state;
};

describe("a file that is refused with a code waits for the table of codes (K2d)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://api.test");
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => refusal());
  });
  afterEach(() => {
    vi.doUnmock("@/lib/problem-codes");
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const fetchers: ReadonlyArray<readonly [string, () => Promise<() => Promise<unknown>>]> = [
    ["downloadMealCsv", async () => { const { downloadMealCsv } = await import("@/lib/meal-counts-queries"); return () => downloadMealCsv(null, 7, "x.csv"); }],
    ["downloadUtilisationCsv", async () => { const { downloadUtilisationCsv } = await import("@/lib/local-queries"); return () => downloadUtilisationCsv({ from: "2027-01-01", to: "2027-01-31", kind: "ROOMS", openFrom: "08:00", openTo: "16:00" } as never); }],
    ["downloadSchoolExport", async () => { const { downloadSchoolExport } = await import("@/lib/school-export"); return () => downloadSchoolExport("6f1d3a52-0000-4000-8000-000000000001", "x.zip"); }],
  ];

  it.each(fetchers)("%s", async (_name, load) => {
    const release = heldChunk();
    const { problemCodeTable } = await import("@/lib/problem-code-loader");
    const ask = await load();
    const refused = ask().catch((error: unknown) => error);
    expect(await settled(refused)).toBe("pending");
    release();
    await expect(refused).resolves.toMatchObject({ status: 409, code: "LATER" });
    expect(problemCodeTable()).toEqual({ LATER: [] });
  });
});

describe("the read of a run waits for the table of codes with the run (K2d, lib/queries.ts useOptimizationJob)", () => {
  beforeEach(() => {
    vi.resetModules();
    api.get.mockReset();
    api.get.mockResolvedValue({ id: "job-1", status: "FAILED", errorCode: "LATER" });
  });
  afterEach(() => {
    vi.doUnmock("@/lib/problem-codes");
  });

  it("gives the run only when the table is there", async () => {
    const release = heldChunk();
    const { useOptimizationJob } = await import("@/lib/queries");
    const { problemCodeTable } = await import("@/lib/problem-code-loader");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useOptimizationJob("job-1"), { wrapper });
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(result.current.data).toBeUndefined();
    release();
    await waitFor(() => expect(result.current.data).toMatchObject({ id: "job-1" }));
    expect(problemCodeTable()).toEqual({ LATER: [] });
  });
});
