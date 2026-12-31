import { Prisma, type PrismaClient } from '@prisma/client';

/**
 * THE LOCK OF ONE SCHOOL'S ONE DAY, under which a write asks whether an hour or a room is free on it and then takes it: a move to the day, a room changed on it, a lesson
 * reinstated on it. They take turns, so that the second is judged with the first written.
 *
 * TAKEN LAST: after the publication lock, any teacher's lock and the lesson's row (lockLessons). Its holder waits for none of them, so no circle goes through it.
 */
export async function lockDayMoves(tx: PrismaClient, schoolId: string, date: string): Promise<void> {
  await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended('day-move:' || ${schoolId} || ':' || ${date}, 0))`);
}

/**
 * The days of the cancelled lessons among `lessonIds`, locked together in date order, for a write that may reinstate on several days (an undo of many decisions, an absence
 * taken back): taken one by one as the lessons come, two such writes could take two days in opposite order and wait for each other.
 */
export async function lockDaysOfCancelled(tx: PrismaClient, lessonIds: readonly string[]): Promise<void> {
  const ids = [...new Set(lessonIds)];
  if (ids.length === 0) return;
  await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended('day-move:' || d."schoolId"::text || ':' || d."date"::text, 0))
    FROM (SELECT DISTINCT "schoolId", "date" FROM "CalendarLessons" WHERE "id" = ANY(${ids}::uuid[]) AND "status" = 'CANCELLED' ORDER BY 1, 2) AS d`);
}
