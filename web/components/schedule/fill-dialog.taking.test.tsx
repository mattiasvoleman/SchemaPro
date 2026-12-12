import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { createTranslator } from "use-intl";
import { useSecondsSince } from "./fill-dialog";

/*
 * Ta in says how long it has gone on (g577 L-6). A write that holds the year's lock for up to two minutes said only "Tar in…" and gave no sign of progress; the
 * button now counts the seconds from the fifth. The dialog's own tests keep the button's name "Tar in…" for the first seconds, which they would not if it counted from the start.
 */

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useSecondsSince", () => {
  it("counts whole seconds from when it became active, and is 0 while it is not", () => {
    const { result, rerender } = renderHook(({ active }) => useSecondsSince(active), { initialProps: { active: false } });
    expect(result.current).toBe(0);
    rerender({ active: true });
    expect(result.current).toBe(0);
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(result.current).toBe(4);
    act(() => {
      vi.advanceTimersByTime(8_000);
    });
    expect(result.current).toBe(12);
    rerender({ active: false });
    expect(result.current).toBe(0);
  });

  it("counts from the clock and not from its own ticks: a tab that was throttled and woke up says the seconds that have passed, rounded down", () => {
    const { result } = renderHook(() => useSecondsSince(true));
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(result.current).toBe(1);
    // The browser held the timer back for 3.7 s (a tab in the background): the next tick finds 5.7 s on the clock, and 5 whole seconds have passed.
    act(() => {
      vi.setSystemTime(Date.now() + 3_700);
      vi.advanceTimersByTime(1_000);
    });
    expect(result.current).toBe(5);
  });

  it("starts again from 0 the next time it becomes active, and stops ticking when it does not", () => {
    const { result, rerender } = renderHook(({ active }) => useSecondsSince(active), { initialProps: { active: true } });
    act(() => {
      vi.advanceTimersByTime(7_000);
    });
    expect(result.current).toBe(7);
    rerender({ active: false });
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(result.current).toBe(0);
    rerender({ active: true });
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(result.current).toBe(2);
  });
});

describe("the button says how long, in both languages", () => {
  const say = (locale: "sv" | "en", seconds: number) =>
    (createTranslator({ locale, messages: locale === "sv" ? sv : en, namespace: "fillDialog" } as never) as unknown as (key: string, values?: Record<string, unknown>) => string)("takingFor", { seconds });
  it("with the seconds", () => {
    expect(say("sv", 12)).toBe("Tar in… 12 s");
    expect(say("en", 12)).toBe("Taking in… 12 s");
  });
});
