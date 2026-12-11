import { Prisma, type PrismaClient } from '@prisma/client';

/*
 * WHAT A YEAR'S GRUNDSCHEMA HOLDS, as one value (E7c): every lesson with all it carries but its stamps, with its extra classes and named pupils. A Ta in answers what it left
 * (`after`), and the Ångra of it sends that back to the restore, which restores only while the year still holds it: a restore replaces the whole year, so an Ångra that
 * stayed offered would otherwise take away without a word what was done since (g689 F1).
 */

/** The value of the year's grundschema now: a hash, 32 hex digits. Two equal values are a year in which no lesson was written, made or removed in between. */
export async function grundschemaState(tx: PrismaClient, academicYearId: string): Promise<string> {
  const [row] = await tx.$queryRaw<Array<{ state: string }>>(Prisma.sql`
    SELECT md5(coalesce(string_agg(lesson.row, ',' ORDER BY lesson.id), '')) AS state
      FROM (
        SELECT m."id",
               (to_jsonb(m) - 'updatedAt' - 'createdAt'
                || jsonb_build_object(
                     'groups', (SELECT jsonb_agg(g."studentGroupId" ORDER BY g."studentGroupId") FROM "MasterLessonGroups" g WHERE g."masterLessonId" = m."id"),
                     'pupils', (SELECT jsonb_agg(p."studentId" ORDER BY p."studentId") FROM "MasterLessonStudents" p WHERE p."masterLessonId" = m."id")))::text AS row
          FROM "MasterLessons" m
         WHERE m."academicYearId" = ${academicYearId}::uuid
      ) lesson
  `);
  return row!.state;
}
