import { afterEach, describe, expect, it, vi } from "vitest";
import { swapPreview } from "@/lib/swap-store";

/**
 * What the board tells the list of Gör plats and Byt plats (E5a, g548 L-2): the layer that draws the proposal is a chunk, and the chunk can fail to arrive. The failure is
 * the layer's and not a proposal's: every column of the week fetches the layer and tells it, so it is said once; a proposal that takes the place of another does not clear it
 * (nothing fetches the layer again while one is in view); a fetch that begins does.
 */
afterEach(() => {
  swapPreview.set(null);
  swapPreview.beginDraw();
});

describe("swapPreview: the layer that did not arrive", () => {
  it("is said once for the whole week, however many columns tell it", () => {
    const told = vi.fn();
    const stop = swapPreview.subscribe(told);
    expect(swapPreview.drawFailed()).toBe(false);
    for (let column = 0; column < 7; column += 1) swapPreview.failToDraw();
    expect(swapPreview.drawFailed()).toBe(true);
    expect(told).toHaveBeenCalledTimes(1);
    stop();
  });

  it("is not cleared by a proposal, nor by the proposals going: the layer is no nearer", () => {
    swapPreview.failToDraw();
    swapPreview.set({ id: "p-1" } as never);
    expect(swapPreview.drawFailed()).toBe(true);
    swapPreview.set({ id: "p-2" } as never);
    expect(swapPreview.drawFailed()).toBe(true);
    swapPreview.set(null);
    expect(swapPreview.drawFailed()).toBe(true);
  });

  it("is cleared by the fetch that begins, and says so to the list only when there was a failure to clear", () => {
    const told = vi.fn();
    const stop = swapPreview.subscribe(told);
    swapPreview.beginDraw();
    expect(told).not.toHaveBeenCalled();
    swapPreview.failToDraw();
    swapPreview.beginDraw();
    expect(swapPreview.drawFailed()).toBe(false);
    expect(told).toHaveBeenCalledTimes(2);
    stop();
  });
});
