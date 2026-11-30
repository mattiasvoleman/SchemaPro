import { NotFoundException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';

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
 *   - bara en kommande rad som är planerad eller inställd, utan närvaro (rewritableRowsSql). En rad med närvaro och en rad i det förflutna ändras aldrig. En inställd rad
 *     skrivs om för att den ska ha lektionens publik den dag den ställs in igen;
 *   - vikarie, sal, anteckning och lektionslogg ligger på raden och rörs inte: bara kopian skrivs.
 *
 * FÄLLAN är elevflytten (Elevens lektion för dagen). En CalendarLessonStudents-rad med `moveId` är ankomsten av en elev som flyttats hit för dagen: flytten äger
 * raden, och en DELETE av den raderar flytten (CalendarLessonStudents_arrival_goes_with_the_move). Jämförelsen och DELETE rör därför bara rader med `moveId IS NULL`.
 * Men en elev som både flyttats hit och nämns av lektionen ska finnas kvar när flytten tas bort, så raden byter ägare: ankomsten blir en kopia när lektionen börjar
 * nämna eleven, och kopian blir ankomsten igen när lektionen slutar nämna eleven (beslutet ~17:40, i båda ordningarna).
 */

/** Vilka fler som går på en lektion: de extra klasserna och de namngivna eleverna (lektionens egen klass är inte med). */
export interface Audience {
  groupIds: readonly string[];
  studentIds: readonly string[];
}

/** What a lesson whose audience a publication changed had before (the rows' copy, summed over the segments of the publication): who is told is the sum of this and the roster after. */
export type PreviousAudience = Audience;

const sameSet = (a: readonly string[], b: readonly string[]): boolean => new Set(a).size === new Set(b).size && a.every((id) => b.includes(id));

/** Vad som skiljer: klasserna och eleverna var för sig, så att en omskrivning bara skriver det som ändrats. */
export function audienceChange(before: Audience, after: Audience): { groups: boolean; students: boolean } {
  return { groups: !sameSet(before.groupIds, after.groupIds), students: !sameSet(before.studentIds, after.studentIds) };
}

export const audienceChanged = (before: Audience, after: Audience): boolean => {
  const change = audienceChange(before, after);
  return change.groups || change.students;
};

/**
 * Lektionens extra klasser och namngivna elever som de är NU, lästa under lektionens egen radlåsning (FOR NO KEY UPDATE: kalenderraderna refererar raden, och FOR UPDATE
 * skulle vänta ut varje skrivare av en). Två uttalanden, av samma skäl som rewriteAudience tar sina: ett uttalande ser bara det som var utskrivet när det började, och
 * listorna som delfrågor i ett uttalande som väntat på låset ser därför listorna som de var före den andras skrivning. Låset först, listorna i nästa. Årets
 * redigeringslås hålls redan, så ordningen är den alla skrivare håller: året, lektionen, raderna.
 */
export async function audienceUnderLock(tx: PrismaClient, masterLessonId: string): Promise<Audience> {
  const held = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT m."id" FROM "MasterLessons" m WHERE m."id" = ${masterLessonId}::uuid FOR NO KEY UPDATE OF m
  `);
  if (held.length === 0) throw new NotFoundException('Master lesson not found.');
  const [row] = await tx.$queryRaw<Array<{ groupIds: string[] | null; studentIds: string[] | null }>>(Prisma.sql`
    SELECT ARRAY(SELECT g."studentGroupId" FROM "MasterLessonGroups" g WHERE g."masterLessonId" = ${masterLessonId}::uuid) AS "groupIds",
           ARRAY(SELECT p."studentId" FROM "MasterLessonStudents" p WHERE p."masterLessonId" = ${masterLessonId}::uuid) AS "studentIds"
  `);
  return { groupIds: row?.groupIds ?? [], studentIds: row?.studentIds ?? [] };
}

/**
 * The rows whose copy follows the lesson: upcoming rows that are planned OR CANCELLED, and without attendance. A cancelled row is not what happened (nothing was held, nothing
 * recorded): it is the lesson's row for its day all the same, and the day it is reinstated (a teacher back, an avbokning undone) it must say who the lesson is for, or the class the
 * lesson was given never sees it and the class it was taken from still does (g551). Rows that have begun, are completed or carry attendance say what happened and are never written.
 */
const rewritableRowsSql = (now: Date): Prisma.Sql =>
  Prisma.sql`c."status" IN ('SCHEDULED', 'CANCELLED') AND c."startsAt" > ${now}::timestamptz AND NOT EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = c."id")`;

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
     WHERE c."masterLessonId" = ${input.masterLessonId}::uuid AND c."status" IN ('SCHEDULED', 'CANCELLED') AND c."startsAt" > ${input.now}::timestamptz ${when}
     ORDER BY c."id" FOR UPDATE OF c
  `);
  // Urvalet, i ett nytt uttalande: de som bär det gamla och fortfarande är planerade utan närvaro.
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT c."id" FROM "CalendarLessons" c
     WHERE c."masterLessonId" = ${input.masterLessonId}::uuid AND ${rewritableRowsSql(input.now)} ${when}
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
    // Ankomsten (moveId) är flyttens och följer den, men en elev som både flyttats hit och nämns av lektionen ska finnas kvar när flytten tas bort (E9, beslutet ~17:40).
    // Raden kan inte vara båda, så den byter ägare:
    //  - en elev som lektionen nu nämner och som redan står här genom en flytt: ankomsten blir en kopia (moveId NULL). Flytten finns kvar och döljer eleven från
    //    sin ursprungslektion, och en Ångra tar bort flytten och lämnar eleven på raden. (En elev som redan är nämnd kan inte flyttas hit: lesson_pupil_move
    //    nekar med LM409, så den andra ordningen behöver ingen omskrivning.);
    //  - en elev som lektionen slutar nämna och som är flyttad hit: kopian blir ankomsten igen (moveId = flytten), så att flytten äger raden som förut.
    await tx.$executeRaw(Prisma.sql`
      UPDATE "CalendarLessonStudents" p SET "moveId" = NULL
       WHERE p."calendarLessonId" = ANY(${ids}::uuid[]) AND p."moveId" IS NOT NULL AND p."studentId" = ANY(${[...input.after.studentIds]}::uuid[])
    `);
    await tx.$executeRaw(Prisma.sql`
      UPDATE "CalendarLessonStudents" p SET "moveId" = m."id"
        FROM "LessonPupilMoves" m
       WHERE p."calendarLessonId" = ANY(${ids}::uuid[]) AND p."moveId" IS NULL AND p."studentId" <> ALL(${[...input.after.studentIds]}::uuid[])
         AND m."toLessonId" = p."calendarLessonId" AND m."studentId" = p."studentId" AND m."schoolId" = p."schoolId"
    `);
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
 * Vilka som får besked om att en lektions publik ändrats: summan av dem före och dem efter, en gång per person. Den som tillkommer får veta att lektionen finns i
 * veckan nu, den som lämnar att den är borta ur den, och den som stannar att lektionen har fått en annan publik. `was` och `now` är mottagarna av lektionen
 * före och efter (NotificationsService.recipientsPerLesson: eleverna och deras vårdnadshavare).
 */
export function audienceRecipients(was: readonly string[], now: readonly string[]): string[] {
  return [...new Set([...was, ...now])];
}
