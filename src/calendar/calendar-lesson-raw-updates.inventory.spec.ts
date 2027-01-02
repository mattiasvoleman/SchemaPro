import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * EVERY RAW STATEMENT THAT UPDATES A CALENDAR LESSON STAMPS "updatedAt" WITH THE API'S CLOCK (E9, g558 L-6).
 *
 * The calendar feed's version, and with it every event's SEQUENCE, is made from CalendarLessons."updatedAt" (calendar-feed/ics.ts: "written on the
 * API's clock by whatever moves or cancels it"). A Prisma `update` stamps it by itself (`@updatedAt`, `new Date()` at the write). A raw `UPDATE`
 * does not: a statement that moves a row and leaves the column alone leaves the feed's version where it was, and a calendar that compares SEQUENCE
 * keeps the old time. restore-calendar.ts moved rows for a restore of a version for months without it (g558 L-6), and a `now()` in its place would
 * stamp the instant the transaction began (E9, g558 L-1), which a long edit makes minutes too early.
 *
 * This reads src/ (not the specs) and the migrations, and fails on
 *
 *  1. a file of src/ with a raw `UPDATE "CalendarLessons"` that is not in SITES, or with another number of them than SITES says: a new one is named here
 *     (and a statement that goes is taken off the list, so the list is never longer than the code);
 *  2. a statement of SITES that does not write "updatedAt" from a value the API gives (a parameter), or writes it from the database's own clock
 *     (`now()`, CURRENT_TIMESTAMP, transaction_timestamp());
 *  3. an `INSERT ... ON CONFLICT` on the table, which would update a row in a way (1) does not see;
 *  4. a migration with an `UPDATE "CalendarLessons"` that does not write "updatedAt", unless it is on ONE_OFF with the reason.
 *
 * What it does not see: a row the database itself changes (ON DELETE SET NULL of "roomId" when a room is removed, of "masterLessonId" when a lesson is),
 * and a function of the database that updates the table (there is none: asked of pg_proc when this was written).
 */

const ROOT = join(__dirname, '..', '..');

/** The raw UPDATEs of CalendarLessons that src/ has, by file: the number of statements. */
const SITES: Record<string, number> = {
  'src/calendar/lesson-split.service.ts': 2, // a lesson that is cut: the second half's dates go to its own lesson (Dela lektion), and the same for many lessons at once (the handover's card)
  'src/calendar/propagate-template.ts': 4, // the rows' new places, 'update' and 'publish' (writeRows), the rows a move leaves on their days (writeStayed), and the mark taken off a row already in the room the lesson takes
  'src/calendar/restore-calendar.ts': 1, // a restore of a version moves the rows (moveRows)
  'src/calendar/restore-halves.ts': 2, // a restore that puts the halves together again gives the second half's dates back to the first, also halves that differ, by the band (E6-2b)
  'src/cover/undo-store.ts': 1, // a bulk Ångra gives the notes of its lessons back, each its own
  'src/publication/draft-discard.ts': 1, // a discarded draft gives a deleted lesson its published rows back (Kasta utkast)
  'src/publication/draft-publish.ts': 2, // the publication relinks an adopted row to its lesson, and gives it the room that lesson has (adoptedRowsFollowTheirLesson)
  'src/publication/held-passes.ts': 5, // what a pass keeps of its lesson's teachers: written as it stops following it, moved with a write of its teachers, taken off as it follows again, and emptied of a person who is deleted
  'src/publication/split-band.ts': 2, // the publication gives the rows of a half's weeks to the half a lesson was cut into in Utkast, and the rows of a half taken away to the lesson that has its weeks again (E6-2b)
};

/** Migrations that update the table without stamping the column, and why that is right. */
const ONE_OFF: Record<string, string> = {
  '20261009090000_en_installd_lektion_vet_varfor': 'a one-off backfill of cancelCause on rows already cancelled: "the rows look untouched, which in substance they are" (its own header)',
  '20270416090000_en_flyttad_lektion_minns_var_den_stod': 'a backfill of where an already moved row stood: the lesson itself is neither moved nor changed by it, and the feed shows none of the four columns',
};

/** The table as an SQL text can name it: quoted, with or without the schema before it (`public."CalendarLessons"` and `"public"."CalendarLessons"` are the same table). */
const LESSONS = String.raw`(?:"?public"?\.)?"CalendarLessons"`;
const UPDATE_OF_LESSONS = new RegExp(String.raw`UPDATE\s+(?:ONLY\s+)?${LESSONS}`, 'gi');
/** A MERGE into the table, which updates rows without the word UPDATE before the name. */
const MERGE_INTO_LESSONS = new RegExp(String.raw`MERGE\s+INTO\s+(?:ONLY\s+)?${LESSONS}`, 'i');
const UPSERT_OF_LESSONS = new RegExp(String.raw`INSERT\s+INTO\s+${LESSONS}[^\`;]*ON\s+CONFLICT`, 'i');

function files(dir: string, keep: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === '__fixtures__' ? [] : files(path, keep);
    return keep(entry.name) ? [path] : [];
  });
}

/**
 * Where the template literal that `from` stands in ends: its closing backtick, past the `${ ... }` holes, which hold template literals of their own
 * (a statement that writes the room as `${keepRooms ? Prisma.sql`c."roomId"` : ...}` is one statement). A bare backtick would end it at the first.
 */
function endOfTemplate(text: string, from: number): number {
  const stack: Array<'text' | 'hole'> = ['text'];
  for (let i = from; i < text.length; i += 1) {
    const c = text[i];
    if (stack[stack.length - 1] === 'text') {
      if (c === '\\') i += 1;
      else if (c === '`') {
        stack.pop();
        if (stack.length === 0) return i;
      } else if (c === '$' && text[i + 1] === '{') {
        stack.push('hole');
        i += 1;
      }
    } else if (c === '`') stack.push('text');
    else if (c === '{') stack.push('hole');
    else if (c === '}') stack.pop();
  }
  return text.length;
}

/** The statements of `text` that update the table: from UPDATE to the closing backtick of its template literal, or to the semicolon of an SQL file. */
function statements(text: string, end: '`' | ';'): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(UPDATE_OF_LESSONS)) {
    const from = match.index ?? 0;
    const to = end === '`' ? endOfTemplate(text, from) : text.indexOf(';', from);
    found.push(text.slice(from, to === -1 ? text.length : to));
  }
  return found;
}

const sources = files(join(ROOT, 'src'), (name) => /\.ts$/.test(name) && !/\.(?:spec|e2e-spec)\.ts$/.test(name)).map((path) => ({
  file: relative(ROOT, path),
  text: readFileSync(path, 'utf8'),
}));
const migrations = files(join(ROOT, 'prisma', 'migrations'), (name) => name === 'migration.sql').map((path) => ({
  name: relative(join(ROOT, 'prisma', 'migrations'), path).split('/')[0]!,
  text: readFileSync(path, 'utf8'),
}));

describe('raw updates of CalendarLessons stamp updatedAt', () => {
  it('src/ has the raw UPDATEs of the table that SITES names, and no others', () => {
    const found: Record<string, number> = {};
    for (const { file, text } of sources) {
      const count = statements(text, '`').length;
      if (count > 0) found[file] = count;
    }
    expect(found).toEqual(SITES);
  });

  it("each of them writes updatedAt from the API's clock, a value it is given, and not from the database's", () => {
    let seen = 0;
    for (const { file, text } of sources) {
      for (const statement of statements(text, '`')) {
        seen += 1;
        expect({ file, stamped: /"updatedAt"\s*=\s*\$\{/.test(statement) }).toEqual({ file, stamped: true });
        expect({ file, ownClock: /"updatedAt"\s*=\s*(?:now\s*\(|CURRENT_TIMESTAMP|transaction_timestamp\s*\(|clock_timestamp\s*\()/i.test(statement) }).toEqual({ file, ownClock: false });
      }
    }
    expect(seen).toBe(Object.values(SITES).reduce((sum, count) => sum + count, 0));
  });

  it('no INSERT ... ON CONFLICT of the table updates a row behind the list', () => {
    for (const { file, text } of sources) {
      expect({ file, upsert: UPSERT_OF_LESSONS.test(text) }).toEqual({ file, upsert: false });
    }
  });

  it('no MERGE into the table, in src/ or in a migration: it updates rows without a word of this list in its text', () => {
    for (const { file, text } of [...sources, ...migrations.map(({ name, text }) => ({ file: name, text }))]) {
      expect({ file, merge: MERGE_INTO_LESSONS.test(text) }).toEqual({ file, merge: false });
    }
  });

  it('a migration that updates the table writes updatedAt, or is on the list with its reason', () => {
    const unstamped: string[] = [];
    for (const { name, text } of migrations) {
      // "updatedAt" must be ASSIGNED (in the SET list, not mentioned in a WHERE), and not from the transaction's own start (now(), CURRENT_TIMESTAMP): a trigger has no API clock to
      // give, and clock_timestamp() is the nearest a database gets to the instant of the write.
      const assigns = (statement: string): boolean => /\bSET\b[^;]*"updatedAt"\s*=(?!\s*(?:now\s*\(|CURRENT_TIMESTAMP|transaction_timestamp\s*\())\s*\S/is.test(statement);
      if (statements(text, ';').some((statement) => !assigns(statement))) unstamped.push(name);
    }
    expect(unstamped.sort()).toEqual(Object.keys(ONE_OFF).sort());
  });
});
