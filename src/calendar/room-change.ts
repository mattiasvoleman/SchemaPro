import { Prisma } from '@prisma/client';

/**
 * THE ROOM A LESSON STOOD IN BEFORE SOMEBODY CHANGED IT FOR ITS DAY (A4b, CalendarLessons.roomChangedFromId, 20270512090000). The first change writes the room it found, a later one leaves it,
 * and a change back to it takes it off. Every writer of a day's room asks this (the change of room and the day's move); a writer that puts the row on its lesson's room empties the column.
 */
export function roomChangedAfter(lesson: { roomId: string | null; roomChangedFromId: string | null }, to: string | null): string | null {
  const from = lesson.roomChangedFromId ?? lesson.roomId;
  // A room id spelled in capitals is the same room (the DTO lets it through).
  return from === (to?.toLowerCase() ?? null) ? null : from;
}

/**
 * For the SET list of a raw UPDATE of `"CalendarLessons" c` that writes rooms from the schedule: `room` is what the row gets and `schedule` the room its lesson has. A row that
 * stands in the lesson's room, or back in the one it was changed from, is not marked; one that keeps a room of its own keeps the mark.
 */
export const roomChangedWhen = (room: Prisma.Sql, schedule: Prisma.Sql): Prisma.Sql =>
  Prisma.sql`"roomChangedFromId" = CASE WHEN (${room}) IS NOT DISTINCT FROM (${schedule}) OR (${room}) IS NOT DISTINCT FROM c."roomChangedFromId" THEN NULL ELSE c."roomChangedFromId" END`;

/** Whether the week says "Ny sal": a lesson with a room that is not the one it stood in. Never of a cancelled one. */
export const hasNewRoom = (row: { status: string; roomId: string | null; roomChangedFromId?: string | null }): boolean =>
  row.status !== 'CANCELLED' && row.roomId != null && row.roomChangedFromId != null && row.roomId !== row.roomChangedFromId;
