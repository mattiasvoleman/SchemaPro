import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { useChildAttendance } from "./guardian-attendance-queries";

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api", () => ({ api }));

describe("the child's attendance", () => {
  it("has no answer for the next child until that child's answer has come", async () => {
    // Whatever draws this answer must never draw one child's under another's id.
    api.get.mockImplementation((path: string) => (path.endsWith("alva") ? Promise.resolve({ state: "OF_AGE" }) : new Promise(() => {})));
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const hook = renderHook(({ id }) => useChildAttendance(id), { wrapper, initialProps: { id: "alva" } });
    await waitFor(() => expect(hook.result.current.data).toEqual({ state: "OF_AGE" }));
    hook.rerender({ id: "bo" });
    expect(hook.result.current.data).toBeUndefined();
    expect(hook.result.current.isLoading).toBe(true);
  });
});
