"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { SchoolContact } from "@/lib/school-contact";

const PATH = "/api/v1/school-contact";
export const SCHOOL_CONTACT_KEY = ["schoolContact"] as const;

export function useSchoolContact() {
  return useQuery({ queryKey: SCHOOL_CONTACT_KEY, queryFn: () => api.get<SchoolContact>(PATH) });
}

export function useSaveSchoolContact() {
  const queryClient = useQueryClient();
  return useMutation({
    // All three are sent, so what the reader did not touch is read first: another administrator may have changed it since the card was drawn.
    mutationFn: async (changes: Partial<SchoolContact>) => api.put<SchoolContact>(PATH, { ...(await api.get<SchoolContact>(PATH)), ...changes }),
    onSuccess: (saved) => queryClient.setQueryData(SCHOOL_CONTACT_KEY, saved),
  });
}
