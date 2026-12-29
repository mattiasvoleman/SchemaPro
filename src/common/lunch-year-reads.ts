import { Prisma, type LessonRecurrence, type PrismaClient } from '@prisma/client';
import { toNioarigSpan, type GradeNumbering } from './grade-numbering';
import { placementLockOfRow, type PlacementLock } from './placement-locks';

/*
 * WHAT THE LUNCH RULE READS OF A SCHOOL'S YEAR BESIDES ITS LESSONS, IN ONE STATEMENT (E7a, stängda timmar och ramtid).
 *
 * The judge's lunch read (calendar/lunch-break-reads.ts) asks the engine's question of one weekday, and the engine counts three things besides the locked lessons that narrow where a class's break
 * may start: the förläggningar with a room, which it is sent as locks of their own (placement-locks.ts), a class's own reservations (an undated UNAVAILABLE row of the class), the school's
 * frames (ramtider) and its servings (lunchsittningar), read with the classes' years (class-lunch.ts). The judge used to read the first and, only when it had a refusal to make, the second. The second and the third change the
 * answer in both directions (a frame that ends inside the window turns a landing that was let through into a refusal), so they are read before it, and read with the first, in the one statement
 * the first was read in: a hand edit, which asks the judge in every school with a lunch rule, costs the same number of statements as before, which is what a change of many lessons has a budget for.
 *
 * What is read, as the engine is sent it (optimization-proxy.service.ts):
 *   - the rows of the year that name a room (the `P` branch of the statement, as placementLockOfRow reads a row);
 *   - the school's undated UNAVAILABLE rows of a group (`STUDENT_GROUP`; the engine leaves out those of a teacher or a room, of a year range, and any with a date, for lunch);
 *   - the school's frames and its servings, school-wide;
 *   - the year's numbering of its stages, which the classes' years are stated against (frames are in NIOARIG).
 * A school's rows are few; the caller keeps them for the transaction.
 */

/** A class's reservation, in the minutes of the day, as the engine reads it: no weekday is every teaching day's. */
export interface ReservationRow {
  groupId: string;
  dayOfWeek: number | null;
  startMinutes: number;
  endMinutes: number;
}

/** A ramtid, school-wide: the years it holds (NIOARIG), the weekday (none: every teaching day) and the hours. */
export interface FrameRow {
  minGrade: number;
  maxGrade: number;
  dayOfWeek: number | null;
  startMinutes: number;
  endMinutes: number;
  /** A ramtid's `changeoverMinutes` (changeover.ts); absent for a serving, and for a frame with none. */
  changeover?: number;
}

export interface LunchYearReads {
  placements: PlacementLock[];
  reservations: ReservationRow[];
  frames: FrameRow[];
  /** The school's servings (lunchsittningar), school-wide: the years they hold (NIOARIG), the weekday (none: every teaching day) and the hours. */
  servings: FrameRow[];
  numbering: GradeNumbering | null;
}

interface Row {
  kind: 'P' | 'R' | 'F' | 'S' | 'N';
  id: string | null;
  dayOfWeek: number | null;
  startTime: Date | null;
  endTime: Date | null;
  minutes: number | null;
  recurrence: LessonRecurrence | null;
  studentGroupId: string | null;
  subjectId?: string | null;
  teacherId?: string | null;
  coTeacherId?: string | null;
  startDate: Date | null;
  endDate: Date | null;
  low: number | null;
  high: number | null;
  numbering: GradeNumbering | null;
}

const minutesOf = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();

export async function readLunchYear(tx: PrismaClient, input: { academicYearId: string; schoolId: string }): Promise<LunchYearReads> {
  const { academicYearId, schoolId } = input;
  const rows = await tx.$queryRaw<Row[]>(Prisma.sql`
    SELECT 'P' AS "kind", p."id"::text AS "id", p."dayOfWeek", p."startTime", NULL::time AS "endTime", p."minutes", p."recurrence"::text AS "recurrence",
           r."studentGroupId"::text AS "studentGroupId", r."startDate", r."endDate", NULL::int AS "low", NULL::int AS "high", NULL::text AS "numbering", r."subjectId"::text AS "subjectId",
           (CASE WHEN EXISTS (SELECT 1 FROM "TeachingRequirementShares" d WHERE d."requirementId" = r."id") THEN p."teacherId" ELSE r."teacherId" END)::text AS "teacherId", r."coTeacherId"::text AS "coTeacherId"
      FROM "TeachingRequirementPlacements" p
      JOIN "TeachingRequirements" r ON r."id" = p."requirementId" AND r."schoolId" = p."schoolId"
     WHERE r."academicYearId" = ${academicYearId}::uuid AND p."roomId" IS NOT NULL
    UNION ALL
    SELECT 'R', c."id"::text, c."dayOfWeek", c."startTime", c."endTime", NULL::int, NULL::text, c."studentGroupId"::text, NULL::date, NULL::date, NULL::int, NULL::int, NULL::text, NULL::text, NULL::text, NULL::text
      FROM "AvailabilityConstraints" c
     WHERE c."schoolId" = ${schoolId}::uuid AND c."resourceType" = 'STUDENT_GROUP' AND c."type" = 'UNAVAILABLE' AND c."date" IS NULL AND c."studentGroupId" IS NOT NULL
    UNION ALL
    SELECT 'F', f."id"::text, f."dayOfWeek", f."startTime", f."endTime", f."changeoverMinutes", NULL::text, NULL::text, NULL::date, NULL::date, f."minGradeLevel", f."maxGradeLevel", NULL::text, NULL::text, NULL::text, NULL::text
      FROM "FrameTimes" f
     WHERE f."schoolId" = ${schoolId}::uuid
    UNION ALL
    SELECT 'S', v."id"::text, v."dayOfWeek", v."startTime", v."endTime", NULL::int, NULL::text, NULL::text, NULL::date, NULL::date, v."minGradeLevel", v."maxGradeLevel", NULL::text, NULL::text, NULL::text, NULL::text
      FROM "LunchServings" v
     WHERE v."schoolId" = ${schoolId}::uuid
    UNION ALL
    SELECT 'N', y."id"::text, NULL::int, NULL::time, NULL::time, NULL::int, NULL::text, NULL::text, NULL::date, NULL::date, NULL::int, NULL::int, y."gradeNumbering"::text, NULL::text, NULL::text, NULL::text
      FROM "AcademicYears" y
     WHERE y."id" = ${academicYearId}::uuid
     ORDER BY 1, 2`);
  const out: LunchYearReads = { placements: [], reservations: [], frames: [], servings: [], numbering: null };
  for (const row of rows ?? []) {
    if (row.kind === 'P') {
      out.placements.push(placementLockOfRow({ id: row.id!, dayOfWeek: row.dayOfWeek!, startTime: row.startTime!, minutes: row.minutes!, recurrence: row.recurrence!, studentGroupId: row.studentGroupId!, ...(row.subjectId ? { subjectId: row.subjectId } : {}), teacherId: row.teacherId, coTeacherId: row.coTeacherId, startDate: row.startDate, endDate: row.endDate }));
    } else if (row.kind === 'R') {
      out.reservations.push({ groupId: row.studentGroupId!, dayOfWeek: row.dayOfWeek, startMinutes: minutesOf(row.startTime!), endMinutes: minutesOf(row.endTime!) });
    } else if (row.kind === 'F') {
      // `minutes` is the placement's length in a 'P' row and a frame's changeover in an 'F' row: one column of the union, so that the statement reads what it read.
      out.frames.push({ minGrade: row.low!, maxGrade: row.high!, dayOfWeek: row.dayOfWeek, startMinutes: minutesOf(row.startTime!), endMinutes: minutesOf(row.endTime!), ...((row.minutes ?? 0) > 0 ? { changeover: row.minutes! } : {}) });
    } else if (row.kind === 'S') {
      out.servings.push({ minGrade: row.low!, maxGrade: row.high!, dayOfWeek: row.dayOfWeek, startMinutes: minutesOf(row.startTime!), endMinutes: minutesOf(row.endTime!) });
    } else if (row.kind === 'N') {
      out.numbering = row.numbering;
    }
  }
  return out;
}

/**
 * A class's years as the engine is sent them (the proxy's gradeSpanByGroup): its own year (`StudentGroups.gradeLevel`), in NIOARIG, stated against the year's numbering (frames and servings are stated in NIOARIG).
 * A class without a year has none: it matches no frame and no serving. The judge (calendar/lunch-break-reads.ts) and the placement warnings (requirement-placements/placement-warning-reads.ts) both read it here,
 * so that the two cannot drift apart; the world in memory reads the pupils' home classes instead (swaps/lunch-break.ts `spansOfClasses`).
 */
export function classSpansOf(classes: readonly { id: string; gradeLevel: number | null }[], numbering: GradeNumbering | null): Map<string, readonly [number, number]> {
  const spans = new Map<string, readonly [number, number]>();
  for (const row of classes) {
    if (typeof row.gradeLevel !== 'number') continue;
    const span = toNioarigSpan({ min: row.gradeLevel, max: row.gradeLevel }, numbering ?? 'NIOARIG');
    if (span !== null) spans.set(row.id, [span.min, span.max]);
  }
  return spans;
}
