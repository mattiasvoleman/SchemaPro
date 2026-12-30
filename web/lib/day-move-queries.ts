"use client";

/**
 * The reads and writes of a lesson moved for its day (V1b). A module of its own, imported by the dialog only: a hook in lib/queries.ts would go into every route that
 * imports that one.
 */

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { DayMovePlace, DayMovePreview, DayMoveRule, DayMoveStop, DayMoveWrite } from "@/lib/day-move";

const pathOf = (lessonId: string) => `/api/v1/calendar-lessons/${lessonId}/move`;

const previewDayMove = (lessonId: string, place: DayMovePlace) => api.post<DayMovePreview>(`${pathOf(lessonId)}/preview`, place);

/** What a move changes for everyone who reads the lessons' lists, the family's week included. */
async function afterDayMove(client: QueryClient): Promise<void> {
  await Promise.all(
    ["dayLessons", "calendarLessons", "teacherLessons", "teacherAbsenceLessons", "coverBoard", "familySchedule", "lessonMoves"].map((key) => client.invalidateQueries({ queryKey: [key] })),
  );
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
 * the move, and is passed. Answers what stopped it (nothing was written), or the rules the old place breaks.
 */
export async function undoDayMove(client: QueryClient, lessonId: string, back: DayMovePlace): Promise<{ stops: DayMoveStop[]; rules: DayMoveRule[] }> {
  const { version, stops, rules } = await previewDayMove(lessonId, back);
  if (stops.length > 0) return { stops, rules };
  await api.patch<unknown>(pathOf(lessonId), { ...back, version, ...(rules.length > 0 ? { accept: rules } : {}) });
  await afterDayMove(client);
  return { stops, rules };
}
