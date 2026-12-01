import type { HistoryEntry, ScheduleHistory } from "./use-schedule-history";

/** A history for the tests of what writes to it: a write runs at once and its step goes to `steps`. What the test says in `rest` takes the place of the rest. */
export function historyOf(steps: HistoryEntry[] = [], rest: Partial<ScheduleHistory> = {}): ScheduleHistory {
  const push = (entry: HistoryEntry) => void steps.push(entry);
  return { push, write: (run) => run(push), clear: () => {}, ...rest } as ScheduleHistory;
}
