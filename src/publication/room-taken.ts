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

/**
 * The asks go over as ISO text with an explicit cast, which is read the same in every session. An instant the caller READ and hands back (cancellation-core's reversePlan passes `lesson.startsAt` of a
 * lesson that moved nowhere) is the instant in the row because every transaction runs in UTC (PrismaService sets it in its first statement), which the adapter's reading of a `timestamptz` needs: in a
 * session of another zone it was off by the zone's offset and this asked about the wrong hours (g706 avsnitt 2, g736 F1; prisma-adapter-probe (tz)).
 */
const columns = (asks: readonly RoomAsk[]) => ({
  index: asks.map((_, index) => index),
  lessonIds: asks.map((ask) => ask.lessonId),
  roomIds: asks.map((ask) => ask.roomId),
  starts: asks.map((ask) => ask.startsAt.toISOString()),
  ends: asks.map((ask) => ask.endsAt.toISOString()),
});

/**
 * The lesson ids of `asks` whose room holds another SCHEDULED lesson over their hours.
 *
 * A WATCH ITEM (g585 L-3): the index is (roomId, startsAt), which bounds `startsAt` from above only, so the cost of the EXISTS follows the room's whole earlier history and not the window it is
 * asked about. It has been measured reasonable (a room's lessons over some years), and no lower bound is put on `l.startsAt`: one (a day before the ask, say) is an assumption about how long
 * a lesson or an event may be, and it should be made only after a measurement at a decade of history. If this statement ever shows up slow in the statement log, that is where to look.
 *
 * The school is written as a test, `(…) IS TRUE`, so that it is checked and not offered to an index: as a plain equality the planner added the whole school's index to the room's once for every ask
 * (four times the time for 40 rooms). OFFSET 0 keeps the lookup room by room: asked for forty rooms at once the planner had read the whole table.
 */
export async function lessonsMeetingALesson(tx: PrismaClient, schoolId: string, asks: readonly RoomAsk[]): Promise<Set<string>> {
  if (asks.length === 0) return new Set();
  const c = columns(asks);
  const rows = await tx.$queryRaw<Array<{ lessonId: string }>>(Prisma.sql`
    SELECT v."lessonId"
      FROM unnest(${c.index}::int[], ${c.lessonIds}::uuid[], ${c.roomIds}::uuid[], ${c.starts}::timestamptz[], ${c.ends}::timestamptz[])
           AS v("i", "lessonId", "roomId", "startsAt", "endsAt")
     WHERE EXISTS (SELECT 1 FROM "CalendarLessons" l
                    WHERE (l."schoolId" = ${schoolId}::uuid) IS TRUE AND l."roomId" = v."roomId" AND l."status" = 'SCHEDULED' AND l."id" <> v."lessonId"
                      AND l."startsAt" < v."endsAt" AND l."endsAt" > v."startsAt" OFFSET 0)`);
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
