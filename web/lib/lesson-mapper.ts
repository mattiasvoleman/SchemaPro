import type {
  CalendarLessonRow,
  CalendarRast,
  Room,
  StudentGroup,
  Subject,
} from "@/lib/types";
import { subjectColor } from "@/lib/utils";
import type {
  TimetableBand,
  TimetableLesson,
} from "@/components/schedule/timetable-grid";

/** ISO weekday (1=Mon..7=Sun) from a YYYY-MM-DD date string. */
export function isoWeekdayOf(dateString: string): number {
  const date = new Date(`${dateString}T00:00:00`);
  return ((date.getDay() + 6) % 7) + 1;
}

function minutesOf(timestamp: string): number {
  const date = new Date(timestamp);
  return date.getHours() * 60 + date.getMinutes();
}

/** "10:15": an instant on the clock the cards are placed by, so that what is said of a card reads as the card does. */
export function gridClock(timestamp: string): string {
  const minutes = minutesOf(timestamp);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

export function calendarLessonToGrid(
  lesson: CalendarLessonRow,
  subjectById: Map<string, Subject>,
  groupById: Map<string, StudentGroup>,
  roomById: Map<string, Room>,
): TimetableLesson {
  const subject = subjectById.get(lesson.subjectId);
  const group = groupById.get(lesson.studentGroupId);
  const room = lesson.roomId ? roomById.get(lesson.roomId) : undefined;
  return {
    id: lesson.id,
    dayOfWeek: isoWeekdayOf(lesson.date),
    startMinutes: minutesOf(lesson.startsAt),
    endMinutes: minutesOf(lesson.endsAt),
    title: subject?.name ?? "",
    subtitle: group?.name,
    room: room?.name,
    color: subjectColor(lesson.subjectId, subject?.color),
    cancelled: lesson.status === "CANCELLED",
  };
}

/**
 * A published rast as a stripe behind the day.
 *
 * Named by the school rather than by a generic label: "rast" alone does not
 * distinguish the ten minutes between two lessons from the half hour on the
 * yard, which is why the declaration carries a name at all.
 *
 * Shares `minutesOf` with the lessons deliberately. That helper reads the
 * instant in the READER's local time, not the school's — which is a limitation
 * of this calendar. Positioning the rast by a different rule would make it
 * drift away from the lessons around it for anyone abroad.
 */
export function calendarRastToBand(rast: CalendarRast): TimetableBand {
  return {
    id: rast.id,
    dayOfWeek: isoWeekdayOf(rast.date),
    startMinutes: minutesOf(rast.startsAt),
    endMinutes: minutesOf(rast.endsAt),
    label: rast.name,
  };
}
