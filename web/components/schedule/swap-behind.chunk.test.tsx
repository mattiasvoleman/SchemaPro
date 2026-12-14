import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { swapPreview } from "@/lib/swap-store";
import type { SwapProposal } from "@/lib/swaps";
import { swapBehind } from "./swap-behind";

/**
 * The layer's code is fetched when a proposal is first in view, and the fetch can fail (a tab left open over a deploy: the chunk is gone). The layer is
 * drawn by the grid, which no DialogLoadBoundary stands over (the app has no error.tsx, so what climbs to the root is Next's client-exception screen over
 * the whole page), so a chunk that does not arrive must leave the board as it was: the list the proposal came from says the same in words.
 */
vi.mock("./swap-layer", () => {
  throw new Error("Failed to load chunk swap-layer");
});

const slot = (dayOfWeek: number, start: number) => ({ dayOfWeek, startMinutes: start, endMinutes: start + 60 });
const PROPOSAL: SwapProposal = {
  id: "p-1",
  kind: "SWAP",
  moves: [
    { lessonId: "l-a", from: slot(1, 480), to: slot(2, 600) },
    { lessonId: "l-b", from: slot(2, 600), to: slot(1, 480) },
  ],
  parallels: [],
  external: [],
  hard: [],
  soft: [],
  lessons: [],
  removedCalendarLessons: 0,
};

afterEach(() => {
  swapPreview.set(null);
  // The failure is of the last fetch, and stays until the next one begins: a test starts with none.
  swapPreview.beginDraw();
});

describe("swapBehind when the layer's chunk does not arrive", () => {
  it("draws nothing and does not throw into the grid", async () => {
    const view = render(<>{swapBehind(1, { startMinutes: 480, pxPerMinute: 1 })}</>);
    await act(async () => {
      swapPreview.set(PROPOSAL);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(view.container).toBeEmptyDOMElement();
  });

  // ONE column, on purpose (g653c F5). Two columns fetch the layer at the same moment, and vitest serves a module mock only to the first of two
  // import() calls of the same module that are under way together (they share a call stack, so the second takes the mock for its own import of
  // itself): the second loads the REAL layer, whose useTranslations throws if it arrives before the test is over, which under load it did. That the
  // failure is said once for the whole week, however many columns tell it, is the store's rule and is tried there (lib/swap-store.test.ts).
  it("says so to the list the proposal came from, and does not hold it against the next look (g548 L-2)", async () => {
    const view = render(<>{swapBehind(1, { startMinutes: 480, pxPerMinute: 1 })}</>);
    expect(swapPreview.drawFailed()).toBe(false);
    await act(async () => {
      swapPreview.set(PROPOSAL);
    });
    await waitFor(() => expect(swapPreview.drawFailed()).toBe(true));
    expect(view.container).toBeEmptyDOMElement();
    // Another proposal in its place is no nearer the layer: nothing fetches it again while a proposal is in view, so the failure stands (a list that said "drawn" now would be wrong).
    await act(async () => {
      swapPreview.set({ ...PROPOSAL, id: "p-2" });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(swapPreview.drawFailed()).toBe(true);
    // A proposal that goes and one that comes is a new look, and fetches the layer again: the fetch that begins clears the last one's failure, and its own failure is told in its turn.
    const failures: boolean[] = [];
    const watch = swapPreview.subscribe(() => failures.push(swapPreview.drawFailed()));
    await act(async () => {
      swapPreview.set(null);
    });
    await act(async () => {
      swapPreview.set(PROPOSAL);
    });
    await waitFor(() => expect(swapPreview.drawFailed()).toBe(true));
    expect(failures).toContain(false);
    watch();
    // Nothing of the layer is on its way: a real one that loaded would be drawn here, inside the test, and not after it.
    await vi.dynamicImportSettled();
    await act(async () => {});
    expect(view.container).toBeEmptyDOMElement();
  });
});
