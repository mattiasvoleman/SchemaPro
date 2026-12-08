import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import { useApiErrorText } from "./use-api-error-text";

/*
 * The sentence of a refusal is fetched once the page is up, not carried by the route's first load (E8): what a caller gets before it has come, and what it gets after.
 */
const echo = ((key: string) => `echo.${key}`) as never;

describe("useApiErrorText", () => {
  it("says the general sentence until the module has come, and the refusal's own words after", async () => {
    const { result } = renderHook(() => useApiErrorText(echo, "Något gick fel"));
    // In the tick it is drawn the module is not there.
    expect(result.current(new Error("boom"))).toBe("Något gick fel");
    await waitFor(() => expect(result.current(new Error("boom"))).toBe("boom"));
    // A network failure is told in words from what was fetched, as the same sentence the page told before it was fetched later.
    const network = new ApiError(0, "Failed to fetch", "CLIENT_NETWORK_FAILURE");
    expect(result.current(network)).toBe("echo.problemNetwork");
  });

  it("is the same function while nothing changes, so a callback that holds it is not made again", async () => {
    const { result, rerender } = renderHook(() => useApiErrorText(echo, "Något gick fel"));
    await waitFor(() => expect(result.current(new Error("boom"))).toBe("boom"));
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});
