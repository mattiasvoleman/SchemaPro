import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A cover write whose notices could not be written says so (the gateway's `unnotified`, CoverService.afterCommit): the decision stands, and the person who made it is told that the class, the
 * guardians and the teachers of those lessons were not, so that they can be told another way. A write that told everybody says nothing.
 */

vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return { useLocale: () => "sv", useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }) };
});
const warning = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { warning, success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
const api = vi.hoisted(() => ({ post: vi.fn(), patch: vi.fn(), delete: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/api", () => ({ api }));
vi.mock("@/utils/supabase/client", () => ({ createClient: () => ({}) }));

import { useAbsenceActions, useApplyProposal, useCoverActions, usePassActions } from "./cover-queries";

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>{children}</QueryClientProvider>;

beforeEach(() => {
  warning.mockClear();
  api.post.mockReset();
  api.patch.mockReset();
  api.delete.mockReset();
});

describe("a cover write that could not tell everybody", () => {
  it("says it for a bulk, in the person's own words and with the number of lessons, and says nothing when the answer has none", async () => {
    const { result } = renderHook(() => useCoverActions(), { wrapper });
    api.post.mockResolvedValueOnce({ done: 75 });
    await act(async () => void (await result.current.bulk.mutateAsync({ action: "CANCELLED", items: [] } as never)));
    expect(warning).not.toHaveBeenCalled();
    api.post.mockResolvedValueOnce({ done: 75, unnotified: ["a", "b", "c"] });
    await act(async () => void (await result.current.bulk.mutateAsync({ action: "CANCELLED", items: [] } as never)));
    await waitFor(() => expect(warning).toHaveBeenCalledTimes(1));
    expect(warning.mock.calls[0]![0]).toBe("Ändringen är gjord, men beskedet till klassen, vårdnadshavarna och lärarna gick inte iväg för 3 lektioner eller rastvaktspass. Berätta för dem på något annat sätt.");
  });

  it("says it for one lesson in the singular, and for a decision, an undo, Fördela dagen and the three changes of an absence", async () => {
    const cover = renderHook(() => useCoverActions(), { wrapper });
    const apply = renderHook(() => useApplyProposal(), { wrapper });
    const absence = renderHook(() => useAbsenceActions(), { wrapper });
    api.post.mockResolvedValue({ unnotified: ["a"] });
    api.patch.mockResolvedValue({ unnotified: ["a"] });
    api.delete.mockResolvedValue({ unnotified: ["a"] });
    await act(async () => {
      await cover.result.current.decide.mutateAsync({ lessonId: "l", absenceId: "a", kind: "CANCELLED", expected: "OPEN" } as never);
      await cover.result.current.undo.mutateAsync({ lessonId: "l", absenceId: "a" });
      await apply.result.current.mutateAsync({ date: "2026-10-14", basis: "b", items: [] });
      await absence.result.current.update.mutateAsync({ id: "x", patch: {} as never });
      await absence.result.current.end.mutateAsync({ id: "x", at: "2026-10-14T10:00:00Z" });
      await absence.result.current.withdraw.mutateAsync({ id: "x" });
    });
    expect(warning).toHaveBeenCalledTimes(6);
    expect(warning.mock.calls.every(([text]) => String(text).includes("gick inte iväg för en lektion eller ett rastvaktspass"))).toBe(true);
  });
});

describe("a cover write that gave a day to another teacher than the one it had taken off", () => {
  it("says it for an Ångra, for a bulk and for the three changes of an absence, beside what could not be told", async () => {
    const cover = renderHook(() => useCoverActions(), { wrapper });
    const absence = renderHook(() => useAbsenceActions(), { wrapper });
    api.post.mockResolvedValue({ reassigned: ["a"] });
    api.patch.mockResolvedValue({ reassigned: ["a"] });
    api.delete.mockResolvedValue({ reassigned: ["a", "b"], unnotified: ["a"] });
    await act(async () => {
      await cover.result.current.undo.mutateAsync({ lessonId: "l", absenceId: "a" });
    });
    await waitFor(() => expect(warning).toHaveBeenCalledTimes(2));
    expect(warning.mock.calls[1]![0]).toBe("2 lektioner har bytt lärare sedan beslutet: dagen fick den som har lektionen nu, inte den frånvarande.");
    warning.mockClear();
    await act(async () => {
      await cover.result.current.bulk.mutateAsync({ action: "UNDO", items: [] } as never);
      await absence.result.current.update.mutateAsync({ id: "x", patch: {} as never });
      await absence.result.current.end.mutateAsync({ id: "x", at: "2026-10-14T10:00:00Z" });
      await absence.result.current.withdraw.mutateAsync({ id: "x" });
    });
    expect(warning).toHaveBeenCalledTimes(4);
    expect(warning.mock.calls.every(([text]) => String(text).startsWith("En lektion har bytt lärare sedan beslutet"))).toBe(true);
  });

  it("says that a lesson has nobody, and that whoever got a day has another lesson then", async () => {
    const cover = renderHook(() => useCoverActions(), { wrapper });
    api.delete.mockResolvedValue({ untaught: ["a"], doubleBooked: [{ lessonId: "b", teacherId: "t" }, { lessonId: "b", teacherId: "u" }] });
    await act(async () => {
      await cover.result.current.undo.mutateAsync({ lessonId: "l", absenceId: "a" });
    });
    await waitFor(() => expect(warning).toHaveBeenCalledTimes(2));
    expect(warning.mock.calls.map(([text]) => text)).toEqual([
      "En lektion har ingen lärare längre, så ingen fick dagen.",
      "Läraren som fick dagen har två lektioner samtidigt den dagen. En av dem behöver en vikarie.",
    ]);
  });
});

describe("an undo that put back a teacher who is at another school then", () => {
  it("says the school for one time and for several, for a lesson, a bulk, a pass and the three changes of an absence", async () => {
    const cover = renderHook(() => useCoverActions(), { wrapper });
    const passes = renderHook(() => usePassActions(), { wrapper });
    const absence = renderHook(() => useAbsenceActions(), { wrapper });
    // 07:00Z is 09:00 in the school, whatever zone the browser is in.
    const when = { first: "2026-10-14T07:00:00.000Z", timezone: "Europe/Stockholm" };
    const one = { restoredElsewhere: { schools: "Skola h", times: 1, ...when } };
    api.delete.mockResolvedValue(one);
    api.post.mockResolvedValue({ restoredElsewhere: { schools: "Skola h, Skola i", times: 3, ...when } });
    api.patch.mockResolvedValue(one);
    await act(async () => {
      await cover.result.current.undo.mutateAsync({ lessonId: "l", absenceId: "a" });
      await passes.result.current.undo.mutateAsync({ shiftId: "s", date: "2026-10-14" });
      await absence.result.current.update.mutateAsync({ id: "x", patch: {} as never });
    });
    expect(warning.mock.calls.map((call) => call[0])).toEqual(Array(3).fill("En återsatt lärare står också på Skola h ons 14 okt. 09:00, enligt den skolans schema."));
    warning.mockClear();
    await act(async () => {
      await cover.result.current.bulk.mutateAsync({ action: "UNDO", items: [] } as never);
      await absence.result.current.end.mutateAsync({ id: "x", at: "2026-10-14T10:00:00Z" });
      await absence.result.current.withdraw.mutateAsync({ id: "x" });
    });
    expect(warning.mock.calls.map((call) => call[0])).toEqual(Array(3).fill("En återsatt lärare står också på Skola h, Skola i vid 3 av tiderna, första gången ons 14 okt. 09:00, enligt den skolans schema."));
  });

  it("says when not every day was asked about", async () => {
    const absence = renderHook(() => useAbsenceActions(), { wrapper });
    api.post.mockResolvedValue({ elsewhereUnchecked: true });
    await act(async () => void (await absence.result.current.withdraw.mutateAsync({ id: "x", undoDecisions: true })));
    expect(warning.mock.calls.map((call) => call[0])).toEqual(["Alla återställda dagar har inte prövats mot den andra skolans schema."]);
  });
});
