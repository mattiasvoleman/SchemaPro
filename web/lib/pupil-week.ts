import { weekdayOf, type FamilySchedule, type LessonMark } from "@/lib/family-schedule";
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
    /**
     * What a lesson is marked with (lessonMarks). A card's corner has room for one short word, the move's or the new room's;
     * supervised study, a switched lesson, and a new room beside a move stand on the card's line, so that a card with two marks
     * shows both and the subject keeps its room.
     */
    marks?: (lesson: FamilySchedule["lessons"][number]) => LessonMark[];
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
      const moved = marks.find((mark) => mark.kind === "moved");
      const room = marks.find((mark) => mark.kind === "room");
      const corner = moved ?? room;
      const study = marks.find((mark) => mark.kind === "study")?.text;
      const switched = marks.find((mark) => mark.kind === "otherGroup")?.text;
      // Who holds it, as the school names them to the family; a substituted lesson is marked and names nobody, and
      // supervised study is said in the teachers' place.
      const who = study ?? (lesson.substitute ? words.substitute : lesson.teachers.join(", "));
      const beside = moved ? room?.text : undefined;
      const onLine = [study, switched, beside].filter((text): text is string => Boolean(text));
      return {
        ...at(lesson),
        ...(corner ? { mark: corner.word, markLabel: corner.text } : {}),
        ...(onLine.length > 0 ? { lineMarks: onLine } : {}),
        title: lesson.subject,
        subtitle: [switched, beside, who].filter(Boolean).join(" · ") || undefined,
        room: lesson.room ?? undefined,
        color: subjectColor(lesson.subjectId, lesson.subjectColor),
        cancelled: lesson.status === "CANCELLED",
      };
    }),
    meals: schedule.lunches.map((meal) => ({ ...at(meal), label: words.meal })),
    rasts: schedule.rasts.map((rast) => ({ ...at(rast), label: rast.name })),
  };
}
