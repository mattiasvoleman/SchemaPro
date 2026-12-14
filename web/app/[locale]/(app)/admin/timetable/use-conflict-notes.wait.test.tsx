import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConflictHit } from "@/lib/conflicts";
import type { MasterLesson } from "@/lib/types";

/**
 * K2d: the cards' notes are the refusal's sentence, which is said from the table of codes: the hook gives its notes when the table has come with the rows' module, and not before,
 * so that a card is never given an empty note by a table that was a moment late. use-conflict-notes.test.tsx has the table at once (vitest.setup.ts asks for it).
 */
const lesson = (id: string, groupId: string, subjectId: string): MasterLesson =>
  ({ id, academicYearId: "y", subjectId, studentGroupId: groupId, teacherId: "anna", coTeacherId: null, roomId: null, dayOfWeek: 1, startTime: "08:00:00", endTime: "09:00:00", isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [] }) as MasterLesson;
const tCommon = ((key: string) => key) as never;
const A = lesson("a", "7a", "ma");
const B = lesson("b", "8b", "kemi");
const clash = (other: string): ConflictHit[] => [{ kind: "TEACHER", otherLessonId: other, message: "x" } as ConflictHit];

describe("useConflictNotes and the table of codes (K2d)", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.doUnmock("@/lib/problem-codes");
  });

  it("gives its notes when the table has come, and nothing before", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.doMock("@/lib/problem-codes", async () => {
      await held;
      return vi.importActual("@/lib/problem-codes");
    });
    const { useConflictNotes } = await import("./use-conflict-notes");
    const inputs = {
      conflictMap: new Map([["a", clash("b")], ["b", clash("a")]]),
      lessonById: new Map([A, B].map((l) => [l.id, l])),
      groupById: new Map([["7a", { name: "7A" }], ["8b", { name: "8B" }]]),
      subjectById: new Map([["ma", { name: "Matematik" }], ["kemi", { name: "Kemi" }]]),
      constraints: [],
      gradeSpanOf: undefined,
      roomLock: "ROOM-LOCK",
      tCommon,
    };
    const { result } = renderHook(() => useConflictNotes(inputs));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(result.current).toBeUndefined();
    release();
    await waitFor(() => expect(result.current).toBeDefined());
    expect(result.current!.get("a")).toMatch(/^codes\.MASTER_LESSON_REFUSED$/);
  });
});
