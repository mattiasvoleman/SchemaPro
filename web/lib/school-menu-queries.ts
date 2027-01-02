"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { shiftDate } from "@/lib/family-schedule";
import { MENU_READ_DAYS_MAX, type SchoolMenu, type SchoolMenuDay, type SchoolMenuSave, type SchoolMenuSaved } from "@/lib/school-menu";

const PATH = "/api/v1/menu";
export const SCHOOL_MENU_KEY = ["schoolMenu"] as const;

export const fetchSchoolMenu = (from: string, to: string) => api.get<SchoolMenu>(`${PATH}?from=${from}&to=${to}`);

/** The days from..to, read in the spans one request gives. */
export async function fetchSchoolMenuSpan(from: string, to: string): Promise<SchoolMenuDay[]> {
  const days: SchoolMenuDay[] = [];
  for (let start = from; start <= to; start = shiftDate(start, MENU_READ_DAYS_MAX)) {
    const last = shiftDate(start, MENU_READ_DAYS_MAX - 1);
    days.push(...(await fetchSchoolMenu(start, last < to ? last : to)).days);
  }
  return days;
}

/** A gateway from before the menu has no such route: there is no menu to show, and nothing has gone wrong. */
export const menuMissing = (error: unknown): boolean => error instanceof ApiError && error.status === 404;

export function useSchoolMenu(from: string | null, to: string | null) {
  return useQuery({
    queryKey: [...SCHOOL_MENU_KEY, from, to],
    queryFn: () => fetchSchoolMenu(from!, to!),
    enabled: from !== null && to !== null,
    retry: (failures, error) => !menuMissing(error) && failures < 1,
  });
}

export function useSaveSchoolMenu() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (save: SchoolMenuSave) => api.put<SchoolMenuSaved>(PATH, save),
    // After a refusal too: a save whose answer was lost may have been made.
    onSettled: () => queryClient.invalidateQueries({ queryKey: SCHOOL_MENU_KEY }),
  });
}
