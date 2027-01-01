/**
 * A pasted menu, split into days. Only the web reads a paste: what is saved is one text per date, and the page shows every day
 * before anything is written.
 *
 *   - A day begins at a line that starts with a weekday (a whole word: "Tisdagssoppa" is a dish) or with a date (2027-01-11,
 *     11/1, 11 januari). A date wins over a weekday written beside it, and the day says that they disagree.
 *   - "Vecka 3" or "v. 3" moves to the week of that number nearest the first one. With no such line, a weekday earlier than the
 *     one before it (or Monday again) begins the next week.
 *   - The lines after a day's line, and what follows the day on it, are the day's text, one line each.
 *   - A table out of a spreadsheet (tabs): the first column is the day or the date, the other cells are lines.
 *   - What comes before the first day, and what cannot be placed, is handed back apart, and saved nowhere.
 */
import { readTable } from "@/lib/column-table";
import { mondayOf, shiftDate, weekdayOf } from "@/lib/family-schedule";

export interface PastedDay {
  date: string;
  lines: string[];
  /** The weekday written beside a date that is another day, 1 Monday to 7 Sunday. */
  writtenWeekday?: number;
}

export interface PastedMenu {
  /** In date order. */
  days: PastedDay[];
  unplaced: string[];
}

const FULL_DAYS: Record<string, number> = {
  måndag: 1, tisdag: 2, onsdag: 3, torsdag: 4, fredag: 5, lördag: 6, söndag: 7,
  monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6, sunday: 7,
};
const SHORT_DAYS: Record<string, number> = {
  mån: 1, tis: 2, ons: 3, tor: 4, tors: 4, fre: 5, lör: 6, sön: 7,
  mon: 1, tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6, sun: 7,
};
/** Short forms that are also words of a dish ("Fri från nötter"): these need a colon, a date, a dash set apart or the line's end. */
const ALSO_WORDS = new Set(["fri", "sat", "sun"]);

const MONTHS: Record<string, number> = {
  januari: 1, februari: 2, mars: 3, april: 4, maj: 5, juni: 6, juli: 7, augusti: 8, september: 9, oktober: 10, november: 11, december: 12,
  january: 1, february: 2, march: 3, may: 5, june: 6, july: 7, august: 8, october: 10,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, okt: 10, oct: 10, nov: 11, dec: 12,
};

const msOf = (iso: string): number => Date.parse(`${iso}T00:00:00.000Z`);
const isoOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The date of a day and month in a year, or null where there is no such day. */
function dateOf(year: number, month: number, day: number): string | null {
  const ms = Date.UTC(year, month - 1, day);
  const made = new Date(ms);
  return made.getUTCMonth() === month - 1 && made.getUTCDate() === day ? isoOf(ms) : null;
}

/** Of the years about the first week, the one that puts the date nearest it. */
function nearest(candidates: Array<string | null>, to: string): string | null {
  let best: string | null = null;
  for (const candidate of candidates) {
    if (candidate !== null && (best === null || Math.abs(msOf(candidate) - msOf(to)) < Math.abs(msOf(best) - msOf(to)))) best = candidate;
  }
  return best;
}

const yearsAbout = (iso: string): number[] => {
  const year = Number(iso.slice(0, 4));
  return [year - 1, year, year + 1];
};

/** The Monday of the ISO week with this number that lies nearest `to`, or null where no year about it has one. */
function mondayOfWeek(week: number, to: string): string | null {
  return nearest(
    yearsAbout(to).map((year) => {
      // 4 January is always in week 1, and a week belongs to the year its Thursday is in.
      const monday = shiftDate(mondayOf(`${year}-01-04`), (week - 1) * 7);
      return Number(shiftDate(monday, 3).slice(0, 4)) === year ? monday : null;
    }),
    to,
  );
}

/** A date at the start of `text` and what follows it. `alone`: no weekday was written before it. */
function dateAt(text: string, first: string, alone: boolean): { date: string; rest: string } | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?![\d-])/.exec(text);
  if (iso) {
    const date = dateOf(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    return date ? { date, rest: text.slice(iso[0].length) } : null;
  }
  const slash = /^(\d{1,2})\/(\d{1,2})(?![\d/])/.exec(text);
  if (slash) {
    const rest = text.slice(slash[0].length);
    // "1/2 kyckling" is a dish: a date with no weekday before it is followed by nothing, a mark or a capital.
    if (alone && !/^(?:\s*$|\s*[:\-–—)]|\s+\p{Lu})/u.test(rest)) return null;
    const date = nearest(yearsAbout(first).map((year) => dateOf(year, Number(slash[2]), Number(slash[1]))), first);
    return date ? { date, rest } : null;
  }
  const named = /^(\d{1,2})(?::e)?\s+(\p{L}+)\.?(?:\s+(\d{4}))?(?![\p{L}\d])/u.exec(text);
  const month = named ? MONTHS[named[2]!.toLowerCase()] : undefined;
  if (!named || month === undefined) return null;
  const years = named[3] ? [Number(named[3])] : yearsAbout(first);
  const date = nearest(years.map((year) => dateOf(year, month, Number(named[1]))), first);
  return date ? { date, rest: text.slice(named[0].length) } : null;
}

interface Heading {
  weekday?: number;
  date?: string;
  /** What follows the day on its line. */
  rest: string;
}

const BULLET = /^(?:[•·▪●◦*]|[-–—](?=\s))\s*/;
const clean = (line: string): string => line.trim().replace(BULLET, "").replace(/\s+/g, " ");
const content = (rest: string): string => clean(rest.replace(/^[\s:.,)\-–—]+/, ""));

function headingOf(line: string, first: string): Heading | null {
  const word = /^(\p{L}+)(.*)$/u.exec(line);
  const name = word?.[1]!.toLowerCase() ?? "";
  const weekday = FULL_DAYS[name] ?? SHORT_DAYS[name];
  if (!word || weekday === undefined) {
    const dated = dateAt(line, first, true);
    return dated ? { date: dated.date, rest: content(dated.rest) } : null;
  }
  let rest = word[2]!;
  const follows = ALSO_WORDS.has(name) ? /^(?:$|\.?\s*[:\d]|\s+[-–—])/ : /^(?:$|[\s:.,\-–—(\d])/;
  if (!follows.test(rest)) return null;
  // "Måndag-fredag: frukt" names no one day.
  const range = /^\s*[-–—]\s*(\p{L}+)/u.exec(rest)?.[1]!.toLowerCase();
  if (range !== undefined && (FULL_DAYS[range] ?? SHORT_DAYS[range]) !== undefined) return null;
  rest = rest.replace(/^[\s.,(]+/, "").replace(/^(?:den|the)\s+/i, "");
  const dated = dateAt(rest, first, false);
  return { weekday, ...(dated ? { date: dated.date } : {}), rest: content(dated ? dated.rest : rest) };
}

const WEEK_LINE = /^(?:(?:matsedel|meny|lunchmeny|lunch|menu)(?![\p{L}])[\s,:\-–—]*(?:för\s+)?)?(?:vecka|week|v\.?)\s*(\d{1,2})(?![\d\p{L}/])(.*)$/iu;
/** What a week's line often ends with: its dates, "(18–22 januari)". */
const DATE_SPAN = /^[\s(,:\-–—]*\d[\d\s/.\-–—]*(?:\p{L}+)?[\s).]*$/u;

export function parsePastedMenu(pasted: string, firstMonday: string): PastedMenu {
  // A "måndag" copied out of a PDF may come with its ring apart.
  const text = pasted.normalize("NFC");
  const days = new Map<string, PastedDay>();
  const unplaced: string[] = [];
  let monday = firstMonday;
  let lastWeekday = 0;
  let current: PastedDay | null = null;

  const add = (line: string) => {
    if (line === "") return;
    if (current) current.lines.push(line);
    else unplaced.push(line);
  };
  const open = (heading: Heading) => {
    let date = heading.date;
    if (date === undefined) {
      const weekday = heading.weekday!;
      if (weekday < lastWeekday || (weekday === 1 && lastWeekday === 1)) monday = shiftDate(monday, 7);
      date = shiftDate(monday, weekday - 1);
    }
    monday = mondayOf(date);
    // The days after follow the weekday the line names: a date that disagrees with it must not move them a week.
    lastWeekday = heading.weekday ?? weekdayOf(date);
    current = days.get(date) ?? { date, lines: [] };
    days.set(date, current);
    if (heading.weekday !== undefined && heading.weekday !== weekdayOf(date)) current.writtenWeekday = heading.weekday;
  };
  /** One line, or a table's first cell: a week, a day, or neither (false). */
  const read = (line: string): boolean => {
    const week = WEEK_LINE.exec(line);
    const found = week ? mondayOfWeek(Number(week[1]), firstMonday) : null;
    if (week && found !== null) {
      monday = found;
      lastWeekday = 0;
      current = null;
      const rest = week[2]!;
      if (!DATE_SPAN.test(rest)) {
        const after = content(rest);
        if (after !== "" && !read(after)) unplaced.push(after);
      }
      return true;
    }
    const heading = headingOf(line, firstMonday);
    if (!heading) return false;
    open(heading);
    add(heading.rest);
    return true;
  };

  if (text.includes("\t")) {
    for (const row of readTable(text, "\t").rows) {
      const [label = "", ...cells] = row;
      const rest = cells.flatMap((cell) => cell.split(/\r\n|\r|\n/)).map(clean).filter((cell) => cell !== "");
      const first = clean(label);
      // A row with no label goes on with the day above it; a cell that is only a day's name is a heading row, not a dish.
      if (first !== "" && !read(first)) {
        current = null;
        unplaced.push([first, ...rest].join(" "));
        continue;
      }
      for (const cell of rest) {
        const heading = headingOf(cell, firstMonday);
        if (heading && heading.rest === "") unplaced.push(cell);
        else add(cell);
      }
    }
  } else {
    for (const raw of text.split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/)) {
      const line = clean(raw);
      if (line !== "" && !read(line)) add(line);
    }
  }

  return { days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)), unplaced };
}
