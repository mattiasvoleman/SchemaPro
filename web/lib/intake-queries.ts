"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { IntakeGapPupils, IntakeView } from "@/lib/intake";

/** Vad kom in: the school's base data counted against what Generera asks for (GET /api/v1/intake). A module of its own, as lib/intake.ts says. */
export const INTAKE_KEY = ["intake"] as const;

/** `academicYearId` names the following läsår; without it the active one is read. */
export function useIntake(academicYearId?: string) {
  return useQuery({
    queryKey: academicYearId ? [...INTAKE_KEY, academicYearId] : INTAKE_KEY,
    // What the page says is read at the moment it is opened: a class added on another page a minute ago must be there, not what a
    // cache held from the last visit. The counts are cheap and the person came here to see them as they are now.
    staleTime: 0,
    refetchOnMount: "always",
    // The app's queries do not read again when the window is looked at; this one does: the gap is often mended in another tab (G1).
    refetchOnWindowFocus: "always",
    queryFn: () => api.get<IntakeView>(academicYearId ? `/api/v1/intake?academicYearId=${academicYearId}` : "/api/v1/intake"),
  });
}

/**
 * The pupils of one gap, read when the reader asks for them: the read is written in the läslogg, so it is not repeated each
 * time the window is looked at. `count` is the gap's, and a changed count reads the list again.
 */
export function useGapPupils(gap: string, academicYearId: string | undefined, count: number, wanted: boolean) {
  return useQuery({
    queryKey: [...INTAKE_KEY, "pupils", gap, academicYearId ?? null, count],
    enabled: wanted,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
    queryFn: () => api.get<IntakeGapPupils>(`/api/v1/intake/pupils?gap=${gap}${academicYearId ? `&academicYearId=${academicYearId}` : ""}`),
  });
}
