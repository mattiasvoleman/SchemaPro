import { describe, expect, it } from "vitest";
import type { TrayBrick } from "@/lib/board-tray";
import { bricksOfRound, planRounds } from "./fill-rounds";

/* The rounds of a fill over more than a proposal holds (E7c): year by year with the highest first, a class never cut unless it alone is over the cap. */

const brick = (group: string, nth: number): TrayBrick => ({
  postId: `post-${group}`,
  nth,
  partKey: "part",
  lessonId: null,
  studentGroupId: group,
  subjectId: "s1",
  teacherId: "t1",
  coTeacherId: null,
  minutes: 60,
  recurrence: "ALL_WEEKS",
  startDate: null,
  endDate: null,
  blockId: null,
  cannotPlace: null,
  possibleTimes: null,
});
const bricksOf = (counts: Array<[group: string, count: number]>) => counts.flatMap(([group, count]) => Array.from({ length: count }, (_, index) => brick(group, index + 1)));
const groups = new Map([
  ["7b", { name: "7B", gradeLevel: 7 }],
  ["7a", { name: "7A", gradeLevel: 7 }],
  ["9a", { name: "9A", gradeLevel: 9 }],
  ["8a", { name: "8A", gradeLevel: 8 }],
  ["sp", { name: "Spanska", gradeLevel: null }],
]);

describe("planRounds", () => {
  it("takes the years highest first, the classes of a year by name, groups with no year last, and never two years in one round", () => {
    const rounds = planRounds(bricksOf([["7b", 5], ["sp", 2], ["7a", 6], ["9a", 4], ["8a", 3]]), groups, 80);
    expect(rounds).toEqual([
      { grade: 9, groupIds: ["9a"], count: 4 },
      { grade: 8, groupIds: ["8a"], count: 3 },
      { grade: 7, groupIds: ["7a", "7b"], count: 11 },
      { grade: null, groupIds: ["sp"], count: 2 },
    ]);
  });

  it("fills a round up to the cap and not past it: classes that fit together go together, one brick more starts a new round", () => {
    expect(planRounds(bricksOf([["7a", 6], ["7b", 4]]), groups, 10)).toEqual([{ grade: 7, groupIds: ["7a", "7b"], count: 10 }]);
    expect(planRounds(bricksOf([["7a", 6], ["7b", 5]]), groups, 10)).toEqual([
      { grade: 7, groupIds: ["7a"], count: 6 },
      { grade: 7, groupIds: ["7b"], count: 5 },
    ]);
  });

  it("gives a class that alone is over the cap rounds of its own, and goes on after it", () => {
    expect(planRounds(bricksOf([["7a", 23], ["7b", 4]]), groups, 10)).toEqual([
      { grade: 7, groupIds: ["7a"], count: 10 },
      { grade: 7, groupIds: ["7a"], count: 10 },
      { grade: 7, groupIds: ["7a"], count: 3 },
      { grade: 7, groupIds: ["7b"], count: 4 },
    ]);
  });

  it("has no round for no brick, and a group the page does not know of is one with no year", () => {
    expect(planRounds([], groups, 80)).toEqual([]);
    expect(planRounds(bricksOf([["gone", 2], ["7a", 1]]), groups, 80)).toEqual([
      { grade: 7, groupIds: ["7a"], count: 1 },
      { grade: null, groupIds: ["gone"], count: 2 },
    ]);
  });
});

describe("bricksOfRound", () => {
  it("asks the bricks of the round's classes as the tray has them now, never more than a proposal holds", () => {
    const tray = bricksOf([["9a", 3], ["7a", 12], ["7b", 2]]);
    const round = { grade: 7, groupIds: ["7a", "7b"], count: 14 };
    expect(bricksOfRound(round, tray, 80).map((entry) => entry.studentGroupId)).toEqual([...Array(12).fill("7a"), "7b", "7b"]);
    expect(bricksOfRound(round, tray, 10)).toHaveLength(10);
  });
});
