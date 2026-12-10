/**
 * Whether a pupil is of age today: from the day Users.adultFrom names, in Europe/Stockholm. The database's rule
 * (app.pupil_is_of_age, 20270402090000), asked the same way for what the web draws; the database decides.
 */
export function isOfAge(adultFrom: string | null | undefined, now: Date = new Date()): boolean {
  if (!adultFrom) return false;
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return adultFrom.slice(0, 10) <= today;
}
