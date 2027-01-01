// Klassbyten och avslut med datum (E3a): the waiting changes of one pupil, and the three writes about them.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { BulkResult } from "@/lib/bulk-api";

/** One waiting change (PupilChangeView in the gateway). MOVE: the date is the first day in the class. END: the last day at school. */
export interface PupilChange {
  id: string;
  kind: "START" | "MOVE" | "END";
  date: string;
  /** Null for an end, and for a plan whose class has been deleted. */
  studentGroup: { id: string; name: string } | null;
  /** Why the change was not made when its day came; null while it still will be. */
  refusedCode: string | null;
}

export interface PlanPupilChange {
  studentId: string;
  kind: "START" | "MOVE" | "END";
  date: string;
  studentGroupId?: string;
}

export interface PlanPupilMoves {
  ids: string[];
  studentGroupId: string;
  date: string;
  dryRun: boolean;
}

export const PUPIL_CHANGES_KEY = ["pupilChanges"] as const;

/** What a change made now makes stale: as the person form's save of a class or a status. */
const AFTER_A_CHANGE = [PUPIL_CHANGES_KEY, ["people"], ["groupMemberships"], ["groupMembers"], ["lessonRoster"]] as const;

export function usePupilChanges(studentId: string, enabled = true) {
  return useQuery({
    queryKey: [...PUPIL_CHANGES_KEY, studentId],
    queryFn: () => api.get<PupilChange[]>(`/api/v1/users/${studentId}/changes`),
    enabled,
  });
}

/** How many wait to start in each class: asked before a class is deleted. */
export function useWaitingArrivals(enabled: boolean) {
  return useQuery({
    queryKey: [...PUPIL_CHANGES_KEY, "arrivals"],
    queryFn: () => api.get<{ byClass: Record<string, number> }>("/api/v1/pupil-changes/arrivals"),
    enabled,
  });
}

export function usePupilChangeWrites() {
  const queryClient = useQueryClient();
  const invalidate = () => {
    for (const queryKey of AFTER_A_CHANGE) void queryClient.invalidateQueries({ queryKey: [...queryKey] });
  };
  /** Plans a class change or an end, in place of a waiting one of the same sort. */
  const plan = useMutation({
    mutationFn: ({ studentId, ...body }: PlanPupilChange) => api.put<PupilChange[]>(`/api/v1/users/${studentId}/changes`, body),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: ({ studentId, changeId }: { studentId: string; changeId: string }) =>
      api.delete(`/api/v1/users/${studentId}/changes/${changeId}`),
    onSuccess: invalidate,
  });
  const applyNow = useMutation({
    mutationFn: ({ studentId, changeId }: { studentId: string; changeId: string }) =>
      api.post<PupilChange[]>(`/api/v1/users/${studentId}/changes/${changeId}/apply`),
    onSuccess: invalidate,
  });
  /** Moves several pupils from one day, all of them or none; a dry run writes nothing. */
  const planMoves = useMutation({
    mutationFn: (body: PlanPupilMoves) => api.post<BulkResult<never>>("/api/v1/pupil-changes/bulk", body),
    onSuccess: (result) => {
      if (result.applied) invalidate();
    },
  });
  return { plan, planMoves, remove, applyNow };
}
