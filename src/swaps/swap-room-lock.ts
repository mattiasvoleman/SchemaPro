import { Prisma, PrismaClient } from '@prisma/client';
import { SCHEDULE_BUSY, scheduleBusy } from '../optimization/regeneration-lock';
import { isLockTimeout } from '../publication/publish-mode';

/**
 * A room that an apply gives to a lesson, held to COMMIT (E5a, g524 L-2).
 *
 * "The best free room" is the same room for two schemaläggare who ask the same question at the same time, and each apply judges it free: the
 * clash rule reads the timetable as it stands when it reads, and neither has committed yet. Under READ COMMITTED both then write, and the room holds
 * two lessons at one time. A hand edit has the same window (g514 L-6) and the rule that closes it for every writer is an exclusion rule on the
 * timetable's rows, which does not exist; this closes it for the one writer that gives the SAME room to two people by construction.
 *
 * One advisory lock for each room the apply gives (a move's `room.to`, and the room a lay puts the brick in), taken in id order and before any
 * row of the apply is locked: two applies that share a room meet it in the same order and the second waits for the first's COMMIT, and then reads
 * a timetable the first one wrote and is refused by the clash rule as any double booking is. It waits for nothing but another apply that gives
 * the same room: an apply that gives no room takes none, and a lesson that keeps its room is not given one (two lessons never keep the same room
 * at one time, or the timetable already holds a double booking).
 *
 * The wait is bounded as the year's own lock is (5 s, the transaction's own `lock_timeout` put back after), and what it ends in is the same 409 the
 * year's lock answers a busy schedule with. The other side of the wait is another apply's transaction, which holds the lock for tens of milliseconds.
 */
export async function lockRoomsGiven(tx: PrismaClient, roomIds: ReadonlyArray<string | null | undefined>): Promise<void> {
  // The spelling the database prints (lower case): a request body may spell a room in upper case (IsUUID accepts it), the key below is built from
  // `::uuid::text` and so is the same, but the ORDER is that of the strings, and two applies that spell two rooms differently would take them in opposite orders.
  const rooms = [...new Set(roomIds.flatMap((id) => (typeof id === 'string' ? [id.toLowerCase()] : [])))].sort();
  if (rooms.length === 0) return;
  try {
    const [setting] = await tx.$queryRaw<{ previous: string }[]>(Prisma.sql`SELECT current_setting('lock_timeout') AS "previous"`);
    await tx.$executeRaw`SELECT set_config('lock_timeout', '5s', true)`;
    for (const room of rooms) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('swap-room'), hashtext(${room}::uuid::text))`;
    }
    await tx.$executeRaw`SELECT set_config('lock_timeout', ${setting?.previous ?? '0'}, true)`;
  } catch (error) {
    if (isLockTimeout(error)) throw scheduleBusy(SCHEDULE_BUSY);
    throw error;
  }
}
