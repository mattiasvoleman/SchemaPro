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
    mutationFn: (contact: SchoolContact) => api.put<SchoolContact>(PATH, contact),
    onSuccess: (saved) => queryClient.setQueryData(SCHOOL_CONTACT_KEY, saved),
  });
}
