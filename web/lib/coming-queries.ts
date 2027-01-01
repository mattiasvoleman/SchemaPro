"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { ComingAdvice, ComingDraft, ComingList, ComingSettings, ComingTaskAnswer } from "@/lib/coming";

/**
 * Kommande's reads and writes, all through the gateway (src/coming): PostgREST reads neither table. A module of its own, imported only by the Kommande pages and the lazy
 * dialog, so that no other route carries it.
 */

export const COMING_KEYS = {
  all: ["coming"] as const,
  list: (range: { from: string; to: string } | null, groupId: string | null) =>
    ["coming", "list", range?.from ?? "", range?.to ?? "", groupId ?? ""] as const,
  warning: (groupId: string, subjectId: string, date: string, taskId: string | null) =>
    ["coming", "warning", groupId, subjectId, date, taskId ?? ""] as const,
  settings: ["coming", "settings"] as const,
};

/** The list; `range` null is the gateway's default, from the school's today. */
export function useComing(range: { from: string; to: string } | null, groupId: string | null) {
  return useQuery({
    queryKey: COMING_KEYS.list(range, groupId),
    placeholderData: keepPreviousData,
    queryFn: () => {
      const params = new URLSearchParams();
      if (range) {
        params.set("from", range.from);
        params.set("to", range.to);
      }
      if (groupId) params.set("groupId", groupId);
      const query = params.toString();
      return api.get<ComingList>(`/api/v1/coming${query ? `?${query}` : ""}`);
    },
  });
}

/** What a task of this group, subject and day would be told; off until all three are said. */
export function useComingAdvice(ask: { groupId: string; subjectId: string; date: string; taskId: string | null } | null) {
  return useQuery({
    queryKey: COMING_KEYS.warning(ask?.groupId ?? "", ask?.subjectId ?? "", ask?.date ?? "", ask?.taskId ?? null),
    enabled: ask !== null,
    // A refusal (a date outside the calendar) is an answer the save will say again, not a hiccup.
    retry: false,
    queryFn: () => {
      const params = new URLSearchParams({ groupId: ask!.groupId, subjectId: ask!.subjectId, date: ask!.date });
      if (ask!.taskId) params.set("taskId", ask!.taskId);
      return api.get<ComingAdvice>(`/api/v1/coming/warning?${params.toString()}`);
    },
  });
}

/** Saves a draft: a new task, or the whole of an existing one against the version it was read at. */
export function useSaveComingTask() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (draft: ComingDraft) => {
      const written = { kind: draft.kind, title: draft.title, details: draft.details === "" ? null : draft.details, dueDate: draft.date };
      return draft.id === null
        ? api.post<ComingTaskAnswer>("/api/v1/coming/tasks", { ...written, groupId: draft.groupId, subjectId: draft.subjectId })
        : api.put<ComingTaskAnswer>(`/api/v1/coming/tasks/${draft.id}`, { ...written, cancelled: draft.cancelled, basis: draft.basis });
    },
    // After a 409 too: the list then shows the version that stands, and the save is not done until it has been read again, so that a task opened next carries that version.
    // The warning is only marked old: asked again now it would count the task just saved, in a form still open.
    onSettled: () => {
      void client.invalidateQueries({ queryKey: COMING_KEYS.all, refetchType: "none" });
      return client.invalidateQueries({ queryKey: [...COMING_KEYS.all, "list"] });
    },
  });
}

export function useRemoveComingTask() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(`/api/v1/coming/tasks/${id}`),
    onSettled: () => void client.invalidateQueries({ queryKey: COMING_KEYS.all }),
  });
}

/** The school's settings, as the administrator's page reads them. */
export function useComingSettings() {
  return useQuery({ queryKey: COMING_KEYS.settings, queryFn: () => api.get<ComingSettings>("/api/v1/coming/settings") });
}

export function useSaveComingSettings() {
  const client = useQueryClient();
  return useMutation({
    // The daily summary left out stays as it is.
    mutationFn: (settings: { weeklyLimit?: number | null; dailyDigest?: boolean }) => api.put<ComingSettings>("/api/v1/coming/settings", settings),
    // What the gateway answered is what is saved: the cards show it without waiting for the read below.
    onSuccess: (saved) => client.setQueryData(COMING_KEYS.settings, saved),
    onSettled: () => void client.invalidateQueries({ queryKey: COMING_KEYS.all }),
  });
}
