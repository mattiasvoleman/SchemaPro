// What Ctrl+Z takes back is the newest thing BEGUN before it was pressed (g587). The write that is under way is that only when nothing newer has been begun: a newer write that
// has been answered already, or a step handed in with `push`, is the one a person pressed Ctrl+Z after. And a write of a history that has since been cleared is no write of this one.

import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useScheduleHistory, WriteUnanswered, type HistoryEntry } from "./use-schedule-history";

const entryOf = (label: string): HistoryEntry => ({ label, undo: vi.fn(async () => {}), redo: vi.fn(async () => {}) });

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
  const labels = () => ({ done: result.current.steps().done.map((entry) => entry.label), undone: result.current.steps().undone.map((entry) => entry.label) });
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
    return { written, answer: () => act(async () => answer.resolve()), refuse: () => act(async () => answer.reject(new Error("refused"))) };
  };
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

describe("an undo pressed while an older write is still under way and a newer one has been answered", () => {
  it("takes back the newer one, which is what the person did last, and leaves the older alone", async () => {
    const { labels, send, press, settle } = setUp();
    const slow = entryOf("slow");
    const fast = entryOf("fast");
    const writes = [send(slow), send(fast)];
    await writes[1].answer();
    const undo = press("undo");
    await settle();
    // It waits for the older write all the same (the redo of what it takes back must not be ended by that write's step).
    expect(undo.entry).toBeUndefined();
    await writes[0].answer();
    await settle();
    expect(undo.entry).toBe(fast);
    expect(slow.undo).not.toHaveBeenCalled();
    expect(labels()).toEqual({ done: ["slow"], undone: ["fast"] });
  });

  it("takes back the newer one also when the older write is refused, and not nothing", async () => {
    const { labels, send, press, settle } = setUp();
    const fast = entryOf("fast");
    const writes = [send(entryOf("slow")), send(fast)];
    await writes[1].answer();
    const undo = press("undo");
    await writes[0].refuse();
    await settle();
    expect(undo.entry).toBe(fast);
    expect(labels()).toEqual({ done: [], undone: ["fast"] });
  });

  it("takes back a step that was handed in after the write began, which is the newer", async () => {
    const { result, labels, send, press, settle } = setUp();
    const write = entryOf("write");
    const pushed = entryOf("pushed");
    const sent = send(write);
    act(() => result.current.push(pushed));
    const undo = press("undo");
    await sent.answer();
    await settle();
    expect(undo.entry).toBe(pushed);
    expect(write.undo).not.toHaveBeenCalled();
    expect(labels()).toEqual({ done: ["write"], undone: ["pushed"] });
  });

  it("still takes back the write that is under way when it is the newest begun", async () => {
    const { labels, send, press, settle } = setUp();
    const older = entryOf("older");
    const newest = entryOf("newest");
    const writes = [send(older), send(newest)];
    await writes[0].answer();
    const undo = press("undo");
    await writes[1].answer();
    await settle();
    expect(undo.entry).toBe(newest);
    expect(labels()).toEqual({ done: ["older"], undone: ["newest"] });
  });
});

describe("a write of a history that has been cleared", () => {
  it("does not hold up an undo of the new history's steps, which it has nothing to do with", async () => {
    const { result, labels, send, press, settle } = setUp();
    const stale = send(entryOf("stale"));
    const fresh = entryOf("fresh");
    act(() => {
      result.current.clear();
      result.current.push(fresh);
    });
    const undo = press("undo");
    await settle();
    expect(undo.entry).toBe(fresh);
    expect(labels()).toEqual({ done: [], undone: ["fresh"] });
    await stale.answer();
  });

  it("is no step to undo: the button is off while it is under way, and an undo of it is of nothing", async () => {
    const { result, send, press, settle } = setUp();
    const stale = send(entryOf("stale"));
    expect(result.current.canUndo).toBe(true);
    act(() => result.current.clear());
    expect(result.current.canUndo).toBe(false);
    const undo = press("undo");
    await settle();
    expect(undo.entry).toBeNull();
    await stale.answer();
    expect(result.current.canUndo).toBe(false);
  });
});

describe("a step of a history that has been cleared, refused for good while it was being undone", () => {
  it("is no loss of the new history: the list does not say that it is cut", async () => {
    const { result, press, settle } = setUp();
    const back = deferred();
    const old: HistoryEntry = { ...entryOf("old"), undo: vi.fn(() => back.promise), refusedUndo: () => true };
    act(() => result.current.push(old));
    const undo = press("undo");
    act(() => result.current.clear());
    await act(async () => back.reject(new Error("refused")));
    await settle();
    expect(undo.error).toBeInstanceOf(Error);
    expect(result.current.steps().lost).toBe(0);
  });
});

describe("a write that is never answered (a link that has died without saying so)", () => {
  afterEach(() => vi.useRealTimers());
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  it("holds an undo for half a minute and no longer: nothing is taken back, and not the step before it, which is said, and the next press is heard", async () => {
    vi.useFakeTimers();
    const { result, labels, send, press } = setUp();
    const older = entryOf("older");
    act(() => result.current.push(older));
    const write = send(entryOf("write"));
    const undo = press("undo");
    await pass(29_900);
    expect(undo).toEqual({ entry: undefined });
    expect(result.current.working).toBe("undo");
    await pass(200);
    expect(undo.entry).toBeUndefined();
    expect(undo.error).toBeInstanceOf(WriteUnanswered);
    expect(result.current.working).toBeNull();
    expect(older.undo).not.toHaveBeenCalled();

    // Not shut: the next undo waits again, and takes the write back when its answer comes after all.
    const again = press("undo");
    await write.answer();
    await pass(0);
    expect(again.entry?.label).toBe("write");
    expect(older.undo).not.toHaveBeenCalled();
    expect(labels()).toEqual({ done: ["older"], undone: ["write"] });
  });

  it("does not keep a newer step from being taken back once the half minute has passed", async () => {
    vi.useFakeTimers();
    const { labels, send, press } = setUp();
    send(entryOf("dead"));
    const newer = entryOf("newer");
    await send(newer).answer();
    const undo = press("undo");
    await pass(29_900);
    expect(newer.undo).not.toHaveBeenCalled();
    await pass(200);
    expect(undo.entry).toBe(newer);
    expect(labels()).toEqual({ done: [], undone: ["newer"] });
  });

  it("says nothing of its own when the write it was pressed for was refused, though an older one has no answer: the refusal has been told", async () => {
    vi.useFakeTimers();
    const { labels, send, press } = setUp();
    send(entryOf("dead"));
    const refused = send(entryOf("refused"));
    const undo = press("undo");
    await refused.refuse();
    await pass(30_100);
    expect(undo).toEqual({ entry: null });
    expect(labels()).toEqual({ done: [], undone: [] });
  });

  it("says nothing of a history that was cleared meanwhile, of an undo or of a redo", async () => {
    vi.useFakeTimers();
    const { result, send, press } = setUp();
    send(entryOf("dead"));
    const undo = press("undo");
    act(() => result.current.clear());
    await pass(30_100);
    expect(undo).toEqual({ entry: null });

    act(() => result.current.push(entryOf("undone")));
    press("undo");
    await pass(0);
    send(entryOf("dead too"));
    const redo = press("redo");
    act(() => result.current.clear());
    await pass(30_100);
    expect(redo).toEqual({ entry: null });
  });

  it("holds a redo as long, and redoes nothing over a write that can still land", async () => {
    vi.useFakeTimers();
    const { result, labels, send, press } = setUp();
    const undone = entryOf("undone");
    act(() => result.current.push(undone));
    press("undo");
    await pass(0);
    const write = send(entryOf("write"));
    const redo = press("redo");
    expect(result.current.working).toBe("redo");
    await pass(30_100);
    expect(redo.entry).toBeUndefined();
    expect(redo.error).toBeInstanceOf(WriteUnanswered);
    expect(result.current.working).toBeNull();
    expect(undone.redo).not.toHaveBeenCalled();
    expect(labels()).toEqual({ done: [], undone: ["undone"] });
    await write.answer();
    expect(labels()).toEqual({ done: ["write"], undone: [] });
  });

  it("leaves no timer behind when the answer comes in time", async () => {
    vi.useFakeTimers();
    const { send, press } = setUp();
    const write = send(entryOf("write"));
    const undo = press("undo");
    await pass(0);
    expect(vi.getTimerCount()).toBe(1);
    await write.answer();
    await pass(0);
    expect(undo.entry?.label).toBe("write");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("what is under way, which the buttons say", () => {
  it("is the undo while it waits for a write and while it is being taken back, and nothing once it is done", async () => {
    const { result, send, press, settle } = setUp();
    const back = deferred();
    const write = send({ ...entryOf("write"), undo: vi.fn(() => back.promise) });
    expect(result.current.working).toBeNull();
    press("undo");
    expect(result.current.working).toBe("undo");
    await write.answer();
    expect(result.current.working).toBe("undo");
    await act(async () => back.resolve());
    await settle();
    expect(result.current.working).toBeNull();
  });

  it("is the redo while it is being done, also when it fails, and a press meanwhile does not change it", async () => {
    const { result, press, settle } = setUp();
    const again = deferred();
    act(() => result.current.push({ ...entryOf("step"), redo: vi.fn(() => again.promise) }));
    press("undo");
    await settle();
    expect(result.current.working).toBeNull();
    const redo = press("redo");
    expect(result.current.working).toBe("redo");
    const undo = press("undo");
    await settle();
    expect(undo).toEqual({ entry: null });
    expect(result.current.working).toBe("redo");
    await act(async () => again.reject(new Error("no")));
    await settle();
    expect(redo.error).toBeInstanceOf(Error);
    expect(result.current.working).toBeNull();
  });

  it("is the undo, and stays it, when a redo is pressed meanwhile: the redo is ignored, as an undo is while a redo is under way (g596)", async () => {
    const { result, labels, press, settle } = setUp();
    const back = deferred();
    const first = { ...entryOf("first"), undo: vi.fn(() => back.promise) };
    const second = entryOf("second");
    act(() => result.current.push(first));
    act(() => result.current.push(second));
    // The second is undone, so that there is something to do again; the first is then being taken back, which takes its time.
    press("undo");
    await settle();
    expect(labels()).toEqual({ done: ["first"], undone: ["second"] });
    const undo = press("undo");
    expect(result.current.working).toBe("undo");

    const redo = press("redo");
    await settle();
    expect(redo).toEqual({ entry: null });
    expect(second.redo).not.toHaveBeenCalled();
    expect(result.current.working).toBe("undo");

    await act(async () => back.resolve());
    await settle();
    expect(undo.entry).toBe(first);
    expect(result.current.working).toBeNull();
    // Nothing was lost by the press that was ignored: the step that was undone first can still be done again, and the second press is the one that does it.
    const again = press("redo");
    await settle();
    expect(again.entry).toBe(first);
    expect(result.current.working).toBeNull();
  });

  it("is the redo until every write under way has been answered, not only the first of them (g596)", async () => {
    const { result, send, press, settle } = setUp();
    const undone = entryOf("undone");
    act(() => result.current.push(undone));
    press("undo");
    await settle();
    // Two changes that end in no step (a refusal, a change that changed nothing): they leave the redo of what was undone as it was.
    const first = send(null);
    const second = send(null);
    const redo = press("redo");
    expect(result.current.working).toBe("redo");
    await first.answer();
    await settle();
    expect(redo.entry).toBeUndefined();
    expect(undone.redo).not.toHaveBeenCalled();
    expect(result.current.working).toBe("redo");
    await second.answer();
    await settle();
    expect(redo.entry).toBe(undone);
    expect(result.current.working).toBeNull();
  });

  it("is nothing when there is nothing to undo or to redo", async () => {
    const { result, press, settle } = setUp();
    press("undo");
    expect(result.current.working).toBeNull();
    press("redo");
    expect(result.current.working).toBeNull();
    await settle();
  });
});
