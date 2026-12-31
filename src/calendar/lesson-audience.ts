import { NotFoundException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { LESSON_NOT_FOUND } from '../common/problems';
import { PART_DAY } from './moved-from';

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
  if (held.length === 0) throw new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND });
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
    ? Prisma.sql`AND ${PART_DAY} >= ${input.range.from}::date AND ${PART_DAY} <= ${input.range.to}::date`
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

/** A set statement over this many rows at a time: few statements, none a minute long. */
const COPY_CHUNK = 5_000;

/**
 * Runs `run` with nested loops off, for the statements that join rows to an `unnest` of arrays. Rows a school wrote an hour ago have no statistics, the planner expects one
 * and nested-loops the whole `unnest` against it (75 s for one chunk of 10 000, measured with auto_explain); a hash join over the same rows is 20 ms.
 *
 * NO `try`/`finally`: a statement that fails has aborted the transaction, which is the end of the setting too (SET LOCAL), and a restoring statement in a `finally` is refused with
 * 25P02 ("current transaction is aborted") and REPLACES the error that matters: a deadlock (40P01, which `isWriteConflict` answers as 409 "försök igen"), a refusal of row
 * security (42501), a trigger's own refusal (g556 M-1 took exactly this `finally` out of the adoption).
 */
export async function withoutNestedLoops<T>(tx: PrismaClient, run: () => Promise<T>): Promise<T> {
  await tx.$executeRawUnsafe('SET LOCAL enable_nestloop = off');
  const result = await run();
  await tx.$executeRawUnsafe('SET LOCAL enable_nestloop = on');
  return result;
}

/** A row and the copy it has, and the audience it is to have. */
export interface CopyRewrite {
  id: string;
  has: Audience;
  after: Audience;
}

/**
 * Writes the lesson's audience onto rows that are adopted by it (E9, beslutet ~22:10): an upcoming CANCELLED row of a lesson made again with other participants is still the
 * lesson's row for its day, and the day it is reinstated it says who the lesson is for. The rows are given as they were read, with the copy they have, so the difference is
 * decided in memory and written with a few set statements whatever their number: the classes taken off and put on, and the pupils taken off and put on. Only a row that is
 * still upcoming, planned or cancelled and without attendance is written: a registration that came after the read leaves the row as it was.
 *
 * A pupil moved onto a row for the day (D7) is not handled as rewriteAudience handles one: a cancelled row has no moves (a move lapses when either of its lessons is cancelled,
 * CalendarLessons_pupil_moves_lapse), and only a cancelled row comes here. A pupil taken off is taken off by `moveId IS NULL` all the same, so that a row's arrival is never deleted
 * from under its move, and a pupil put on who is already there by a move is left as the move has it (ON CONFLICT DO NOTHING). Returns how many rows were written, and the ids of those
 * that were not: a row that was given attendance, or marked held (COMPLETED), after the publication read it keeps the participants it has, and the publication says so (PUB_ROWS_KEPT, g561 L-6). A row does not begin in the meantime: the publication has one clock, `now`, for its read and for this choice.
 */
export async function rewriteCopies(tx: PrismaClient, schoolId: string, now: Date, rows: readonly CopyRewrite[]): Promise<{ rows: number; skipped: string[] }> {
  let written = 0;
  const skipped: string[] = [];
  for (let from = 0; from < rows.length; from += COPY_CHUNK) {
    const chunk = rows.slice(from, from + COPY_CHUNK);
    const live = new Set(
      (
        await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT c."id" FROM "CalendarLessons" c WHERE c."id" = ANY(${chunk.map((row) => row.id)}::uuid[]) AND ${rewritableRowsSql(now)}
        `)
      ).map((row) => row.id),
    );
    const pairs = (pick: (row: CopyRewrite) => string[]): { rows: string[]; ids: string[] } => {
      const out = { rows: [] as string[], ids: [] as string[] };
      for (const row of chunk) {
        if (!live.has(row.id)) continue;
        for (const id of pick(row)) {
          out.rows.push(row.id);
          out.ids.push(id);
        }
      }
      return out;
    };
    const minus = (a: readonly string[], b: readonly string[]): string[] => a.filter((id) => !b.includes(id));
    const groupsOff = pairs((row) => minus(row.has.groupIds, row.after.groupIds));
    const groupsOn = pairs((row) => minus(row.after.groupIds, row.has.groupIds));
    const pupilsOff = pairs((row) => minus(row.has.studentIds, row.after.studentIds));
    const pupilsOn = pairs((row) => minus(row.after.studentIds, row.has.studentIds));
    const liveIds = [...live];
    for (const row of chunk) if (!live.has(row.id)) skipped.push(row.id);
    if (liveIds.length === 0) continue;
    written += liveIds.length;

    await withoutNestedLoops(tx, async () => {
      if (groupsOff.rows.length > 0) {
        await tx.$executeRaw(Prisma.sql`
          DELETE FROM "CalendarLessonGroups" g USING unnest(${groupsOff.rows}::uuid[], ${groupsOff.ids}::uuid[]) AS v("rowId", "groupId")
           WHERE g."calendarLessonId" = ANY(${groupsOff.rows}::uuid[]) AND g."calendarLessonId" = v."rowId" AND g."studentGroupId" = v."groupId"
        `);
      }
      if (groupsOn.rows.length > 0) {
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId")
          SELECT ${schoolId}::uuid, v."rowId", v."groupId" FROM unnest(${groupsOn.rows}::uuid[], ${groupsOn.ids}::uuid[]) AS v("rowId", "groupId")
          ON CONFLICT ("calendarLessonId", "studentGroupId") DO NOTHING
        `);
      }
      if (pupilsOff.rows.length > 0) {
        await tx.$executeRaw(Prisma.sql`
          DELETE FROM "CalendarLessonStudents" p USING unnest(${pupilsOff.rows}::uuid[], ${pupilsOff.ids}::uuid[]) AS v("rowId", "studentId")
           WHERE p."calendarLessonId" = ANY(${pupilsOff.rows}::uuid[]) AND p."calendarLessonId" = v."rowId" AND p."studentId" = v."studentId" AND p."moveId" IS NULL
        `);
      }
      if (pupilsOn.rows.length > 0) {
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId")
          SELECT ${schoolId}::uuid, v."rowId", v."studentId" FROM unnest(${pupilsOn.rows}::uuid[], ${pupilsOn.ids}::uuid[]) AS v("rowId", "studentId")
          ON CONFLICT ("calendarLessonId", "studentId") DO NOTHING
        `);
      }
    });
  }
  return { rows: written, skipped };
}

/**
 * Vilka som får besked om att en lektions publik ändrats: summan av dem före och dem efter, en gång per person. Den som tillkommer får veta att lektionen finns i
 * veckan nu, den som lämnar att den är borta ur den, och den som stannar att lektionen har fått en annan publik. `was` och `now` är mottagarna av lektionen
 * före och efter (NotificationsService.recipientsPerLesson: eleverna och deras vårdnadshavare).
 */
export function audienceRecipients(was: readonly string[], now: readonly string[]): string[] {
  return [...new Set([...was, ...now])];
}
