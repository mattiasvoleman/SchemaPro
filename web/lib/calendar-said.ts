/**
 * What an edit did to the published calendar, said after the sentence for the edit itself (g565).
 *
 * The published lessons that moved along go on the same line after a dash, in the words a drag says them in (putBackCalendar). What was removed is a sentence of its own with its
 * advice (editRemoved), so it follows a full stop: the two used to run together ("... flyttades med 2 kalenderlektioner togs bort"), and with nothing moved the removal hung on
 * the title with no mark between them. A count that is 0, missing or null (an older gateway) says nothing.
 */
export function calendarSaid(
  t: (key: string, values?: Record<string, string | number>) => string,
  said: string,
  answer: { propagatedLessons?: number | null; removedCalendarLessons?: number | null },
): string {
  const moved = answer.propagatedLessons;
  const removed = answer.removedCalendarLessons;
  const withMoved = moved && moved > 0 ? `${said} — ${t("putBackCalendar", { count: moved })}` : said;
  return removed && removed > 0 ? `${withMoved}. ${t("editRemoved", { count: removed })}` : withMoved;
}
