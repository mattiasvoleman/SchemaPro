/** GET and PUT /api/v1/menu (src/school-menu): one text per school and day, about the food and never about a person. */
export interface SchoolMenuDay {
  date: string;
  /** One dish per line. */
  text: string;
}

export interface SchoolMenu {
  days: SchoolMenuDay[];
}

export interface SchoolMenuSave {
  days: Array<{
    date: string;
    /** null removes the day. */
    text: string | null;
    /** What the page had read, null where there was nothing. */
    previous: string | null;
  }>;
}

export interface SchoolMenuSaved {
  /** The days of the save that somebody else had changed since the page read them. */
  changed: string[];
}

/** The gateway's limits (src/school-menu), which the contract test holds these to. */
export const MENU_TEXT_MAX = 1000;
export const MENU_LINES_MAX = 12;
export const MENU_SAVE_DAYS_MAX = 60;
export const MENU_READ_DAYS_MAX = 42;
/** A day older than this is removed at the school's next save, and cannot be written. */
export const MENU_KEPT_DAYS = 400;

const READABLE = /[\p{L}\p{N}\p{P}\p{S}]/u;

/** A field's text as the gateway keeps it: one dish per line, each trimmed, the lines with nothing to read left out; null for none. */
export function menuTextOf(value: string): string | null {
  const lines = value
    .split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/)
    .map((line) => line.replace(/\t/g, " ").trim())
    .filter((line) => READABLE.test(line));
  return lines.length > 0 ? lines.join("\n") : null;
}

export type MenuTextProblem = "long" | "lines" | "control";

export function menuTextProblem(value: string): MenuTextProblem | null {
  const text = menuTextOf(value);
  if (text === null) return null;
  if ([...text].length > MENU_TEXT_MAX) return "long";
  const lines = text.split("\n");
  if (lines.length > MENU_LINES_MAX) return "lines";
  return lines.some((line) => /\p{Cc}/u.test(line)) ? "control" : null;
}

export const menuLines = (text: string): string[] => text.split("\n");

export const menuByDate = (days: readonly SchoolMenuDay[]): Map<string, string> => new Map(days.map((day) => [day.date, day.text]));
