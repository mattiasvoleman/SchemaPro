import { describe, expect, it } from "vitest";
import { groupLabel, groupsOfYear, homeClassOptions, laterYearIds, nextYearOf } from "@/lib/year-scope";
import type { StudentGroup } from "@/lib/types";

const years = [
  { id: "y26", name: "2026/27" },
  { id: "y27", name: "2027/28" },
];

/** The two years between a rollover and the activation: "8A" twice. */
const groups: StudentGroup[] = [
  { id: "g26-7a", academicYearId: "y26", name: "7A", kind: "CLASS", gradeLevel: 7 },
  { id: "g26-8a", academicYearId: "y26", name: "8A", kind: "CLASS", gradeLevel: 8 },
  { id: "g26-ma7", academicYearId: "y26", name: "Ma7", kind: "TEACHING_GROUP", gradeLevel: 7 },
  { id: "g27-8a", academicYearId: "y27", name: "8A", kind: "CLASS", gradeLevel: 8 },
  { id: "g27-9a", academicYearId: "y27", name: "9A", kind: "CLASS", gradeLevel: 9 },
];

describe("groupsOfYear", () => {
  it("keeps one year's groups and nothing while the year is unknown", () => {
    expect(groupsOfYear(groups, "y27").map((group) => group.id)).toEqual(["g27-8a", "g27-9a"]);
    expect(groupsOfYear(groups, null)).toEqual([]);
    expect(groupsOfYear(undefined, "y27")).toEqual([]);
  });
});

describe("homeClassOptions", () => {
  it("offers the active year's classes only — one 8A, and no teaching group", () => {
    expect(homeClassOptions(groups, years, "y26", null)).toEqual([
      { id: "g26-7a", label: "7A" },
      { id: "g26-8a", label: "8A" },
    ]);
  });

  it("keeps a pupil's class from another year, named with its year", () => {
    // After activation of 2027/28, a pupil the move missed still sits in
    // 2026/27's 8A: shown, and told apart from 2027/28's 8A.
    expect(homeClassOptions(groups, years, "y27", "g26-8a")).toEqual([
      { id: "g26-8a", label: "8A (2026/27)" },
      { id: "g27-8a", label: "8A" },
      { id: "g27-9a", label: "9A" },
    ]);
  });

  it("keeps a teaching group someone made a pupil's home, without a year label in its own year", () => {
    expect(homeClassOptions(groups, years, "y26", "g26-ma7")[0]).toEqual({ id: "g26-ma7", label: "Ma7" });
  });

  it("does not invent an option for a class it cannot see", () => {
    expect(homeClassOptions(groups, years, "y26", "gone")).toHaveLength(2);
  });

  const dated = [
    { ...years[0]!, startDate: "2026-08-17", predecessorId: null },
    { ...years[1]!, startDate: "2027-08-16", predecessorId: "y26" },
  ];

  it("offers the following year's classes, named with it, to a pupil with no class this year", () => {
    expect(homeClassOptions(groups, dated, "y26", null).map((option) => option.label)).toEqual(["7A", "8A", "8A (2027/28)", "9A (2027/28)"]);
    // Placed there already: the other classes of that year, and this year's.
    expect(homeClassOptions(groups, dated, "y26", "g27-9a").map((option) => option.label)).toEqual(["7A", "8A", "8A (2027/28)", "9A (2027/28)"]);
  });

  it("offers a pupil in a class this year no class of the following one: the year change moves them", () => {
    expect(homeClassOptions(groups, dated, "y26", "g26-8a").map((option) => option.label)).toEqual(["7A", "8A"]);
  });
});

describe("the following year", () => {
  const dated = [
    { id: "y25", name: "2025/26", startDate: "2025-08-18", predecessorId: null },
    { id: "y26", name: "2026/27", startDate: "2026-08-17", predecessorId: "y25" },
    { id: "y28", name: "2028/29", startDate: "2028-08-14", predecessorId: null },
    { id: "y27", name: "2027/28", startDate: "2027-08-16", predecessorId: null },
  ];

  it("is the successor, or the first that starts after the active one", () => {
    expect(nextYearOf(dated, "y26")?.id).toBe("y27");
    expect(nextYearOf([...dated, { id: "succ", name: "x", startDate: "2029-08-14", predecessorId: "y26" }], "y26")?.id).toBe("succ");
    expect(nextYearOf(dated, null)).toBeUndefined();
    expect(nextYearOf(dated, "y28")).toBeUndefined();
  });

  it("is one of the later years, which the past ones are not", () => {
    expect([...laterYearIds(dated, "y26")].sort()).toEqual(["y27", "y28"]);
    expect([...laterYearIds(dated, null)]).toEqual([]);
  });
});

describe("groupLabel", () => {
  it("names the year of any group but the active year's", () => {
    expect(groupLabel(groups[1]!, years, "y26")).toBe("8A");
    expect(groupLabel(groups[3]!, years, "y26")).toBe("8A (2027/28)");
    // With no active year, every group says which year it is in.
    expect(groupLabel(groups[1]!, years, null)).toBe("8A (2026/27)");
  });

  it("falls back to the bare name for a year it cannot see", () => {
    expect(groupLabel({ name: "6B", academicYearId: "hidden" }, years, "y26")).toBe("6B");
  });
});
