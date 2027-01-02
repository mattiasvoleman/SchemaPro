/**
 * A pasted menu, split into days. Only the web reads a paste: what is saved is one text per date, and the page shows every day
 * before anything is written.
 *
 *   - A day begins at a line that starts with a weekday (a whole word: "Tisdagssoppa" is a dish) or with a date (2027-01-11,
 *     11/1, 11 januari). A date wins over a weekday written beside it, and the day says that they disagree. "Onsdag och torsdag"
 *     is both days.
 *   - "Vecka 3", "v. 3" or a line that is only a span of dates moves to that week. With no such line, a weekday earlier than the
 *     one before it begins the next week, and the same weekday again ("Måndag vegetariskt:", a table's row to a dish) is the same day.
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

/** The day and month in the year that puts them nearest `to`, or null where no year about it has such a day. */
const dayMonthNear = (day: number, month: number, to: string): string | null => nearest(yearsAbout(to).map((year) => dateOf(year, month, day)), to);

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
    const date = dayMonthNear(Number(slash[1]), Number(slash[2]), first);
    return date ? { date, rest } : null;
  }
  const named = /^(\d{1,2})(?::e)?\s+(\p{L}+)\.?(?:\s+(\d{4}))?(?![\p{L}\d])/u.exec(text);
  const month = named ? MONTHS[named[2]!.toLowerCase()] : undefined;
  // "1 maj-buffé" and "6 juni-tårta" are dishes: the month is the first half of a word.
  if (!named || month === undefined || /^-\p{Ll}/u.test(text.slice(named[0].length))) return null;
  const years = named[3] ? [Number(named[3])] : yearsAbout(first);
  const date = nearest(years.map((year) => dateOf(year, month, Number(named[1]))), first);
  return date ? { date, rest: text.slice(named[0].length) } : null;
}

interface Heading {
  weekday?: number;
  /** A second day of the same line, "Onsdag och torsdag": what follows is both days'. */
  second?: number;
  date?: string;
  /** What follows the day on its line. */
  rest: string;
}

const BULLET = /^(?:[•·▪●◦*]|[-–—](?=\s))\s*/;
/** A line without the bold marks of a chat or a document ("**Måndag:**"), its bullet and its runs of spaces. */
const clean = (line: string): string => line.replace(/\*\*|__/g, "").trim().replace(BULLET, "").replace(/\s+/g, " ");
/** What is left on a day's line: marks that stand by themselves ("!", a picture) are no dish. */
const content = (rest: string): string => {
  const text = clean(rest.replace(/^(?:[\p{P}\p{S}\p{M}\u200d]*(?:\s+|$))+/u, "").replace(/^[\s:.,)|\-–—]+/, ""));
  return /[\p{L}\p{N}]/u.test(text) ? text : "";
};
/** What may stand right after a weekday for the word to be the day: its end, a space, a digit, a mark or a picture. */
const AFTER_DAY = /^(?:$|[\s\d\p{P}\p{S}])/u;
const SECOND_DAY = /^\s*(?:[/&+,]|(?:och|and)(?!\p{L}))\s*(\p{L}+)(.*)$/u;

/**
 * "Måndag - 18/1", "Måndag: 18 januari", "Måndag 18.1": a date set apart by a mark, or written with a dot. With nothing, a mark
 * or a capital after it, it is the day's date. With small letters after it, only where it is the weekday named and cannot be read
 * as a part of a whole: "18/1 köttbullar" is a date, "1/2 kyckling" a dish. With a dot, only where it is the weekday named.
 */
function dateApart(text: string, first: string, weekday: number): { date: string; rest: string } | null {
  const mark = /^[-–—:|]\s*\(?/.exec(text)?.[0] ?? "";
  const after = text.slice(mark.length);
  const dot = /^(\d{1,2})\.(\d{1,2})(?![\d\p{L}])\.?/u.exec(after);
  if (dot) {
    const date = dayMonthNear(Number(dot[1]), Number(dot[2]), first);
    return date && weekdayOf(date) === weekday ? { date, rest: after.slice(dot[0].length) } : null;
  }
  const found = mark === "" ? null : dateAt(after, first, false);
  if (!found) return null;
  if (/^(?:\s*$|\s*[:)|]|\s+[-–—]|\s+\p{Lu})/u.test(found.rest)) return found;
  const part = /^(\d{1,2})\/(\d{1,2})/.exec(after);
  const aPartOfAWhole = part !== null && Number(part[1]) < Number(part[2]) && Number(part[2]) <= 10;
  return !aPartOfAWhole && /^\s+\p{Ll}/u.test(found.rest) && weekdayOf(found.date) === weekday ? found : null;
}

function headingOf(line: string, first: string): Heading | null {
  // What stands before the day is passed over: "## Måndag", a picture.
  const word = /^(\p{L}+)(.*)$/u.exec(line.replace(/^[^\p{L}\p{N}]+/u, ""));
  const name = word?.[1]!.toLowerCase() ?? "";
  const weekday = FULL_DAYS[name] ?? SHORT_DAYS[name];
  if (!word || weekday === undefined) {
    const dated = dateAt(line, first, true);
    if (!dated) return null;
    const rest = content(dated.rest);
    // "18/1 Måndag": the day's name beside its date is no dish.
    const beside = /^(\p{L}+)(.*)$/u.exec(rest);
    const named = beside?.[1]!.toLowerCase() ?? "";
    const its = ALSO_WORDS.has(named) ? undefined : (FULL_DAYS[named] ?? SHORT_DAYS[named]);
    return beside && its !== undefined && AFTER_DAY.test(beside[2]!)
      ? { weekday: its, date: dated.date, rest: content(beside[2]!) }
      : { date: dated.date, rest };
  }
  let rest = word[2]!;
  const follows = ALSO_WORDS.has(name) ? /^(?:$|\.?\s*[:\d]|\s+[-–—])/ : AFTER_DAY;
  if (!follows.test(rest)) return null;
  // "Måndag-fredag: frukt" names no one day.
  const range = /^\s*[-–—]\s*(\p{L}+)/u.exec(rest)?.[1]!.toLowerCase();
  if (range !== undefined && (FULL_DAYS[range] ?? SHORT_DAYS[range]) !== undefined) return null;
  let second: number | undefined;
  const pair = SECOND_DAY.exec(rest);
  const other = pair?.[1]!.toLowerCase() ?? "";
  const otherDay = FULL_DAYS[other] ?? SHORT_DAYS[other];
  if (pair && otherDay !== undefined && otherDay > weekday && !ALSO_WORDS.has(other) && AFTER_DAY.test(pair[2]!)) {
    second = otherDay;
    rest = pair[2]!;
  }
  rest = rest.replace(/^[\s.,(]+/, "").replace(/^(?:den|the)\s+/i, "");
  const dated = dateAt(rest, first, false) ?? dateApart(rest, first, weekday);
  return {
    weekday,
    ...(second !== undefined ? { second } : {}),
    ...(dated ? { date: dated.date } : {}),
    rest: content(dated ? dated.rest : rest),
  };
}

const MONTH_NAMES = Object.keys(MONTHS).join("|");
const WEEK_LINE = /^(?:(?:matsedel|meny|lunchmeny|lunch|menu)(?![\p{L}])[\s,:\-–—]*(?:för\s+)?)?(vecka|week|v\.?)\s*(\d{1,2})(?![\d\p{L}/])(.*)$/iu;
/** A week's title with other words before it: "Skolmatsedel vecka 3", "Veckans meny, v. 3". Asked of a line that is no day. */
const TITLE_WEEK = /^[^\d]{0,60}?(?:matsedel|meny|menu|lunch)[^\d]{0,60}?(?<![\p{L}])(vecka|week|v\.?)\s*(\d{1,2})(?![\d\p{L}/])(.*)$/iu;
/**
 * A "v" with no dot that words follow is a dish's name, "V8 grönsaksjuice". After a week's "v3" comes nothing, a mark, its dates,
 * its month, "meny", or a day.
 */
const AFTER_BARE_V = new RegExp(String.raw`^(?:\s*$|\s*[:,(|]|\s+[-–—]|\s*[-–—](?=\s|\d)|\s+(?:${MONTH_NAMES}|lunch|\p{L}*(?:matsedel|meny|menu|terminen))(?!\p{L}))`, "iu");
/** What a week's line often ends with: its dates, "(18–22 januari)". */
const DATE_SPAN = /^[\s(,:\-–—]*\d[\d\s/.\-–—]*(?:\p{L}+)?[\s).]*$/u;
const ONE_DATE = String.raw`(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|\d{1,2}(?::e)?\s+(?:${MONTH_NAMES})\.?(?:\s+\d{4})?)`;
const DAY_WORD = String.raw`(?:(?:${Object.keys({ ...FULL_DAYS, ...SHORT_DAYS }).join("|")})\.?\s+(?:den\s+)?)?`;
const SPAN_TO = String.raw`(?:[-–—]|till och med|till|t\.o\.m\.|to)`;
/** What may stand after a span and still leave it a week's title: its year, its week, "lunch". */
const SPAN_AFTER = String.raw`(?:\s*,?\s*(?:20\d\d|\(?(?:vecka|week|v\.?)\s*\d{1,2}\)?|matsedel|meny|lunch))?`;
/**
 * A line that is only a span of dates, with or without "Matsedel" before it: "18/1 - 22/1", "Måndag 18/1 - fredag 22/1",
 * "18–22 januari". It is the title of a week, and no day of it. The first group is the span's first date; where only the last one
 * is written whole ("18-22/1") the second group is that.
 */
const SPAN_LINE = new RegExp(
  String.raw`^(?:(?:matsedel|meny|lunchmeny|lunch|menu)(?!\p{L})[\s,:\-–—]*(?:för\s+)?)?\(?\s*${DAY_WORD}` +
    String.raw`(?:(${ONE_DATE})\s*${SPAN_TO}\s*${DAY_WORD}${ONE_DATE}` +
    String.raw`|\d{1,2}\s*${SPAN_TO}\s*${DAY_WORD}(\d{1,2}(?:\/\d{1,2}|\s+(?:${MONTH_NAMES})\.?(?:\s+\d{4})?)))` +
    String.raw`\s*\)?${SPAN_AFTER}\s*[.:]?$`,
  "iu",
);
/** The mark of a list out of a document: "1.", "a)", a bullet of any font. */
const LIST_MARK = /^(?:\d{1,2}[.)]|[a-z][.)]|o|[\p{P}\p{S}\p{Co}]{1,2})$/iu;

/** A table's cell that is only a date, as a spreadsheet shows one: "18-jan", "18.1", "18/1.". */
const asDate = (cell: string): string =>
  cell.replace(/^(\d{1,2})-(?=(?:jan|feb|mar|apr|maj|jun|jul|aug|sep|okt|oct|nov|dec)\.?$)/iu, "$1 ").replace(/^(\d{1,2})[./](\d{1,2})\.?$/, "$1/$2");

export function parsePastedMenu(pasted: string, firstMonday: string): PastedMenu {
  // A "måndag" copied out of a PDF may come with its ring apart.
  const text = pasted.normalize("NFC");
  const days = new Map<string, PastedDay>();
  const unplaced: string[] = [];
  let monday = firstMonday;
  let lastWeekday = 0;
  /** The day being written, two where its line named two. */
  let current: PastedDay[] = [];

  const add = (line: string) => {
    if (line === "") return;
    if (current.length === 0) unplaced.push(line);
    else for (const day of current) day.lines.push(line);
  };
  const open = (heading: Heading) => {
    let date = heading.date;
    if (date === undefined) {
      const weekday = heading.weekday!;
      if (weekday < lastWeekday) monday = shiftDate(monday, 7);
      date = shiftDate(monday, weekday - 1);
    }
    monday = mondayOf(date);
    // The days after follow the weekday the line names: a date that disagrees with it must not move them a week.
    lastWeekday = heading.second ?? heading.weekday ?? weekdayOf(date);
    const dayAt = (at: string): PastedDay => {
      const day = days.get(at) ?? { date: at, lines: [] };
      days.set(at, day);
      return day;
    };
    const day = dayAt(date);
    if (heading.weekday !== undefined && heading.weekday !== weekdayOf(date)) day.writtenWeekday = heading.weekday;
    const second = heading.second === undefined ? date : shiftDate(monday, heading.second - 1);
    current = second === date ? [day] : [day, dayAt(second)];
  };
  const moveTo = (week: string) => {
    monday = week;
    lastWeekday = 0;
    current = [];
  };
  /** One line, or a table's first cell: a week, a day, or neither (false). */
  const read = (line: string): boolean => {
    const span = SPAN_LINE.exec(line);
    const from = span ? dateAt(span[1] ?? span[2]!, firstMonday, false) : null;
    if (from) {
      moveTo(mondayOf(from.date));
      return true;
    }
    const plain = WEEK_LINE.exec(line);
    const title = plain || headingOf(line, firstMonday) ? null : TITLE_WEEK.exec(line);
    // Among the days such a line is a title only where it ends with its week: "Lunchsallad v. 3: Caesarsallad" is a dish.
    const week = plain ?? (title && (days.size === 0 || DATE_SPAN.test(title[3]!) || content(title[3]!) === "") ? title : null);
    const rest = week?.[3] ?? "";
    const aDish = week?.[1]!.toLowerCase() === "v" && !AFTER_BARE_V.test(rest) && !DATE_SPAN.test(rest) && !headingOf(content(rest), firstMonday);
    const found = week && !aDish ? mondayOfWeek(Number(week[2]), firstMonday) : null;
    if (found !== null) {
      moveTo(found);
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
      let first = asDate(clean(label));
      // A column of dates beside the days, "Måndag, 18/1, Köttbullar" in three cells: the date is the day's.
      const named = headingOf(first, firstMonday);
      const dated = rest[0] === undefined ? "" : asDate(rest[0]);
      const beside = dated === "" ? null : headingOf(dated, firstMonday);
      if (named?.weekday !== undefined && named.date === undefined && named.rest === "" && beside && beside.weekday === undefined && beside.rest === "") {
        first = `${first} ${dated}`;
        rest.shift();
      }
      // A row with no label goes on with the day above it; a cell that is only a day's name is a heading row, not a dish.
      if (first !== "" && !read(first)) {
        // A line with no tab is no row of the table; "Vegetariskt:<tab>linser" and "1.<tab>Fisk" are lines of the day above.
        const aMark = LIST_MARK.test(first);
        if (current.length > 0 && (row.length === 1 || aMark || first.endsWith(":"))) {
          add([aMark ? "" : first, ...rest].join(" ").trim());
          continue;
        }
        current = [];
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
