import { weekdayOf, type FamilySchedule } from "@/lib/family-schedule";
import { subjectColor } from "@/lib/utils";
import type { TimetableBand, TimetableLesson } from "@/components/schedule/timetable-grid";

/*
 * The pupil's week (GET family/schedule, the pupil's own id) as /student's grid
 * draws it. Times are the school's HH:MM as the gateway gives them, placed as
 * they come: the reader's own zone has no say, as in the family's week and the
 * app.
 */

const minutes = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

export interface PupilWeekGrid {
  lessons: TimetableLesson[];
  meals: TimetableBand[];
  rasts: TimetableBand[];
}

export function pupilWeekGrid(
  schedule: Pick<FamilySchedule, "lessons" | "lunches" | "rasts">,
  words: {
    substitute: string;
    meal: string;
    /** What a lesson is marked with (lessonMarks): the first word stands in the card's corner, and all are said. */
    marks?: (lesson: FamilySchedule["lessons"][number]) => Array<{ word: string; text: string }>;
  },
): PupilWeekGrid {
  const at = (entry: { id: string; date: string; start: string; end: string }) => ({
    id: entry.id,
    dayOfWeek: weekdayOf(entry.date),
    startMinutes: minutes(entry.start),
    endMinutes: minutes(entry.end),
  });
  return {
    lessons: schedule.lessons.map((lesson) => {
      const marks = words.marks?.(lesson) ?? [];
      return {
        ...at(lesson),
        ...(marks.length > 0 ? { mark: marks[0]!.word, markLabel: marks.map((mark) => mark.text).join(", ") } : {}),
        title: lesson.subject,
        // Who holds it, as the school names them to the family; a substituted lesson is marked and names nobody.
        subtitle: (lesson.substitute ? words.substitute : lesson.teachers.join(", ")) || undefined,
        room: lesson.room ?? undefined,
        color: subjectColor(lesson.subjectId, lesson.subjectColor),
        cancelled: lesson.status === "CANCELLED",
      };
    }),
    meals: schedule.lunches.map((meal) => ({ ...at(meal), label: words.meal })),
    rasts: schedule.rasts.map((rast) => ({ ...at(rast), label: rast.name })),
  };
}
