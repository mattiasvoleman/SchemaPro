import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchHandoverRun, HANDOVER_WRITES, handoverKey, isActive, POLL_MS, writtenMark } from "@/lib/teacher-handover";

/*
 * The year's latest handover, read once for the form and the panel alike (one query, one poll). A going run is read every few seconds while the tab is looked at; one
 * started on another computer is met when the window is looked at again. When the run writes, or is taken back, what it wrote is read again.
 */
export function useHandoverRun(yearId: string | null) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: handoverKey(yearId ?? ""),
    queryFn: () => fetchHandoverRun(yearId!),
    enabled: yearId !== null,
    refetchInterval: (current) => (current.state.data && isActive(current.state.data) ? POLL_MS : false),
    refetchOnWindowFocus: true,
    staleTime: 2_000,
  });

  const mark = query.data === undefined ? null : writtenMark(query.data);
  const seen = useRef<{ year: string | null; mark: string | null }>({ year: yearId, mark: null });
  useEffect(() => {
    if (mark === null) return;
    const before = seen.current;
    seen.current = { year: yearId, mark };
    // The first read of a year is the state as it is, not a change.
    if (before.year !== yearId || before.mark === null || before.mark === mark) return;
    for (const key of HANDOVER_WRITES) void queryClient.invalidateQueries({ queryKey: [...key] });
  }, [mark, yearId, queryClient]);

  return query;
}
