/**
 * The tolerant reader of a described Skola24 file (Formatbeskrivare, X3): pure functions, no React, no network, no clock.
 *
 * WHAT IT DOES. Given a table (lib/column-table.ts readTable) and a description (lib/skola24-formats.ts), it says, for EVERY
 * column of the file, one of four things, and never nothing:
 *
 *   placed          the description knows the column and Rastra has a field for it: the field's id.
 *   unread          the description knows the column and Rastra reads nothing from it, and says WHY (a reason, worded by the page).
 *   personalNumber  a personnummer column: the description says so, or the column looks like one (lib/column-mapping.ts, X2's own
 *                   test). Dropped in the browser, never shown.
 *   unknown         the description does not know the column. It is named, and nobody guesses what it is.
 *
 * and, of the description's side, which documented columns the file does not have (`missing`).
 *
 * WHAT IT LEAVES TO X2. The reading ends in an `Assignment` (lib/column-mapping.ts): a field id for a placed column, null for a
 * column to read nothing from, undefined for an unknown one. X2's panel shows the columns, its `applyMapping` writes the table
 * the importers read, and the rules of Rastra (lengths, e-mail form, who may be a teacher) stay those importers'. Nothing here
 * checks a value, except the one row rule the description carries (a confidential mark).
 *
 * NOTHING IS GUESSED.
 *   - A column is placed on its HEADER, by the spellings the description lists. On POSITION only when the page states one fixed
 *     order (`order`) AND the file has no header row, which the caller says (`header: "absent"`), or which is decided from the first
 *     row when the page does not say (`"auto"`: the first row is data when a personnummer column holds a personnummer).
 *   - A description with no `order` (Elever: its page gives the order twice, differently) is never read on position.
 *   - `detectFormats` only OFFERS: what it finds is what the user may be asked, never applied by itself.
 *
 * NO PERSONNUMMER LEAVES THE BROWSER. A label that has the shape of a number is not shown (labelOf), a personnummer column is
 * never sampled, and nothing the reading SAYS holds a cell of one: `heldRows` are row NUMBERS. (`block` is X2's own table of cells and
 * keeps them in memory as X2's does; the personnummer columns in it are dropped before anything is shown or sent, by X2's applyMapping.)
 *
 * A PERSON WITH A CONFIDENTIAL MARK IS NEVER READ. The rows `heldRows` names are not in `block`: no cell of them is in a sample, a mapping,
 * a message or a CSV, and nobody has to remember to leave them out. The mark is a cell that does not say no (`isMark`) in a column the page calls
 * `sekretessmarkering` or whose header is another spelling of it (`markColumnsOf`), whatever description is chosen, or none (the panel holds the rows
 * of every such column before the user has chosen anything); a column that only MAY be one is said (`suspectedMarksOf`), and the user can say it is.
 */

import { FIELDS, type TemplateKind } from "@/lib/column-fields";
import { aliasAssignment, chooseHeaderRow, keysOf, labelOf, personalNumberColumns, type Assignment, type Block } from "@/lib/column-mapping";
import type { RawTable } from "@/lib/column-table";
import { hasPersonalNumber } from "@/lib/personal-number";
import { SKOLA24_FORMATS } from "@/lib/skola24-formats";
import type { FormatColumn, FormatDescriptor, UnreadReason } from "@/lib/skola24-format-types";

// ---------------------------------------------------------------------------
// What the reading says
// ---------------------------------------------------------------------------

export type Verdict =
  | { status: "placed"; column: string; field: string }
  | { status: "unread"; column: string; reason: UnreadReason }
  | { status: "personalNumber"; column: string | null }
  | { status: "unknown" };

export interface ReadColumn {
  index: number;
  /** The header as written, redacted; null for a header that has the shape of a number (lib/column-mapping.ts labelOf). */
  label: string | null;
  verdict: Verdict;
}

export interface FormatReading {
  /** The description's id. */
  format: string;
  /** What each column was placed by: its header, or its position in a file with no header row. */
  by: "header" | "position";
  /** X2's table of the file WITHOUT the held rows (`heldRows`); the personnummer columns in it are dropped by X2's applyMapping before anything is shown or sent. */
  block: Block;
  /** Every column of the file, in order. */
  columns: ReadColumn[];
  /** The documented columns the file has no column for. */
  missing: FormatColumn[];
  /** For X2: a field id for a placed column, null for a column to read nothing from, undefined for one nobody has placed. */
  assignment: Assignment;
  /** The file's row numbers with a confidential mark (the page's own column, or a column whose header spells it): held back, never read. They are not rows of `block`. */
  heldRows: number[];
  /** Read on headers, every documented column found under the page's own label, and no column the description does not know. */
  exact: boolean;
}

export interface ReadOptions {
  /** "present": the first row (or `headerRow`) holds the headers. "absent": there is none. "auto" (the default for a page that does not say): decided from the first row. */
  header?: "present" | "absent" | "auto";
  /** The file row the headers stand on, when the user said so (a title above them). Only with a header row. */
  headerRow?: number;
}

// ---------------------------------------------------------------------------
// Identity numbers: personnummer, and Skola24's TF numbers
// ---------------------------------------------------------------------------

/**
 * Whether a cell is the kind of number Skola24 puts in an ID column: a personnummer, a samordningsnummer or a TF number (ÅÅÅÅMMDDTFnn, seen in
 * all seven of the course files Skola24 publishes). Used to tell a data row from a header and to recognise a file; never to place or to keep a
 * value (a column the description marks as an ID column is dropped, whatever its cells).
 *
 * It IS the door's own test (lib/personal-number.ts), since the door knows the TF number: a TF number had not the shape of a personnummer, so a file
 * whose ID columns held only these was not recognised as a file whose first row is data, and its first row became the header, one person lost and the
 * numbers named as columns. The reader first had a form of its own for it; two forms of one number are two doors, and one of them is wrong.
 */
export function isIdentityNumber(cell: string | null | undefined): boolean {
  return hasPersonalNumber(cell);
}

// ---------------------------------------------------------------------------
// A file with no header row
// ---------------------------------------------------------------------------

/**
 * The block of a file whose first row is DATA: the headers are the description's own labels, every row of the file stays a row,
 * and the row numbers are the file's. A column the file has beyond the labels gets an empty header (named by position, as X2 names a
 * column with no header). `headerRowNumber` is 0: the header is on no row of the file (writeMappedTable says what that means).
 */
export function blockWithoutHeader(table: RawTable, labels: readonly string[]): Block | null {
  if (table.rows.length === 0) return null;
  // As wide as the FILE, not the description: a column no row has a cell for is no column of the file, and the reading names it as missing.
  let width = 0;
  for (const row of table.rows) if (row.length > width) width = row.length;
  const headers = Array.from({ length: width }, (_, at) => labels[at] ?? "");
  return chooseHeaderRow({ ...table, rows: [headers, ...table.rows], rowNumbers: [0, ...table.rowNumbers] }, 0);
}

/** Whether a file's first row is data, for a description that has a fixed order: one of its personnummer columns holds an identity number. */
function firstRowIsData(table: RawTable, columns: readonly FormatColumn[]): boolean {
  const first = table.rows[0];
  if (first === undefined) return false;
  return columns.some((column, at) => column.personalNumber === true && isIdentityNumber(first[at]));
}

// ---------------------------------------------------------------------------
// Placing columns
// ---------------------------------------------------------------------------

/** A header key without its `#n` (lib/column-mapping.ts keysOf writes `#2` for a header that stands twice). */
const baseOf = (key: string): string => key.replace(/#\d+$/, "");

/** The description's column for each column of the block, by the header's key. */
function byHeader(block: Block, columns: readonly FormatColumn[]): (FormatColumn | null)[] {
  return block.keys.map((key) => {
    const base = baseOf(key);
    return columns.find((column) => column.synonyms.includes(base)) ?? null;
  });
}

/** The description's column for each column of the block, by position: the n-th column is the n-th the page lists. */
function byPosition(block: Block, columns: readonly FormatColumn[]): (FormatColumn | null)[] {
  return block.keys.map((_, at) => columns[at] ?? null);
}

// ---------------------------------------------------------------------------
// A confidential mark: which columns say it, which cells mean it, and which columns may be one under another name
// ---------------------------------------------------------------------------

/**
 * What a cell of a column that is a confidential mark says when it does NOT mark the person: nothing, a zero or a no. Every other cell marks: Skola24's page
 * says "the number 1", but a school's file says it as `Ja`, `X`, `01`, `1.0` or `TRUE` (a source system's own spelling), and a person who is protected must not
 * be read because the spelling was not the one the page documents. The mistake that costs less is a row held that was not a mark (the dialog names it by number,
 * and a column the user decides is not a mark can be read again), and not a protected person read (g678-679, #679: the protection is as wide as the text says).
 */
const NOT_A_MARK = new Set(["", "0", "00", "0.0", "0,0", "-", "–", "—", "nej", "n", "no", "false", "f", "ingen"]);

export function isMark(cell: string | null | undefined): boolean {
  return !NOT_A_MARK.has((cell ?? "").trim().toLowerCase());
}

/**
 * The spellings of the confidential mark, as lib/column-mapping.ts writes a header (lower case, no space, punctuation or diacritic): the page's own column and the
 * other ways a source system writes the same word. A column whose header CONTAINS one of them, so also one with an addition (`Sekretessmarkering (J/N)`,
 * `Sekretessmarkerad elev`), holds its rows back WHATEVER description the user has chosen, or none, from the first preview (g670b). Any other header with one of
 * MARK_WORDS in it only makes the dialog say that it may be one (suspectedMarksOf).
 */
const MARK_SPELLINGS = [
  "sekretessmarkering",
  "sekretessmarkerad",
  "sekretessmarkerat",
  "skyddadidentitet",
  "skyddadeidentitet",
  "skyddadpersonuppgift",
  "skyddadepersonuppgift",
];
const isMarkHeader = (key: string): boolean => MARK_SPELLINGS.some((spelling) => key.includes(spelling));
// Sekretess, skyddad, hemlig, fingerad identitet (the law's words for a made-up one) and spärr, as the keys spell them.
const MARK_WORDS = /sekr|skydd|hemlig|fingerad|sparr/;

/** The columns of the block that are a confidential mark: by a spelling in their header, and the ones the user has said are (`treated`, by index). */
export function markColumnsOf(block: Block, treated: ReadonlySet<number> = NO_COLUMNS): number[] {
  const found: number[] = [];
  block.keys.forEach((key, index) => {
    if (isMarkHeader(baseOf(key)) || treated.has(index)) found.push(index);
  });
  return found;
}
const NO_COLUMNS: ReadonlySet<number> = new Set();

/** The file's row numbers whose cell is a mark in at least one of the columns. */
export function rowsMarkedIn(block: Block, columns: readonly number[]): number[] {
  if (columns.length === 0) return [];
  const rows: number[] = [];
  block.body.forEach((cells, at) => {
    if (columns.some((index) => isMark(cells[index]))) rows.push(block.rowNumbers[at]!);
  });
  return rows;
}

/** The rows a row rule holds back for a confidential mark: the page's own column (placed), and every column whose header has a spelling of the word. */
function heldRowsOf(block: Block, placed: readonly (FormatColumn | null)[]): number[] {
  const columns = new Set(markColumnsOf(block));
  placed.forEach((column, at) => {
    if (column?.confidentialMark === true) columns.add(at);
  });
  return rowsMarkedIn(block, [...columns]);
}

/** A column that may be a confidential mark under a name nobody listed, and how many of the rows that are read have a value that would be one. */
export interface SuspectedMark {
  index: number;
  rows: number;
}

const YES_WORDS = new Set(["ja", "j", "x", "yes", "y", "true", "sann"]);
const YES_NO_VALUES = new Set(["", "0", "1", "00", "01", "0.0", "1.0", "0,0", "1,0", "ja", "nej", "j", "n", "x", "yes", "no", "y", "true", "false", "f", "sann", "falsk"]);

/**
 * The columns that may be a confidential mark under another name, and are READ: those `ignore` does not say are placed or already a mark, whose header has
 * one of MARK_WORDS in it (`Sekretess`, `Skyddad`, `Skyddsombud`, `Hemlig`, `Fingerad identitet`, `Spärr`) with a value that would mark, or whose cells are only yes-and-no-like (`Ja`, `Nej`,
 * `X`, `TRUE`, 0, 1) with a yes in words. A column of 0 and 1 with another name is no more a mark than `Årskurs` is, so it is not said. Counted over the rows of
 * `block`, which are the rows that are read: a row the page's own column holds back is not one of them, and one row with a value in two columns is one in each.
 */
export function suspectedMarksOf(block: Block, ignore: (index: number) => boolean): SuspectedMark[] {
  const found: SuspectedMark[] = [];
  block.keys.forEach((key, index) => {
    if (ignore(index)) return;
    const cells = block.body.map((row) => (row[index] ?? "").trim().toLowerCase());
    const rows = cells.filter((cell) => isMark(cell)).length;
    if (rows === 0) return;
    const named = MARK_WORDS.test(baseOf(key));
    const yesNo = cells.every((cell) => YES_NO_VALUES.has(cell)) && cells.some((cell) => YES_WORDS.has(cell));
    if (named || yesNo) found.push({ index, rows });
  });
  return found;
}

/** The block without the rows named (file row numbers): their cells are in none of `body`, `rowNumbers` and `overflowRows`. */
export function withoutRows(block: Block, rows: readonly number[]): Block {
  if (rows.length === 0) return block;
  const drop = new Set(rows);
  const keep = block.rowNumbers.map((number) => !drop.has(number));
  return {
    ...block,
    body: block.body.filter((_, at) => keep[at]),
    rowNumbers: block.rowNumbers.filter((_, at) => keep[at]),
    overflowRows: block.overflowRows.filter((number) => !drop.has(number)),
  };
}

/** Whether a row spells at least one column of the description (its keys as X2 writes them): the mark of a header row. */
function spellsAColumn(row: readonly string[], columns: readonly FormatColumn[]): boolean {
  return keysOf(row.map((cell) => cell.trim())).some((key) => columns.some((column) => column.synonyms.includes(baseOf(key))));
}

function headerModeOf(table: RawTable, descriptor: FormatDescriptor, asked: ReadOptions["header"]): "present" | "absent" {
  const columns = descriptor.columns!;
  // Only what a page SAYS decides: a header row that is our reading (TOLKAT) is a guess a school's own file may contradict (it adds a header
  // to a file whose page shows none), and a file is then read by what its first row is.
  const stated = descriptor.headerRow?.source.status === "DOKUMENTERAT" ? descriptor.headerRow.value : null;
  const wanted = asked ?? (stated === "yes" ? "present" : stated === "no" ? "absent" : "auto");
  if (wanted !== "auto") return wanted;
  if (descriptor.order === null) return "present";
  if (firstRowIsData(table, columns)) return "absent";
  // No identity number in the first row's ID columns: a person with no id yet, or one mistyped (Skola24 requires the id, a school's file may not
  // have it). The row is a header only if it spells a column the page lists; for a file whose page shows no header row (all of Skola24's own
  // examples) any other first row is DATA. Taken for a header, its cells would be named, and could be saved in a template, and a person is lost.
  return descriptor.headerRow?.value === "yes" || spellsAColumn(table.rows[0]!, columns) ? "present" : "absent";
}

/**
 * The file as the description reads it, or null: the description has no columns (awaiting an example file), the table is empty, or
 * the file has no header row and the description states no order, so there is nothing to place a column on.
 */
export function readFormat(table: RawTable, descriptor: FormatDescriptor, options: ReadOptions = {}): FormatReading | null {
  const columns = descriptor.columns;
  if (columns === null || table.rows.length === 0) return null;
  const mode = headerModeOf(table, descriptor, options.header);
  if (mode === "absent" && descriptor.order === null) return null;
  const whole = mode === "present" ? chooseHeaderRow(table, options.headerRow ?? null) : blockWithoutHeader(table, columns.map((column) => column.label.value));
  if (whole === null) return null;

  const placed = mode === "present" ? byHeader(whole, columns) : byPosition(whole, columns);
  // A row with the confidential mark is HELD BACK: named by its number, and not a row of the block at all, so that no cell of it can reach a
  // sample, a mapping, a message or a CSV, whoever takes the block next (X2's panel, applyMapping, X1). The user's decision (X3 design §6.1):
  // such a person is never read.
  const heldRows = heldRowsOf(whole, placed);
  const block = withoutRows(whole, heldRows);
  // The description knows which column is a telephone number, which its header may not say; X2's test for personnummer columns must be told
  // BEFORE it runs (it keeps its answer per block): a column of bare ten-digit numbers is otherwise dropped as personnummer.
  const telephone = placed.flatMap((column, at) => (column?.field === "phone" ? [at] : []));
  if (telephone.length > 0) block.telephone = telephone;
  const numbered = personalNumberColumns(block);
  const assignment: Assignment = [];
  const result: ReadColumn[] = block.keys.map((_, index): ReadColumn => {
    const column = placed[index] ?? null;
    const label = labelOf(block.headers[index]!);
    // A column that is a personnummer column to the description or to X2's own test is one: dropped, and the description's id kept when it has one.
    if (column?.personalNumber === true || numbered.has(index)) {
      assignment[index] = null;
      return { index, label, verdict: { status: "personalNumber", column: column?.id ?? null } };
    }
    if (column === null) {
      assignment[index] = undefined;
      return { index, label, verdict: { status: "unknown" } };
    }
    if (descriptor.kind !== null && column.field !== undefined) {
      assignment[index] = column.field;
      return { index, label, verdict: { status: "placed", column: column.id, field: column.field } };
    }
    assignment[index] = null;
    return { index, label, verdict: { status: "unread", column: column.id, reason: column.unread ?? "noImport" } };
  });

  const found = new Set(placed.filter((column): column is FormatColumn => column !== null).map((column) => column.id));
  const missing = columns.filter((column) => !found.has(column.id));
  // Exact: on headers, each documented column found under the page's own label (the first synonym), and nothing else in the file.
  const exact =
    showsHeaderRow(descriptor) &&
    mode === "present" &&
    missing.length === 0 &&
    block.keys.length === columns.length &&
    block.keys.every((key, index) => placed[index]?.synonyms[0] === baseOf(key));

  return { format: descriptor.id, by: mode === "present" ? "header" : "position", block, columns: result, missing, assignment, heldRows, exact };
}

/** The descriptions that read into a kind of Rastra's imports: the ones with columns, and a kind of their own. Empty for most kinds. */
export function formatsOfKind(kind: TemplateKind): FormatDescriptor[] {
  return SKOLA24_FORMATS.filter((format) => format.kind === kind && format.columns !== null);
}

/**
 * The reading's assignment, with X2's own placement under it: a column the description does not know, whose header the importer
 * already reads (lib/csv-aliases.ts), is placed as it would be without a description. A column the description DOES know is as the
 * description says, whatever the importer would have made of its header.
 */
export function formatAssignment(reading: FormatReading, kind: TemplateKind): Assignment {
  const alias = aliasAssignment(reading.block, kind);
  return reading.assignment.map((entry, at) => (entry === undefined ? alias[at] : entry));
}

/** A table that has the shape of a described file, read as that file is read EXCEPT that nothing is placed on a column. */
export interface OfferedReading {
  /** The file as a table of data: every row a row (the first is a person, not a header), the rows `heldRows` names left out. */
  block: Block;
  /** Nothing placed: every column undefined, for the user to place or for the description to be chosen. */
  assignment: Assignment;
  /** The file's row numbers with a confidential mark (the page's own column, or a column whose header spells it): held back, never read. They are not rows of `block`. */
  heldRows: number[];
}

/**
 * What a file with no header row is while its description is only OFFERED (a position fit of `detectFormats`, which a user has not chosen).
 * Applying the description is the user's say, but that the first row of such a file is a PERSON and that a person marked confidential is
 * never read do not wait for it: read as X2 reads a table, the first row is the header row, and a person's name, e-mail address and
 * TF number are column names on screen and, once the user places a column and saves, keys and labels of a template in the school's data;
 * a marked person further down is a row of the sample and of the mapping. So the table is read here as the described file's data (first
 * row included, marked rows out) with no header and no placement, and only a column the description says is a personnummer column keeps
 * its label, so that X2 drops it as one. Null when no position fit is offered.
 */
export function offeredReading(table: RawTable, fits: readonly FormatFit[], descriptors: readonly FormatDescriptor[]): OfferedReading | null {
  const fit = fits.find((entry) => entry.by === "position");
  const descriptor = fit === undefined ? undefined : descriptors.find((entry) => entry.id === fit.format);
  if (descriptor === undefined || descriptor.columns === null) return null;
  const reading = readFormat(table, descriptor, { header: "absent" });
  if (reading === null) return null;
  const headers = reading.block.headers.map((_, at) => (descriptor.columns![at]?.personalNumber === true ? descriptor.columns![at]!.label.value : ""));
  const block: Block = { ...reading.block, headers, keys: keysOf(headers) };
  return { block, assignment: headers.map(() => undefined), heldRows: reading.heldRows };
}

/**
 * The Rastra fields a kind cannot be imported without, that the description has no column for: what the format can NEVER give. For
 * Skola24's files this is the finding that matters most (a pupils' file has no e-mail, and Rastra's importer wants one), and it
 * is the description's, not the file's: no file of the format is any different.
 */
export function unfillableFields(descriptor: FormatDescriptor): string[] {
  if (descriptor.kind === null || descriptor.columns === null) return [];
  const given = new Set(descriptor.columns.flatMap((column) => (column.field === undefined ? [] : [column.field])));
  return FIELDS[descriptor.kind].filter((field) => field.required && field.requiredUnless === undefined && !given.has(field.id)).map((field) => field.id);
}

// ---------------------------------------------------------------------------
// Recognising a file
// ---------------------------------------------------------------------------

export interface FormatFit {
  format: string;
  /** "header": the file's headers are the description's. "position": a file with no header row whose columns have the shape the description's fixed order says. */
  by: "header" | "position";
  /**
   * How many columns of the description the fit was judged on, over how many it lists. On headers: the description's columns whose header the
   * file has. By position there are no headers to count, so it is the description's identity (personnummer) columns, the ones the rows were
   * checked on. Only the order of the fits uses the pair (`detectFormats` sorts on `matched / of`), so a six-column file with one identity
   * column is the children's file (1 of 6) before the staff file (1 of 8).
   */
  matched: number;
  of: number;
  /** On headers, every column found under the page's own label and nothing else: the only fit that is ever applied without asking. */
  exact: boolean;
}

/**
 * Whether a page says the file has a header row at all. Only then can what the description calls a column be what a file's headers SAY.
 * For a file whose page shows none (Föräldrar, Personal, Barn, Extens) a label is the page's own word for the column, not a header anyone
 * wrote, so a file that happens to carry it is read on it but never `exact`: the user chooses to apply the format (X3 design §6.2 and §8).
 */
const showsHeaderRow = (descriptor: FormatDescriptor): boolean => descriptor.headerRow?.value === "yes";

/** How many rows of a file with no header row are looked at for a position fit. */
const SAMPLE_ROWS = 25;

/**
 * How many cells a row has up to its last filled one. A sheet Excel has formatted past its data is saved with empty cells to the right (Skola24's
 * own grundskolan_barn.csv has twenty columns, the fourteen last empty on every row), and those are padding, not columns the file has.
 */
function filledWidth(row: readonly string[]): number {
  let width = row.length;
  while (width > 0 && row[width - 1]!.trim() === "") width -= 1;
  return width;
}

/** The fewest cells a row of the description has: through its last column that Skola24 requires (or all of them). */
function requiredWidth(columns: readonly FormatColumn[]): number {
  let width = 0;
  columns.forEach((column, at) => {
    if (column.required?.value === true) width = at + 1;
  });
  return width === 0 ? columns.length : width;
}

/**
 * Which descriptions a table may be a file of: OFFERED, never applied. A header fit is a file whose headers are at least 60 % (and at
 * least three) of a description's; a position fit is a file with no header row whose rows are no wider than the description and at
 * least as wide as its required columns, and whose personnummer columns hold a personnummer or a TF number in most of the first rows. Two
 * descriptions that fit equally (a six-column staff file and a six-column children's file) are both returned: the user chooses.
 */
export function detectFormats(table: RawTable, descriptors: readonly FormatDescriptor[] = SKOLA24_FORMATS): FormatFit[] {
  if (table.rows.length === 0) return [];
  const header = chooseHeaderRow(table, null);
  const sample = table.rows.slice(0, SAMPLE_ROWS);
  const fits: FormatFit[] = [];
  for (const descriptor of descriptors) {
    const columns = descriptor.columns;
    if (columns === null) continue;
    const of = columns.length;

    if (header !== null) {
      const placed = byHeader(header, columns);
      const matched = new Set(placed.filter((column): column is FormatColumn => column !== null).map((column) => column.id)).size;
      // Every file of Skola24's is keyed on a personnummer (or a TF number): a table that has the description's other headers and none of its
      // personnummer headers is a school's own list, such as Rastra's own pupils' template (fornamn, efternamn, epost, telefon, klass: three of the
      // four headers of the pupils' file), and is not offered as Skola24's.
      const keyed = !columns.some((column) => column.personalNumber === true) || placed.some((column) => column?.personalNumber === true);
      if (keyed && matched >= 3 && matched * 5 >= of * 3) {
        const exact = showsHeaderRow(descriptor) && matched === of && header.keys.length === of && header.keys.every((key, index) => placed[index]?.synonyms[0] === baseOf(key));
        fits.push({ format: descriptor.id, by: "header", matched, of, exact });
        continue;
      }
    }

    if (descriptor.order !== null && firstRowIsData(table, columns)) {
      const numbers = columns.flatMap((column, at) => (column.personalNumber === true ? [at] : []));
      const wide = requiredWidth(columns);
      const dataRows = sample.filter((row) => filledWidth(row) <= of && row.length >= wide && numbers.every((at) => isIdentityNumber(row[at])));
      if (dataRows.length * 5 >= sample.length * 4) fits.push({ format: descriptor.id, by: "position", matched: numbers.length, of, exact: false });
    }
  }
  return fits.sort((a, b) => Number(b.exact) - Number(a.exact) || b.matched / b.of - a.matched / a.of);
}
