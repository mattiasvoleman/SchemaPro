import { teacherIdsOf, toPlacement } from "@/lib/conflicts";
import type { MasterLesson } from "@/lib/types";

/*
 * VYN BREDVID (E8): the weeks of everything a lesson concerns, drawn beside the board. Pure, so that what the view holds is provable without a browser and the component only
 * draws it.
 *
 * A lesson concerns its class (and the other classes of a lesson more than one has), its teachers (the lead and the co-teacher) and its room. Each of them is a week of its
 * own: every lesson that class, teacher or room has, whatever the board's filters are (the filters say what the board shows, and a teacher's week is wanted whole to see where
 * the lesson can go). The weeks come in that order, and a lesson without a teacher or a room has no week for them.
 */

export type BesideKind = "group" | "teacher" | "room";

export interface BesideBoardSpec {
  /** Unique within the view: the kind and the id. */
  key: string;
  kind: BesideKind;
  /** The id of the class, the teacher or the room. */
  id: string;
  /** What it is called, as the board's own lists call it. */
  label: string;
  lessons: MasterLesson[];
}

export interface BesideNames {
  group: (id: string) => string | undefined;
  teacher: (id: string) => string | undefined;
  room: (id: string) => string | undefined;
}

/** The classes a lesson is filed under: its own and the others it is shared with, each once. */
export const groupIdsOf = (lesson: Pick<MasterLesson, "studentGroupId" | "extraGroupIds">): string[] => [...new Set([lesson.studentGroupId, ...lesson.extraGroupIds])];

export function besideBoards(input: { lesson: MasterLesson; lessons: readonly MasterLesson[]; names: BesideNames }): BesideBoardSpec[] {
  const { lesson, lessons, names } = input;
  const boards: BesideBoardSpec[] = [];
  for (const id of groupIdsOf(lesson)) {
    boards.push({ key: `group:${id}`, kind: "group", id, label: names.group(id) ?? "?", lessons: lessons.filter((other) => groupIdsOf(other).includes(id)) });
  }
  for (const id of new Set(teacherIdsOf(toPlacement(lesson)))) {
    boards.push({ key: `teacher:${id}`, kind: "teacher", id, label: names.teacher(id) ?? "?", lessons: lessons.filter((other) => teacherIdsOf(toPlacement(other)).includes(id)) });
  }
  if (lesson.roomId) {
    const id = lesson.roomId;
    boards.push({ key: `room:${id}`, kind: "room", id, label: names.room(id) ?? "?", lessons: lessons.filter((other) => other.roomId === id) });
  }
  return boards;
}
