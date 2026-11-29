import { Prisma, type PrismaClient } from '@prisma/client';

/**
 * VAD SOM HÄNGER PÅ EN RAD OCH FÖRSVINNER MED DEN (E9, beslutet ~17:40, g549 L-1).
 *
 * En publicering som tar en kommande rad (en lektion som gjorts om, en vars publik ändrats) tar allt som skolan gjort på just den dagen med den: raden äger dem
 * alla med ON DELETE CASCADE. PUB_DAY_OPS_LOST ska säga allt, så att den som publicerar vet vad dagen kostar:
 *   - elevflytt: en elev som flyttats till eller från lektionen för dagen (LessonPupilMoves, båda hållen; ankomsten följer flytten);
 *   - lärarfrånvaro: ett beslut om en lärares frånvaro som rör lektionen (TeacherAbsenceCovers: vikarie, ingen täckning, avbokning);
 *   - öppen vikariefråga: en fråga till kollegorna som ännu väntar på svar för lektionen (CoverRequestLessons.open i en OPEN CoverRequests);
 *   - flyttad lektion: en klasslärare har flyttat just den dagens lektion till en annan tid eller dag (ClassTeacherChanges, OCCASION_MOVE, publicerad). Raden bär den nya
 *     tiden, och med raden går klasslärarens beslut: kopplingen släpps (ON DELETE SET NULL) och tiden är lektionens igen (g551).
 * Vikarie, sal, anteckning och lektionslogg läses där raden läses (propagate-template.ts, draft-publish.ts): de behöver radens egna fält.
 *
 * Ett uttalande för alla rader, med id:na som en enda uppsättning (`= ANY(uuid[])`, inte en bindning per rad: en stor skola tar rader över Postgres 32 767
 * bindningar). En administratör läser alla tre tabellerna (admin_select) i sin skola, så ett svar som saknas är ett svar på att inget finns.
 */
export interface DayOperationFlags {
  pupilMove: boolean;
  absenceCover: boolean;
  coverRequest: boolean;
  dayMoved: boolean;
}

export async function dayOperationsOf(tx: PrismaClient, calendarLessonIds: readonly string[]): Promise<Map<string, DayOperationFlags>> {
  const ids = [...new Set(calendarLessonIds)];
  if (ids.length === 0) return new Map();
  const rows = await tx.$queryRaw<Array<{ id: string; pupilMove: boolean; absenceCover: boolean; coverRequest: boolean; dayMoved: boolean }>>(Prisma.sql`
    SELECT c."id",
           EXISTS (SELECT 1 FROM "LessonPupilMoves" m WHERE m."schoolId" = c."schoolId" AND (m."fromLessonId" = c."id" OR m."toLessonId" = c."id")) AS "pupilMove",
           EXISTS (SELECT 1 FROM "TeacherAbsenceCovers" a WHERE a."calendarLessonId" = c."id" AND a."schoolId" = c."schoolId") AS "absenceCover",
           EXISTS (SELECT 1 FROM "CoverRequestLessons" r JOIN "CoverRequests" q ON q."id" = r."requestId" AND q."schoolId" = r."schoolId"
                    WHERE r."calendarLessonId" = c."id" AND r."schoolId" = c."schoolId" AND r."open" AND q."status" = 'OPEN') AS "coverRequest",
           EXISTS (SELECT 1 FROM "ClassTeacherChanges" t WHERE t."calendarLessonId" = c."id" AND t."schoolId" = c."schoolId" AND t."kind" = 'OCCASION_MOVE' AND t."status" = 'PUBLISHED') AS "dayMoved"
      FROM "CalendarLessons" c
     WHERE c."id" = ANY(${ids}::uuid[])
  `);
  return new Map(
    (rows ?? []).map((row) => [row.id, { pupilMove: row.pupilMove === true, absenceCover: row.absenceCover === true, coverRequest: row.coverRequest === true, dayMoved: row.dayMoved === true }]),
  );
}
