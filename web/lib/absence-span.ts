/*
 * The time of day an absence report is about, as it is read: *till 10.00* (comes later) and *från 13.10* (goes home) instead of
 * the 00:00 and 23:59 they are stored with. Its own module: the family's pages take it without the school's desk.
 */

const DAY_STARTS = "00:00";
const DAY_ENDS = "23:59";

export interface SpanWords {
  fullDay: () => string;
  until: (time: string) => string;
  // Not `from`: the scan of direct reads takes every call of that name for a table (lib/direct-reads.test.ts).
  onwards: (time: string) => string;
}

export function absenceSpan(report: { startTime: string | null; endTime: string | null }, words: SpanWords): string {
  if (!report.startTime) return words.fullDay();
  const from = report.startTime.slice(0, 5);
  const to = report.endTime?.slice(0, 5) ?? "";
  if (from === DAY_STARTS && to !== "") return words.until(to);
  if (to === DAY_ENDS) return words.onwards(from);
  return `${from}–${to}`;
}
