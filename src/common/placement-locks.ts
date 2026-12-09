import { Prisma, type LessonRecurrence, type PrismaClient } from '@prisma/client';

/*
 * FÖRLÄGGNINGAR SOM LÅS, LÄSTA SOM MOTORN FÅR DEM (g557 L-1 och L-7, g568 M-5).
 *
 * A förläggning (a row of TeachingRequirementPlacements) is a lock to the engine when it names a room: Generera sends the ROW as a fixed lesson, whether or not a lesson has been written from it, and
 * with the post's class and dates and the row's own day, start, length and weeks. Without a room it is a pinned lesson, which the engine places itself, and a block's förläggning is a table of its own
 * and always a pin (placed-lessons.ts, lockedRowsOf). The lesson Generera writes from a row stands in the grundschema, locked and marked `fromPlacement`, and is not one of the lessons it keeps
 * (preserved-lessons.ts): the next Generera writes it again from the row, so the engine never reads it.
 *
 * The two readers of the lunch rule that the engine's request must agree with, the judge's database read (calendar/lunch-break-reads.ts) and the world in memory (swaps/swap-snapshot.ts), read
 * what the engine is sent: the lessons Generera keeps, and these rows. A lesson written from a förläggning and kept by nothing else is no lock of its own to either. So a row that is not written in
 * yet, was moved after its lesson was written, or whose lesson was parked, is a lock where the row stands; a lesson whose row is gone or has no room is none.
 *
 * ONLY AN ADMINISTRATOR READS THE ROWS (g618 L-4). The table's select policy is the school's SCHOOL_ADMIN alone (teaching_requirement_placements_admin_select, migration
 * 20270207090000_forlagda_poster), and a caller of another role reads NO rows and no error: the judge and the world would then miss these locks and let a lesson take a class's only break
 * that the engine then refuses the week for. Every route that reaches them is SCHOOL_ADMIN today (master-lessons, calendar, mass-edit, lesson-split, swaps, board-fill), so a route opened to
 * another role must read them as the administrator, or not reach them.
 */

/** A förläggning with a room as a lock of its weekday: the shape the lunch rule's locks have (swaps/lunch-break.ts, WindowedLock). */
export interface PlacementLock {
  id: string;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  groupIds: string[];
  /** The weeks it runs in, absent for every week: the post's dates, and the row's odd or even weeks. */
  window?: { startDate: string | null; endDate: string | null; recurrence: LessonRecurrence };
}

export interface PlacementRow {
  id: string;
  dayOfWeek: number;
  startTime: Date;
  minutes: number;
  recurrence: LessonRecurrence;
  studentGroupId: string;
  startDate: Date | null;
  endDate: Date | null;
}

const minutesOf = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();
const dayOf = (date: Date | null): string | null => (date == null ? null : date.toISOString().slice(0, 10));

/**
 * The förläggningar of a year that name a room: the ones that are locks, of every weekday.
 *
 * ONE STATEMENT FOR THE WHOLE YEAR, written out. The judge asks in every school with a lunch rule, with förläggningar or without; the client's own read of a row with its post is two statements,
 * and one a weekday is five of them in a change of many lessons, which has a budget of statements (mass-edit.dto.ts). A school's rows are few: the caller keeps them for the transaction and takes
 * the weekday it asks about.
 */
export async function readPlacementLocks(tx: PrismaClient, academicYearId: string): Promise<PlacementLock[]> {
  const rows = await tx.$queryRaw<PlacementRow[]>(Prisma.sql`
    SELECT p."id"::text AS "id", p."dayOfWeek", p."startTime", p."minutes", p."recurrence"::text AS "recurrence",
           r."studentGroupId"::text AS "studentGroupId", r."startDate", r."endDate"
      FROM "TeachingRequirementPlacements" p
      JOIN "TeachingRequirements" r ON r."id" = p."requirementId" AND r."schoolId" = p."schoolId"
     WHERE r."academicYearId" = ${academicYearId}::uuid AND p."roomId" IS NOT NULL
     ORDER BY p."id"`);
  return (rows ?? []).map(placementLockOfRow);
}

/** A row as the lock the lunch rule reads. */
export function placementLockOfRow(row: PlacementRow): PlacementLock {
  const start = minutesOf(row.startTime);
  return {
    // A prefix, so that a row is never taken for a lesson that leaves.
    id: `row:${row.id}`,
    dayOfWeek: row.dayOfWeek,
    startMinutes: start,
    endMinutes: start + row.minutes,
    groupIds: [row.studentGroupId],
    ...(row.startDate != null || row.endDate != null || row.recurrence !== 'ALL_WEEKS'
      ? { window: { startDate: dayOf(row.startDate), endDate: dayOf(row.endDate), recurrence: row.recurrence } }
      : {}),
  };
}
