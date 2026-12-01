// Writes under way (the page shows a change at once, and its answer takes a second or so): what an undo, a redo and a cleared history do while one is.
// Every write here is answered by the test, in the order the test chooses.

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useScheduleHistory, type HistoryEntry } from "./use-schedule-history";

const entryOf = (label: string, overrides: Partial<HistoryEntry> = {}) => ({
  label,
  undo: vi.fn(async () => {}),
  redo: vi.fn(async () => {}),
  ...overrides,
});

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function setUp() {
  const { result } = renderHook(() => useScheduleHistory());
  const labels = () => ({
    done: result.current.steps().done.map((entry) => entry.label),
    undone: result.current.steps().undone.map((entry) => entry.label),
  });
  /** Sends a write whose step is `entry` (or none), and hands back what answers it. */
  const send = (entry: HistoryEntry | null) => {
    const answer = deferred();
    let written!: Promise<string>;
    act(() => {
      written = result.current.write(async (push) => {
        await answer.promise;
        if (entry) push(entry);
        return "written";
      });
    });
    written.catch(() => {});
    return {
      written,
      answer: () => act(async () => answer.resolve()),
      refuse: () => act(async () => answer.reject(new Error("refused"))),
    };
  };
  /** Presses undo or redo without waiting for it: what it came to is `undefined` until it is done. */
  const press = (kind: "undo" | "redo") => {
    const pressed: { entry: HistoryEntry | null | undefined; error?: unknown } = { entry: undefined };
    act(() => {
      void result.current[kind]().then(
        (entry) => (pressed.entry = entry),
        (error) => (pressed.error = error),
      );
    });
    return pressed;
  };
  const settle = () => act(async () => {});
  return { result, labels, send, press, settle };
}

describe("a write under way", () => {
  it("hands back what the write came to, and its step stands in the history once it has been answered", async () => {
    const { labels, send } = setUp();
    const move = send(entryOf("move"));
    expect(labels().done).toEqual([]);
    await move.answer();
    await expect(move.written).resolves.toBe("written");
    expect(labels().done).toEqual(["move"]);
  });

  it("hands on the refusal of a write, which leaves no step and no write under way", async () => {
    const { result, labels, send, press, settle } = setUp();
    const older = entryOf("older");
    act(() => result.current.push(older));
    const move = send(entryOf("move"));
    await move.refuse();
    await expect(move.written).rejects.toThrow("refused");
    expect(labels().done).toEqual(["older"]);
    // The refusal has been told, and an undo pressed after it is of the step before.
    const undo = press("undo");
    await settle();
    expect(undo.entry).toBe(older);
  });

  it("is what an undo pressed before its answer takes back, and never the step before it", async () => {
    const { result, labels, send, press, settle } = setUp();
    const lock = entryOf("lock");
    const park = entryOf("park");
    act(() => result.current.push(lock));
    const write = send(park);

    const undo = press("undo");
    await settle();
    // Nothing is undone before the write it is of has been answered.
    expect(undo.entry).toBeUndefined();
    expect(lock.undo).not.toHaveBeenCalled();
    expect(park.undo).not.toHaveBeenCalled();

    await write.answer();
    await settle();
    expect(undo.entry).toBe(park);
    expect(park.undo).toHaveBeenCalledTimes(1);
    expect(lock.undo).not.toHaveBeenCalled();
    expect(labels()).toEqual({ done: ["lock"], undone: ["park"] });
  });

  it("that is refused while an undo waits for it leaves nothing to undo: the step before it stays", async () => {
    const { result, labels, send, press, settle } = setUp();
    const lock = entryOf("lock");
    act(() => result.current.push(lock));
    const write = send(entryOf("park"));
    const undo = press("undo");
    await write.refuse();
    await settle();
    expect(undo.entry).toBeNull();
    expect(undo.error).toBeUndefined();
    expect(lock.undo).not.toHaveBeenCalled();
    expect(labels()).toEqual({ done: ["lock"], undone: [] });
    // And the history is not shut: the next press is of that step.
    const again = press("undo");
    await settle();
    expect(again.entry).toBe(lock);
  });

  it("that changed nothing (a lock of a block already locked has no step) leaves nothing to undo either", async () => {
    const { result, labels, send, press, settle } = setUp();
    const older = entryOf("older");
    act(() => result.current.push(older));
    const write = send(null);
    const undo = press("undo");
    await write.answer();
    await settle();
    expect(undo.entry).toBeNull();
    expect(older.undo).not.toHaveBeenCalled();
    expect(labels().done).toEqual(["older"]);
  });

  it("stands where it began, whatever order the answers come in", async () => {
    const { labels, send, press, settle } = setUp();
    const first = entryOf("first");
    const second = entryOf("second");
    const writes = [send(first), send(second)];
    await writes[1].answer();
    expect(labels().done).toEqual(["second"]);
    await writes[0].answer();
    expect(labels().done).toEqual(["first", "second"]);

    const undo = press("undo");
    await settle();
    expect(undo.entry).toBe(second);
  });

  it("that began last is the one undone when several are under way, and only when all of them have been answered", async () => {
    const { labels, send, press, settle } = setUp();
    const first = entryOf("first");
    const second = entryOf("second");
    const writes = [send(first), send(second)];
    const undo = press("undo");
    await writes[1].answer();
    await settle();
    // Its own write has been answered, the one before it has not: undone now, it would race a write of what may be the same lesson.
    expect(second.undo).not.toHaveBeenCalled();
    await writes[0].answer();
    await settle();
    expect(undo.entry).toBe(second);
    expect(first.undo).not.toHaveBeenCalled();
    expect(labels()).toEqual({ done: ["first"], undone: ["second"] });
  });

  it("that began last and was refused leaves the one before it alone, although that one was answered", async () => {
    const { labels, send, press, settle } = setUp();
    const first = entryOf("first");
    const writes = [send(first), send(entryOf("second"))];
    const undo = press("undo");
    await writes[0].answer();
    await writes[1].refuse();
    await settle();
    expect(undo.entry).toBeNull();
    expect(first.undo).not.toHaveBeenCalled();
    expect(labels()).toEqual({ done: ["first"], undone: [] });
  });

  it("is something to undo: the button is on from the first write on, and off again if it is refused", async () => {
    const { result, send } = setUp();
    expect(result.current.canUndo).toBe(false);
    const refused = send(entryOf("move"));
    expect(result.current.canUndo).toBe(true);
    await refused.refuse();
    expect(result.current.canUndo).toBe(false);

    const answered = send(entryOf("move"));
    expect(result.current.canUndo).toBe(true);
    await answered.answer();
    expect(result.current.canUndo).toBe(true);
  });
});

describe("a write begun after an undo was pressed", () => {
  it("is not the one undone, and ends the redo of it when it is answered while the undo waits", async () => {
    const { result, labels, send, press, settle } = setUp();
    const first = entryOf("first");
    const write = send(first);
    const undo = press("undo");
    const later = send(entryOf("later"));
    await later.answer();
    await write.answer();
    await settle();
    expect(undo.entry).toBe(first);
    // Redone now, `first` would be laid over what was done after it had been taken back.
    expect(labels()).toEqual({ done: ["later"], undone: [] });
    expect(result.current.canRedo).toBe(false);
  });

  it("and answered while the step is being undone stays where it is, and the undone one is the one that goes", async () => {
    const { result, labels, send, press, settle } = setUp();
    const back = deferred();
    const older = entryOf("older");
    const undone = entryOf("undone", { undo: vi.fn(() => back.promise) });
    act(() => {
      result.current.push(older);
      result.current.push(undone);
    });
    const undo = press("undo");
    await send(entryOf("later")).answer();
    expect(labels().done).toEqual(["older", "undone", "later"]);
    await act(async () => back.resolve());
    await settle();
    expect(undo.entry).toBe(undone);
    expect(labels()).toEqual({ done: ["older", "later"], undone: [] });
  });

  it("and answered after the undo ends the redo, as any new step does", async () => {
    const { labels, send, press, settle } = setUp();
    const first = send(entryOf("first"));
    await first.answer();
    const undo = press("undo");
    const later = send(entryOf("later"));
    await settle();
    expect(undo.entry?.label).toBe("first");
    expect(labels()).toEqual({ done: [], undone: ["first"] });
    await later.answer();
    expect(labels()).toEqual({ done: ["later"], undone: [] });
  });

  it("and answered while a step that cannot be undone for good is refused loses that step and no other", async () => {
    const { result, labels, send, press, settle } = setUp();
    const back = deferred();
    const final = new Error("final");
    const older = entryOf("older");
    const stuck = entryOf("stuck", { undo: vi.fn(() => back.promise), refusedUndo: (error) => error === final });
    act(() => {
      result.current.push(older);
      result.current.push(stuck);
    });
    const undo = press("undo");
    await send(entryOf("later")).answer();
    await act(async () => back.reject(final));
    await settle();
    expect(undo.error).toBe(final);
    expect(labels().done).toEqual(["older", "later"]);
    expect(result.current.steps().lost).toBe(1);
  });
});

describe("a redo while a write is under way", () => {
  it("waits for it, and is of nothing once it has a step: that step ended the redo", async () => {
    const { result, labels, send, press, settle } = setUp();
    const undone = entryOf("undone");
    act(() => result.current.push(undone));
    press("undo");
    await settle();
    const write = send(entryOf("write"));
    const redo = press("redo");
    await settle();
    expect(undone.redo).not.toHaveBeenCalled();
    await write.answer();
    await settle();
    expect(redo.entry).toBeNull();
    expect(undone.redo).not.toHaveBeenCalled();
    expect(labels()).toEqual({ done: ["write"], undone: [] });
  });

  it("is of the step undone when the write was refused", async () => {
    const { result, labels, send, press, settle } = setUp();
    const undone = entryOf("undone");
    act(() => result.current.push(undone));
    press("undo");
    await settle();
    const write = send(entryOf("write"));
    const redo = press("redo");
    await write.refuse();
    await settle();
    expect(redo.entry).toBe(undone);
    expect(labels()).toEqual({ done: ["undone"], undone: [] });
  });

  it("puts its step below that of a write begun after it, which is the next to be undone", async () => {
    const { result, labels, send, press, settle } = setUp();
    const forward = deferred();
    const undone = entryOf("undone", { redo: vi.fn(() => forward.promise) });
    act(() => result.current.push(undone));
    press("undo");
    await settle();
    const redo = press("redo");
    const later = entryOf("later");
    await send(later).answer();
    expect(labels()).toEqual({ done: ["later"], undone: [] });
    await act(async () => forward.resolve());
    await settle();
    expect(redo.entry).toBe(undone);
    expect(labels()).toEqual({ done: ["undone", "later"], undone: [] });
    const undo = press("undo");
    await settle();
    expect(undo.entry).toBe(later);
  });
});

describe("a history cleared while a write is under way (another school year, a restore, a swap)", () => {
  it("gets no step of it: what it did is of what was left", async () => {
    const { result, labels, send } = setUp();
    const write = send(entryOf("write"));
    act(() => result.current.clear());
    await write.answer();
    await expect(write.written).resolves.toBe("written");
    expect(labels()).toEqual({ done: [], undone: [] });
    expect(result.current.canUndo).toBe(false);
  });

  it("leaves an undo that waited for it with nothing, and the new history's steps alone", async () => {
    const { result, labels, send, press, settle } = setUp();
    const write = send(entryOf("write"));
    const undo = press("undo");
    const fresh = entryOf("fresh");
    act(() => {
      result.current.clear();
      result.current.push(fresh);
    });
    await write.answer();
    await settle();
    expect(undo.entry).toBeNull();
    expect(fresh.undo).not.toHaveBeenCalled();
    expect(labels()).toEqual({ done: ["fresh"], undone: [] });
  });

  it("leaves an undo with nothing also when the write it is of had been answered, and one before it had not", async () => {
    const { result, labels, send, press, settle } = setUp();
    const second = entryOf("second");
    const writes = [send(entryOf("first")), send(second)];
    const undo = press("undo");
    await writes[1].answer();
    act(() => result.current.clear());
    await writes[0].answer();
    await settle();
    expect(undo.entry).toBeNull();
    expect(second.undo).not.toHaveBeenCalled();
    expect(labels()).toEqual({ done: [], undone: [] });
  });

  it("does not get back a step that was being undone, or redone, as it was cleared", async () => {
    const { result, labels, press, settle } = setUp();
    const back = deferred();
    act(() => result.current.push(entryOf("undone", { undo: vi.fn(() => back.promise) })));
    press("undo");
    act(() => result.current.clear());
    await act(async () => back.resolve());
    await settle();
    expect(labels()).toEqual({ done: [], undone: [] });

    const forward = deferred();
    const redone = entryOf("redone", { redo: vi.fn(() => forward.promise) });
    act(() => result.current.push(redone));
    press("undo");
    await settle();
    press("redo");
    await settle();
    expect(redone.redo).toHaveBeenCalledTimes(1);
    act(() => result.current.clear());
    await act(async () => forward.resolve());
    await settle();
    expect(labels()).toEqual({ done: [], undone: [] });
  });
});
