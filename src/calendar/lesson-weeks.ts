/**
 * LEKTIONENS VECKOR: delning och sammanslagning av en lektions fönster (E6, Veckor på brädet).
 *
 * En lektions veckor är redan tre fält: `recurrence` (alla, udda eller jämna veckor efter ISO-veckonumret), `startDate` och `endDate`, båda inklusive, null
 * betyder läsårets början respektive slut (lesson-recurrence.ts, `runsOn`). Att ändra en lektion "från vecka N" är att dela dess fönster i två (eller tre,
 * med en period) och låta var och en bära sin ändring. Det här är den rena delen: vad fönstren blir och när två får slås ihop igen. Skrivningen och
 * raderna ligger i `lesson-split.service.ts`.
 *
 * VECKANS IDENTITET ÄR DESS MÅNDAG. Ett veckonummer upprepas mellan år och ger ingen vecka ensam, och ett läsår börjar inte på en måndag: produktionens läsår
 * börjar en lördag, och veckan som rymmer lördagen har ingen skoldag i läsåret alls (web/lib/placement-weeks.ts har samma regel, och
 * lesson-weeks.contract.spec.ts håller de två till en lista). Servern tar därför ett DATUM, en måndag, aldrig ett nummer.
 *
 * DELNINGEN ÄR EN UPPDELNING AV DATUM. `A` med fönstret `{r, s, e}` delas vid måndagen `D` i `{r, s, D−1}` och `{r, D, e}`, och med en period `[D, E]`
 * i tre: före, i perioden och efter. Paritet och allt annat ärvs, så varje datum som `A` kördes på körs av exakt en av delarna, och inget datum som `A`
 * inte körde på körs av någon (egenskapsprovet i lesson-weeks.spec.ts: läsår som börjar lördag till onsdag, ett läsår på 53 ISO-veckor med två udda veckor i
 * rad, alla tre sorters veckor och fönster som börjar före, i och efter `D`). En del som inte kör på någon skoldag i läsåret utelämnas: den vore en lektion som
 * aldrig hålls.
 *
 * SAMMANSLAGNINGEN lägger fönster som följer på varandra: samma paritet och inget datum mellan dem som lektionen skulle ha kört på. Den lägger aldrig till en
 * vecka (luckan får bara bestå av veckor lektionen ändå inte kör) och aldrig två fönster som överlappar (det vore en lektion två gånger i samma vecka).
 *
 * PUR: datum är 'YYYY-MM-DD' och jämförs som text; kalenderaritmetiken är school-weeks.ts och veckoräkningen lesson-recurrence.ts.
 */
import type { LessonRecurrence } from '@prisma/client';
import { runsOn, type RecurrenceWindow } from './lesson-recurrence';
import { addDays, dayOf, mondayOf, parseDay } from './school-weeks';

/** Vilka veckor en lektion kör: det som skiljer två halvor av samma lektion. */
export interface LessonWindow {
  recurrence: LessonRecurrence;
  /** Första dagen inklusive, eller null: från läsårets början. */
  startDate: string | null;
  /** Sista dagen inklusive, eller null: till läsårets slut. */
  endDate: string | null;
}

/** Läsårets första och sista dag, inklusive. */
export interface YearDays {
  startDate: string;
  endDate: string;
}

/** Skoldagarna i en vecka: måndag till fredag (motorns SCHEDULE_DAYS). */
const SCHOOL_DAYS = 5;

const asDate = (value: string | null): Date | null => (value === null ? null : parseDay(value.slice(0, 10)));

const runs = (window: RecurrenceWindow, day: string): boolean => runsOn(window, parseDay(day));

/** Om lektionen körs på det här datumet: servern läser det som `runsOn` gör, så publiceringen och domen är av samma mening. */
export function runsOnDay(window: LessonWindow, day: string): boolean {
  return runs({ recurrence: window.recurrence, startDate: asDate(window.startDate), endDate: asDate(window.endDate) }, day);
}

/**
 * Måndagarna i de veckor av läsåret som har en skoldag (måndag till fredag) i sig, i ordning: en vecka som bara har en lördag i läsåret är ingen vecka av det,
 * och ett läsår som börjar på en onsdag har sin första vecka (med två dagar som räknas).
 */
export function schoolWeeksOfYear(year: YearDays): string[] {
  const mondays: string[] = [];
  const last = parseDay(year.endDate).getTime();
  // Ett läsår är inte längre än några hundra veckor; gränsen hindrar ett felaktigt datum från att loopa.
  for (let monday = mondayOf(parseDay(year.startDate)); monday.getTime() <= last && mondays.length < 120; monday = addDays(monday, 7)) {
    const friday = dayOf(addDays(monday, SCHOOL_DAYS - 1));
    if (friday >= year.startDate) mondays.push(dayOf(monday));
  }
  return mondays;
}

/** Läsårets skoldagar, i ordning: samma läsår frågas många gånger (varje halva, varje sammanslagning), så svaret sparas. */
const schoolDayCache = new Map<string, readonly string[]>();

function schoolDaysOfYear(year: YearDays): readonly string[] {
  const key = `${year.startDate}|${year.endDate}`;
  const cached = schoolDayCache.get(key);
  if (cached) return cached;
  const days: string[] = [];
  for (const monday of schoolWeeksOfYear(year)) {
    for (let offset = 0; offset < SCHOOL_DAYS; offset += 1) {
      const day = dayOf(addDays(parseDay(monday), offset));
      if (day >= year.startDate && day <= year.endDate) days.push(day);
    }
  }
  if (schoolDayCache.size > 64) schoolDayCache.clear();
  schoolDayCache.set(key, days);
  return days;
}

/** Skoldagarna (måndag till fredag) i läsåret som ligger i `[from, to]`, i ordning. */
const schoolDaysOf = (year: YearDays, from: string, to: string): string[] => schoolDaysOfYear(year).filter((day) => day >= from && day <= to);

/** Om fönstret kör på någon skoldag i läsåret, i spannet om ett sådant ges: en halva som aldrig hålls är ingen lektion. */
export function runsInYear(window: LessonWindow, year: YearDays, within?: { from: string; to: string }): boolean {
  const from = within && within.from > year.startDate ? within.from : year.startDate;
  const to = within && within.to < year.endDate ? within.to : year.endDate;
  const recurrence = { recurrence: window.recurrence, startDate: asDate(window.startDate), endDate: asDate(window.endDate) };
  return schoolDaysOf(year, from, to).some((day) => runs(recurrence, day));
}

export type SplitRefusal =
  /** `from` är ingen måndag. */
  | 'FROM_NOT_A_MONDAY'
  /** `from` ligger före läsårets första skolvecka eller efter dess sista. */
  | 'FROM_OUTSIDE_YEAR'
  /** Perioden slutar före den börjar. */
  | 'TO_BEFORE_FROM'
  /** Lektionen kör på ingen skoldag från `from` (dess sista dag ligger före, eller bara veckor av en annan paritet återstår). */
  | 'NOTHING_FROM'
  /** Lektionen kör på ingen skoldag i perioden. */
  | 'NOTHING_IN_PERIOD';

export type Split =
  | {
      ok: true;
      /** Det som låg före `from`; null när lektionen inte körde före (då är det hela lektionen som gäller från `from`). */
      before: LessonWindow | null;
      /** Det som gäller från `from` (och till perioden slut): den del som får ändringen. */
      middle: LessonWindow;
      /** Det som ligger efter perioden, som förut; null utan period eller när lektionen slutar i perioden. */
      after: LessonWindow | null;
    }
  | { ok: false; reason: SplitRefusal };

/**
 * Delar `window` vid måndagen `from`, och med `to` (sista dagen i perioden, inklusive: den rundas upp till veckans söndag) i tre.
 * `before` är null när lektionen inte kör före `from`: hela lektionen gäller från `from` och ändringen är en vanlig ändring.
 */
export function splitWindow(window: LessonWindow, year: YearDays, from: string, to?: string | null): Split {
  if (parseDay(from).getUTCDay() !== 1) return { ok: false, reason: 'FROM_NOT_A_MONDAY' };
  const weeks = schoolWeeksOfYear(year);
  if (weeks.length === 0 || from < weeks[0]! || from > weeks[weeks.length - 1]!) return { ok: false, reason: 'FROM_OUTSIDE_YEAR' };
  const periodEnd = to ? dayOf(addDays(mondayOf(parseDay(to)), 6)) : null;
  if (periodEnd !== null && periodEnd < from) return { ok: false, reason: 'TO_BEFORE_FROM' };

  if (!runsInYear(window, year, { from, to: year.endDate })) return { ok: false, reason: 'NOTHING_FROM' };

  const start = window.startDate?.slice(0, 10) ?? null;
  const end = window.endDate?.slice(0, 10) ?? null;
  const earlier: LessonWindow | null =
    start !== null && start >= from ? null : { recurrence: window.recurrence, startDate: start, endDate: dayOf(addDays(parseDay(from), -1)) };
  // Ingenting före `from` att dela av (lektionen börjar vid eller efter, eller kör inte på någon skoldag före): hela lektionen gäller från `from`, och dess egen
  // första dag behålls, så att en ändring av den inte rör fönstret.
  const before = earlier !== null && runsInYear(earlier, year) ? earlier : null;
  const middleEnd = periodEnd !== null && (end === null || periodEnd < end) ? periodEnd : end;
  const middle: LessonWindow = { recurrence: window.recurrence, startDate: before === null ? start : from, endDate: middleEnd };
  const later: LessonWindow | null =
    periodEnd !== null && (end === null || periodEnd < end)
      ? { recurrence: window.recurrence, startDate: dayOf(addDays(parseDay(periodEnd), 1)), endDate: end }
      : null;

  if (!runsInYear(middle, year)) return { ok: false, reason: 'NOTHING_IN_PERIOD' };
  return { ok: true, before, middle, after: later !== null && runsInYear(later, year) ? later : null };
}

export type MergeRefusal =
  /** Olika paritet: en udda och en jämn lektion är två lektioner, inte två halvor. */
  | 'RECURRENCE'
  /** Fönstren överlappar: de kör samma vecka, och en sammanslagning vore en lektion som hålls en gång mindre. */
  | 'OVERLAP'
  /** Det finns veckor mellan dem som lektionen skulle ha kört på: en sammanslagning lägger till dem. */
  | 'GAP';

export type Merge = { ok: true; window: LessonWindow } | { ok: false; reason: MergeRefusal };

/** Före i tiden först: ett fönster utan första dag börjar före alla andra. */
const startOf = (window: LessonWindow): string => window.startDate?.slice(0, 10) ?? '';

/**
 * Slår ihop två fönster av samma lektion: det som börjar först och det som följer. Går om de har samma paritet, inte överlappar och ingen skoldag i luckan
 * mellan dem är en dag lektionen skulle ha kört (en lucka av veckor av den andra pariteten är ingen lucka).
 */
export function mergeWindows(a: LessonWindow, b: LessonWindow, year: YearDays): Merge {
  if (a.recurrence !== b.recurrence) return { ok: false, reason: 'RECURRENCE' };
  const [first, second] = startOf(a) <= startOf(b) ? [a, b] : [b, a];
  const firstEnd = first.endDate?.slice(0, 10) ?? null;
  const secondStart = second.startDate?.slice(0, 10) ?? null;
  // En öppen ände (null) räcker så långt som läsåret: ett första fönster utan slut, eller ett andra som börjar från läsårets början, överlappar det andra.
  if (firstEnd === null || secondStart === null || firstEnd >= secondStart) return { ok: false, reason: 'OVERLAP' };
  const gap = schoolDaysOf(year, dayOf(addDays(parseDay(firstEnd), 1)), dayOf(addDays(parseDay(secondStart), -1)));
  if (gap.some((day) => runsOnDay({ recurrence: first.recurrence, startDate: null, endDate: null }, day))) return { ok: false, reason: 'GAP' };
  return { ok: true, window: { recurrence: first.recurrence, startDate: first.startDate, endDate: second.endDate } };
}
