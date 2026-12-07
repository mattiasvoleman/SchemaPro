import { describe, expect, it } from "vitest";
import type { MasterLesson } from "@/lib/types";
import { besideBoards, groupIdsOf, type BesideNames } from "./beside-model";

/*
 * VYN BREDVID (E8): which weeks a lesson brings with it. Pure: the component draws what this says.
 */

const lesson = (id: string, over: Partial<MasterLesson> = {}): MasterLesson =>
  ({
    id,
    academicYearId: "y1",
    subjectId: "ma",
    studentGroupId: "g7a",
    teacherId: "t-anna",
    coTeacherId: null,
    roomId: "r1",
    dayOfWeek: 1,
    startTime: "08:00:00",
    endTime: "09:00:00",
    isLocked: false,
    isParked: false,
    recurrence: "ALL_WEEKS",
    startDate: null,
    endDate: null,
    extraGroupIds: [],
    studentIds: [],
    ...over,
  }) as MasterLesson;

const names: BesideNames = {
  group: (id) => ({ g7a: "7A", g7b: "7B", g8a: "8A" })[id],
  teacher: (id) => ({ "t-anna": "A. Ek", "t-bo": "B. Lind", "t-cy": "C. Sund" })[id],
  room: (id) => ({ r1: "A12", r2: "B3" })[id],
};
const ids = (boards: ReturnType<typeof besideBoards>) => boards.map((board) => board.lessons.map((l) => l.id));

describe("besideBoards", () => {
  const followed = lesson("a");
  const sameClass = lesson("b", { teacherId: "t-bo", roomId: "r2" });
  const sameTeacher = lesson("c", { studentGroupId: "g8a", roomId: "r2" });
  const sameRoom = lesson("d", { studentGroupId: "g8a", teacherId: "t-bo" });
  const elsewhere = lesson("e", { studentGroupId: "g8a", teacherId: "t-bo", roomId: "r2" });
  const all = [followed, sameClass, sameTeacher, sameRoom, elsewhere];

  it("is the class, the teacher and the room of the lesson, in that order, each with every lesson it has", () => {
    const boards = besideBoards({ lesson: followed, lessons: all, names });
    expect(boards.map((board) => [board.kind, board.label])).toEqual([
      ["group", "7A"],
      ["teacher", "A. Ek"],
      ["room", "A12"],
    ]);
    expect(ids(boards)).toEqual([["a", "b"], ["a", "c"], ["a", "d"]]);
  });

  it("gives each week a key of its own, the kind and the id", () => {
    expect(besideBoards({ lesson: followed, lessons: all, names }).map((board) => board.key)).toEqual(["group:g7a", "teacher:t-anna", "room:r1"]);
  });

  it("has a week for each class of a shared lesson, and for the co-teacher", () => {
    const shared = lesson("s", { extraGroupIds: ["g7b"], coTeacherId: "t-cy" });
    const boards = besideBoards({ lesson: shared, lessons: [...all, shared, lesson("f", { studentGroupId: "g7b", teacherId: "t-bo", roomId: "r2" })], names });
    expect(boards.map((board) => board.key)).toEqual(["group:g7a", "group:g7b", "teacher:t-anna", "teacher:t-cy", "room:r1"]);
    // The week of 7B holds the lesson it is shared in and 7B's own.
    expect(ids(boards)[1]).toEqual(["s", "f"]);
  });

  it("finds a shared lesson in the week of each of its classes, and a lesson a co-teacher has in the co-teacher's", () => {
    const shared = lesson("s", { extraGroupIds: ["g7b"], coTeacherId: "t-cy" });
    const mine = besideBoards({ lesson: lesson("m", { studentGroupId: "g7b", teacherId: "t-bo", roomId: "r2" }), lessons: [shared], names });
    expect(ids(mine)[0]).toEqual(["s"]);
    const co = besideBoards({ lesson: lesson("m", { teacherId: "t-cy" }), lessons: [shared], names });
    expect(co.find((board) => board.key === "teacher:t-cy")?.lessons.map((l) => l.id)).toEqual(["s"]);
  });

  it("has no week for a teacher or a room the lesson does not have", () => {
    const bare = lesson("x", { teacherId: null, roomId: null });
    expect(besideBoards({ lesson: bare, lessons: [bare], names }).map((board) => board.kind)).toEqual(["group"]);
  });

  it("names a class, a teacher or a room the lists do not know as ?, and keeps its week", () => {
    const boards = besideBoards({ lesson: followed, lessons: all, names: { group: () => undefined, teacher: () => undefined, room: () => undefined } });
    expect(boards.map((board) => board.label)).toEqual(["?", "?", "?"]);
    expect(boards[0]!.lessons).toHaveLength(2);
  });

  it("is the lesson's weeks even when the lesson is not among the lessons (parked): the other lessons of what it concerns", () => {
    const parked = lesson("p", { isParked: true });
    expect(ids(besideBoards({ lesson: parked, lessons: all, names }))).toEqual([["a", "b"], ["a", "c"], ["a", "d"]]);
  });
});

describe("groupIdsOf", () => {
  it("is the lesson's own class and the others it is shared with, each once", () => {
    expect(groupIdsOf({ studentGroupId: "g7a", extraGroupIds: ["g7b", "g7a"] })).toEqual(["g7a", "g7b"]);
  });
});
