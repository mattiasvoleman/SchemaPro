import { Prisma, type PrismaClient } from '@prisma/client';
import { reconcilableRowsSql } from './propagate-template';

/**
 * VEM EN LEKTION GÄLLER, OCH RADERNA SOM BÄR DET (E9, beslutet ~16:45, syskonfelet i #549).
 *
 * En kalenderrad bär en egen kopia av vilka fler som går på den: CalendarLessonGroups (de extra klasserna) och CalendarLessonStudents (de namngivna
 * eleverna). Den skrivs när raden läggs ut (CalendarService.materialise) och skrevs av ingenting efter det: en lektion som fick en extra klass lämnade
 * alla sina publicerade rader utan klassens kopia (mätt: 43 rader, 0 kopior, kvar efter en andra publicering), och klassens elever såg inte lektionen,
 * eftersom både RLS och alla läsare som går via raden (närvaro, aviseringar, registret, täckningen, SS12000) tar klasserna ur kopian. Hur en grupp blir
 * elever är en annan sak (Users.studentGroupId, StudentGroupMembers, lesson-roster.ts) och rörs aldrig här: kopian säger vilka grupper, inte vilka elever.
 *
 * REGLERNA är de som redan gäller när en handredigering flyttar rader (propagate-template.ts):
 *   - bara en rad som fortfarande bär det grundschemat höll FÖRE ändringen skrivs om: både gruppkopian och den namngivna kopian lika med den gamla mängden.
 *     En rad vars kopia någon har ändrat behåller sin;
 *   - bara en kommande, planerad rad utan närvaro (reconcilableRowsSql). En rad med närvaro och en rad i det förflutna ändras aldrig;
 *   - vikarie, sal, anteckning och lektionslogg ligger på raden och rörs inte: bara kopian skrivs.
 *
 * FÄLLAN är elevflytten (Elevens lektion för dagen). En CalendarLessonStudents-rad med `moveId` är ankomsten av en elev som flyttats hit för dagen: flytten äger
 * raden, och en DELETE av den raderar flytten (CalendarLessonStudents_arrival_goes_with_the_move). Omskrivningen rör därför bara rader med `moveId IS NULL`, och
 * en elev som redan har en ankomst på raden behåller den (ON CONFLICT DO NOTHING mot den unika nyckeln).
 */

/** Vilka fler som går på en lektion: de extra klasserna och de namngivna eleverna (lektionens egen klass är inte med). */
export interface Audience {
  groupIds: readonly string[];
  studentIds: readonly string[];
}

/** What a lesson whose audience a publication changed had before, and whether its rows moved or went in the same publication (then everybody after is told too). */
export interface PreviousAudience extends Audience {
  alsoMoved: boolean;
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => new Set(a).size === new Set(b).size && a.every((id) => b.includes(id));

/** Vad som skiljer: klasserna och eleverna var för sig, så att en omskrivning bara skriver det som ändrats. */
export function audienceChange(before: Audience, after: Audience): { groups: boolean; students: boolean } {
  return { groups: !sameSet(before.groupIds, after.groupIds), students: !sameSet(before.studentIds, after.studentIds) };
}

export const audienceChanged = (before: Audience, after: Audience): boolean => {
  const change = audienceChange(before, after);
  return change.groups || change.students;
};

export interface RewriteInput {
  schoolId: string;
  masterLessonId: string;
  /** Det grundschemat höll före ändringen: en rad skrivs om bara om den bär exakt det. */
  before: Audience;
  after: Audience;
  now: Date;
  /** Bara raderna i ett datumspann (en publicering i Utkast skriver ett segment i taget): `YYYY-MM-DD`, båda inklusive. */
  range?: { from: string; to: string };
}

/**
 * Skriver om kopian på lektionens kommande publicerade rader (regler ovan). Returnerar antalet rader som skrevs om: det som når familjer, och det skolans
 * fråga och besked räknar.
 *
 * Två uttalanden före skrivningarna, båda av en anledning: raderna hålls FOR UPDATE i id-ordning (som restoren håller sina, handWorkedRows) i ett uttalande för
 * sig, och urvalet görs om i ett nytt, så att en närvaro eller ett läge som kom precis före låset syns (ett uttalande ser bara det som hade hänt när det
 * började). En närvaroregistrering som kommer medan vi håller raderna väntar på dem och möter raden som den är sedan. Sedan högst fyra set-baserade uttalanden,
 * ett par per sort som ändrats; inget alls när inget ändrats eller inga rader bär det gamla.
 */
export async function rewriteAudience(tx: PrismaClient, input: RewriteInput): Promise<{ rows: number }> {
  const change = audienceChange(input.before, input.after);
  if (!change.groups && !change.students) return { rows: 0 };
  const when = input.range
    ? Prisma.sql`AND c."date" >= ${input.range.from}::date AND c."date" <= ${input.range.to}::date`
    : Prisma.empty;

  // Hålls först: de kommande planerade raderna av lektionen, i id-ordning. Läses inte, bara låses.
  await tx.$queryRaw(Prisma.sql`
    SELECT c."id" FROM "CalendarLessons" c
     WHERE c."masterLessonId" = ${input.masterLessonId}::uuid AND c."status" = 'SCHEDULED' AND c."startsAt" > ${input.now}::timestamptz ${when}
     ORDER BY c."id" FOR UPDATE OF c
  `);
  // Urvalet, i ett nytt uttalande: de som bär det gamla och fortfarande är planerade utan närvaro.
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT c."id" FROM "CalendarLessons" c
     WHERE c."masterLessonId" = ${input.masterLessonId}::uuid AND ${reconcilableRowsSql(input.now)} ${when}
       AND ARRAY(SELECT g."studentGroupId" FROM "CalendarLessonGroups" g WHERE g."calendarLessonId" = c."id" ORDER BY 1)
         = ARRAY(SELECT x FROM unnest(${[...input.before.groupIds]}::uuid[]) x ORDER BY 1)
       AND ARRAY(SELECT p."studentId" FROM "CalendarLessonStudents" p WHERE p."calendarLessonId" = c."id" AND p."moveId" IS NULL ORDER BY 1)
         = ARRAY(SELECT x FROM unnest(${[...input.before.studentIds]}::uuid[]) x ORDER BY 1)
     ORDER BY c."id"
  `);
  const ids = rows.map((row) => row.id);
  if (ids.length === 0) return { rows: 0 };

  if (change.groups) {
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM "CalendarLessonGroups" g
       WHERE g."calendarLessonId" = ANY(${ids}::uuid[]) AND g."studentGroupId" <> ALL(${[...input.after.groupIds]}::uuid[])
    `);
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId")
      SELECT ${input.schoolId}::uuid, r, g FROM unnest(${ids}::uuid[]) r, unnest(${[...input.after.groupIds]}::uuid[]) g
      ON CONFLICT ("calendarLessonId", "studentGroupId") DO NOTHING
    `);
  }
  if (change.students) {
    // Bara kopian: en ankomst (moveId) är flyttens och följer den.
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM "CalendarLessonStudents" p
       WHERE p."calendarLessonId" = ANY(${ids}::uuid[]) AND p."moveId" IS NULL AND p."studentId" <> ALL(${[...input.after.studentIds]}::uuid[])
    `);
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId")
      SELECT ${input.schoolId}::uuid, r, s FROM unnest(${ids}::uuid[]) r, unnest(${[...input.after.studentIds]}::uuid[]) s
      ON CONFLICT ("calendarLessonId", "studentId") DO NOTHING
    `);
  }
  return { rows: ids.length };
}

/**
 * Vilka som får besked om att en lektions publik ändrats: de som tillkommer och de som faller bort, en gång var (en person som är med både före och efter
 * får inget, om inte lektionen också flyttats, då får alla efteråt besked). `was` och `now` är mottagarna av lektionen före och efter
 * (NotificationsService.recipientsPerLesson: eleverna och deras vårdnadshavare).
 */
export function audienceRecipients(was: readonly string[], now: readonly string[], everyoneAfter: boolean): string[] {
  const before = new Set(was);
  const after = new Set(now);
  const dropped = was.filter((id) => !after.has(id));
  const rest = everyoneAfter ? now : now.filter((id) => !before.has(id));
  return [...new Set([...rest, ...dropped])];
}
