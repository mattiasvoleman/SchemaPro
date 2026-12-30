import type { TrayPlaced } from "@/lib/board-tray";
import { audienceFor, type RosterIndex } from "@/lib/lesson-audience";
import { placementLinkOf } from "@/lib/placement-link";
import type { PlacedCard } from "@/lib/placed-store";
import { clockOf } from "@/lib/possible-times";
import type { LessonRecurrence } from "@/lib/types";

/** What the board shows and how it names things: the page hands it to the tray's button, which makes the cards of it. */
export interface PlacedView {
  groupById: ReadonlyMap<string, { name: string }>;
  subjectById: ReadonlyMap<string, { name: string }>;
  teacherById: ReadonlyMap<string, { firstName: string; lastName: string }>;
  roomName: (id: string) => string | null;
  rosterIndex: RosterIndex;
  /** The board's filters, each empty for everything. */
  groups: readonly string[];
  teachers: readonly string[];
  rooms: readonly string[];
  /** Whether a row runs in the week or the period the board shows; absent when it shows every week. */
  runs?: (row: { dayOfWeek: number; recurrence: LessonRecurrence; startDate: string | null; endDate: string | null }) => boolean;
}

/** The cards the board draws: the rows that the board's filters and its week would show as lessons. */
export function placedCardsOf(rows: readonly TrayPlaced[] | undefined, view: PlacedView, yearId: string): PlacedCard[] {
  return (rows ?? []).flatMap((row) => {
    const teacherIds = [row.teacherId, row.coTeacherId].filter((id): id is string => id !== null);
    // A class shows what holds its pupils, a teaching group's too, as it does for the lessons.
    const lesson = { studentGroupId: row.studentGroupId, extraGroupIds: [], studentIds: [], subjectId: row.subjectId };
    const shown =
      (view.groups.length === 0 || view.groups.some((groupId) => audienceFor(lesson, groupId, view.rosterIndex) !== null)) &&
      (view.teachers.length === 0 || teacherIds.some((id) => view.teachers.includes(id))) &&
      (view.rooms.length === 0 || (row.roomId !== null && view.rooms.includes(row.roomId))) &&
      (!view.runs || view.runs(row));
    if (!shown) return [];
    const names = teacherIds.flatMap((id) => {
      const person = view.teacherById.get(id);
      return person ? [`${person.firstName} ${person.lastName}`] : [];
    });
    return [
      {
        id: row.id,
        dayOfWeek: row.dayOfWeek,
        startMinutes: row.startMinutes,
        endMinutes: row.endMinutes,
        studentGroupId: row.studentGroupId,
        teacherIds,
        roomId: row.roomId,
        label: [view.subjectById.get(row.subjectId)?.name, view.groupById.get(row.studentGroupId)?.name].filter(Boolean).join(" "),
        teachers: names.length > 0 ? names.join(", ") : null,
        room: row.roomId === null ? null : (view.roomName(row.roomId) ?? ""),
        recurrence: row.recurrence,
        dated: row.startDate !== null || row.endDate !== null,
        moved: row.moved,
        href: placementLinkOf({ yearId, postId: row.postId, blockId: row.blockId, day: row.dayOfWeek, start: clockOf(row.startMinutes) }),
      },
    ];
  });
}
