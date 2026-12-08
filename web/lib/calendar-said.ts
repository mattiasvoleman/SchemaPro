/**
 * What an edit did to the published calendar, said after the sentence for the edit itself (g565).
 *
 * The published lessons that moved along go on the same line after a dash, in the words a drag says them in (putBackCalendar). What was removed is a sentence of its own with its
 * advice (editRemoved), so it follows a full stop: the two used to run together ("... flyttades med 2 kalenderlektioner togs bort"), and with nothing moved the removal hung on
 * the title with no mark between them. A count that is 0, missing or null (an older gateway) says nothing.
 *
 * What the removed rows carried of the school's work on their days (a vikarie, a note, a room for the day: `removedWithDayWork`) is said after the removal as a sentence of its own,
 * for the count that is more than 0 and not otherwise: it goes with the rows, and Direkt used to take them without a word of it (g641).
 */
export function calendarSaid(
  t: (key: string, values?: Record<string, string | number>) => string,
  said: string,
  answer: { propagatedLessons?: number | null; removedCalendarLessons?: number | null; removedWithDayWork?: number | null },
): string {
  const moved = answer.propagatedLessons;
  const removed = answer.removedCalendarLessons;
  const carried = answer.removedWithDayWork;
  const withMoved = moved && moved > 0 ? `${said} — ${t("putBackCalendar", { count: moved })}` : said;
  if (!removed || removed <= 0) return withMoved;
  const sentence = `${withMoved}. ${t("editRemoved", { count: removed })}`;
  return carried && carried > 0 ? `${sentence} ${t("editRemovedCarried", { count: carried, removed })}` : sentence;
}
