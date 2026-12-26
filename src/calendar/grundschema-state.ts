import { Prisma, type PrismaClient } from '@prisma/client';

/*
 * WHAT A YEAR'S GRUNDSCHEMA HOLDS, as one value (E7c): every lesson with all it carries but its stamps and its calendar note (trayRows, which a publication ends and which says nothing of the timetable), with its extra classes and named pupils. A Ta in answers what it left
 * (`after`), and the Ångra of it sends that back to the restore, which restores only while the year still holds it: a restore replaces the whole year, so an Ångra that
 * stayed offered would otherwise take away without a word what was done since (g689 F1).
 */

/** One lesson of a year as the state reads it: a hash of its row with its classes and pupils, and the two flags a run puts back (F1). */
export interface LessonDigest {
  digest: string;
  isLocked: boolean;
  isGenerated: boolean;
}

export interface GrundschemaDigests {
  /** grundschemaState of the year: the same value, over the same rows. */
  state: string;
  lessons: ReadonlyMap<string, LessonDigest>;
}

/** grundschemaState with each lesson's own hash beside it, read in one statement so that the two describe one picture. */
export async function grundschemaDigests(tx: PrismaClient, academicYearId: string): Promise<GrundschemaDigests> {
  const rows = await tx.$queryRaw<Array<{ id: string | null; digest: string | null; isLocked: boolean | null; isGenerated: boolean | null; state: string }>>(Prisma.sql`
    WITH lesson AS (${lessonRows(academicYearId)})
    SELECT l.id, md5(l.row) AS digest, l."isLocked", l."isGenerated", whole.state
      FROM (SELECT md5(coalesce(string_agg(lesson.row, ',' ORDER BY lesson.id), '')) AS state FROM lesson) whole
      LEFT JOIN lesson l ON true
  `);
  const lessons = new Map<string, LessonDigest>();
  for (const row of rows) if (row.id !== null) lessons.set(row.id, { digest: row.digest!, isLocked: row.isLocked!, isGenerated: row.isGenerated! });
  return { state: rows[0]!.state, lessons };
}

/** The lessons of the year as rows of text: every column but the stamps and the calendar note, with the extra classes and named pupils. Both readers hash these. */
function lessonRows(academicYearId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT m."id", m."isLocked", m."isGenerated",
           (to_jsonb(m) - 'updatedAt' - 'createdAt' - 'trayRows'
            || jsonb_build_object(
                 'groups', (SELECT jsonb_agg(g."studentGroupId" ORDER BY g."studentGroupId") FROM "MasterLessonGroups" g WHERE g."masterLessonId" = m."id"),
                 'pupils', (SELECT jsonb_agg(p."studentId" ORDER BY p."studentId") FROM "MasterLessonStudents" p WHERE p."masterLessonId" = m."id")))::text AS row
      FROM "MasterLessons" m
     WHERE m."academicYearId" = ${academicYearId}::uuid`;
}

/** The value of the year's grundschema now: a hash, 32 hex digits. Two equal values are a year in which no lesson was written, made or removed in between. */
export async function grundschemaState(tx: PrismaClient, academicYearId: string): Promise<string> {
  const [row] = await tx.$queryRaw<Array<{ state: string }>>(Prisma.sql`
    SELECT md5(coalesce(string_agg(lesson.row, ',' ORDER BY lesson.id), '')) AS state
      FROM (${lessonRows(academicYearId)}) lesson
  `);
  return row!.state;
}
