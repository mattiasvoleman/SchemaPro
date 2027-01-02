import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * EVERY WRITER OF A CALENDAR LESSON SAYS WHAT IT DOES TO "Ny sal" (A4b, CalendarLessons.roomChangedFromId, room-change.ts).
 *
 * The mark is kept by the writers, not computed when the week is read, so a writer that changes a room and does not think of the column leaves a week that says "Ny sal" about
 * the ordinary room, or says nothing about a changed one. This reads src/ and fails on a write of the table that is not named here, and on one that does not do what it is
 * named to do. What it does not see: the database itself (ON DELETE SET NULL of "roomId" and of "roomChangedFromId" when a room is removed).
 *
 *  - sets: a change of room for the day; the column is written by roomChangedAfter.
 *  - clears: the row is put on its lesson's room (or has none): the column is emptied. A raw statement does it with roomChangedWhen, which keeps the mark of a row that
 *    keeps a room of its own.
 *  - new: a row that is made, with no room it stood in before.
 *  - follows: rows that stand in the room their lesson is leaving, which carry no mark, take the lesson's new one.
 *  - none: writes no room.
 */
type Verdict = 'sets' | 'clears' | 'new' | 'follows' | 'none';

const ROOT = join(__dirname, '..', '..');

/** The Prisma writes of `calendarLesson`, by file, in the order of the file. */
const CALLS: Record<string, Verdict[]> = {
  // cancel, reinstate, note; changeRoomIn; moveIn
  'src/calendar/calendar-lessons.service.ts': ['none', 'none', 'none', 'sets', 'sets'],
  'src/calendar/schedule-versions.service.ts': ['none'],
  'src/cover/cover.service.ts': ['none', 'none'],
  // the status and the note of a bulk's decisions, written together
  'src/cover/board-store.ts': ['none'],
  // a bulk Ångra's reinstatements, written together (its notes by a raw UPDATE)
  'src/cover/undo-store.ts': ['none'],
  // the rooms of the exam's own new lessons; the rooms taken off them when the exam is changed
  'src/exams/exam-planner.service.ts': ['new', 'clears'],
  // an extra lesson's own new row
  'src/calendar/extra-lesson.service.ts': ['new'],
  'src/optimization/room-optimization.service.ts': ['follows'],
  'src/publication/activity-replacements.ts': ['new', 'none'],
  // cancel; reinstate; reinstate carried to the lesson's place
  'src/publication/cancellation-core.ts': ['none', 'none', 'clears'],
  'src/publication/schedule-activities.service.ts': ['none'],
};

/** The raw UPDATEs that write "roomId", by file: the number of statements. Each clears with roomChangedWhen. */
const ROOM_UPDATES: Record<string, number> = {
  'src/calendar/propagate-template.ts': 3, // writeRows 'update' and 'publish', writeStayed
  'src/calendar/restore-calendar.ts': 1, // a restored version's rows (moveRows)
  'src/publication/draft-publish.ts': 1, // adopted rows follow their lesson's room
};

/** The raw INSERTs of the table: rows made. */
const INSERTS: Record<string, number> = { 'src/calendar/materialise-writes.ts': 1 };

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__fixtures__' ? [] : files(path);
    return /\.ts$/.test(entry.name) && !/\.(?:spec|e2e-spec)\.ts$/.test(entry.name) ? [path] : [];
  });
}

const sources = files(join(ROOT, 'src')).map((path) => ({ file: relative(ROOT, path), text: readFileSync(path, 'utf8') }));

/** The argument of the call whose `(` is at `open`, by the brackets' depth. */
function argument(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth === 0) return text.slice(open, i + 1);
    }
  }
  return text.slice(open);
}

const CALL = /\bcalendarLesson\s*\??\.\s*(?:create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert)\(/g;
/** A write of the table through another model's relation, which CALL does not see. */
const NESTED = /\bcalendarLessons\s*:\s*\{\s*(?:create|createMany|update|updateMany|upsert|connect|connectOrCreate|set|disconnect)\b/;
/** The delegate held by itself (a variable, an index), where CALL would not follow it. */
const HELD = /\b(?:tx|db|prisma|client)\s*(?:\.\s*calendarLesson\b(?!\s*\??\.)|\[\s*['"]calendarLesson['"]\s*\])/;

const callsOf = (text: string): string[] => [...text.matchAll(CALL)].map((match) => argument(text, match.index! + match[0].length - 1));

describe('writers of CalendarLessons and the mark of a new room', () => {
  it('src/ has the Prisma writes that CALLS names, and no others', () => {
    const found: Record<string, number> = {};
    for (const { file, text } of sources) {
      const count = callsOf(text).length;
      if (count > 0) found[file] = count;
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(CALLS).map(([file, verdicts]) => [file, verdicts.length])));
  });

  it('each does to the column what it is named to do', () => {
    for (const [file, verdicts] of Object.entries(CALLS)) {
      const calls = callsOf(sources.find((source) => source.file === file)!.text);
      verdicts.forEach((verdict, index) => {
        const call = calls[index]!;
        const said = {
          sets: /roomChangedFromId: roomChangedAfter\(/.test(call),
          clears: /roomChangedFromId: null/.test(call),
          new: true,
          follows: /\broomId\b/.test(call),
          none: !/\broomId\b|\broom\s*:/.test(call),
        }[verdict];
        expect({ file, index, verdict, said }).toEqual({ file, index, verdict, said: true });
      });
    }
  });

  it('no relation write of another model reaches the table', () => {
    for (const { file, text } of sources) expect({ file, nested: NESTED.test(text) }).toEqual({ file, nested: false });
  });

  it('the delegate is used where it stands, never held in a variable or read by name', () => {
    for (const { file, text } of sources) expect({ file, held: HELD.test(text) }).toEqual({ file, held: false });
  });

  it('a write that names no room hands Prisma its data where it can be read', () => {
    for (const [file, verdicts] of Object.entries(CALLS)) {
      const calls = callsOf(sources.find((source) => source.file === file)!.text);
      verdicts.forEach((verdict, index) => {
        if (verdict !== 'none') return;
        expect({ file, index, built: /\bdata\s*(?:[,}]|:\s*[A-Za-z_$][\w$.]*\s*[,}()])/.test(calls[index]!) }).toEqual({ file, index, built: false });
      });
    }
  });

  it('every raw UPDATE that writes a room is listed, and clears the mark by roomChangedWhen', () => {
    const found: Record<string, number> = {};
    for (const { file, text } of sources) {
      // From UPDATE to the next UPDATE or INSERT of any table: the SET list and what is in it.
      const statements = text.split(/(?=\b(?:UPDATE|INSERT INTO)\s+(?:public\.)?")/i).filter((part) => /^UPDATE\s+(?:public\.)?"CalendarLessons"/i.test(part));
      const writing = statements.filter((statement) => /"roomId"\s*=/.test(statement.split(/\bWHERE\b/)[0]!));
      if (writing.length > 0) found[file] = writing.length;
      for (const statement of writing) expect({ file, clears: statement.includes('roomChangedWhen(') }).toEqual({ file, clears: true });
    }
    expect(found).toEqual(ROOM_UPDATES);
  });

  it('the rows that are made are made by the materialisation and the writes named new', () => {
    const found: Record<string, number> = {};
    for (const { file, text } of sources) {
      const count = [...text.matchAll(/INSERT INTO (?:public\.)?"CalendarLessons"/gi)].length;
      if (count > 0) found[file] = count;
    }
    expect(found).toEqual(INSERTS);
  });
});
