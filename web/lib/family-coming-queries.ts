"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { FamilyComing } from "@/lib/coming";

/**
 * A pupil's Kommande, through the gateway (GET family/coming). A module of its own, imported only by the lazy card, so that /student and /guardian carry none of it in their
 * own JS and the staff's hooks ride nowhere with it.
 */

/** `studentId` null asks nothing; `range` null is the gateway's default, from the school's today. */
export function useFamilyComing(studentId: string | null, range: { from: string; to: string } | null) {
  return useQuery({
    queryKey: ["family-coming", studentId ?? "", range?.from ?? "", range?.to ?? ""] as const,
    enabled: studentId !== null,
    placeholderData: keepPreviousData,
    // Read again when the tab is looked at: one left open over midnight would otherwise show yesterday's list.
    refetchOnWindowFocus: true,
    queryFn: () => {
      const params = new URLSearchParams({ studentId: studentId! });
      if (range) {
        params.set("from", range.from);
        params.set("to", range.to);
      }
      return api.get<FamilyComing>(`/api/v1/family/coming?${params.toString()}`);
    },
  });
}
