/**
 * What an edit did to the published calendar, said after the sentence for the edit itself (g565).
 *
 * The published lessons that moved along go on the same line after a dash, in the words a drag says them in (putBackCalendar). What was removed is a sentence of its own with its
 * advice (editRemoved), so it follows a full stop: the two used to run together ("... flyttades med 2 kalenderlektioner togs bort"), and with nothing moved the removal hung on
 * the title with no mark between them. A count that is 0, missing or null (an older gateway) says nothing.
 *
 * The lessons whose participants the edit changed (`audienceLessons`: a class or a pupil added or taken off, which the calendar's rows follow) are a sentence of their own too, between the
 * moved and the removed ones: the answer has always said how many, and no page told the school (g561).
 *
 * What the removed rows carried of the school's work on their days (a vikarie, a note, a room for the day: `removedWithDayWork`) is said after the removal as a sentence of its own,
 * for the count that is more than 0 and not otherwise: it goes with the rows, and Direkt used to take them without a word of it (g641).
 */
export function calendarSaid(
  t: (key: string, values?: Record<string, string | number>) => string,
  said: string,
  answer: { propagatedLessons?: number | null; removedCalendarLessons?: number | null; removedWithDayWork?: number | null; audienceLessons?: number | null },
): string {
  const moved = answer.propagatedLessons;
  const removed = answer.removedCalendarLessons;
  const carried = answer.removedWithDayWork;
  const audience = answer.audienceLessons;
  const withMoved = moved && moved > 0 ? `${said} — ${t("putBackCalendar", { count: moved })}` : said;
  const withAudience = audience && audience > 0 ? `${withMoved}. ${t("putBackAudience", { count: audience })}` : withMoved;
  if (!removed || removed <= 0) return withAudience;
  const sentence = `${withAudience}. ${t("editRemoved", { count: removed })}`;
  return carried && carried > 0 ? `${sentence} ${t("editRemovedCarried", { count: carried, removed })}` : sentence;
}
