import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every test starts without the table, as a page does: vitest.setup.ts asks for it for the whole suite, and resetModules forgets it.
const loader = () => import("@/lib/problem-code-loader");

describe("the code table is fetched once, on request (K2d)", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.doUnmock("@/lib/problem-codes");
    vi.useRealTimers();
  });

  it("is not there before it is asked for, and is there when the fetch is done", async () => {
    const { loadProblemCodes, problemCodeTable } = await loader();
    expect(problemCodeTable()).toBeNull();
    await loadProblemCodes();
    expect(problemCodeTable()).toHaveProperty("DATABASE_BUSY");
  });

  it("is asked for once while the fetch is under way and after it", async () => {
    const { loadProblemCodes } = await loader();
    const first = loadProblemCodes();
    expect(loadProblemCodes()).toBe(first);
    await first;
    expect(loadProblemCodes()).toBe(first);
  });

  it("is asked for again after a chunk that did not come, and that fetch does not reject", async () => {
    vi.doMock("@/lib/problem-codes", () => {
      throw new Error("Loading chunk 12 failed");
    });
    const { loadProblemCodes, problemCodeTable } = await loader();
    const failed = loadProblemCodes();
    await expect(failed).resolves.toBeUndefined();
    expect(problemCodeTable()).toBeNull();

    vi.doMock("@/lib/problem-codes", () => ({ PROBLEM_CODES: { LATER: [] } }));
    const again = loadProblemCodes();
    expect(again).not.toBe(failed);
    await again;
    expect(problemCodeTable()).toEqual({ LATER: [] });
  });

  it("holds a refusal back for the table, and no longer than PROBLEM_CODES_WAIT_MS", async () => {
    vi.doMock("@/lib/problem-codes", () => new Promise(() => {}));
    const { problemCodesReady, PROBLEM_CODES_WAIT_MS } = await loader();
    vi.useFakeTimers();
    let done = false;
    void problemCodesReady().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(PROBLEM_CODES_WAIT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it("holds nothing back once the table is there, and leaves no timer behind", async () => {
    const { loadProblemCodes, problemCodesReady } = await loader();
    await loadProblemCodes();
    vi.useFakeTimers();
    await problemCodesReady();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives no sentence before the table is there, and asks for it", async () => {
    const { problemSentence } = await import("@/lib/problem-sentences");
    const { loadProblemCodes, problemCodeTable } = await loader();
    const t = (key: string) => key;
    expect(problemSentence("DATABASE_BUSY", undefined, t)).toBeUndefined();
    await loadProblemCodes();
    expect(problemCodeTable()).not.toBeNull();
    expect(problemSentence("DATABASE_BUSY", undefined, t)).toBe("codes.DATABASE_BUSY");
  });
});
