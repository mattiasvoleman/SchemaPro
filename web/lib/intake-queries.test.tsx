import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useGapPupils } from "./intake-queries";

/** The names of a gap's pupils are written in the läslogg each time they are read, so when they are read is held here. */
const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api", () => ({ api: { get } }));

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue({ pupils: [] });
});

function ask(year: string | undefined, count: number, wanted: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook((props: { count: number; wanted: boolean }) => useGapPupils("PUPILS_WITHOUT_HALF", year, props.count, props.wanted), {
    wrapper,
    initialProps: { count, wanted },
  });
}

describe("the pupils of a gap", () => {
  it("are read once they are asked for, and again only when the count has changed", async () => {
    const hook = ask(undefined, 2, false);
    expect(get).not.toHaveBeenCalled();
    hook.rerender({ count: 2, wanted: true });
    await waitFor(() => expect(hook.result.current.data).toEqual({ pupils: [] }));
    expect(get.mock.calls).toEqual([["/api/v1/intake/pupils?gap=PUPILS_WITHOUT_HALF"]]);

    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(get).toHaveBeenCalledTimes(1);

    hook.rerender({ count: 1, wanted: true });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });

  it("names the following läsår when it is the one shown", async () => {
    ask("y-next", 2, true);
    await waitFor(() => expect(get.mock.calls).toEqual([["/api/v1/intake/pupils?gap=PUPILS_WITHOUT_HALF&academicYearId=y-next"]]));
  });
});
