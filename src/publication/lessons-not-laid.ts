/*
 * The cheap question before the board's count in Direkt (G2, pendingLessons):
 * is there a lesson of the grundschema that runs between two days and has no
 * calendar row at all there?
 *
 * Most schools answer no for most of the year, and then nothing is counted:
 * the count reads every row of the window, which is most where the least is to
 * be said. "No" leaves out a lesson that has rows and lacks some days (a lov
 * taken away, a läsår made longer); the publication's review counts those.
 *
 * One lookup by "masterLessonId" for each lesson, and the OFFSET 0 keeps it
 * so: without it the planner may turn the NOT EXISTS into a join that reads
 * the whole calendar. The school is checked on both sides but offered to no
 * index of the calendar's ((… = …) IS TRUE): beside a key that is already
 * there, it made the planner walk the school's whole index once a lesson.
 */

import { Prisma, type PrismaClient } from '@prisma/client';

export async function anyLessonNotLaid(
  tx: PrismaClient,
  schoolId: string,
  academicYearId: string,
  fromDate: string,
  toDate: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ missing: boolean }>>(Prisma.sql`
    SELECT EXISTS (
      SELECT 1
        FROM "MasterLessons" m
       WHERE m."schoolId" = ${schoolId}::uuid
         AND m."academicYearId" = ${academicYearId}::uuid
         AND NOT m."isParked"
         AND (m."startDate" IS NULL OR m."startDate" <= ${toDate}::date)
         AND (m."endDate" IS NULL OR m."endDate" >= ${fromDate}::date)
         AND NOT EXISTS (
           SELECT 1
             FROM "CalendarLessons" c
            WHERE c."masterLessonId" = m."id"
              AND (c."schoolId" = ${schoolId}::uuid) IS TRUE
              AND c."date" BETWEEN ${fromDate}::date AND ${toDate}::date
           OFFSET 0
         )
    ) AS "missing"
  `);
  return rows?.[0]?.missing === true;
}
