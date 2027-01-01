"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, api } from "@/lib/api";
import { STAFFING_KEYS } from "@/lib/staffing-keys";
import type { SupervisionArea, SupervisionRota, SupervisionShift } from "@/lib/supervision";

/**
 * Rastvaktsschema (migration 20261207090000), through the gateway: the tables
 * have no arm for a PostgREST session. Here and not in lib/queries, which is
 * in every app route's graph, for the one page that shows them.
 *
 * Every write reads the schedule again, and the load with it: a pass is an
 * uppdrag in the tjänstefördelning, and an area's countsAsTeaching moves
 * every pass on it into or out of the counted minutes.
 */
export const SUPERVISION_KEYS = {
  areas: ["supervisionAreas"],
  rota: ["supervisionRota"],
} as const;

export function useSupervisionAreas() {
  return useQuery({
    queryKey: SUPERVISION_KEYS.areas,
    queryFn: () => api.get<SupervisionArea[]>("/api/v1/supervision-areas"),
  });
}

export function useSupervisionRota(academicYearId: string | null) {
  return useQuery({
    queryKey: [...SUPERVISION_KEYS.rota, academicYearId],
    enabled: academicYearId !== null,
    // Read again whenever the page opens: the breaks are Raster's and Lunch-
    // sittningar's, the ram is an uppdrag, and none of their pages knows
    // this key to invalidate it.
    staleTime: 0,
    queryFn: () =>
      api.get<SupervisionRota>(`/api/v1/supervision-rota?academicYearId=${encodeURIComponent(academicYearId!)}`),
  });
}

/** An area as the dialog saves it. */
export interface AreaBody {
  name: string;
  siteId: string | null;
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
  duringRasts: boolean;
  duringLunch: boolean;
  guardsNeeded: number;
  countsAsTeaching: boolean;
}

/** A pass as the dialog saves it; the year only on a create. */
export interface ShiftBody {
  areaId: string;
  userId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  validFrom: string | null;
  validTo: string | null;
  note: string | null;
}

/**
 * Awaited: a write resolves once the schedule has been read again, so a pass
 * reopened right after a save is the saved one, not the one before it (the
 * dialog sends every field, and would PATCH the old ones back). The teacher
 * suggestions read the load, and the passes are in it.
 */
export function useInvalidate() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all(
      [
        SUPERVISION_KEYS.areas,
        SUPERVISION_KEYS.rota,
        STAFFING_KEYS.load,
        STAFFING_KEYS.suggestions,
        // A pass moved is a vacancy moved on the Vikarietavla and a week
        // changed (Rastvakt i vardagen): the board and the teacher's week.
        ["coverBoard"],
        ["supervisionWeek"],
      ].map((key) => queryClient.invalidateQueries({ queryKey: key })),
    );
}

/**
 * A refusal that says the page is behind — a clash with a pass saved
 * meanwhile (409), an area, pass or teacher gone or changed (409, 404) —
 * reads the schedule again before the dialog says it, so the dialog's own
 * clash question then names the other pass.
 */
function useInvalidateOnRefusal() {
  const invalidate = useInvalidate();
  const queryClient = useQueryClient();
  return (error: unknown) => {
    if (!(error instanceof ApiError) || (error.status !== 409 && error.status !== 404)) return undefined;
    // A teacher deactivated meanwhile leaves the dialog's list with the people read again.
    const people =
      error.code === "SUPERVISION_TEACHER_INACTIVE" ? [queryClient.invalidateQueries({ queryKey: ["people"] })] : [];
    return Promise.all([invalidate(), ...people]);
  };
}

export function useAreaMutations() {
  const invalidate = useInvalidate();
  const create = useMutation({
    mutationFn: (body: AreaBody) => api.post<SupervisionArea>("/api/v1/supervision-areas", body),
    onSuccess: invalidate,
  });
  const update = useMutation({
    mutationFn: ({ id, ...body }: AreaBody & { id: string }) =>
      api.patch<SupervisionArea>(`/api/v1/supervision-areas/${id}`, body),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/api/v1/supervision-areas/${id}`),
    onSuccess: invalidate,
  });
  return { create, update, remove };
}

export function useShiftMutations() {
  const invalidate = useInvalidate();
  const refused = useInvalidateOnRefusal();
  const create = useMutation({
    mutationFn: (body: ShiftBody & { academicYearId: string }) =>
      api.post<SupervisionShift>("/api/v1/supervision-shifts", body),
    onSuccess: invalidate,
    onError: refused,
  });
  const update = useMutation({
    mutationFn: ({ id, ...body }: ShiftBody & { id: string }) =>
      api.patch<SupervisionShift>(`/api/v1/supervision-shifts/${id}`, body),
    onSuccess: invalidate,
    onError: refused,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/api/v1/supervision-shifts/${id}`),
    onSuccess: invalidate,
  });
  return { create, update, remove };
}
