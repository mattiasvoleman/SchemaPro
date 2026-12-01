import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import { useScheduleHistory, WriteUnanswered, type HistoryEntry } from "@/lib/use-schedule-history";
import { HistoryList } from "./history-list";

vi.mock("sonner", () => ({ toast: { info: vi.fn(), error: vi.fn() } }));

/*
 * A walk back in the list while a write is under way (g587). The undo the walk asks for waits for the write, and a write that is refused (its own error has been told) or that changed
 * nothing leaves that undo with nothing to take back. The walk was asked for by a person: it goes on, and takes the steps that are done, as the next press would.
 */
const step = (label: string): HistoryEntry => ({ label, meta: { what: "bulk-delete", count: 1 }, at: new Date(2026, 10, 28, 10, 5).getTime(), undo: vi.fn(async () => {}), redo: vi.fn(async () => {}) });

function setup(entries: HistoryEntry[], showError = vi.fn()) {
  const hook = renderHook(() => useScheduleHistory());
  act(() => entries.forEach((entry) => hook.result.current.push(entry)));
  const view = () => (
    <NextIntlClientProvider locale="sv" messages={sv}>
      <HistoryList history={hook.result.current} subjectById={new Map() as never} teacherById={new Map() as never} roomById={new Map() as never} groupLabel={() => "7A"} showError={showError} />
    </NextIntlClientProvider>
  );
  const rendered = render(view());
  return { hook, rerender: () => rendered.rerender(view()) };
}

describe("a walk back in the list while a write is under way", () => {
  it("goes on once the write has been refused, and takes the steps that are done", async () => {
    const a = step("a");
    const b = step("b");
    const { hook, rerender } = setup([a, b]);
    let refuse!: (error: unknown) => void;
    let written!: Promise<unknown>;
    act(() => {
      written = hook.result.current.write(() => new Promise((_yes, no) => (refuse = no)));
    });
    written.catch(() => {});
    rerender();
    await userEvent.click(screen.getByText(/Det du har gjort i den här sessionen/));
    // Back to the start: every step is undone.
    await userEvent.click(screen.getAllByRole("button", { name: /Gå tillbaka hit/ }).at(-1)!);
    expect(b.undo).not.toHaveBeenCalled();
    await act(async () => refuse(new Error("refused")));
    await waitFor(() => expect(a.undo).toHaveBeenCalledTimes(1));
    expect(b.undo).toHaveBeenCalledTimes(1);
    expect(hook.result.current.steps().done).toEqual([]);
  });

  it("does not spin when the history gives nothing: it asks once more, and stops", async () => {
    const a = step("a");
    const b = step("b");
    const undo = vi.fn(async () => null);
    const history = { steps: () => ({ done: [a, b], undone: [] }), undo, redo: vi.fn(async () => null) };
    render(
      <NextIntlClientProvider locale="sv" messages={sv}>
        <HistoryList history={history} subjectById={new Map() as never} teacherById={new Map() as never} roomById={new Map() as never} groupLabel={() => "7A"} showError={vi.fn()} />
      </NextIntlClientProvider>,
    );
    await userEvent.click(screen.getByText(/Det du har gjort i den här sessionen/));
    await userEvent.click(screen.getAllByRole("button", { name: /Gå tillbaka hit/ }).at(-1)!);
    await waitFor(() => expect(undo).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(undo).toHaveBeenCalledTimes(2);
  });

  it("stops at the first write that has no answer, and says so: it does not wait for it once more", async () => {
    const error = new WriteUnanswered();
    const undo = vi.fn(async () => Promise.reject(error));
    const showError = vi.fn();
    const history = { steps: () => ({ done: [step("a"), step("b")], undone: [] }), undo, redo: vi.fn(async () => null) };
    render(
      <NextIntlClientProvider locale="sv" messages={sv}>
        <HistoryList history={history} subjectById={new Map() as never} teacherById={new Map() as never} roomById={new Map() as never} groupLabel={() => "7A"} showError={showError} />
      </NextIntlClientProvider>,
    );
    await userEvent.click(screen.getByText(/Det du har gjort i den här sessionen/));
    await userEvent.click(screen.getAllByRole("button", { name: /Gå tillbaka hit/ }).at(-1)!);
    await waitFor(() => expect(showError).toHaveBeenCalledWith(error));
    await act(async () => {});
    expect(undo).toHaveBeenCalledTimes(1);
    expect(showError).toHaveBeenCalledTimes(1);
  });

  describe("with a write that has no answer in the middle of the steps (g596)", () => {
    afterEach(() => vi.useRealTimers());

    it("says that the steps already taken stand, and not that nothing was undone, when it stops at that write after taking some", async () => {
      vi.useFakeTimers();
      const a = step("a");
      const b = step("b");
      const showError = vi.fn();
      const { hook, rerender } = setup([a], showError);
      // A change that nobody answers, begun after `a` and before `b`: the first undo of the walk takes `b` (newer than the write, after waiting for it), and the second is the write's own.
      act(() => {
        hook.result.current.write(() => new Promise(() => undefined)).catch(() => {});
      });
      act(() => hook.result.current.push(b));
      rerender();
      vi.mocked(toast.error).mockClear();
      fireEvent.click(screen.getByText(/Det du har gjort i den här sessionen/));
      fireEvent.click(screen.getAllByRole("button", { name: /Gå tillbaka hit/ }).at(-1)!);
      await act(async () => void (await vi.advanceTimersByTimeAsync(30_100)));
      expect(b.undo).toHaveBeenCalledTimes(1);
      await act(async () => void (await vi.advanceTimersByTimeAsync(30_100)));
      expect(a.undo).not.toHaveBeenCalled();
      expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(expect.stringContaining("Det som redan ångrats eller gjorts om står kvar"));
      expect(showError).not.toHaveBeenCalled();
    });
  });
});
