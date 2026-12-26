import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

/*
 * WHAT A RESTORE WOULD BREAK, ASKED BEFORE THE READER CONFIRMS IT (R1, g480 L-3).
 *
 * The gateway asks the version's lessons what a hand edit asks a lesson (GET /api/v1/schedule-versions/:id/restore-check, src/calendar/schedule-version-check.service.ts):
 * the ramtid, the class's lunch, the weekly unavailability and the pupils' changeover. The answer names no person. A double booking is not in it: the database refuses
 * that at the restore, with the other lesson named.
 *
 * In a file of its own, read by the Versioner dialog alone, so that it is in the dialog's chunk and not in the page's first load (as lesson-judgement.ts is).
 * restore-check.contract.test.ts holds the types to the gateway's.
 */

/** A rule a lesson stands against, by the judge's own name (LessonRefusalReason in the gateway). */
export interface RestoreBreakReason {
  reason: string;
  /** Flat, as the judge's refusals carry them: what the sentence of MASTER_LESSON_REFUSED needs (the other lesson by class, subject, day and clock). */
  params: Record<string, string | number>;
  /** The gateway's sentence, in Swedish: said only when this web has no words for the reason. */
  text: string;
}

export interface RestoreBreak {
  subjectName: string;
  groupName: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  reasons: RestoreBreakReason[];
}

export interface RestoreCheck {
  versionId: string;
  versionName: string;
  asked: number;
  breaking: number;
  byReason: Record<string, number | undefined>;
  listed: RestoreBreak[];
  truncated: boolean;
  /** In Direkt: the restore would take published lessons off the calendar. Left out by a gateway from before it, which says nothing. */
  takesCalendarLessons?: boolean;
}

/**
 * The check of the version a reader is asked about restoring. Asked again each time the question opens (the rules it holds the lessons to can change between two
 * looks), and kept nowhere. A check that does not come, or a gateway from before the route (404), is no warning: the question is asked as it was.
 */
export function useRestoreCheck(versionId: string | null) {
  return useQuery({
    queryKey: ["restoreCheck", versionId],
    enabled: versionId !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: () => api.get<RestoreCheck>(`/api/v1/schedule-versions/${versionId}/restore-check`),
  });
}
