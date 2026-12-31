import { describe, expect, it } from "vitest";
import { HANDOVER_WRITES, isActive, weekdayInSentence, writtenMark } from "@/lib/teacher-handover";
import type { HandoverRunData, HandoverStatus } from "@/lib/teacher-handover-types";

/* What the page decides from a run without asking: what is going, what has changed since it was last read, and what else must be read again. */

describe("Överlämningens körning", () => {
  it.each<[HandoverStatus, boolean]>([
    ["PENDING", true],
    ["RUNNING", true],
    ["STOPPING", true],
    ["UNDOING", true],
    ["DONE", false],
    ["STOPPED", false],
    ["FAILED", false],
    ["UNDONE", false],
  ])("is going when it is %s: %s", (status, going) => {
    expect(isActive({ status })).toBe(going);
  });

  it("is another state when any of what it has written moves, a calendar row alone included", () => {
    const run = { id: "r", status: "RUNNING", done: 1, written: { posts: 1, lessons: 2, rows: 3, duties: 0, shifts: 0, classes: 0, exams: 0 } } as HandoverRunData;
    const marks = [
      run,
      { ...run, id: "s" },
      { ...run, status: "DONE" as const },
      { ...run, done: 2 },
      { ...run, written: { ...run.written, posts: 2 } },
      { ...run, written: { ...run.written, lessons: 3 } },
      { ...run, written: { ...run.written, rows: 4 } },
      { ...run, written: { ...run.written, duties: 1 } },
      { ...run, written: { ...run.written, shifts: 1 } },
      { ...run, written: { ...run.written, classes: 1 } },
      { ...run, written: { ...run.written, exams: 1 } },
    ].map(writtenMark);
    expect(new Set(marks).size).toBe(marks.length);
    expect(writtenMark(null)).toBe("");
  });

  it("leaves stale what a run writes, and what a publication, a day's lessons and a saved version are made of", () => {
    expect(HANDOVER_WRITES.map((key) => key[0]).sort()).toEqual(
      [
        "calendarLessons",
        "classTeacher",
        "classTeacherAdmin",
        "coverBoard",
        "dayLessons",
        "exams",
        "masterLessons",
        "publicationPreview",
        "publicationState",
        "publicationTimeline",
        "requirementPlacements",
        "requirementShares",
        "requirements",
        "scheduleVersions",
        "staffingLoad",
        "staffingSuggestions",
        "staffingUnstaffed",
        "supervisionRota",
        "supervisionWeek",
        "teacher-handover-history",
        "teacher-handover-upcoming",
        "teacherAbsenceLessons",
        "teacherDuties",
        "teacherLessons",
      ].sort(),
    );
  });

  it("writes a weekday small in a Swedish sentence and keeps the capital in English", () => {
    expect(weekdayInSentence("Fredag", "sv")).toBe("fredag");
    expect(weekdayInSentence("Friday", "en")).toBe("Friday");
  });
});
