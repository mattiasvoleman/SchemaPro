"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { createClient } from "@/utils/supabase/client";
import { AFTER_COVER_WRITE, ALL_COVER, COVER_KEYS } from "@/lib/cover-keys";
import type {
  Absence,
  AbsenceInput,
  AbsencePatch,
  AbsenceReason,
  Board,
  BulkInput,
  Candidates,
  CounterRow,
  CoverSettings,
  DayProposal,
  WeekProposal,
  DecisionInput,
  Hours,
  PassCandidates,
  PassDecisionInput,
  PoolWindow,
  PoolWindowInput,
  SubstituteApplyInput,
  SubstitutePreview,
  SubstitutePreviewInput,
} from "@/lib/cover-types";
import type { StaffingWarning } from "@/lib/types";

/*
 * The cover board's reads and writes (src/cover/cover.controller.ts): the
 * absence register, the school's reasons and settings, the board and its
 * decisions, the candidates and the day proposal, the counter, the hours and
 * the pool.
 *
 * Beside lib/queries.ts rather than in it, for the bundle (see
 * lib/publication-queries.ts): that module is in every route's chunk graph,
 * and these hooks belong to /admin/cover, /admin/teacher-absence, the
 * reports' lazy tab and /teacher/franvaro. Only useQuery and useMutation are
 * used, which every route already carries.
 *
 * Everything goes through the gateway, which runs it as the caller under RLS
 * — an absence's reason reaches only the admin and the absent teacher — except
 * the one read a pool member makes of their own membership row, which RLS
 * (substitute_pool_members_own_select) answers directly.
 *
 * NOTHING HERE RETRIES A WRITE OR A 409: a refusal is an answer (COVER_STALE
 * means "read the board again", ABSENCE_HAS_DECISIONS asks a question), and
 * the pages render it.
 */

function useInvalidate() {
  const queryClient = useQueryClient();
  return (keys: readonly (readonly string[])[] = AFTER_COVER_WRITE) => {
    for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
  };
}

// ---------------------------------------------------------------------------
// The register
// ---------------------------------------------------------------------------

export interface AbsenceQuery {
  includeEnded?: boolean;
  /** YYYY-MM-DD: only absences still running on or after this day. */
  from?: string;
  userId?: string;
}

export function useAbsences(query: AbsenceQuery = {}, enabled = true) {
  const params = new URLSearchParams();
  if (query.includeEnded) params.set("includeEnded", "true");
  if (query.from) params.set("from", query.from);
  if (query.userId) params.set("userId", query.userId);
  const search = params.toString();
  return useQuery({
    queryKey: [...COVER_KEYS.absences, search],
    enabled,
    retry: false,
    queryFn: () => api.get<Absence[]>(`/api/v1/teacher-absences${search ? `?${search}` : ""}`),
  });
}

/** What a cover write says beside what it did: the gateway's CoverService. */
export interface CoverAnswer {
  /** Lessons whose notices could not be written (`afterCommit`). */
  unnotified?: string[];
  /** Lessons an undo gave another teacher than the one the decision took off, the lesson having changed hands since. */
  reassigned?: string[];
  /** Lessons an undo left with nobody, the lesson having no teacher any more. */
  untaught?: string[];
  /** Who an undo gave a lesson although they teach another then. */
  doubleBooked?: Array<{ lessonId: string; teacherId: string }>;
  /** Whom an undo put back who is at another school of the huvudman then: the schools, and at how many of the restored times. */
  restoredElsewhere?: { schools: string; times: number; first: string; timezone: string };
  /** The other school was not asked about every restored day. */
  elsewhereUnchecked?: boolean;
}

/**
 * The decision is made and stands. Where the class, the guardians and the colleagues of some lessons were not told, the person who decided is told so, for it is they who have to tell them
 * another way: a notice that is lost must not be lost silently. And an undo that could not put the absent back, because the lesson has another teacher now, says who the day got, that the
 * lesson has nobody, or that the one who got it has another lesson then.
 */
export function useCoverAnswerWarnings(): (result: CoverAnswer | undefined) => void {
  const t = useTranslations("coverBoard");
  const locale = useLocale();
  return (result) => {
    const unnotified = result?.unnotified?.length ?? 0;
    if (unnotified > 0) toast.warning(t("unnotified", { count: unnotified }), { duration: 20_000 });
    const reassigned = result?.reassigned?.length ?? 0;
    if (reassigned > 0) toast.warning(t("reassigned", { count: reassigned }), { duration: 20_000 });
    const untaught = result?.untaught?.length ?? 0;
    if (untaught > 0) toast.warning(t("untaught", { count: untaught }), { duration: 20_000 });
    const doubled = new Set((result?.doubleBooked ?? []).map((entry) => entry.lessonId)).size;
    if (doubled > 0) toast.warning(t("doubleBooked", { count: doubled }), { duration: 20_000 });
    if (result?.restoredElsewhere) {
      // The row the teacher was put back on shows no vikarie, and an absence ended early has no row left: the first time is what there is to look up, in the school's zone.
      const { schools, times, first, timezone } = result.restoredElsewhere;
      const when = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone }).format(new Date(first));
      toast.warning(t("restoredElsewhere", { count: times, schools, when }), { duration: 20_000 });
    }
    if (result?.elsewhereUnchecked) toast.warning(t("elsewhereUnchecked"), { duration: 20_000 });
  };
}

export function useAbsenceActions() {
  const warn = useCoverAnswerWarnings();
  const invalidate = useInvalidate();
  const create = useMutation({
    mutationFn: (input: AbsenceInput) => api.post<Absence>("/api/v1/teacher-absences", input),
    onSuccess: () => invalidate(),
  });
  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: AbsencePatch }) =>
      api.patch<Absence & CoverAnswer>(`/api/v1/teacher-absences/${id}`, patch),
    onSuccess: (result) => {
      warn(result);
      invalidate();
    },
  });
  const end = useMutation({
    mutationFn: ({ id, at, undoDecisions }: { id: string; at: string; undoDecisions?: boolean }) =>
      api.post<Absence & CoverAnswer>(`/api/v1/teacher-absences/${id}/end`, {
        at,
        ...(undoDecisions ? { undoDecisions: true } : {}),
      }),
    onSuccess: (result) => {
      warn(result);
      invalidate();
    },
  });
  const withdraw = useMutation({
    mutationFn: ({ id, undoDecisions }: { id: string; undoDecisions?: boolean }) =>
      api.post<Absence & CoverAnswer>(`/api/v1/teacher-absences/${id}/withdraw`, undoDecisions ? { undoDecisions: true } : {}),
    onSuccess: (result) => {
      warn(result);
      invalidate();
    },
  });
  return { create, update, end, withdraw };
}

// ---------------------------------------------------------------------------
// The school's reasons and settings
// ---------------------------------------------------------------------------

export function useAbsenceReasons(enabled = true) {
  return useQuery({
    queryKey: COVER_KEYS.reasons,
    enabled,
    retry: false,
    staleTime: 60_000,
    queryFn: () => api.get<AbsenceReason[]>("/api/v1/teacher-absence-reasons"),
  });
}

export function useReasonActions() {
  const invalidate = useInvalidate();
  const after = () => invalidate([COVER_KEYS.reasons]);
  const create = useMutation({
    mutationFn: (label: string) => api.post<AbsenceReason>("/api/v1/teacher-absence-reasons", { label }),
    onSuccess: after,
  });
  const update = useMutation({
    mutationFn: ({ id, ...body }: { id: string; label?: string; archived?: boolean; sortOrder?: number }) =>
      api.patch<AbsenceReason>(`/api/v1/teacher-absence-reasons/${id}`, body),
    onSuccess: after,
  });
  return { create, update };
}

export function useCoverSettings(enabled = true) {
  return useQuery({
    queryKey: COVER_KEYS.settings,
    enabled,
    retry: false,
    queryFn: () => api.get<CoverSettings>("/api/v1/cover/settings"),
  });
}

export function useUpdateCoverSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (settings: CoverSettings) => api.put<CoverSettings>("/api/v1/cover/settings", settings),
    onSuccess: (settings) => {
      queryClient.setQueryData(COVER_KEYS.settings, settings);
      // The pool preference moves every candidate's score; self-report seeds the reasons.
      void queryClient.invalidateQueries({ queryKey: COVER_KEYS.candidates });
      void queryClient.invalidateQueries({ queryKey: COVER_KEYS.reasons });
    },
  });
}

// ---------------------------------------------------------------------------
// The board
// ---------------------------------------------------------------------------

export function useCoverBoard(from: string, to: string) {
  return useQuery({
    queryKey: [...COVER_KEYS.board, from, to],
    retry: false,
    // A second admin's decision arrives by realtime; this is the fallback
    // when the socket is down.
    refetchInterval: 120_000,
    queryFn: () => api.get<Board>(`/api/v1/cover/board?from=${from}&to=${to}`),
  });
}

export function useCoverActions() {
  const invalidate = useInvalidate();
  const warn = useCoverAnswerWarnings();
  const decide = useMutation({
    mutationFn: ({ lessonId, ...body }: DecisionInput) =>
      api.post<{ lessonId: string; absenceId: string; warnings?: StaffingWarning[]; unnotified?: string[] }>(
        `/api/v1/cover/lessons/${lessonId}/decision`,
        body,
      ),
    onSuccess: warn,
    onSettled: () => invalidate(),
  });
  const undo = useMutation({
    mutationFn: ({ lessonId, absenceId }: { lessonId: string; absenceId: string }) =>
      api.delete<{ lessonId: string; absenceId: string } & CoverAnswer>(
        `/api/v1/cover/lessons/${lessonId}/decision?absenceId=${absenceId}`,
      ),
    onSuccess: warn,
    onSettled: () => invalidate(),
  });
  const bulk = useMutation({
    mutationFn: (input: BulkInput) => api.post<{ done: number } & CoverAnswer>("/api/v1/cover/bulk", input),
    onSuccess: warn,
    onSettled: () => invalidate(),
  });
  return { decide, undo, bulk };
}

export function useCoverCandidates(lessonId: string | null) {
  return useQuery({
    queryKey: [...COVER_KEYS.candidates, lessonId],
    enabled: lessonId !== null,
    retry: false,
    queryFn: () => api.get<Candidates>(`/api/v1/cover/lessons/${lessonId}/candidates`),
  });
}

/**
 * An absent rastvakt's pass on a date (Rastvakt i vardagen, 20261210090000):
 * its ranked candidates, and the decisions on it — a vikarie, or left
 * without one — each undoable. The board's own invalidation, since a pass
 * decided moves the board, the register's counts and the vikarie's week.
 */
export function usePassCandidates(pass: { shiftId: string; date: string } | null) {
  return useQuery({
    queryKey: [...COVER_KEYS.candidates, "pass", pass?.shiftId, pass?.date],
    enabled: pass !== null,
    retry: false,
    queryFn: () => api.get<PassCandidates>(`/api/v1/cover/supervision/${pass!.shiftId}/${pass!.date}/candidates`),
  });
}

export function usePassActions() {
  const invalidate = useInvalidate();
  const warn = useCoverAnswerWarnings();
  const decide = useMutation({
    mutationFn: ({ shiftId, date, ...body }: PassDecisionInput) =>
      api.post<{ shiftId: string; date: string; warnings?: StaffingWarning[] }>(
        `/api/v1/cover/supervision/${shiftId}/${date}/decision`,
        body,
      ),
    onSettled: () => invalidate([ALL_COVER, COVER_KEYS.candidates, ["supervisionWeek"]]),
  });
  const undo = useMutation({
    mutationFn: ({ shiftId, date }: { shiftId: string; date: string }) =>
      api.delete<{ shiftId: string; date: string } & CoverAnswer>(`/api/v1/cover/supervision/${shiftId}/${date}/decision`),
    onSuccess: warn,
    onSettled: () => invalidate([ALL_COVER, COVER_KEYS.candidates, ["supervisionWeek"]]),
  });
  /** The board read again: a pass the gateway says is no longer the board's. */
  const refresh = () => invalidate([ALL_COVER, ["supervisionWeek"]]);
  return { decide, undo, refresh };
}

/**
 * "Vikarie till markerade": the preview writes nothing (it is a POST because of what it carries), and is asked again for each change of the
 * substitute or the ticks; the write sends its basis back and is refused as COVER_PROPOSAL_STALE or COVER_NEW_WARNING when something moved.
 */
export function useSubstitutePreview(input: SubstitutePreviewInput | null) {
  return useQuery({
    // Not under a key a cover write invalidates: the write closes the dialog, and it asks anew when it opens.
    queryKey: ["coverSubstitutePreview", input],
    enabled: input !== null,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    // Counted again per tick: the last answer for the same substitute stays on screen meanwhile, never another's.
    placeholderData: (previous, previousQuery) =>
      (previousQuery?.queryKey[1] as SubstitutePreviewInput | null | undefined)?.substituteId === input?.substituteId ? previous : undefined,
    queryFn: () => api.post<SubstitutePreview>("/api/v1/cover/bulk/substitute/preview", input),
  });
}

export function useSubstituteApply() {
  const invalidate = useInvalidate();
  const warn = useCoverAnswerWarnings();
  return useMutation({
    mutationFn: (input: SubstituteApplyInput) => api.post<ApplyDayAnswer>("/api/v1/cover/bulk/substitute", input),
    onSuccess: warn,
    onSettled: () => invalidate(),
  });
}

/**
 * "Fördela dagen": a proposal is a POST that writes nothing, asked for on a
 * click (it reads the whole school's day), so it is a mutation here; apply
 * sends the proposal's basis back and is refused as COVER_PROPOSAL_STALE when
 * the day moved in between.
 */
export function useDayProposal() {
  return useMutation({
    mutationFn: ({ date, excludeUserIds }: { date: string; excludeUserIds?: string[] }) =>
      api.post<DayProposal>(`/api/v1/cover/days/${date}/proposal`, excludeUserIds?.length ? { excludeUserIds } : {}),
  });
}

/**
 * What POST /cover/days/:date/apply answers (cover-suggestions.service.ts `apply`; cover-apply.contract.test.ts holds the two together). A press
 * again after a lost answer, when every item is already this administrator's decision, answers `applied: 0` and how many were done.
 */
export interface ApplyDayAnswer {
  applied: number;
  alreadyApplied?: number;
  unnotified?: string[];
}

export function useApplyProposal() {
  const invalidate = useInvalidate();
  const warn = useCoverAnswerWarnings();
  return useMutation({
    mutationFn: ({
      date,
      basis,
      items,
    }: {
      date: string;
      basis: string;
      items: { lessonId: string; absenceId: string; userId: string }[];
    }) => api.post<ApplyDayAnswer>(`/api/v1/cover/days/${date}/apply`, { basis, items }),
    onSuccess: warn,
    onSettled: () => invalidate(),
  });
}

/** Fördela veckan: `date` is any day of the week. Writes nothing. */
export function useWeekProposal() {
  return useMutation({
    mutationFn: ({ date, excludeUserIds }: { date: string; excludeUserIds?: string[] }) =>
      api.post<WeekProposal>(`/api/v1/cover/weeks/${date}/proposal`, excludeUserIds?.length ? { excludeUserIds } : {}),
  });
}

/** The week's apply answers as the day's does (cover-apply.contract.test.ts). */
export function useApplyWeek() {
  const invalidate = useInvalidate();
  const warn = useCoverAnswerWarnings();
  return useMutation({
    mutationFn: ({
      date,
      basis,
      items,
    }: {
      date: string;
      basis: WeekProposal["basis"];
      items: { lessonId: string; absenceId: string; userId: string }[];
    }) => api.post<ApplyDayAnswer>(`/api/v1/cover/weeks/${date}/apply`, { basis, items }),
    onSuccess: warn,
    onSettled: () => invalidate(),
  });
}

// ---------------------------------------------------------------------------
// The counter and the hours
// ---------------------------------------------------------------------------

export function useCoverCounter(date: string) {
  return useQuery({
    queryKey: [...COVER_KEYS.counter, date],
    retry: false,
    queryFn: () => api.get<{ date: string; rows: CounterRow[] }>(`/api/v1/cover/counter?date=${date}`),
  });
}

export function useCoverHours(from: string, to: string, enabled = true) {
  return useQuery({
    queryKey: [...COVER_KEYS.hours, from, to],
    enabled,
    retry: false,
    queryFn: () => api.get<Hours>(`/api/v1/cover/hours?from=${from}&to=${to}`),
  });
}

// ---------------------------------------------------------------------------
// The pool
// ---------------------------------------------------------------------------

export function usePool(enabled = true) {
  return useQuery({
    queryKey: COVER_KEYS.pool,
    enabled,
    retry: false,
    queryFn: () => api.get<{ userId: string; createdAt: string }[]>("/api/v1/cover/pool"),
  });
}

export function usePoolActions() {
  const invalidate = useInvalidate();
  const after = () => invalidate([COVER_KEYS.pool, COVER_KEYS.candidates, COVER_KEYS.counter]);
  const add = useMutation({
    mutationFn: (userId: string) => api.post<{ userId: string }>("/api/v1/cover/pool", { userId }),
    onSuccess: after,
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api.delete<void>(`/api/v1/cover/pool/${userId}`),
    onSuccess: after,
  });
  return { add, remove };
}

/** A pool member's own row: whether "Min tillgänglighet" is theirs to keep. */
export function usePoolMembership(userId: string) {
  return useQuery({
    queryKey: [...COVER_KEYS.poolMembership, userId],
    retry: false,
    queryFn: async () => {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("SubstitutePoolMembers")
        .select("userId")
        .eq("userId", userId)
        .limit(1);
      if (error) throw new Error(error.message);
      return (data ?? []).length > 0;
    },
  });
}

/** An admin reads everybody's windows (or one member's); a teacher only their own. */
export function useAvailability(userId?: string, enabled = true) {
  return useQuery({
    queryKey: [...COVER_KEYS.availability, userId ?? "all"],
    enabled,
    retry: false,
    queryFn: () => api.get<PoolWindow[]>(`/api/v1/cover/availability${userId ? `?userId=${userId}` : ""}`),
  });
}

export function useAvailabilityActions() {
  const invalidate = useInvalidate();
  const after = () => invalidate([COVER_KEYS.availability, COVER_KEYS.candidates]);
  const add = useMutation({
    mutationFn: (input: PoolWindowInput) => api.post<PoolWindow>("/api/v1/cover/availability", input),
    onSuccess: after,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete<void>(`/api/v1/cover/availability/${id}`),
    onSuccess: after,
  });
  return { add, remove };
}
