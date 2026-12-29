import { Prisma, type LessonRecurrence, type PrismaClient } from '@prisma/client';
import { toNioarigSpan, type GradeNumbering } from './grade-numbering';
import { apartOf, countedByRowOf, placementLockOfRow, type PlacementLock, type WrittenLesson } from './placement-locks';

/*
 * WHAT THE LUNCH RULE READS OF A SCHOOL'S YEAR BESIDES ITS LESSONS, IN ONE STATEMENT (E7a, stängda timmar och ramtid).
 *
 * The judge's lunch read (calendar/lunch-break-reads.ts) asks the engine's question of one weekday, and the engine counts three things besides the locked lessons that narrow where a class's break
 * may start: the förläggningar, which it is sent as locks and pinned lessons of their own (placement-locks.ts), a class's own reservations (an undated UNAVAILABLE row of the class), the school's
 * frames (ramtider) and its servings (lunchsittningar), read with the classes' years (class-lunch.ts). The judge used to read the first and, only when it had a refusal to make, the second. The second and the third change the
 * answer in both directions (a frame that ends inside the window turns a landing that was let through into a refusal), so they are read before it, and read with the first, in the one statement
 * the first was read in: a hand edit, which asks the judge in every school with a lunch rule, costs the same number of statements as before, which is what a change of many lessons has a budget for.
 *
 * What is read, as the engine is sent it (optimization-proxy.service.ts):
 *   - the year's förläggningar, with a room or without, and the blocks' as one row per member (the `P` branches of the statement, as placementLockOfRow reads a row);
 *   - the lessons Generera wrote from a förläggning that nothing else keeps (`W`), so that each is counted by its row and not beside it (countedByRowOf);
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
  /** The written lessons a row is counted for: the lesson's id and the row's (countedByRowOf). Such a lesson is not counted beside the row. */
  countedByRow: ReadonlyMap<string, string>;
  /** Those of them that do not say what their row says (apartOf): where the week on the board and the week the next Generera lays differ. */
  apart: ReadonlySet<string>;
  reservations: ReservationRow[];
  frames: FrameRow[];
  /** The school's servings (lunchsittningar), school-wide: the years they hold (NIOARIG), the weekday (none: every teaching day) and the hours. */
  servings: FrameRow[];
  numbering: GradeNumbering | null;
}

interface Row {
  kind: 'P' | 'W' | 'R' | 'F' | 'S' | 'N';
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
  /** 'P' rows alone: the room the row names (a block member's own, TeachingBlockPlacementRooms), and what a sentence and a link about the row say. */
  roomId?: string | null;
  subjectName?: string | null;
  groupName?: string | null;
  postId?: string | null;
  blockId?: string | null;
}

const minutesOf = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();
const dayOf = (date: Date | null): string | null => (date == null ? null : date.toISOString().slice(0, 10));

export async function readLunchYear(tx: PrismaClient, input: { academicYearId: string; schoolId: string }): Promise<LunchYearReads> {
  const { academicYearId, schoolId } = input;
  const rows = await tx.$queryRaw<Row[]>(Prisma.sql`
    SELECT 'P' AS "kind", p."id"::text AS "id", p."dayOfWeek", p."startTime", NULL::time AS "endTime", p."minutes", p."recurrence"::text AS "recurrence",
           r."studentGroupId"::text AS "studentGroupId", r."startDate", r."endDate", (CASE WHEN p."roomId" IS NULL THEN 1 ELSE 0 END)::int AS "low", NULL::int AS "high", NULL::text AS "numbering", r."subjectId"::text AS "subjectId",
           (CASE WHEN EXISTS (SELECT 1 FROM "TeachingRequirementShares" d WHERE d."requirementId" = r."id") THEN p."teacherId" ELSE r."teacherId" END)::text AS "teacherId", r."coTeacherId"::text AS "coTeacherId",
           p."roomId"::text AS "roomId", s."name" AS "subjectName", g."name" AS "groupName", r."id"::text AS "postId", NULL::text AS "blockId"
      FROM "TeachingRequirementPlacements" p
      JOIN "TeachingRequirements" r ON r."id" = p."requirementId" AND r."schoolId" = p."schoolId"
      JOIN "Subjects" s ON s."id" = r."subjectId"
      JOIN "StudentGroups" g ON g."id" = r."studentGroupId"
     WHERE r."academicYearId" = ${academicYearId}::uuid
    UNION ALL
    SELECT 'P', bp."id"::text || ':' || r."id"::text, bp."dayOfWeek", bp."startTime", NULL::time, bp."minutes", bp."recurrence"::text,
           r."studentGroupId"::text, r."startDate", r."endDate", 1, NULL::int, NULL::text, r."subjectId"::text, r."teacherId"::text, r."coTeacherId"::text,
           (SELECT br."roomId"::text FROM "TeachingBlockPlacementRooms" br WHERE br."placementId" = bp."id" AND br."requirementId" = r."id"), s."name", g."name", r."id"::text, bp."blockId"::text
      FROM "TeachingBlockPlacements" bp
      JOIN "TeachingRequirements" r ON r."blockId" = bp."blockId" AND r."schoolId" = bp."schoolId"
      JOIN "Subjects" s ON s."id" = r."subjectId"
      JOIN "StudentGroups" g ON g."id" = r."studentGroupId"
     WHERE bp."academicYearId" = ${academicYearId}::uuid
    UNION ALL
    SELECT 'W', m."id"::text, m."dayOfWeek", m."startTime", m."endTime", NULL::int, m."recurrence"::text, m."studentGroupId"::text, m."startDate", m."endDate",
           CASE WHEN m."isParked" THEN 1 ELSE 0 END, NULL::int, NULL::text, m."subjectId"::text, m."teacherId"::text, m."coTeacherId"::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text
      FROM "MasterLessons" m
     WHERE m."schoolId" = ${schoolId}::uuid AND m."academicYearId" = ${academicYearId}::uuid AND m."fromPlacement" AND m."isGenerated"
       AND NOT EXISTS (SELECT 1 FROM "MasterLessonGroups" g WHERE g."masterLessonId" = m."id")
       AND NOT EXISTS (SELECT 1 FROM "MasterLessonStudents" t WHERE t."masterLessonId" = m."id")
    UNION ALL
    SELECT 'R', c."id"::text, c."dayOfWeek", c."startTime", c."endTime", NULL::int, NULL::text, c."studentGroupId"::text, NULL::date, NULL::date, NULL::int, NULL::int, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text
      FROM "AvailabilityConstraints" c
     WHERE c."schoolId" = ${schoolId}::uuid AND c."resourceType" = 'STUDENT_GROUP' AND c."type" = 'UNAVAILABLE' AND c."date" IS NULL AND c."studentGroupId" IS NOT NULL
    UNION ALL
    SELECT 'F', f."id"::text, f."dayOfWeek", f."startTime", f."endTime", f."changeoverMinutes", NULL::text, NULL::text, NULL::date, NULL::date, f."minGradeLevel", f."maxGradeLevel", NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text
      FROM "FrameTimes" f
     WHERE f."schoolId" = ${schoolId}::uuid
    UNION ALL
    SELECT 'S', v."id"::text, v."dayOfWeek", v."startTime", v."endTime", NULL::int, NULL::text, NULL::text, NULL::date, NULL::date, v."minGradeLevel", v."maxGradeLevel", NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text
      FROM "LunchServings" v
     WHERE v."schoolId" = ${schoolId}::uuid
    UNION ALL
    SELECT 'N', y."id"::text, NULL::int, NULL::time, NULL::time, NULL::int, NULL::text, NULL::text, NULL::date, NULL::date, NULL::int, NULL::int, y."gradeNumbering"::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text
      FROM "AcademicYears" y
     WHERE y."id" = ${academicYearId}::uuid
     ORDER BY 1, 2`);
  const out = { placements: [] as PlacementLock[], reservations: [] as ReservationRow[], frames: [] as FrameRow[], servings: [] as FrameRow[], numbering: null as GradeNumbering | null };
  const written: WrittenLesson[] = [];
  for (const row of rows ?? []) {
    if (row.kind === 'P') {
      out.placements.push(placementLockOfRow({ id: row.id!, dayOfWeek: row.dayOfWeek!, startTime: row.startTime!, minutes: row.minutes!, recurrence: row.recurrence!, studentGroupId: row.studentGroupId!, ...(row.subjectId ? { subjectId: row.subjectId } : {}), teacherId: row.teacherId, coTeacherId: row.coTeacherId, startDate: row.startDate, endDate: row.endDate, roomId: row.roomId, subjectName: row.subjectName, groupName: row.groupName, postId: row.postId, blockId: row.blockId, pinned: row.low === 1 }));
    } else if (row.kind === 'W') {
      // `low` is a frame's lowest year in an 'F' row and whether the lesson is on the tray in a 'W' row.
      written.push({
        id: row.id!, dayOfWeek: row.dayOfWeek!, groupId: row.studentGroupId!, subjectId: row.subjectId!, startMinutes: minutesOf(row.startTime!), endMinutes: minutesOf(row.endTime!), recurrence: row.recurrence!,
        startDate: dayOf(row.startDate), endDate: dayOf(row.endDate), teacherId: row.teacherId ?? null, coTeacherId: row.coTeacherId ?? null, parked: row.low === 1,
      });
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
  const countedByRow = countedByRowOf(out.placements, written);
  return { ...out, countedByRow, apart: apartOf(out.placements, written, countedByRow) };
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
