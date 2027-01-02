/** The database's own rule ("SchoolMenuDays_text_is_a_menu"): at most this much on at most this many lines. */
export const MENU_TEXT_MAX = 1000;
export const MENU_LINES_MAX = 12;

const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
/** A line holds something to read: a letter, a digit, a sign or a picture. */
const READABLE = /[\p{L}\p{N}\p{P}\p{S}]/u;
const CONTROL = /\p{Cc}/u;

/**
 * A day's text as it is kept: one dish per line with "\n" between, a tab a space, each line trimmed and the ones with nothing to
 * read left out. A text with nothing left is no text: null, which removes the day. What is not a text is left for the validator.
 */
export function menuText(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const lines = value
    .split(LINE_BREAK)
    .map((line) => line.replace(/\t/g, ' ').trim())
    .filter((line) => READABLE.test(line));
  return lines.length > 0 ? lines.join('\n') : null;
}

/** Of a text menuText has read: no control character is left but the line break. */
export function hasControlCharacter(text: string): boolean {
  return text.split('\n').some((line) => CONTROL.test(line));
}
