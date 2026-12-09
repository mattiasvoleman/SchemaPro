import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { REQUIREMENT_PLACEMENTS_KEY } from "./requirement-placements";
import { WRITE_IN_KEY, fetchWriteInPreview, invalidateAfterWriteIn, writeIn, writeInKey, type WriteInAnswer } from "./placement-write-in";

/*
 * Skriv in förläggningarna (E4b), the web's half: the requests the preview and the write make, and what a write reads again. The gateway's answer is held to the shape of
 * src/requirement-placements/placement-write-in.service.ts (PlacementWriteInResult) by the contract test beside this one.
 */

const calls = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: { get: calls.get, post: calls.post },
}));

const ANSWER: WriteInAnswer = {
  academicYearId: "y-1",
  preview: true,
  lessonsWritten: 12,
  lessonsReplaced: 2,
  calendarLessonsRemoved: 0,
  postsWritten: 5,
  notWritten: [{ rowId: "r-1", requirementId: "q-1", reason: "NO_ROOM" }],
  safetyVersionId: null,
};

beforeEach(() => {
  calls.get.mockReset();
  calls.post.mockReset();
});

describe("what a write of the förläggningar would do, and the write", () => {
  it("asks the preview for the year, in the query the gateway reads (a GET that writes nothing)", async () => {
    calls.get.mockResolvedValue(ANSWER);

    await expect(fetchWriteInPreview("y 1/2")).resolves.toEqual(ANSWER);

    expect(calls.get).toHaveBeenCalledWith("/api/v1/placement-write-in?academicYearId=y%201%2F2");
    expect(calls.post).not.toHaveBeenCalled();
  });

  it("writes by a POST that names the year, and nothing else", async () => {
    calls.post.mockResolvedValue({ ...ANSWER, preview: false, safetyVersionId: "v-1" });

    const answer = await writeIn("y-1");

    expect(calls.post).toHaveBeenCalledWith("/api/v1/placement-write-in", { academicYearId: "y-1" });
    expect(answer.preview).toBe(false);
    expect(answer.safetyVersionId).toBe("v-1");
  });

  it("keeps a year's preview under a key of its own, below the prefix a write drops", () => {
    expect(writeInKey("y-1")).toEqual([...WRITE_IN_KEY, "y-1"]);
    expect(writeInKey("y-1").slice(0, WRITE_IN_KEY.length)).toEqual([...WRITE_IN_KEY]);
  });

  it("reads again after a write: the week's rows and board, the preview, the grundschema's lessons, the calendar and the versions (the restore point is one)", async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries").mockResolvedValue(undefined);

    await invalidateAfterWriteIn(client);

    const keys = invalidate.mock.calls.map(([filters]) => (filters as { queryKey: readonly unknown[] }).queryKey);
    expect(keys).toEqual(
      expect.arrayContaining([[...REQUIREMENT_PLACEMENTS_KEY], [...WRITE_IN_KEY], ["masterLessons"], ["calendarLessons"], ["scheduleVersions"]]),
    );
  });
});
