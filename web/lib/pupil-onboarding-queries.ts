"use client";

import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { GUARDIAN_KEYS } from "@/lib/guardian-keys";
import { INTAKE_KEY } from "@/lib/intake-queries";
import type { PupilOnboarding } from "@/lib/pupil-onboarding";
import { sortByPersonName } from "@/lib/sorting";
import type { Person } from "@/lib/types";

/** Ny elev's reads and what a save does afterwards. A module of its own, as lib/pupil-onboarding.ts says. */
export const ONBOARDING_KEY = ["pupilOnboarding"] as const;

/**
 * Read again whenever the window is looked at: a row goes when somebody else has done it, and the page must say so.
 * `yearId` is the läsår the halves and groups are asked of (null: the gateway chooses). While another year of the same
 * pupil is read, the one before stands, so that nothing on the page is thrown away by the switch.
 */
export function usePupilOnboarding(studentId: string | null, yearId: string | null) {
  return useQuery({
    queryKey: [...ONBOARDING_KEY, studentId, yearId],
    enabled: studentId !== null,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    placeholderData: (before: PupilOnboarding | undefined) => (before && before.pupil.id === studentId ? before : undefined),
    queryFn: () =>
      api.get<PupilOnboarding>(
        `/api/v1/pupil-onboarding/${encodeURIComponent(studentId!)}${yearId === null ? "" : `?academicYearId=${encodeURIComponent(yearId)}`}`,
      ),
  });
}

const readRegister = async () => sortByPersonName(await api.get<Person[]>("/api/v1/users"));

/**
 * Every person of the school, read only once somebody searches for a guardian or gives an address: the gateway records the
 * read in the läslogg, as when Personer is opened.
 */
export function useRegister(wanted: boolean) {
  const client = useQueryClient();
  const result = useQuery({ queryKey: ["people"], queryFn: readRegister, enabled: wanted });
  /** The register as it is now, for the one question a save asks it. */
  const read = useCallback(() => client.fetchQuery({ queryKey: ["people"], queryFn: readRegister, staleTime: 0 }), [client]);
  return { ...result, read };
}

/** What follows every save: the pupil is read again, and the pages that hold the same rows read theirs again. */
export function useSaved() {
  const client = useQueryClient();
  return useCallback(async () => {
    for (const queryKey of [["people"], ["studentGuardians"], ["groupMemberships"], ["groupMembers"], ["lessonRoster"], GUARDIAN_KEYS.myChildren, INTAKE_KEY]) {
      void client.invalidateQueries({ queryKey });
    }
    await client.invalidateQueries({ queryKey: ONBOARDING_KEY });
  }, [client]);
}
