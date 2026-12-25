import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { FirstScheduleHead } from "./first-schedule-head";
import { firstScheduleKey, type FirstScheduleRun } from "@/lib/first-schedule";
import sv from "@/messages/sv.json";

/*
 * The button in the board's toolbar: it follows the run whether or not the panel is open, opens it for a run that is going or has just ended, and has the board read
 * again when the run has written.
 */

const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { get, post: vi.fn() } }));

const run = (over: Partial<FirstScheduleRun> = {}) =>
  ({
    id: "run-1",
    academicYearId: "y1",
    status: "RUNNING",
    attempt: 1,
    total: 40,
    laid: 5,
    placed: 5,
    moved: 0,
    undoneAt: null,
    finishedAt: null,
    ...over,
  }) as FirstScheduleRun;

const ended = (over: Partial<FirstScheduleRun> = {}) => run({ status: "SUCCEEDED", finishedAt: new Date().toISOString(), ...over });

function mount(current: FirstScheduleRun | null, over: { writable?: boolean; open?: boolean } = {}) {
  get.mockImplementation(async () => ({ run: current }));
  const onOpen = vi.fn();
  const onToggle = vi.fn();
  const onBoardChanged = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const view = render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="sv" messages={sv}>
        <FirstScheduleHead yearId="y1" writable={over.writable ?? true} open={over.open ?? false} onOpen={onOpen} onToggle={onToggle} onBoardChanged={onBoardChanged} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  const read = (next: FirstScheduleRun) => client.setQueryData(firstScheduleKey("y1"), next);
  return { onOpen, onToggle, onBoardChanged, invalidate, client, read, view };
}

const invalidated = (spy: ReturnType<typeof mount>["invalidate"]) => spy.mock.calls.map((call) => (call[0] as { queryKey: string[] }).queryKey[0]);

beforeEach(() => {
  get.mockReset();
  window.localStorage.clear();
});
afterEach(() => cleanup());

describe("FirstScheduleHead", () => {
  it("is a button that says what it opens, and toggles the panel", async () => {
    const { onToggle, onOpen } = mount(null);
    const button = await screen.findByRole("button", { name: "Första schemat" });
    expect(button.getAttribute("aria-controls")).toBe("first-schedule");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalled();
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("says how far a going run has come, and opens the panel for it once", async () => {
    const { onOpen, read } = mount(run());
    expect(await screen.findByRole("button", { name: "Första schemat: 5 av 40" })).toBeInTheDocument();
    expect(onOpen).toHaveBeenCalledTimes(1);
    read(run({ laid: 9 }));
    expect(await screen.findByRole("button", { name: "Första schemat: 9 av 40" })).toBeInTheDocument();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("opens the panel for a run that ended within the day, and not for one closed here, ended long ago or undone", async () => {
    const recent = mount(ended());
    await waitFor(() => expect(recent.onOpen).toHaveBeenCalledTimes(1));
    cleanup();
    window.localStorage.setItem("firstSchedule.closed.run-1.1", "1");
    const closed = mount(ended());
    await waitFor(() => expect(get).toHaveBeenCalled());
    await screen.findByRole("button", { name: "Första schemat" });
    expect(closed.onOpen).not.toHaveBeenCalled();
    cleanup();
    window.localStorage.clear();
    for (const stale of [ended({ finishedAt: new Date(Date.now() - 25 * 3600_000).toISOString() }), ended({ undoneAt: new Date().toISOString() })]) {
      const old = mount(stale);
      await screen.findByRole("button", { name: "Första schemat" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(old.onOpen).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("has the board read again when the run writes and when it ends, and not for a read with nothing new", async () => {
    const { read, invalidate, onBoardChanged } = mount(run());
    await screen.findByRole("button", { name: "Första schemat: 5 av 40" });
    // A run already going may have written since the board was read.
    await waitFor(() => expect(onBoardChanged).toHaveBeenCalledTimes(1));
    expect(invalidated(invalidate)).toEqual(["boardTray", "masterLessons", "calendarLessons", "teacherLessons", "scheduleVersions"]);
    invalidate.mockClear();
    onBoardChanged.mockClear();
    read(run({ round: 3 } as Partial<FirstScheduleRun>));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(invalidate).not.toHaveBeenCalled();
    read(run({ laid: 7, placed: 7 }));
    await waitFor(() => expect(onBoardChanged).toHaveBeenCalledTimes(1));
    invalidate.mockClear();
    onBoardChanged.mockClear();
    read(ended({ laid: 7, placed: 7 }));
    await waitFor(() => expect(onBoardChanged).toHaveBeenCalledTimes(1));
  });

  it("reads nothing again for a year with no run or with an ended one", async () => {
    for (const current of [null, ended()]) {
      const { invalidate, onBoardChanged } = mount(current);
      await screen.findByRole("button");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(invalidate).not.toHaveBeenCalled();
      expect(onBoardChanged).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("is not there for a reader of the grundschema until there is a run to look at", async () => {
    mount(null, { writable: false });
    await waitFor(() => expect(get).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    mount(run(), { writable: false });
    expect(await screen.findByRole("button")).toBeInTheDocument();
  });

  it("remembers the panel closed when its own button closes it", async () => {
    const { onOpen } = mount(ended(), { open: true });
    // The run is read before the button is pressed.
    await waitFor(() => expect(onOpen).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Första schemat" }));
    await waitFor(() => expect(window.localStorage.getItem("firstSchedule.closed.run-1.1")).toBe("1"));
  });
});
