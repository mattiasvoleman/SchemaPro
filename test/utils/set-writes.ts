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
