"use client";

/**
 * The reads and writes of a lesson moved for its day (V1b). A module of its own, imported by the chunks Dagsplanering fetches for a move or a moved row: a hook in
 * lib/queries.ts would go into every route that imports that one.
 */

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { DayMovePlace, DayMovePreview, DayMoveRule, DayMoveStanding, DayMoveStop, DayMoveWrite } from "@/lib/day-move";

const pathOf = (lessonId: string) => `/api/v1/calendar-lessons/${lessonId}/move`;

const previewDayMove = (lessonId: string, place: DayMovePlace & { from?: DayMovePlace }) => api.post<DayMovePreview>(`${pathOf(lessonId)}/preview`, place);

/** What a move changes for everyone who reads the lessons' lists, the family's week included. */
async function afterDayMove(client: QueryClient): Promise<void> {
  await Promise.all(
    ["dayLessons", "calendarLessons", "teacherLessons", "teacherAbsenceLessons", "coverBoard", "familySchedule", "lessonMoves"].map((key) => client.invalidateQueries({ queryKey: [key] })),
  );
}

/** The date's moved lessons that something stands against where they are now. Under the day's own key: whatever reads the day again asks this again. */
export function useDayMoveStanding(date: string) {
  return useQuery({
    queryKey: ["dayLessons", date, "standing"],
    retry: false,
    queryFn: () => api.get<DayMoveStanding[]>(`/api/v1/calendar-lessons/moved-stops?date=${encodeURIComponent(date)}`),
  });
}

/** What stands against the new time, asked anew each time the form changes; null asks nothing. */
export function useDayMovePreview(lessonId: string, place: DayMovePlace | null) {
  return useQuery({
    queryKey: ["dayMove", lessonId, place],
    enabled: place !== null,
    retry: false,
    // An answer is a moment's: another may take the time.
    staleTime: 0,
    gcTime: 0,
    queryFn: () => previewDayMove(lessonId, place!),
  });
}

export function useDayMove(lessonId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: DayMoveWrite) => api.patch<unknown>(pathOf(lessonId), body),
    onSuccess: () => afterDayMove(client),
  });
}

/**
 * Ångra: back to where the lesson stood before the move just made. It is a move like any other, so it is asked first; what may be passed with Flytta ändå was so before
 * the move, and is passed. `from` is where the move put it: a lesson changed since is not written over (the gateway refuses). Answers what stopped it (nothing was
 * written), or the rules the old place breaks.
 */
export async function undoDayMove(client: QueryClient, lessonId: string, back: DayMovePlace, from: DayMovePlace): Promise<{ stops: DayMoveStop[]; rules: DayMoveRule[] }> {
  const { version, stops, rules } = await previewDayMove(lessonId, { ...back, from });
  if (stops.length > 0) return { stops, rules };
  await api.patch<unknown>(pathOf(lessonId), { ...back, from, version, ...(rules.length > 0 ? { accept: rules } : {}) });
  await afterDayMove(client);
  return { stops, rules };
}
