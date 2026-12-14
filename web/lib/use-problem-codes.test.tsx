import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * K2d: a component that says a sentence from the table of codes in its render (Justera lektion's judge reasons, the restore check's) draws again when the table comes. The judge's
 * answer is a 200, which lib/api.ts holds back for nothing, so a sentence said before the table came was the gateway's own (in Swedish on an English page) until something
 * else made the component draw again. vitest.setup.ts asks for the table at once; this starts without it, as a page does.
 */
describe("useProblemCodes", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.doUnmock("@/lib/problem-codes");
  });

  it("is false until the table has come, asks for it, and draws the component again when it has", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.doMock("@/lib/problem-codes", async () => {
      await held;
      return vi.importActual("@/lib/problem-codes");
    });
    const { useProblemCodes } = await import("@/lib/use-problem-codes");
    const { problemSentence } = await import("@/lib/problem-sentences");
    const t = (key: string) => key;
    const { result } = renderHook(() => ({ ready: useProblemCodes(), sentence: problemSentence("DATABASE_BUSY", undefined, t) }));
    expect(result.current).toEqual({ ready: false, sentence: undefined });
    release();
    await waitFor(() => expect(result.current).toEqual({ ready: true, sentence: "codes.DATABASE_BUSY" }));
  });

  it("is true at once when the table is there", async () => {
    const { loadProblemCodes } = await import("@/lib/problem-code-loader");
    await loadProblemCodes();
    const { useProblemCodes } = await import("@/lib/use-problem-codes");
    const { result } = renderHook(() => useProblemCodes());
    expect(result.current).toBe(true);
  });
});
