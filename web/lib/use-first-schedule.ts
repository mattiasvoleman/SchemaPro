import { useQuery } from "@tanstack/react-query";
import { fetchFirstSchedule, firstScheduleKey, isActive, POLL_MS } from "@/lib/first-schedule";

/*
 * The year's latest run of Lägg ett första schema, read once for the button and the panel alike (one query, one poll). A going run is read every few seconds while the tab
 * is looked at; a run started on another computer is met when the window is looked at again.
 */
export function useFirstSchedule(yearId: string) {
  return useQuery({
    queryKey: firstScheduleKey(yearId),
    queryFn: () => fetchFirstSchedule(yearId),
    refetchInterval: (query) => (query.state.data && isActive(query.state.data) ? POLL_MS : false),
    refetchOnWindowFocus: true,
    staleTime: 2_000,
  });
}
