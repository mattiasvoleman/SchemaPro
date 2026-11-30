import { Prisma, type PrismaClient } from '@prisma/client';

/**
 * Is the room taken where a lesson is to stand? The plain test of
 * cancellation-core's reversePlan, for all its lessons in one statement each,
 * instead of two for every lesson that has a room.
 *
 * A lesson of `asks` finds a taken room when another SCHEDULED lesson stands in
 * it over its hours (any lesson but itself), or, for roomHasABooking, a booking
 * the booking flow still holds (PENDING or APPROVED). The comparison is the
 * database's, on the stored times, as the two statements it replaces made it.
 */
export interface RoomAsk {
  lessonId: string;
  roomId: string;
  startsAt: Date;
  endsAt: Date;
}

const columns = (asks: readonly RoomAsk[]) => ({
  index: asks.map((_, index) => index),
  lessonIds: asks.map((ask) => ask.lessonId),
  roomIds: asks.map((ask) => ask.roomId),
  starts: asks.map((ask) => ask.startsAt.toISOString()),
  ends: asks.map((ask) => ask.endsAt.toISOString()),
});

/** The lesson ids of `asks` whose room holds another SCHEDULED lesson over their hours. */
export async function lessonsMeetingALesson(tx: PrismaClient, asks: readonly RoomAsk[]): Promise<Set<string>> {
  if (asks.length === 0) return new Set();
  const c = columns(asks);
  const rows = await tx.$queryRaw<Array<{ lessonId: string }>>(Prisma.sql`
    SELECT v."lessonId"
      FROM unnest(${c.index}::int[], ${c.lessonIds}::uuid[], ${c.roomIds}::uuid[], ${c.starts}::timestamptz[], ${c.ends}::timestamptz[])
           AS v("i", "lessonId", "roomId", "startsAt", "endsAt")
     WHERE EXISTS (SELECT 1 FROM "CalendarLessons" l
                    WHERE l."roomId" = v."roomId" AND l."status" = 'SCHEDULED' AND l."id" <> v."lessonId"
                      AND l."startsAt" < v."endsAt" AND l."endsAt" > v."startsAt")`);
  return new Set(rows.map((row) => row.lessonId));
}

/** The lesson ids of `asks` whose room has a live booking (PENDING or APPROVED) over their hours. */
export async function lessonsMeetingABooking(tx: PrismaClient, asks: readonly RoomAsk[]): Promise<Set<string>> {
  if (asks.length === 0) return new Set();
  const c = columns(asks);
  const rows = await tx.$queryRaw<Array<{ lessonId: string }>>(Prisma.sql`
    SELECT v."lessonId"
      FROM unnest(${c.index}::int[], ${c.lessonIds}::uuid[], ${c.roomIds}::uuid[], ${c.starts}::timestamptz[], ${c.ends}::timestamptz[])
           AS v("i", "lessonId", "roomId", "startsAt", "endsAt")
     WHERE EXISTS (SELECT 1 FROM "RoomBookings" b
                    WHERE b."roomId" = v."roomId" AND b."status" IN ('PENDING', 'APPROVED')
                      AND b."startsAt" < v."endsAt" AND b."endsAt" > v."startsAt")`);
  return new Set(rows.map((row) => row.lessonId));
}
