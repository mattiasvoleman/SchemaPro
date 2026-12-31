import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { REINSTATE_WAIT_MS, sayReinstatedClashes, sayUnshownStops, stopsBeforeReinstating } from "@/lib/reinstate-clashes";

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

  it("asks nothing for no lesson, and says nothing when the question fails", async () => {
    const post = vi.spyOn(api, "post").mockRejectedValue(new Error("offline"));
    await sayReinstatedClashes(t, [], (lessonId) => lessonId);
    expect(post).not.toHaveBeenCalled();
    await sayReinstatedClashes(t, ["l-1"], (lessonId) => lessonId);
    expect(toast.warning).not.toHaveBeenCalled();
    expect(await stopsBeforeReinstating("l-1")).toEqual([]);
  });

  it("takes the stops of the lesson asked about, and of no other", async () => {
    vi.spyOn(api, "post").mockResolvedValue([{ lessonId: "l-2", status: "CANCELLED", stops: [{ kind: "ROOM" }] }] as never);
    expect(await stopsBeforeReinstating("l-1")).toEqual([]);
    expect(await stopsBeforeReinstating("l-2")).toEqual([{ kind: "ROOM" }]);
  });

  it("does not hold Återinsätt on an answer that does not come", async () => {
    const waited = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(waited.signal);
    vi.spyOn(api, "post").mockImplementation(((_path: string, _body: unknown, signal?: AbortSignal) =>
      new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("too slow"))))) as never);
    const asked = stopsBeforeReinstating("l-1");
    expect(timeout).toHaveBeenCalledWith(REINSTATE_WAIT_MS);
    waited.abort();
    expect(await asked).toEqual([]);
  });

  it("says nothing when every answered stop has been shown", () => {
    expect(sayUnshownStops(t, [{ kind: "ROOM" }], [{ kind: "ROOM" }, { kind: "TEACHER" }])).toBe(false);
    expect(sayUnshownStops(t, [], [])).toBe(false);
    expect(toast.warning).not.toHaveBeenCalled();
  });
});
