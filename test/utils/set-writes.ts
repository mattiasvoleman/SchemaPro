import type { TxMock } from './prisma-mock';

/**
 * What the set statements of propagateTemplateChange wrote (E9, satserna per rad). The rows of a lesson are written together
 * (`UPDATE "CalendarLessons" c … FROM unnest(ids, dates, starts, ends[, follows, causes, notes])`) and the LEAD teacher in two statements, so a test reads the
 * arrays the statement was sent with, in the order they stand in it: the room first, then the arrays, then the ids again.
 */
export const textOf = (query: { strings?: readonly string[] }): string => (query.strings ?? []).join('?');

export interface WrittenRow {
  id: string;
  date: string;
  startsAt: string;
  endsAt: string;
  follows?: boolean;
  cause?: string | null;
  note?: string | null;
}

type Query = { strings?: readonly string[]; values: unknown[] };
const isInstant = (value: unknown): boolean => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value);
const executed = (tx: TxMock): Query[] => (tx.$executeRaw.mock.calls as Array<[Query]>).map(([query]) => query);

/** The rows the UPDATE of the calendar rows wrote, and the room it wrote on all of them (publish: on those that follow the template). */
export function rowsWritten(tx: TxMock): { rows: WrittenRow[]; roomId: string | null | undefined } {
  const query = executed(tx).find((candidate) => /UPDATE "CalendarLessons" c/.test(textOf(candidate)));
  if (!query) return { rows: [], roomId: undefined };
  const arrays = query.values.filter(Array.isArray) as unknown[][];
  const scalar = query.values.filter((value) => !Array.isArray(value));
  const publishing = /"follows"/.test(textOf(query));
  const [ids, dates, starts, ends, follows, causes, notes] = publishing ? arrays : [...arrays.slice(0, 4), undefined, undefined, undefined];
  return {
    // The scalars are the room (when the statement takes one) and the instant `updatedAt` is stamped with: the room is the first that is no instant.
    roomId: scalar.filter((value) => !isInstant(value))[0] as string | null | undefined,
    rows: (ids as string[]).map((id, index) => ({
      id,
      date: (dates as string[])[index]!,
      startsAt: (starts as string[])[index]!,
      endsAt: (ends as string[])[index]!,
      ...(publishing ? { follows: (follows as boolean[])[index]!, cause: (causes as Array<string | null>)[index]!, note: (notes as Array<string | null>)[index]! } : {}),
    })),
  };
}

/** The instant the UPDATE of the calendar rows stamped `updatedAt` with: the one scalar parameter that is an ISO instant (none when the SQL says `now()`). */
export function stampWritten(tx: TxMock): string | undefined {
  const query = executed(tx).find((candidate) => /UPDATE "CalendarLessons" c/.test(textOf(candidate)));
  return (query?.values ?? []).find((value) => !Array.isArray(value) && isInstant(value)) as string | undefined;
}

/** The statements of a kind, as they were sent (their SQL by `textOf`, their parameters by `values`). */
export const statementsLike = (tx: TxMock, pattern: RegExp): Query[] => executed(tx).filter((query) => pattern.test(textOf(query)));

/** The ids the LEAD assignments were deleted for, and the ids the new lead was written for, in the statements that did it. */
export function leadsWritten(tx: TxMock): { deleted: string[]; written: string[] } {
  const [removed, written] = statementsLike(tx, /CalendarLessonTeachers/);
  return {
    deleted: removed ? ((removed.values.find(Array.isArray) as string[]) ?? []) : [],
    written: written ? ((written.values.find(Array.isArray) as string[]) ?? []) : [],
  };
}

/**
 * What the set statements of materialise laid out (E9, utläggningen): the lessons, with what hangs on them, and the meals and the rasts. The lessons are in the shape the nested create
 * used to be sent in (`data`), so that a test reads the same fields: the keys of what is absent are absent (a lesson that is not cancelled has no `note` or `cancelCause`, a lesson
 * without a teacher has no `teachers`).
 *
 * Every column is read BY NAME FROM THE SQL, not by the place of its array among the parameters (g560): `INSERT INTO "T" ("a", "b") SELECT v."x", v."y" FROM unnest(?, ?) AS v("x", "y")`
 * gives `a` the array that stands where `x` stands in the alias list. Read by place, a statement that writes startsAt into endsAt, or the note into the cause, answers the
 * test exactly what the right one does, and only the database sees the difference.
 */
export interface CreatedLesson {
  id: string;
  schoolId: string;
  masterLessonId: string;
  subjectId: string;
  studentGroupId: string;
  roomId: string | null;
  date: Date;
  startsAt: Date;
  endsAt: Date;
  status: string;
  note?: string | null;
  cancelCause?: string | null;
  teachers?: { create: Array<{ teacherId: string; role: string }> };
  extraGroups?: { create: Array<{ studentGroupId: string }> };
  participants?: { create: Array<{ studentId: string }> };
}

/** What each INSERT column of one of materialise's set statements is given: an array (one value a row), or the single value every row gets, or the SQL that makes it (`now()`). */
export function insertedColumns(query: Query): Record<string, unknown> {
  const text = textOf(query);
  const shape = /INSERT INTO "[^"]+"\s*\(([^)]*)\)\s*SELECT([\s\S]*?)\bFROM unnest\(([\s\S]*?)\)\s*AS v\(([^)]*)\)/.exec(text);
  if (!shape) throw new Error(`not a set statement of materialise: ${text.slice(0, 80)}`);
  const names = (list: string) => list.split(',').map((name) => name.trim().replace(/"/g, ''));
  const columns = names(shape[1]!);
  const aliases = names(shape[4]!);
  const placeholdersBefore = (position: number) => (text.slice(0, position).match(/\?/g) ?? []).length;
  const unnestFrom = placeholdersBefore(text.indexOf(shape[3]!, text.indexOf('unnest(')));
  // The select list, split on the commas that are not inside a parenthesis.
  const list: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of shape[2]!) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) {
      list.push(current);
      current = '';
    } else current += char;
  }
  list.push(current);
  if (list.length !== columns.length) throw new Error(`${columns.length} columns and ${list.length} values in: ${text.slice(0, 80)}`);
  let scalarsSeen = placeholdersBefore(text.indexOf(shape[2]!));
  const out: Record<string, unknown> = {};
  list.forEach((expression, index) => {
    const alias = /^\s*v\."([^"]+)"/.exec(expression);
    if (alias) {
      const place = aliases.indexOf(alias[1]!);
      if (place < 0) throw new Error(`v."${alias[1]}" is not in the alias list (${aliases.join(', ')})`);
      out[columns[index]!] = query.values[unnestFrom + place];
    } else if (expression.includes('?')) {
      out[columns[index]!] = query.values[scalarsSeen];
      scalarsSeen += (expression.match(/\?/g) ?? []).length;
    } else out[columns[index]!] = expression.trim();
  });
  return out;
}

export function createdLessons(tx: TxMock): CreatedLesson[] {
  const insert = (table: string) => executed(tx).filter((query) => new RegExp(`INSERT INTO "${table}"`).test(textOf(query)));
  const lessons: CreatedLesson[] = [];
  for (const query of insert('CalendarLessons')) {
    const columns = insertedColumns(query) as Record<string, unknown>;
    const array = (name: string) => columns[name] as Array<string | null>;
    (columns['id'] as string[]).forEach((id, index) => {
      const note = array('note')[index] ?? null;
      const cause = array('cancelCause')[index] ?? null;
      lessons.push({
        id,
        schoolId: columns['schoolId'] as string,
        masterLessonId: array('masterLessonId')[index]!,
        subjectId: array('subjectId')[index]!,
        studentGroupId: array('studentGroupId')[index]!,
        roomId: array('roomId')[index]!,
        date: new Date(`${array('date')[index]!}T00:00:00.000Z`),
        startsAt: new Date(array('startsAt')[index]!),
        endsAt: new Date(array('endsAt')[index]!),
        status: array('status')[index]!,
        ...(note !== null ? { note } : {}),
        ...(cause !== null ? { cancelCause: cause } : {}),
      });
    });
  }
  const byId = new Map(lessons.map((lesson) => [lesson.id, lesson]));
  for (const query of insert('CalendarLessonTeachers')) {
    const columns = insertedColumns(query) as Record<string, string[]>;
    columns['calendarLessonId']!.forEach((lessonId, index) => {
      const lesson = byId.get(lessonId)!;
      (lesson.teachers ??= { create: [] }).create.push({ teacherId: columns['teacherId']![index]!, role: columns['role']![index]! });
    });
  }
  for (const query of insert('CalendarLessonGroups')) {
    const columns = insertedColumns(query) as Record<string, string[]>;
    columns['calendarLessonId']!.forEach((lessonId, index) => (byId.get(lessonId)!.extraGroups ??= { create: [] }).create.push({ studentGroupId: columns['studentGroupId']![index]! }));
  }
  for (const query of insert('CalendarLessonStudents')) {
    const columns = insertedColumns(query) as Record<string, string[]>;
    columns['calendarLessonId']!.forEach((lessonId, index) => (byId.get(lessonId)!.participants ??= { create: [] }).create.push({ studentId: columns['studentId']![index]! }));
  }
  return lessons;
}

/** The meals written: a class's meal on a date, on the clock the sitting says. */
export function lunchesWritten(tx: TxMock): Array<{ schoolId: string; studentGroupId: string; date: Date; startsAt: Date; endsAt: Date }> {
  return executed(tx)
    .filter((query) => /INSERT INTO "CalendarLunches"/.test(textOf(query)))
    .flatMap((query) => {
      const columns = insertedColumns(query) as Record<string, string[]> & { schoolId: string };
      return columns['studentGroupId']!.map((studentGroupId, index) => ({
        schoolId: columns.schoolId,
        studentGroupId,
        date: new Date(`${columns['date']![index]!}T00:00:00.000Z`),
        startsAt: new Date(columns['startsAt']![index]!),
        endsAt: new Date(columns['endsAt']![index]!),
      }));
    });
}

/** The rasts written: a class's rast on a date. */
export function rastsWritten(tx: TxMock): Array<{ schoolId: string; studentGroupId: string; name: string; date: Date; startsAt: Date; endsAt: Date }> {
  return executed(tx)
    .filter((query) => /INSERT INTO "CalendarRasts"/.test(textOf(query)))
    .flatMap((query) => {
      const columns = insertedColumns(query) as Record<string, string[]> & { schoolId: string };
      return columns['studentGroupId']!.map((studentGroupId, index) => ({
        schoolId: columns.schoolId,
        studentGroupId,
        name: columns['name']![index]!,
        date: new Date(`${columns['date']![index]!}T00:00:00.000Z`),
        startsAt: new Date(columns['startsAt']![index]!),
        endsAt: new Date(columns['endsAt']![index]!),
      }));
    });
}
