import { act, render, renderHook, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useApiErrorText } from "./use-api-error-text";

/*
 * The hook's life as a component's: a mount under StrictMode (two effects), an unmount while a fetch is under way, a refusal said by a component that is gone, a render that asks, and a loader that
 * keeps failing. The tests of use-api-error-text.test.ts hold the first retry and the guard against two fetches at once; these hold what happens around them (review of #651, second round).
 */
const echo = ((key: string) => `echo.${key}`) as never;
const real = () => import("@/lib/api-error-text");
type Loaded = Awaited<ReturnType<typeof real>>;

/** A loader whose every call is a promise the test settles by hand, in the order the calls came. */
function manual() {
  const pending: Array<{ resolve: () => void; reject: () => void }> = [];
  const load = vi.fn(
    () =>
      new Promise<Loaded>((resolve, reject) => {
        pending.push({ resolve: () => void real().then(resolve), reject: () => reject(new Error("chunk failed")) });
      }),
  );
  return { load, pending };
}

afterEach(() => vi.restoreAllMocks());

describe("useApiErrorText, around its mount", () => {
  it("fetches once under StrictMode's two effects", async () => {
    const { load, pending } = manual();
    const { result } = renderHook(() => useApiErrorText(echo, "Något gick fel", load), { reactStrictMode: true });
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending[0]!.resolve();
      await real();
    });
    await waitFor(() => expect(result.current(new Error("boom"))).toBe("boom"));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("fetches once under StrictMode when the first fetch fails, and asks again from the next refusal only", async () => {
    const { load, pending } = manual();
    const { result } = renderHook(() => useApiErrorText(echo, "Något gick fel", load), { reactStrictMode: true });
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => pending[0]!.reject());
    expect(load).toHaveBeenCalledTimes(1);
    expect(result.current(new Error("boom"))).toBe("Något gick fel");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("says nothing to React when the component is gone before the fetch has come (no state set on an unmounted component, no error)", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { load, pending } = manual();
    const { unmount } = renderHook(() => useApiErrorText(echo, "Något gick fel", load));
    unmount();
    await act(async () => {
      pending[0]!.resolve();
      await real();
    });
    expect(error).not.toHaveBeenCalled();
  });

  it("does not throw when a fetch that fails comes after the unmount", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);
    try {
      const { load, pending } = manual();
      const { unmount } = renderHook(() => useApiErrorText(echo, "Något gick fel", load));
      unmount();
      await act(async () => pending[0]!.reject());
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(rejections).toEqual([]);
      expect(error).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });

  it("a refusal told by a function the unmounted component handed out still gets a sentence (the general one), and one fetch at most at a time", async () => {
    const { load, pending } = manual();
    const { result, unmount } = renderHook(() => useApiErrorText(echo, "Något gick fel", load));
    const told = result.current;
    unmount();
    await act(async () => pending[0]!.reject());
    expect(told(new Error("boom"))).toBe("Något gick fel");
    expect(told(new Error("boom"))).toBe("Något gick fel");
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe("useApiErrorText, a loader that keeps failing", () => {
  it("asks once per refusal that comes after a failure, never while a fetch is under way, and never by itself", async () => {
    const { load, pending } = manual();
    const { result } = renderHook(() => useApiErrorText(echo, "Något gick fel", load));
    expect(load).toHaveBeenCalledTimes(1);
    for (let round = 1; round <= 4; round += 1) {
      await act(async () => pending[round - 1]!.reject());
      // Nothing asks by itself after a failure: the page can sit for as long as it likes.
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(load).toHaveBeenCalledTimes(round);
      // Three refusals, one fetch.
      for (let refusal = 0; refusal < 3; refusal += 1) expect(result.current(new Error("boom"))).toBe("Något gick fel");
      expect(load).toHaveBeenCalledTimes(round + 1);
    }
    await act(async () => {
      pending[4]!.resolve();
      await real();
    });
    await waitFor(() => expect(result.current(new Error("boom"))).toBe("boom"));
    expect(load).toHaveBeenCalledTimes(5);
  });

  it("is not looped by a component that tells the refusal while it draws: a failure asks again once per draw, a success stops it", async () => {
    const { load, pending } = manual();
    let draws = 0;
    function Telling() {
      draws += 1;
      const said = useApiErrorText(echo, "Något gick fel", load);
      return <p>{said(new Error("boom"))}</p>;
    }
    const view = render(<Telling />);
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => pending[0]!.reject());
    await new Promise((resolve) => setTimeout(resolve, 50));
    // A failure sets no state, so nothing draws again by itself.
    expect(load).toHaveBeenCalledTimes(1);
    const before = draws;
    view.rerender(<Telling />);
    expect(draws).toBe(before + 1);
    expect(load).toHaveBeenCalledTimes(2);
    await act(async () => {
      pending[1]!.resolve();
      await real();
    });
    await waitFor(() => expect(view.container.textContent).toBe("boom"));
    const settled = load.mock.calls.length;
    view.rerender(<Telling />);
    view.rerender(<Telling />);
    expect(load).toHaveBeenCalledTimes(settled);
  });

  it("reads `load` once: a loader handed in on a later draw is not the one asked (the contract of the hook it replaced)", async () => {
    const first = manual();
    const second = manual();
    const { result, rerender } = renderHook(({ load }) => useApiErrorText(echo, "Något gick fel", load), { initialProps: { load: first.load } });
    rerender({ load: second.load });
    await act(async () => first.pending[0]!.reject());
    result.current(new Error("boom"));
    expect(first.load).toHaveBeenCalledTimes(2);
    expect(second.load).not.toHaveBeenCalled();
  });
});
