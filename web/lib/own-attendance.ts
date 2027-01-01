"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { AttendanceMonth } from "@/lib/guardian-attendance";

/** A läsår of the signed-in pupil's own attendance (GET /api/v1/attendance/mine/year). */
export interface OwnAttendanceYear {
  /** The läsår shown, to its last day or to today. Null when the school has had none yet. */
  year: { id: string; name: string; from: string; to: string } | null;
  /** The läsår to choose between, newest first. */
  years: Array<{ id: string; name: string }>;
  /** Marks from before this day have been purged by the school. */
  purgedBefore: string | null;
  /** Lessons somebody has marked the pupil on, and how many of them they were at, on time or late. */
  marked: number;
  attended: number;
  months: AttendanceMonth[];
}

/**
 * Whose attendance it is is the token's to say; the läsår alone is asked for,
 * and none of them is today's. Asked again whenever the page is come back to:
 * a teacher may have corrected a lesson.
 */
export function useOwnAttendanceYear(yearId: string | null) {
  return useQuery({
    queryKey: ["ownAttendance", "year", yearId],
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    queryFn: () => api.get<OwnAttendanceYear>(`/api/v1/attendance/mine/year${yearId === null ? "" : `?yearId=${encodeURIComponent(yearId)}`}`),
  });
}

/** How many of the month's marked lessons the pupil was at, on time or late: the others are listed as away. */
export function attendedIn(month: AttendanceMonth): number {
  const away = month.days.flatMap((day) => day.lessons).filter((lesson) => lesson.mark === "ABSENT" || lesson.mark === "EXCUSED").length;
  return month.lessons - away;
}
