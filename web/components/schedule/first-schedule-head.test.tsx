import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { BOARD_EVERY_MS, FirstScheduleHead } from "./first-schedule-head";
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
  const drawn = (revision: number) => (
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="sv" messages={sv}>
        <FirstScheduleHead yearId="y1" revision={revision} writable={over.writable ?? true} open={over.open ?? false} onOpen={onOpen} onToggle={onToggle} onBoardChanged={onBoardChanged} />
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
  const view = render(drawn(1));
  const read = (next: FirstScheduleRun) => client.setQueryData(firstScheduleKey("y1"), next);
  /** The page read the board's lessons again. */
  const boardRead = (revision: number) => view.rerender(drawn(revision));
  return { onOpen, onToggle, onBoardChanged, invalidate, client, read, boardRead, view };
}

const invalidated = (spy: ReturnType<typeof mount>["invalidate"]) => spy.mock.calls.map((call) => (call[0] as { queryKey: string[] }).queryKey[0]);

beforeEach(() => {
  get.mockReset();
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  focusManager.setFocused(undefined);
});

/** Time passes, with what react-query and the head have set on the clock. */
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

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

  it("asks about a going run every few seconds, and not about one that has ended", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount(run());
    await screen.findByRole("button", { name: "Första schemat: 5 av 40" });
    const first = get.mock.calls.length;
    // Seconds written out, not the constant: the panel follows the run, and not once in half a minute.
    await pass(3_000);
    expect(get.mock.calls.length).toBe(first + 1);
    await pass(9_000);
    expect(get.mock.calls.length).toBe(first + 4);
    cleanup();

    get.mockClear();
    mount(ended());
    await screen.findByRole("button", { name: "Första schemat" });
    await pass(60_000);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("asks again when the window is looked at again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount(ended());
    await screen.findByRole("button", { name: "Första schemat" });
    await pass(5_000);
    expect(get).toHaveBeenCalledTimes(1);
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });

  it("reads the board at most every ten seconds while the run writes, and at once when it ends", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { read, invalidate, onBoardChanged } = mount(run());
    await screen.findByRole("button", { name: "Första schemat: 5 av 40" });
    await pass(0);
    invalidate.mockClear();
    onBoardChanged.mockClear();
    const boards = () => invalidated(invalidate).filter((key) => key === "masterLessons").length;
    await act(async () => void read(run({ laid: 6, placed: 6 })));
    await pass(1_000);
    await act(async () => void read(run({ laid: 7, placed: 7 })));
    await pass(0);
    // The page's undo steps are of another week at once, whenever the board is read.
    expect(onBoardChanged).toHaveBeenCalledTimes(2);
    expect(boards()).toBe(0);
    await pass(BOARD_EVERY_MS);
    expect(boards()).toBe(1);
    await act(async () => void read(run({ laid: 8, placed: 8 })));
    await pass(0);
    await act(async () => void read(ended({ laid: 8, placed: 8 })));
    await pass(0);
    const atTheEnd = boards();
    expect(atTheEnd).toBeGreaterThan(1);
    await pass(2 * BOARD_EVERY_MS);
    expect(boards()).toBe(atTheEnd);
  });

  it("reads the board again for a write that changed only how many lie on it, or only how many were moved", async () => {
    for (const change of [{ laid: 6 }, { moved: 1 }]) {
      const { read, onBoardChanged } = mount(run());
      await screen.findByRole("button", { name: "Första schemat: 5 av 40" });
      await waitFor(() => expect(onBoardChanged).toHaveBeenCalledTimes(1));
      read(run(change));
      await waitFor(() => expect(onBoardChanged).toHaveBeenCalledTimes(2));
      cleanup();
    }
  });

  it("says no count before the run knows how many lessons there are", async () => {
    mount(run({ status: "PENDING", total: 0, laid: 0, placed: 0 }));
    expect(await screen.findByRole("button", { name: "Första schemat" })).toBeInTheDocument();
    await waitFor(() => expect(get).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole("button").textContent).toBe("Första schemat");
  });

  it("asks the gateway again whether an ended run can be undone when the board has been read anew", async () => {
    const { boardRead, invalidate, onOpen } = mount(ended({ canUndo: true }));
    await waitFor(() => expect(onOpen).toHaveBeenCalled());
    expect(invalidate).not.toHaveBeenCalled();
    boardRead(2);
    await waitFor(() => expect(invalidated(invalidate)).toEqual(["firstSchedule"]));
    cleanup();
    for (const current of [ended({ canUndo: false }), run({ canUndo: false })]) {
      const other = mount(current);
      await screen.findByRole("button");
      await new Promise((resolve) => setTimeout(resolve, 20));
      other.invalidate.mockClear();
      other.boardRead(2);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(invalidated(other.invalidate)).not.toContain("firstSchedule");
      cleanup();
    }
  });
});
