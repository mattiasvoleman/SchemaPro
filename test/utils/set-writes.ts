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
    roomId: scalar[0] as string | null | undefined,
    rows: (ids as string[]).map((id, index) => ({
      id,
      date: (dates as string[])[index]!,
      startsAt: (starts as string[])[index]!,
      endsAt: (ends as string[])[index]!,
      ...(publishing ? { follows: (follows as boolean[])[index]!, cause: (causes as Array<string | null>)[index]!, note: (notes as Array<string | null>)[index]! } : {}),
    })),
  };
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

export function createdLessons(tx: TxMock): CreatedLesson[] {
  const insert = (table: string) => executed(tx).filter((query) => new RegExp(`INSERT INTO "${table}"`).test(textOf(query)));
  const arraysOf = (query: Query) => query.values.filter(Array.isArray) as unknown[][];
  const schoolOf = (query: Query) => query.values.find((value) => !Array.isArray(value)) as string;
  const lessons: CreatedLesson[] = [];
  for (const query of insert('CalendarLessons')) {
    const [ids, masters, subjects, groups, rooms, dates, starts, ends, statuses, notes, causes] = arraysOf(query) as [string[], string[], string[], string[], Array<string | null>, string[], string[], string[], string[], Array<string | null>, Array<string | null>];
    ids.forEach((id, index) => {
      lessons.push({
        id,
        schoolId: schoolOf(query),
        masterLessonId: masters[index]!,
        subjectId: subjects[index]!,
        studentGroupId: groups[index]!,
        roomId: rooms[index]!,
        date: new Date(`${dates[index]!}T00:00:00.000Z`),
        startsAt: new Date(starts[index]!),
        endsAt: new Date(ends[index]!),
        status: statuses[index]!,
        ...(statuses[index] === 'CANCELLED' ? { note: notes[index]!, cancelCause: causes[index]! } : {}),
      });
    });
  }
  const byId = new Map(lessons.map((lesson) => [lesson.id, lesson]));
  for (const query of insert('CalendarLessonTeachers')) {
    const [lessonIds, teacherIds, roles] = arraysOf(query) as [string[], string[], string[]];
    lessonIds.forEach((lessonId, index) => {
      const lesson = byId.get(lessonId)!;
      (lesson.teachers ??= { create: [] }).create.push({ teacherId: teacherIds[index]!, role: roles[index]! });
    });
  }
  for (const query of insert('CalendarLessonGroups')) {
    const [lessonIds, groupIds] = arraysOf(query) as [string[], string[]];
    lessonIds.forEach((lessonId, index) => (byId.get(lessonId)!.extraGroups ??= { create: [] }).create.push({ studentGroupId: groupIds[index]! }));
  }
  for (const query of insert('CalendarLessonStudents')) {
    const [lessonIds, studentIds] = arraysOf(query) as [string[], string[]];
    lessonIds.forEach((lessonId, index) => (byId.get(lessonId)!.participants ??= { create: [] }).create.push({ studentId: studentIds[index]! }));
  }
  return lessons;
}

/** The meals written: a class's meal on a date, on the clock the sitting says. */
export function lunchesWritten(tx: TxMock): Array<{ schoolId: string; studentGroupId: string; date: Date; startsAt: Date; endsAt: Date }> {
  return executed(tx)
    .filter((query) => /INSERT INTO "CalendarLunches"/.test(textOf(query)))
    .flatMap((query) => {
      const [groups, dates, starts, ends] = query.values.filter(Array.isArray) as [string[], string[], string[], string[]];
      const schoolId = query.values.find((value) => !Array.isArray(value)) as string;
      return groups.map((studentGroupId, index) => ({ schoolId, studentGroupId, date: new Date(`${dates[index]!}T00:00:00.000Z`), startsAt: new Date(starts[index]!), endsAt: new Date(ends[index]!) }));
    });
}

/** The rasts written: a class's rast on a date. */
export function rastsWritten(tx: TxMock): Array<{ schoolId: string; studentGroupId: string; name: string; date: Date; startsAt: Date; endsAt: Date }> {
  return executed(tx)
    .filter((query) => /INSERT INTO "CalendarRasts"/.test(textOf(query)))
    .flatMap((query) => {
      const [groups, names, dates, starts, ends] = query.values.filter(Array.isArray) as [string[], string[], string[], string[], string[]];
      const schoolId = query.values.find((value) => !Array.isArray(value)) as string;
      return groups.map((studentGroupId, index) => ({ schoolId, studentGroupId, name: names[index]!, date: new Date(`${dates[index]!}T00:00:00.000Z`), startsAt: new Date(starts[index]!), endsAt: new Date(ends[index]!) }));
    });
}
