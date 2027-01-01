"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { api } from "@/lib/api";
import { AFTER_PUBLISH, PUBLICATION_KEYS } from "@/lib/publication-keys";
import type {
  DraftState,
  ModeSwitchResult,
  PendingLessons,
  PublicationOutcome,
  PublicationPreview,
  PublicationSettings,
  PublicationSettingsInput,
  PublicationTimeline,
  PublishInput,
  PublishMode,
  RefillOutcome,
} from "@/lib/publication-types";

/*
 * Publicering's reads and writes (src/publication/publications.controller.ts),
 * all through the gateway and all admin-only.
 *
 * Beside lib/queries.ts rather than in it, for the bundle: that module is in
 * every route's chunk graph, and these hooks belong to /admin/publishing and
 * to the timetable's review dialog, which the timetable fetches lazily. Only
 * useQuery and useMutation are used: react-query is in the chunk every route
 * shares, and a hook of its own the app does not use yet (useQueries, say)
 * would put its code on every route's bill.
 *
 * The preview is a POST that writes nothing — it materialises the window
 * inside a transaction it rolls back — so it is a QUERY here, keyed by the
 * window: cached while the dialog is open, never retried (a 409 is an answer),
 * and not refetched on focus, since the gateway allows ten a minute.
 */

export function usePublicationSettings(enabled = true) {
  return useQuery({
    queryKey: PUBLICATION_KEYS.settings,
    enabled,
    retry: false,
    queryFn: () => api.get<PublicationSettings>("/api/v1/publication-settings"),
  });
}

export function useUpdatePublicationSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: PublicationSettingsInput) =>
      api.put<PublicationSettings>("/api/v1/publication-settings", input),
    onSuccess: (settings) => {
      queryClient.setQueryData(PUBLICATION_KEYS.settings, settings);
      // A gate's mode decides the preview's severities.
      void queryClient.invalidateQueries({ queryKey: PUBLICATION_KEYS.preview });
      // And the viewer's and the embedding's switches what each link says of
      // itself (notShownBecause, embeddable), which the gateway works out
      // when the list is read.
      void queryClient.invalidateQueries({ queryKey: PUBLICATION_KEYS.links });
    },
  });
}

export function usePublicationTimeline(academicYearId: string | null) {
  return useQuery({
    queryKey: [...PUBLICATION_KEYS.timeline, academicYearId],
    enabled: academicYearId !== null,
    retry: false,
    queryFn: () =>
      api.get<PublicationTimeline>(`/api/v1/publications?academicYearId=${academicYearId}`),
  });
}

/**
 * The draft against what is published. `revision` is the caller's word that
 * the grundschema changed (the timetable passes when its lessons were last
 * read), so the count follows the edits without a refetch per render.
 */
export function useDraftState(academicYearId: string | null, enabled: boolean, revision = 0) {
  return useQuery({
    queryKey: [...PUBLICATION_KEYS.state, academicYearId, revision],
    enabled: enabled && academicYearId !== null,
    retry: false,
    placeholderData: (previous) => previous,
    queryFn: () =>
      api.get<DraftState>(`/api/v1/publications/state?academicYearId=${academicYearId}`),
  });
}

/** The board's count in Direkt is asked at most this often by one tab, unless a publication was just made. */
export const PENDING_LESSONS_EVERY_MS = 30_000;

/**
 * The lessons not in the calendar, for the board in Direkt. Asked when the
 * board's lessons have been read, and again after they change (`revision`, as
 * useDraftState) but no oftener than every 30 seconds: where something is
 * missing the gateway walks the whole rest of the läsår. The figure on screen
 * stands until the next one is here. A publication asks at once
 * (AFTER_PUBLISH): the figure it has just made old would be wrong to keep. A
 * read that fails is put again after as long, so that a figure is not left
 * standing, or missing, until the next edit.
 */
export function usePendingLessons(academicYearId: string | null, enabled: boolean, revision: number) {
  const on = enabled && academicYearId !== null && revision > 0;
  const query = useQuery({
    queryKey: [...PUBLICATION_KEYS.pendingLessons, academicYearId],
    enabled: on,
    retry: false,
    staleTime: PENDING_LESSONS_EVERY_MS,
    refetchInterval: (held) => (held.state.status === "error" ? PENDING_LESSONS_EVERY_MS : false),
    queryFn: async () => {
      const askedAt = Date.now();
      const answer = await api.get<PendingLessons>(`/api/v1/publications/pending-lessons?academicYearId=${academicYearId}`);
      return { ...answer, askedAt };
    },
  });
  // When the question behind what is held was put, answered or refused.
  const askedAt = Math.max(query.data?.askedAt ?? 0, query.errorUpdatedAt);
  const { refetch } = query;
  useEffect(() => {
    // Never asked: the query's own first fetch does that. Asked after the lessons were last read: the figure covers them.
    if (!on || askedAt === 0 || revision <= askedAt) return;
    const wait = Math.max(0, askedAt + PENDING_LESSONS_EVERY_MS - Date.now());
    const timer = setTimeout(() => void refetch({ cancelRefetch: false }), wait);
    return () => clearTimeout(timer);
  }, [on, askedAt, revision, refetch]);
  return query;
}

export interface PublicationWindow {
  academicYearId: string;
  validFrom: string;
  validTo: string;
}

export function usePublicationPreview(window: PublicationWindow | null) {
  return useQuery({
    queryKey: [...PUBLICATION_KEYS.preview, window?.academicYearId, window?.validFrom, window?.validTo],
    enabled: window !== null,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 0,
    // The signal cancels a dry run the window has moved past: in DRAFT each one
    // holds the school's publication lock, and an edit waits behind it.
    queryFn: ({ signal }) => api.post<PublicationPreview>("/api/v1/publications/preview", window, signal),
  });
}

export function usePublishTimetable() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: PublishInput) => api.post<PublicationOutcome>("/api/v1/publications", input),
    onSettled: () => {
      // Settled, not success: a 409 PUBLISH_STALE means the preview behind
      // the dialog is out of date, and it is fetched again either way.
      for (const queryKey of AFTER_PUBLISH) void queryClient.invalidateQueries({ queryKey });
    },
  });
}

export function useSwitchPublishMode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (publishMode: PublishMode) =>
      api.post<ModeSwitchResult>("/api/v1/publication-settings/mode", { publishMode }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: PUBLICATION_KEYS.settings });
      void queryClient.invalidateQueries({ queryKey: PUBLICATION_KEYS.timeline });
      void queryClient.invalidateQueries({ queryKey: PUBLICATION_KEYS.state });
      // A switch of mode is a new decision about who is reached: the gateway has taken the school's answer back.
      void queryClient.invalidateQueries({ queryKey: PUBLICATION_KEYS.directReach });
    },
  });
}

export function useDiscardDraft() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (academicYearId: string) =>
      api.post<{ restored: number; removed: number; safetyVersionId: string }>(
        "/api/v1/publications/discard",
        { academicYearId },
      ),
    onSuccess: () => {
      // The grundschema is the published one again, and a version was saved.
      for (const queryKey of [...AFTER_PUBLISH, ["masterLessons"], ["scheduleVersions"]]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
  });
}

export function useRefillPublication() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: PublishInput) => api.post<RefillOutcome>("/api/v1/publications/refill", input),
    onSettled: () => {
      for (const queryKey of AFTER_PUBLISH) void queryClient.invalidateQueries({ queryKey });
    },
  });
}
