"use client";

/**
 * The reads and writes of an extra lesson on one date (G6): the gateway's answers are a move's judge (lib/day-move.ts). A module of its own, imported only by the
 * chunk Dagsplanering fetches for it, so that none of it is in the route.
 */

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { DayMovePreview, DayMoveRule } from "@/lib/day-move";

const PATH = "/api/v1/calendar-lessons";

export interface ExtraLessonWanted {
  subjectId: string;
  studentGroupId: string;
  teacherId: string;
  coTeacherId?: string;
  roomId: string | null;
  /** YYYY-MM-DD. */
  date: string;
  /** HH:MM. */
  startTime: string;
  endTime: string;
}

/** What stands against the lesson: a move's answer without the version a move is held to. */
export type ExtraLessonVerdict = Omit<DayMovePreview, "version">;

/** What an added or a removed lesson changes for everyone who reads the lessons' lists, the family's week included. */
async function afterExtraLesson(client: QueryClient): Promise<void> {
  await Promise.all(
    ["dayLessons", "calendarLessons", "teacherLessons", "teacherAbsenceLessons", "coverBoard", "familySchedule"].map((key) => client.invalidateQueries({ queryKey: [key] })),
  );
}

/** Asked anew each time the form changes; null asks nothing. */
export function useExtraLessonPreview(wanted: ExtraLessonWanted | null) {
  return useQuery({
    queryKey: ["extraLesson", wanted],
    enabled: wanted !== null,
    retry: false,
    // An answer is a moment's: another may take the time.
    staleTime: 0,
    gcTime: 0,
    queryFn: () => api.post<ExtraLessonVerdict>(`${PATH}/preview`, wanted!),
  });
}

export function useAddExtraLesson() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: ExtraLessonWanted & { reason?: string; accept?: DayMoveRule[] }) => api.post<{ id: string }>(PATH, body),
    onSuccess: () => afterExtraLesson(client),
  });
}

export function useRemoveExtraLesson() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<{ id: string }>(`${PATH}/${id}`),
    onSuccess: () => afterExtraLesson(client),
  });
}
