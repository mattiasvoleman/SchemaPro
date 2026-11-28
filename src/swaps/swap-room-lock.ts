import { Prisma, PrismaClient } from '@prisma/client';
import { SCHEDULE_BUSY, scheduleBusy } from '../optimization/regeneration-lock';
import { isLockTimeout } from '../publication/publish-mode';

/**
 * The rooms an apply puts lessons in, held to COMMIT (E5a, g524 L-2, g526 L-1).
 *
 * "The best free room" is the same room for two schemaläggare who ask the same question at the same time, and each apply judges it free: the
 * clash rule reads the timetable as it stands when it reads, and neither has committed yet. Under READ COMMITTED both then write, and the room holds
 * two lessons at one time. A hand edit has the same window (g514 L-6), and the rule that would close it for every writer, an exclusion rule on the
 * master timetable's rows, does not exist yet (`a_room_is_booked_once` is the rule of `RoomBookings`; it is a phase of its own, and DEFERRABLE
 * INITIALLY DEFERRED, because a restore makes the new lessons before it deletes the old). This closes it for the writer that makes the race likely.
 *
 * One advisory lock for each room the apply PUTS A LESSON IN at its new time, taken in id order and before any row of the apply is locked:
 *
 *   - the room a move GIVES (`room.to`) and the room a lay puts the brick in: two applies that are given the same free room;
 *   - the room a moved lesson STANDS IN and keeps (read here, before the rows are locked, in the same statement as the `lock_timeout` read): a lesson that
 *     keeps R1 on its new time and a lesson that is given R1 on the same time (g526 L-1: measured, two lessons in R1), and two lessons that keep R1 and
 *     are moved to the same time.
 *
 * Two applies that share a room meet it in the same order, and the second waits for the first's COMMIT and then reads a timetable the first one wrote and
 * is refused by the clash rule as any double booking is. It waits for nothing but another apply that puts a lesson in the same room (two swaps of
 * lessons that stand in R1 now wait for each other for the tens of milliseconds the transaction takes): an apply of lessons that stand in no room and
 * are given none takes no lock.
 *
 * The read of where the lessons stand is made before their rows are locked, so a lesson that another writer gives another room in between is locked as the
 * room it stood in. It returns the rooms it holds, and the apply holds the rows' rooms to them once the rows are locked (swaps.service.ts): a lesson in a room that
 * is not held is SWAP_STALE, as a lesson that has moved is (g532); a read that answered no list of rooms (a fake in a test) holds nothing to, and answers null. What it does not close, and says so: a hand edit, a lay by Att lägga, Ta in and a restore take
 * no room lock. Only the exclusion rule closes those, for every writer.
 *
 * The wait is bounded as the year's own lock is (5 s, the transaction's own `lock_timeout` put back after), and what it ends in is the same 409 the
 * year's lock answers a busy schedule with. The other side of the wait is another apply's transaction, which holds the lock for tens of milliseconds.
 */
export async function lockRoomsOfApply(
  tx: PrismaClient,
  given: ReadonlyArray<string | null | undefined>,
  lessonIds: readonly string[],
): Promise<ReadonlySet<string> | null> {
  try {
    // One statement for the transaction's own timeout (to put back) and for the rooms the lessons stand in, so that the lock needs no read of its own. It is
    // still more than the lock was: an apply of lessons that give no room took no statement for it, and now makes this read, and, when a lesson stands in a room, a
    // setting, one lock for each room and a setting back (measured: 43 statements for a swap of one lesson in a room before, 47 now; 53 and 58 for two lessons in two rooms).
    const [read] = await tx.$queryRaw<{ previous: string; standing: string[] | null }[]>(
      Prisma.sql`SELECT current_setting('lock_timeout') AS "previous",
                        ARRAY(SELECT DISTINCT "roomId"::text FROM "MasterLessons" WHERE "id" = ANY(${[...lessonIds]}::uuid[]) AND "roomId" IS NOT NULL) AS "standing"`,
    );
    // The spelling the database prints (lower case): a request body may spell a room in upper case (IsUUID accepts it), the key below is built from
    // `::uuid::text` and so is the same, but the ORDER is that of the strings, and two applies that spell two rooms differently would take them in opposite orders.
    const rooms = [...new Set([...given, ...(read?.standing ?? [])].flatMap((id) => (typeof id === 'string' ? [id.toLowerCase()] : [])))].sort();
    if (rooms.length === 0) return read?.standing ? new Set() : null;
    await tx.$executeRaw`SELECT set_config('lock_timeout', '5s', true)`;
    for (const room of rooms) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('swap-room'), hashtext(${room}::uuid::text))`;
    }
    await tx.$executeRaw`SELECT set_config('lock_timeout', ${read?.previous ?? '0'}, true)`;
    return read?.standing ? new Set(rooms) : null;
  } catch (error) {
    if (isLockTimeout(error)) throw scheduleBusy(SCHEDULE_BUSY);
    throw error;
  }
}
