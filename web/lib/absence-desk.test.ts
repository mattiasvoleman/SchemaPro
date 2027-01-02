import { describe, expect, it } from "vitest";
import { byClass, DAY_LIMIT, draftOf, isCapped, isUnanswered, lostReport, newDraft, pupilCount, reportBody, stillToReport, timesHold } from "@/lib/absence-desk";
import { ApiError } from "@/lib/api";
import { NETWORK_FAILURE } from "@/lib/network-failure";
import type { AbsenceReport } from "@/lib/types";

const report = (over: Partial<AbsenceReport> = {}): AbsenceReport => ({
  id: "r-1",
  studentId: "st-1",
  reportedById: "admin-1",
  date: "2026-10-14",
  startTime: null,
  endTime: null,
  type: "SICK",
  note: null,
  createdAt: "2026-10-14T05:00:00.000Z",
  ...over,
});
const draft = { ...newDraft("2026-10-14", "11:30") };

describe("who to suggest next", () => {
  const sibling = (id: string) => ({ id, firstName: id, lastName: "Ek", className: null });

  it("keeps those still offered, adds those found, each once, and drops whoever is reported", () => {
    const suggested = stillToReport([sibling("b"), sibling("c")], [sibling("a"), sibling("c"), sibling("d")], new Set(["a", "b"]));
    expect(suggested.map((one) => one.id)).toEqual(["c", "d"]);
  });
});

describe("what is sent", () => {
  it.each([
    ["the whole day", { part: "DAY" as const }, {}],
    ["comes later: absent from the start of the day", { part: "LATE" as const, to: "10:15" }, { startTime: "00:00", endTime: "10:15" }],
    ["goes home: absent to its end", { part: "LEAVES" as const }, { startTime: "11:30", endTime: "23:59" }],
    ["between two times", { part: "BETWEEN" as const, from: "09:00", to: "10:00" }, { startTime: "09:00", endTime: "10:00" }],
    ["several days, whole days whatever the part", { part: "LATE" as const, until: "2026-10-16" }, { endDate: "2026-10-16" }],
  ])("%s", (_case, change, times) => {
    expect(reportBody("st-1", { ...draft, ...change })).toEqual({ studentId: "st-1", date: "2026-10-14", type: "SICK", ...times });
  });

  it("holds the times back where the end is not after the start", () => {
    expect(timesHold({ ...draft, part: "BETWEEN", from: "10:00", to: "10:00" })).toBe(false);
    expect(timesHold({ ...draft, part: "LATE", to: "" })).toBe(false);
    expect(timesHold(draft)).toBe(true);
    // Several days are whole days: a part chosen before the last day was does not hold them back.
    expect(timesHold({ ...draft, until: "2999-01-01", part: "LATE", to: "" })).toBe(true);
  });

  it.each([
    [null, null],
    ["00:00:00", "10:00:00"],
    ["13:00:00", "23:59:00"],
    ["09:00:00", "10:00:00"],
  ])("opens a report from %s to %s as a draft that sends the same", (startTime, endTime) => {
    const sent = reportBody("st-1", draftOf(report({ startTime, endTime, note: "Feber" }), "11:30"));
    const clock = (value: string | null) => (value === null ? undefined : value.slice(0, 5));
    expect([("startTime" in sent && sent.startTime) || undefined, ("endTime" in sent && sent.endTime) || undefined, sent.note]).toEqual([clock(startTime), clock(endTime), "Feber"]);
  });
});

describe("a report that got no answer", () => {
  const sent = reportBody("st-1", draft);

  it("is told apart from a refusal of the gateway's own", () => {
    expect(isUnanswered(new TypeError("failed to fetch"))).toBe(true);
    expect(isUnanswered(new ApiError(0, "x", NETWORK_FAILURE))).toBe(true);
    expect(isUnanswered(new ApiError(500, "x"))).toBe(true);
    expect(isUnanswered(new ApiError(503, "x", "DATABASE_BUSY"))).toBe(false);
    expect(isUnanswered(new ApiError(409, "x"))).toBe(false);
  });

  it.each([
    ["one by me with the same type and times", [report()], "arrived"],
    ["another's", [report({ reportedById: "g-1" })], "notListed"],
    ["another type", [report({ type: "OTHER" })], "notListed"],
    ["part of the day", [report({ startTime: "09:00:00", endTime: "10:00:00" })], "notListed"],
    ["nothing", [], "notListed"],
  ])("is read off the list: %s", (_case, listed, became) => {
    expect(lostReport(new TypeError("x"), sent, "admin-1", listed as AbsenceReport[])).toBe(became);
  });

  it("is unknown where the list cannot be read, or a server on the way gave up waiting", () => {
    expect(lostReport(new TypeError("x"), sent, "admin-1", null)).toBe("unknown");
    expect(lostReport(new ApiError(504, "x"), sent, "admin-1", [])).toBe("unknown");
    expect(lostReport(new ApiError(504, "x"), sent, "admin-1", [report()])).toBe("arrived");
  });
});

describe("the day's list", () => {
  it("is taken to be cut off when it is as long as the gateway answers", () => {
    const rows = (count: number) => Array.from({ length: count }) as never[];
    expect([isCapped(rows(DAY_LIMIT - 1)), isCapped(rows(DAY_LIMIT))]).toEqual([false, true]);
  });

  const of = (id: string, first: string, last: string, className: string | null) =>
    report({ id, studentId: first, pupil: { firstName: first, lastName: last, className, protectedIdentity: false } });
  const rows = [of("1", "Örjan", "Ek", "7B"), of("2", "Anna", "Öman", "7B"), of("3", "Bo", "Ek", "10A"), of("4", "Cim", "Al", null), of("5", "Dag", "Al", "7B")];

  it("is in classes in number order, each by surname in Swedish order, no class last", () => {
    expect(byClass(rows, "").map((group) => [group.className, group.rows.map((row) => row.id)])).toEqual([
      ["7B", ["5", "1", "2"]],
      ["10A", ["3"]],
      [null, ["4"]],
    ]);
  });

  it("narrows by name or class", () => {
    expect(byClass(rows, " ÖMAN ").flatMap((group) => group.rows.map((row) => row.id))).toEqual(["2"]);
    expect(byClass(rows, "10a").flatMap((group) => group.rows.map((row) => row.id))).toEqual(["3"]);
  });

  it("counts pupils, not reports", () => {
    expect(pupilCount([...rows, of("6", "Bo", "Ek", "10A")])).toBe(5);
  });
});
