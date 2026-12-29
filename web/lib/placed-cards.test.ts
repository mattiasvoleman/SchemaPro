import { describe, expect, it } from "vitest";
import type { TrayPlaced } from "@/lib/board-tray";
import type { RosterIndex } from "@/lib/lesson-audience";
import { placedCardsOf, type PlacedView } from "./placed-cards";
import { placedOn } from "./placed-store";

/*
 * WHICH FÖRLÄGGNINGAR THE BOARD DRAWS AND WHAT THEY ARE CALLED (L2e): the rows the board's filters and its week would show as lessons.
 */

const row = (over: Partial<TrayPlaced> = {}): TrayPlaced => ({
  id: "row:1",
  postId: "p1",
  blockId: null,
  studentGroupId: "g7a",
  subjectId: "ma",
  teacherId: "t1",
  coTeacherId: null,
  roomId: "r1",
  dayOfWeek: 1,
  startMinutes: 480,
  endMinutes: 540,
  recurrence: "ALL_WEEKS",
  startDate: null,
  endDate: null,
  moved: false,
  ...over,
});

const index = (members: Record<string, string[]>): RosterIndex => ({ membersOf: new Map(Object.entries(members).map(([id, pupils]) => [id, new Set(pupils)])) });

const view = (over: Partial<PlacedView> = {}): PlacedView => ({
  groupById: new Map([["g7a", { name: "7A" }], ["g7b", { name: "7B" }], ["sp", { name: "Sp7" }]]),
  subjectById: new Map([["ma", { name: "Matematik" }]]),
  teacherById: new Map([["t1", { firstName: "Anna", lastName: "Ek" }], ["t2", { firstName: "Bo", lastName: "Lind" }]]),
  roomName: (id) => (id === "r1" ? "A101" : null),
  rosterIndex: index({ g7a: ["e1", "e2"], g7b: ["e3"], sp: ["e2", "e3"] }),
  groups: [],
  teachers: [],
  rooms: [],
  ...over,
});

const ids = (rows: TrayPlaced[], over: Partial<PlacedView>) => placedCardsOf(rows, view(over), "y1").map((card) => card.id);

describe("placedCardsOf", () => {
  it("names the card and links to its förläggning", () => {
    expect(placedCardsOf([row({ coTeacherId: "t2", blockId: "b1", moved: true, endDate: "2026-12-18" })], view(), "y1")).toEqual([
      {
        id: "row:1",
        dayOfWeek: 1,
        startMinutes: 480,
        endMinutes: 540,
        studentGroupId: "g7a",
        teacherIds: ["t1", "t2"],
        roomId: "r1",
        label: "Matematik 7A",
        teachers: "Anna Ek, Bo Lind",
        room: "A101",
        recurrence: "ALL_WEEKS",
        dated: true,
        moved: true,
        href: "/admin/placements?year=y1&post=p1&day=1&start=08%3A00&block=b1",
      },
    ]);
  });

  it("has no room where Generera chooses it, and none of no rows", () => {
    expect(placedCardsOf([row({ roomId: null, teacherId: null })], view(), "y1")[0]).toMatchObject({ room: null, roomId: null, teachers: null, teacherIds: [] });
    expect(placedCardsOf(undefined, view(), "y1")).toEqual([]);
  });

  it("shows a class the rows that hold its pupils, a teaching group's too", () => {
    const rows = [row(), row({ id: "row:2", studentGroupId: "sp" }), row({ id: "row:3", studentGroupId: "g7b" })];
    expect(ids(rows, { groups: ["g7a"] })).toEqual(["row:1", "row:2"]);
    expect(ids(rows, { groups: ["g7a", "g7b"] })).toEqual(["row:1", "row:2", "row:3"]);
  });

  it("keeps the rows of the chosen teachers, the medlärare's too, of the chosen rooms and of the week shown", () => {
    const rows = [row(), row({ id: "row:2", teacherId: "t2", coTeacherId: "t1", roomId: "r2" }), row({ id: "row:3", teacherId: "t2", roomId: null, recurrence: "ODD_WEEKS" })];
    expect(ids(rows, { teachers: ["t1"] })).toEqual(["row:1", "row:2"]);
    expect(ids(rows, { rooms: ["r2"] })).toEqual(["row:2"]);
    expect(ids(rows, { runs: (entry) => entry.recurrence === "ODD_WEEKS" })).toEqual(["row:3"]);
  });
});

describe("placedOn", () => {
  const cards = placedCardsOf([row(), row({ id: "row:2", studentGroupId: "g7b", teacherId: "t2", coTeacherId: "t1", roomId: "r2" }), row({ id: "row:3", studentGroupId: "sp", teacherId: null, roomId: null })], view(), "y1");
  const on = (of: "none" | "teacher" | "room" | "group", id: string) => placedOn(cards, of, id)?.map((card) => card.id);

  it("gives each board of the views its own cards, and the board of no teacher or no room those that have none", () => {
    expect(on("none", "x")).toEqual(["row:1", "row:2", "row:3"]);
    expect(on("group", "g7b")).toEqual(["row:2"]);
    expect(on("teacher", "t1")).toEqual(["row:1", "row:2"]);
    expect(on("teacher", "__none__")).toEqual(["row:3"]);
    expect(on("room", "r1")).toEqual(["row:1"]);
    expect(on("room", "__none__")).toEqual(["row:3"]);
    expect(placedOn(null, "group", "g7a")).toBeUndefined();
  });
});
