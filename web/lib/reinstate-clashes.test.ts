import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { askBeforeReinstating, REINSTATE_WAIT_MS, sayReinstatedClashes, sayUnshownStops } from "@/lib/reinstate-clashes";

const toast = vi.hoisted(() => ({ warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const t = ((key: string, values?: { count?: number }) => (values?.count === undefined ? key : `${key}:${values.count}`)) as never;
const ids = (count: number) => Array.from({ length: count }, (_, i) => `l-${i}`);

describe("what a reinstated lesson meets", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    toast.warning.mockClear();
  });

  it("asks for many lessons a few at a time, and says them in one message", async () => {
    const post = vi.spyOn(api, "post").mockImplementation((async (_path: string, body: { lessonIds: string[] }) =>
      body.lessonIds.map((lessonId) => ({ lessonId, status: "SCHEDULED", stops: [{ kind: "ROOM" }] }))) as never);
    await sayReinstatedClashes(t, ids(60), (lessonId) => lessonId);
    expect(post.mock.calls.map(([, body]) => (body as { lessonIds: string[] }).lessonIds.length)).toEqual([25, 25, 10]);
    expect((post.mock.calls[2][1] as { lessonIds: string[] }).lessonIds[0]).toBe("l-50");
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast.warning.mock.calls[0][0]).toBe("reinstate.saidMany:60");
  });

  it("asks nothing for no lesson, and says that it could not see when the question fails", async () => {
    const post = vi.spyOn(api, "post").mockRejectedValue(new Error("offline"));
    await sayReinstatedClashes(t, [], (lessonId) => lessonId);
    expect(post).not.toHaveBeenCalled();
    await sayReinstatedClashes(t, ["l-1"], (lessonId) => lessonId);
    expect(toast.warning.mock.calls.map(([title]) => title)).toEqual(["reinstate.unknown:1"]);
    expect(await askBeforeReinstating("l-1")).toBeNull();
  });

  it("keeps the answers that came when one call fails, and says how many lessons were not seen", async () => {
    vi.spyOn(api, "post").mockImplementation((async (_path: string, body: { lessonIds: string[] }) => {
      if (body.lessonIds[0] === "l-25") throw new Error("409");
      return body.lessonIds.map((lessonId) => ({ lessonId, status: "SCHEDULED", stops: [{ kind: "ROOM" }] }));
    }) as never);
    await sayReinstatedClashes(t, ids(60), (lessonId) => lessonId);
    expect(toast.warning.mock.calls.map(([title]) => title)).toEqual(["reinstate.saidMany:35", "reinstate.unknown:25"]);
  });

  it("takes the stops of the lesson asked about, and of no other", async () => {
    const post = vi.spyOn(api, "post").mockResolvedValue([{ lessonId: "l-2", status: "CANCELLED", stops: [{ kind: "ROOM" }] }] as never);
    expect(await askBeforeReinstating("l-1")).toEqual({ stops: [], teacherAway: false });
    expect(await askBeforeReinstating("l-2")).toEqual({ stops: [{ kind: "ROOM" }], teacherAway: false });
    // Before it reinstates, the page asks for a lesson with only an absent teacher too; after an undo, the board does not.
    expect(post).toHaveBeenLastCalledWith("/api/v1/calendar-lessons/standing-stops?open=1", { lessonIds: ["l-2"] }, expect.anything());
    await sayReinstatedClashes(t, ["l-2"], (lessonId) => lessonId);
    expect(post).toHaveBeenLastCalledWith("/api/v1/calendar-lessons/standing-stops", { lessonIds: ["l-2"] }, undefined);
  });

  it("says that the lesson's teacher is away then, also with nothing against it", async () => {
    vi.spyOn(api, "post").mockResolvedValue([{ lessonId: "l-1", status: "CANCELLED", stops: [], open: true }] as never);
    expect(await askBeforeReinstating("l-1")).toEqual({ stops: [], teacherAway: true });
  });

  it("does not hold Återinsätt on an answer that does not come", async () => {
    const waited = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(waited.signal);
    vi.spyOn(api, "post").mockImplementation(((_path: string, _body: unknown, signal?: AbortSignal) =>
      new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("too slow"))))) as never);
    const asked = askBeforeReinstating("l-1");
    expect(timeout).toHaveBeenCalledWith(REINSTATE_WAIT_MS);
    waited.abort();
    expect(await asked).toBeNull();
  });

  it("says a stop of a kind that was shown when it is another lesson that now stands there", () => {
    const busy = (className: string) => ({ kind: "TEACHER", other: { className, subjectName: "Ma", date: "2026-10-12", start: "08:00", end: "09:00" } }) as never;
    expect(sayUnshownStops(t, [busy("7B")], [busy("7A")])).toBe(true);
  });

  it("says nothing when every answered stop has been shown", () => {
    expect(sayUnshownStops(t, [{ kind: "ROOM" }], [{ kind: "ROOM" }, { kind: "TEACHER" }])).toBe(false);
    expect(sayUnshownStops(t, [], [])).toBe(false);
    expect(toast.warning).not.toHaveBeenCalled();
  });
});
