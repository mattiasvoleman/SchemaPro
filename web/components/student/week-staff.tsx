"use client";

import { useEffect } from "react";
import { useFamilySchedule } from "@/lib/guardian-schedule-queries";

/**
 * Who holds the pupil's lessons in the week on screen, as the school names them: GET family/schedule with the pupil's
 * own id, so the school's publicTeacherDisplay decides (default: nobody is named) and a substituted lesson is marked
 * and nameless, as in the family's week and the app. It draws nothing: it hands the page a line per lesson.
 *
 * A module of its own, which /student loads with lazy(): the page is in the core tier. A week the route does not answer
 * (more than a week back, past the year) or a read that failed names nobody, and the lessons stand as they are.
 */
export function PupilWeekStaff({
  studentId,
  week,
  substituteMarker,
  onStaff,
}: {
  studentId: string;
  week: string;
  substituteMarker: string;
  onStaff: (lines: ReadonlyMap<string, string>) => void;
}) {
  const { data } = useFamilySchedule(studentId, week);
  useEffect(() => {
    const lines = new Map<string, string>();
    for (const lesson of data?.lessons ?? []) {
      const line = lesson.substitute ? substituteMarker : lesson.teachers.join(", ");
      if (line) lines.set(lesson.id, line);
    }
    onStaff(lines);
  }, [data, substituteMarker, onStaff]);
  return null;
}
