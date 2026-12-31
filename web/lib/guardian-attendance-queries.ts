"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { ChildAttendance, GuardianAttendanceSettings } from "@/lib/guardian-attendance";

// ---------------------------------------------------------------------------
// The child's attendance for a guardian, and the school's choice to show it,
// through the gateway: it records each read of a child's attendance in the
// läslogg. A module of its own, not a section of a shared one, for the bundle.
// ---------------------------------------------------------------------------

const ROOT = ["guardianAttendance"] as const;
export const GUARDIAN_ATTENDANCE_KEYS = {
  child: (studentId: string | null) => [...ROOT, "child", studentId] as const,
  settings: [...ROOT, "settings"] as const,
};

/**
 * One child's läsår. Asked again whenever the page is come back to: a teacher
 * may have corrected a lesson, or the school may have stopped showing it, and
 * the app's thirty seconds and no refetch on focus would keep the old answer.
 */
export function useChildAttendance(studentId: string | null) {
  return useQuery({
    queryKey: GUARDIAN_ATTENDANCE_KEYS.child(studentId),
    enabled: studentId !== null,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    queryFn: () => api.get<ChildAttendance>(`/api/v1/family/attendance?studentId=${encodeURIComponent(studentId!)}`),
  });
}

export function useGuardianAttendanceSettings() {
  return useQuery({
    queryKey: GUARDIAN_ATTENDANCE_KEYS.settings,
    retry: false,
    queryFn: () => api.get<GuardianAttendanceSettings>("/api/v1/guardian-attendance/settings"),
  });
}

export function useSaveGuardianAttendance() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (shares: boolean) => api.put<GuardianAttendanceSettings>("/api/v1/guardian-attendance/settings", { shares }),
    onSuccess: (saved) => queryClient.setQueryData(GUARDIAN_ATTENDANCE_KEYS.settings, saved),
  });
}
