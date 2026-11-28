import { ConflictException } from '@nestjs/common';
import { Prisma, type LessonRecurrence, type PrismaClient } from '@prisma/client';
import { zonedTimeToUtc } from '../common/utils/time';
import { reapplyActiveBatches } from '../publication/cancellation-batches.service';
import type { RecurrenceWindow } from './lesson-recurrence';
import { reconcilableLessons, reconcilableRowsSql, standsAt } from './propagate-template';
import { isoWeekday } from './publish-days';

/**
 * ÅTERSTÄLLNING I DIREKT: VAD SOM HÄNDER MED DE PUBLICERADE LEKTIONERNA (E9, g520 M-3, g522 M-4 och M-5).
 *
 * En återställning raderar årets alla grundschemalektioner och skapar versionens på nytt, med nya id. CalendarLessons.masterLessonId är
 * ON DELETE SET NULL, och publiceringen nycklar på (masterLessonId, datum): en lektion i kalendern vars mall är borta matchar ingen nyckel.
 * Efter en återställning i Direkt stod därför varje publicerad lektion kvar som en föräldralös rad, och nästa publicering lade ut samma vecka
 * en gång till (sex lektioner blev tolv, två på varje tid). Generera undviker det genom att ta bort de framtida lektionerna i samma
 * transaktion; ett utkast genom att anta de föräldralösa vid nästa publicering. Direkt hade ingetdera.
 *
 * VAD ÅTERSTÄLLNINGEN GÖR NU, i samma transaktion som den byter ut grundschemat, är det en handredigering i Direkt gör, lektion för lektion:
 *
 *   1. En lektion vars mall versionen håller oförändrad behåller sina publicerade rader. Raderna flyttas över till den nya mallen (en
 *      UPDATE), så en vikarie, en ändrad sal, en anteckning och en lektionslogg på en av dem följer med, och nästa publicering finner
 *      nyckeln (ny mall, datum) och lägger inget till. "Oförändrad" är allt kalenderraden görs av: ämne, klass, lärare, medlärare, sal,
 *      veckodag, tider, veckor och datum, de andra grupperna och de namngivna eleverna, och om lektionen står på brickan.
 *   2. En lektion som versionen har kvar men på annan plats (en annan sal, lärare, veckodag, tid eller andra veckor) är SAMMA lektion som
 *      flyttats: dess framtida rader flyttas på plats till den återställda tiden, som när lektionen flyttas för hand. Vikarien följer med, en
 *      sal som ändrats för en dag blir kvar, en anteckning följer med. En rad som den nya mallen inte kan stå på (en dag som faller före i
 *      dag, en vecka mallen inte kör) tas bort. En rad som inte kan flyttas, för att den har hänt (närvaro, inställd, påbörjad), står kvar
 *      där den hände och följer sin lektion. Vilken lektion som är vilken avgör pairTemplates: samma ämne, samma klass och samma deltagare,
 *      och den av versionens som liknar den mest.
 *   3. En lektion som versionen inte har kvar förlorar sina framtida rader, som en handborttagning tar dem (reconcilableLessons): still-
 *      SCHEDULED, ännu inte påbörjade, utan närvaro. Det som redan har hänt står kvar som det hände och förlorar sin mall (SET NULL).
 *   4. En lektion som är ny i versionen får inga rader förrän kalendern nästa gång genereras, som en lektion som läggs till för hand.
 *   5. Det som flyttades eller togs bort når elever och vårdnadshavare, så skolan frågas som varje annan ändring i Direkt
 *      (requireDirectReachAnswered), med antalen, efter att raderna har rörts och i transaktionen: nekas frågan rullas allt tillbaka.
 *   6. Och tas rader bort som någon har arbetat med (en vikarie, en ändrad sal, en anteckning, en lektionslogg, en elev flyttad för dagen,
 *      ett beslut om en frånvaro) frågas skolan om det också, varje gång, även efter sitt svar i 5: det svaret gäller att familjer nås, inte
 *      det här (requireHandWorkAccepted). Utan handarbete på raderna som tas räcker svaret i 5.
 *
 * Så görs det inte i Utkast: där är grundschemat ett utkast och de publicerade raderna står kvar tills en publicering antar eller tar bort
 * dem (draft-publish.ts, settlePendingRemovals).
 *
 * VAD SOM HÅLLS FAST: att "oförändrad" är allt kalenderraden görs av. Tas ett fält bort ur nyckeln (en lektions sal, en medlärare) följer
 * raderna med till en mall som säger något annat än de, och ingenting i kalendern visar det. Bevakas av restore-calendar.spec.ts.
 * Och att en lektion bara följs åt med en rad den kan ha: kalenderraden bär sin egen kopia av extragrupperna och eleverna (CalendarLessonGroups,
 * CalendarLessonStudents), och en handredigering skriver inte om dem, så en lektion vars deltagare ändras räknas inte som samma lektion
 * utan ersätts (3 och 4).
 */

/** What a master lesson's calendar rows are made of (CalendarService.materialise), as a restore reads it from the table and from a version. */
export interface TemplateFields {
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  roomId: string | null;
  dayOfWeek: number;
  /** `HH:MM`. */
  startTime: string;
  endTime: string;
  isParked: boolean;
  recurrence: LessonRecurrence;
  /** `YYYY-MM-DD`, or null for "from the start of the year". */
  startDate: string | null;
  endDate: string | null;
  extraGroupIds: readonly string[];
  studentIds: readonly string[];
}

/**
 * One string for "the same template": equal exactly when the calendar rows made from the two would be the same rows. What does not make a
 * row (the lock, who owns the lesson, a förläggning, an exemption) is not in it, so restoring a lock or an owner moves nothing in the calendar.
 */
export function templateKey(template: TemplateFields): string {
  return JSON.stringify([
    template.subjectId,
    template.studentGroupId,
    template.teacherId,
    template.coTeacherId,
    template.roomId,
    template.dayOfWeek,
    template.startTime,
    template.endTime,
    template.isParked,
    template.recurrence,
    template.startDate,
    template.endDate,
    [...template.extraGroupIds].sort(),
    [...template.studentIds].sort(),
  ]);
}

/**
 * One string for "the same lesson, if it has been moved": the part of a template a calendar row cannot be moved out of. A row is one class's
 * lesson in one subject (CalendarLessons.subjectId, studentGroupId, which no edit of a lesson changes) and carries its own copy of the other
 * groups and the named pupils. Being on the tray is NOT in it (g527): a lesson that is parked keeps the rows it was published with (parking by hand
 * moves none and removes none, the lesson's day and time are the memory of where they stand), and a lesson laid back moves them as a drag does. A lesson
 * that was parked in the version and is placed now is the same lesson laid: the restore of the version from before a Ta in has to put its rows back where
 * they were, not take them off the calendar with the lesson that "went".
 */
export function lessonKey(template: TemplateFields): string {
  return JSON.stringify([
    template.subjectId,
    template.studentGroupId,
    [...template.extraGroupIds].sort(),
    [...template.studentIds].sort(),
  ]);
}

/**
 * How alike two templates of the same lesson are, as two numbers read in order: first how many of the three things that put a lesson in the week
 * (the weekday, the start and the end) they agree on, then how many of the others a move can change (teacher, co-teacher, room, weeks, first and last
 * day). The place comes first because a row stands on a date at an hour and what somebody did on that date (a vikarie for that Monday's absence, a note,
 * a lesson log) belongs to the date: of two ways to pair the lessons the one that keeps the rows where they are is the one that loses least. Counted
 * together with the people, two sessions of one class and subject at the same hour on different days, whose rooms or teachers were swapped, tie, and the
 * tie was broken by the order of the ids: half the time every Monday row went to the Wednesday and every Wednesday row to the Monday, vikarie and note
 * with them (g527).
 */
function likeness(a: TemplateFields, b: TemplateFields): { place: number; rest: number } {
  return {
    place: Number(a.dayOfWeek === b.dayOfWeek) + Number(a.startTime === b.startTime) + Number(a.endTime === b.endTime),
    rest:
      Number(a.teacherId === b.teacherId) +
      Number(a.coTeacherId === b.coTeacherId) +
      Number(a.roomId === b.roomId) +
      Number(a.recurrence === b.recurrence) +
      Number(a.startDate === b.startDate) +
      Number(a.endDate === b.endDate),
  };
}

export interface TemplateMatch {
  /** The lesson the year holds whose rows the restored lesson takes over. */
  id: string;
  /** The same template: the rows go over as they are. Otherwise the lesson has been moved, and its rows are moved with it. */
  exact: boolean;
}

export interface TemplatePairing {
  /** For each restored lesson, in order: the lesson of the year it takes over from, or null (a lesson that is new). */
  from: Array<TemplateMatch | null>;
  /** The current lessons no restored lesson takes over: their future rows go. */
  replaced: string[];
}

const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Pairs the lessons the year holds with the lessons the version holds, one to one. First by template: the same lesson unchanged, and two
 * lessons with the same template (a lesson twice over) are taken in the order of their ids, so the pairing is the same every time. Then, among
 * what is left, by lesson (lessonKey): the same class's lesson in the same subject with the same other groups and pupils, moved. A restored
 * lesson takes the left-over lesson of the year that it is most like (likeness), the lesson with the lower id and the restored lesson that
 * comes first winning a tie, until there are no two left of the same lesson.
 */
export function pairTemplates(
  current: ReadonlyArray<{ id: string } & TemplateFields>,
  restored: ReadonlyArray<TemplateFields>,
): TemplatePairing {
  const sorted = [...current].sort(byId);
  const waiting = new Map<string, string[]>();
  for (const lesson of sorted) {
    const key = templateKey(lesson);
    const queue = waiting.get(key);
    if (queue) queue.push(lesson.id);
    else waiting.set(key, [lesson.id]);
  }
  const taken = new Set<string>();
  const from: Array<TemplateMatch | null> = restored.map((lesson) => {
    const id = waiting.get(templateKey(lesson))?.shift() ?? null;
    if (id === null) return null;
    taken.add(id);
    return { id, exact: true };
  });

  // What is left, by lesson: every way to pair a left-over lesson of the year with a left-over restored lesson of the same lesson, most
  // alike first.
  const candidates: Array<{ id: string; index: number; place: number; rest: number }> = [];
  const leftOf = new Map<string, Array<{ id: string } & TemplateFields>>();
  for (const lesson of sorted) {
    if (taken.has(lesson.id)) continue;
    const key = lessonKey(lesson);
    leftOf.set(key, [...(leftOf.get(key) ?? []), lesson]);
  }
  restored.forEach((lesson, index) => {
    if (from[index] !== null) return;
    for (const old of leftOf.get(lessonKey(lesson)) ?? []) candidates.push({ id: old.id, index, ...likeness(old, lesson) });
  });
  candidates.sort((a, b) => b.place - a.place || b.rest - a.rest || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || a.index - b.index);
  for (const candidate of candidates) {
    if (from[candidate.index] !== null || taken.has(candidate.id)) continue;
    from[candidate.index] = { id: candidate.id, exact: false };
    taken.add(candidate.id);
  }
  return { from, replaced: current.map((lesson) => lesson.id).filter((id) => !taken.has(id)) };
}

/** Whether any calendar row hangs on a lesson of the year: with none, a restore has nothing to carry and asks nobody. */
export async function yearHasCalendarRows(tx: PrismaClient, academicYearId: string): Promise<boolean> {
  const row = await tx.calendarLesson.findFirst({
    where: { masterLesson: { is: { academicYearId } } },
    select: { id: true },
  });
  return Boolean(row);
}

/**
 * The year's lessons, held FOR UPDATE before the restore moves a single row (g522).
 *
 * The rows of the calendar hang on a lesson by a key that is checked FOR KEY SHARE, and nothing a publication in Direkt takes stops it
 * from inserting rows under a lesson the restore is about to delete: a publication takes no lock on the year, only the shared publication
 * lock the restore takes too. A publication whose rows land between the restore's relink and its delete of the old lessons was never seen by
 * the relink, and the delete (SET NULL) strands every one of them: the restore leaves the orphans it set out not to leave, and the next
 * publication lays the same weeks out again. FOR UPDATE conflicts with the key lock: a publication that has rows in flight makes the
 * restore wait (and answer 409 SCHEDULE_BUSY after 5 s, as for any other writer of the year), and one that comes after waits for the
 * restore and is refused by the key when it commits, as it always was when the lessons it meant are gone.
 */
export async function lockYearLessons(tx: PrismaClient, academicYearId: string): Promise<void> {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "MasterLessons" WHERE "academicYearId" = ${academicYearId}::uuid ORDER BY "id" FOR UPDATE`);
}

/** Every row of the lessons that stay, put under the lessons that replace them (the ones that have happened too: they belong to their lesson still). Returns how many rows moved over. */
export async function relinkCalendarRows(
  tx: PrismaClient,
  pairs: ReadonlyArray<{ from: string; to: string }>,
): Promise<number> {
  if (pairs.length === 0) return 0;
  return tx.$executeRaw(Prisma.sql`
    UPDATE "CalendarLessons" c
       SET "masterLessonId" = p."to"
      FROM unnest(${pairs.map((pair) => pair.from)}::uuid[], ${pairs.map((pair) => pair.to)}::uuid[]) AS p("from", "to")
     WHERE c."masterLessonId" = p."from"
  `);
}

/**
 * The rows a restore may take or move that somebody has worked on since the publication: a vikarie, another room than the template's, a note,
 * a lesson log, a note to the substitute, a pupil moved to or from the lesson for the day (Elevens lektion för dagen), a decision on a
 * teacher's absence (a co-teacher who takes the lesson leaves no vikarie and no note behind), or a request to colleagues that is still open (a vikariefråga:
 * the colleagues have been asked, and a lesson that goes takes its place in the request with it, g527). Each of them goes with the row if the row goes (the
 * keys are ON DELETE CASCADE), and a family or a colleague has been told of most of them. Read BEFORE the rows are relinked, while the template
 * a room is compared with is still the one the row was made from. The note to the substitute is asked of app.substitute_noted_lessons, as the
 * publish asks it (no administrator reads that table).
 */
export async function handWorkedRows(tx: PrismaClient, masterLessonIds: readonly string[], now: Date): Promise<string[]> {
  if (masterLessonIds.length === 0) return [];
  // The rows are held FOR UPDATE before they are read (g527): what is counted is what goes, and between this read and the sweep (the restore makes every
  // lesson of the version first, seconds for a school of eight hundred) nobody else may put a vikarie, a note, a lesson log, a pupil or a decision on a row
  // that is about to be deleted with all of it unseen: their key check wants the row FOR KEY SHARE and waits for the restore, and finds the row gone. The hold
  // is a statement of its own, so that the read below is a new snapshot that sees what a writer committed while the hold waited. In the order of the ids,
  // as the cover decisions take their lessons (cover-decisions.ts, lockLessons); a lock that is not given in 5 s is SCHEDULE_BUSY, as for every writer.
  await tx.$queryRaw(Prisma.sql`
    SELECT count(*)::int AS "held" FROM (
      SELECT c."id" FROM "CalendarLessons" c
       WHERE c."masterLessonId" = ANY(${[...masterLessonIds]}::uuid[])
         AND ${reconcilableRowsSql(now)}
       ORDER BY c."id" FOR UPDATE OF c
    ) held
  `);
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    WITH reconcilable AS (
      SELECT c."id",
             (   EXISTS (SELECT 1 FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c."id" AND t."role" = 'SUBSTITUTE')
              OR COALESCE(c."note", '') <> ''
              OR c."roomId" IS DISTINCT FROM m."roomId"
              OR EXISTS (SELECT 1 FROM "LessonLogs" l WHERE l."calendarLessonId" = c."id")
              OR EXISTS (SELECT 1 FROM "LessonPupilMoves" mv WHERE mv."fromLessonId" = c."id" OR mv."toLessonId" = c."id")
              OR EXISTS (SELECT 1 FROM "TeacherAbsenceCovers" ac WHERE ac."calendarLessonId" = c."id")
              OR EXISTS (SELECT 1 FROM "CoverRequestLessons" cr WHERE cr."calendarLessonId" = c."id" AND cr."open")) AS "operated"
        FROM "CalendarLessons" c
        JOIN "MasterLessons" m ON m."id" = c."masterLessonId" AND m."schoolId" = c."schoolId"
       WHERE c."masterLessonId" = ANY(${[...masterLessonIds]}::uuid[])
         AND ${reconcilableRowsSql(now)}
    ), noted AS (
      SELECT n AS "id" FROM app.substitute_noted_lessons(ARRAY(SELECT "id" FROM reconcilable)) AS n
    )
    SELECT r."id"
      FROM reconcilable r
     WHERE r."operated" OR r."id" IN (SELECT "id" FROM noted)
  `);
  return rows.map((row) => row.id);
}

/** How many of these rows are still in the calendar. */
export async function rowsStillThere(tx: PrismaClient, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const rows = await tx.$queryRaw<Array<{ n: number }>>(
    Prisma.sql`SELECT count(*)::int AS "n" FROM "CalendarLessons" WHERE "id" = ANY(${[...ids]}::uuid[])`,
  );
  return Number(rows?.[0]?.n ?? 0);
}

/** The rows of lessons that no restored lesson takes over: the rows a hand deletion of the lesson takes. Returns how many went. */
export async function sweepReplacedRows(tx: PrismaClient, replaced: readonly string[], now: Date): Promise<number> {
  if (replaced.length === 0) return 0;
  const { count } = await tx.calendarLesson.deleteMany({ where: reconcilableLessons([...replaced], now) });
  return count;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// A lesson moved: its rows follow
// ---------------------------------------------------------------------------------------------------------------------------------

/** A lesson of the year and the restored lesson that is it, moved. */
export interface MovedLesson {
  from: { id: string } & TemplateFields;
  to: { id: string } & TemplateFields;
}

/** A row of the calendar as the move reads it. */
export interface MovableRow {
  id: string;
  date: Date;
  startsAt: Date;
  endsAt: Date;
  roomId: string | null;
  teachers: ReadonlyArray<{ teacherId: string; role: string }>;
}

export interface MovePlan {
  /** Rows that change place: the new date and time, and the room they stand in. */
  writes: Array<{ id: string; date: string; startsAt: Date; endsAt: Date; roomId: string | null }>;
  /** Rows whose lead teacher is replaced: by this teacher, or by none. */
  leads: Array<{ id: string; teacherId: string | null }>;
  /** Rows the restored lesson cannot stand on: removed. */
  stale: string[];
  /** The dates the rows that changed day landed on. */
  landedOn: string[];
  /** Rows that change place or lead, which is the rows the move reached. */
  moved: number;
}

const dateOrNull = (value: string | null): Date | null => (value ? new Date(`${value.slice(0, 10)}T00:00:00.000Z`) : null);

/**
 * Where each row of a moved lesson goes: the rule of a template change that is carried to rows the school has been running its days on
 * (propagateTemplateChange in 'publish' mode, which this follows and the equivalence probe holds it to):
 *
 *   - the date is the restored weekday of the row's own week, and the times are the restored ones in the school's clock;
 *   - a row the restored lesson cannot stand on (standsAt: not into the past, and only a day its weeks run) is stale and removed;
 *   - the room only on a row still in the room the lesson is leaving, so a room changed for one day stays;
 *   - the lead teacher only on a row whose lead is the teacher the lesson is leaving and that has no vikarie, and a teacher who already has
 *     a place on the row is not added a second time.
 *
 * Pure: what the restore reads in, and what it then writes.
 */
export function planMoves(rows: ReadonlyArray<MovableRow>, moved: MovedLesson, timezone: string, now: Date): MovePlan {
  const { from: before, to: after } = moved;
  const window: RecurrenceWindow = { recurrence: after.recurrence, startDate: dateOrNull(after.startDate), endDate: dateOrNull(after.endDate) };
  const plan: MovePlan = { writes: [], leads: [], stale: [], landedOn: [], moved: 0 };
  for (const row of rows) {
    const day = row.date.toISOString().slice(0, 10);
    const newDate = new Date(row.date);
    newDate.setUTCDate(newDate.getUTCDate() + (after.dayOfWeek - isoWeekday(day)));
    const newDay = newDate.toISOString().slice(0, 10);
    const startsAt = zonedTimeToUtc(newDay, after.startTime, timezone);
    const endsAt = zonedTimeToUtc(newDay, after.endTime, timezone);
    if (!standsAt(startsAt, newDate, window, now)) {
      plan.stale.push(row.id);
      continue;
    }
    const roomId = row.roomId === before.roomId ? after.roomId : row.roomId;
    const changesPlace =
      newDay !== day || startsAt.getTime() !== row.startsAt.getTime() || endsAt.getTime() !== row.endsAt.getTime() || roomId !== row.roomId;
    if (changesPlace) plan.writes.push({ id: row.id, date: newDay, startsAt, endsAt, roomId });
    if (newDay !== day) plan.landedOn.push(newDay);

    const lead = row.teachers.find((teacher) => teacher.role === 'LEAD');
    const substituted = row.teachers.some((teacher) => teacher.role === 'SUBSTITUTE');
    const followsLesson =
      after.teacherId !== before.teacherId && !substituted && (lead === undefined ? before.teacherId === null : lead.teacherId === before.teacherId);
    if (followsLesson) {
      const alreadyThere = after.teacherId !== null && row.teachers.some((teacher) => teacher.teacherId === after.teacherId);
      plan.leads.push({ id: row.id, teacherId: after.teacherId === null || alreadyThere ? null : after.teacherId });
    }
    if (changesPlace || followsLesson) plan.moved += 1;
  }
  return plan;
}

export interface MoveContext {
  schoolId: string;
  academicYearId: string;
  timezone: string;
  now: Date;
}

/**
 * Moves the rows of the moved lessons the way planMoves says, in a handful of statements for all of them (a restore of a version that moves
 * every lesson of a school reaches tens of thousands of rows, and a hand edit's statement per row would not be done in the API's 15 s). The
 * rows are read under their new lessons: they have been relinked. Returns how many rows moved and how many were removed.
 */
export async function moveRows(
  tx: PrismaClient,
  lessons: ReadonlyArray<MovedLesson>,
  context: MoveContext,
): Promise<{ moved: number; removed: number }> {
  if (lessons.length === 0) return { moved: 0, removed: 0 };
  const lessonOf = new Map(lessons.map((lesson) => [lesson.to.id, lesson]));
  // Read in one statement with the teachers of each row: a Prisma relation read binds a parameter per row, and a year has tens of thousands.
  const rows = await tx.$queryRaw<Array<MovableRow & { masterLessonId: string }>>(Prisma.sql`
    SELECT c."id", c."masterLessonId", c."date", c."startsAt", c."endsAt", c."roomId",
           COALESCE((SELECT json_agg(json_build_object('teacherId', t."teacherId", 'role', t."role"))
                       FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c."id"), '[]'::json) AS "teachers"
      FROM "CalendarLessons" c
     WHERE c."masterLessonId" = ANY(${[...lessonOf.keys()]}::uuid[])
       AND ${reconcilableRowsSql(context.now)}
  `);
  const rowsOf = new Map<string, MovableRow[]>();
  for (const row of rows) rowsOf.set(row.masterLessonId, [...(rowsOf.get(row.masterLessonId) ?? []), row]);

  const writes: MovePlan['writes'] = [];
  const leads: MovePlan['leads'] = [];
  const stale: string[] = [];
  const landedOn: string[] = [];
  let moved = 0;
  for (const [lessonId, own] of rowsOf) {
    const plan = planMoves(own, lessonOf.get(lessonId)!, context.timezone, context.now);
    writes.push(...plan.writes);
    leads.push(...plan.leads);
    stale.push(...plan.stale);
    landedOn.push(...plan.landedOn);
    moved += plan.moved;
  }

  if (writes.length > 0) {
    await tx.$executeRaw(Prisma.sql`
      UPDATE "CalendarLessons" c
         SET "date" = u."date", "startsAt" = u."startsAt", "endsAt" = u."endsAt", "roomId" = NULLIF(u."roomId", '')::uuid
        FROM unnest(
               ${writes.map((write) => write.id)}::uuid[],
               ${writes.map((write) => write.date)}::date[],
               ${writes.map((write) => write.startsAt.toISOString())}::timestamptz[],
               ${writes.map((write) => write.endsAt.toISOString())}::timestamptz[],
               ${writes.map((write) => write.roomId ?? '')}::text[]
             ) AS u("id", "date", "startsAt", "endsAt", "roomId")
       WHERE c."id" = u."id"
    `);
  }
  if (leads.length > 0) {
    await tx.$executeRaw(
      Prisma.sql`DELETE FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = ANY(${leads.map((lead) => lead.id)}::uuid[]) AND "role" = 'LEAD'`,
    );
    const put = leads.filter((lead) => lead.teacherId !== null);
    if (put.length > 0) {
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", "role")
        SELECT ${context.schoolId}::uuid, u."id", u."teacherId", 'LEAD'::"TeacherAssignmentRole"
          FROM unnest(${put.map((lead) => lead.id)}::uuid[], ${put.map((lead) => lead.teacherId)}::uuid[]) AS u("id", "teacherId")
      `);
    }
  }
  if (stale.length > 0) {
    await tx.$executeRaw(Prisma.sql`DELETE FROM "CalendarLessons" WHERE "id" = ANY(${stale}::uuid[])`);
  }
  // A row that landed on a day an avbokning or a schemabrytande aktivitet still holds is cancelled with the rest, as when a hand edit moves it.
  if (landedOn.length > 0) {
    landedOn.sort();
    await reapplyActiveBatches(tx, context.schoolId, context.academicYearId, landedOn[0]!, landedOn[landedOn.length - 1]!, context.timezone);
  }
  return { moved, removed: stale.length };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The second question: hand work that goes
// ---------------------------------------------------------------------------------------------------------------------------------

/** What a restore took off the calendar and how much of it somebody had worked on. */
export interface RestoreCounts {
  /** Rows moved to the restored lesson's place. */
  moved: number;
  /** Rows taken off the calendar. */
  removed: number;
  /** Of the rows taken, those somebody had worked on by hand (handWorkedRows). */
  handChanged: number;
}

/** The problem `code` of a restore that would take hand work with it before the school has accepted that. */
export const RESTORE_LOSES_HAND_WORK = 'RESTORE_LOSES_HAND_WORK';

export function restoreLosesHandWork(counts: RestoreCounts): ConflictException {
  return new ConflictException({
    message:
      'Återställningen tar bort publicerade lektioner som någon har arbetat med (en vikarie, en ändrad sal, en anteckning, en lektionslogg, en flyttad elev eller ett beslut om en frånvaro). Bekräfta antalet för att fortsätta.',
    code: RESTORE_LOSES_HAND_WORK,
    params: { removed: counts.removed, moved: counts.moved, handChanged: counts.handChanged },
  });
}

/**
 * The second guard of a restore, asked after the first (requireDirectReachAnswered): rows somebody had worked on go only when the restore
 * says it knows how many. The school's answer to the first question is one for every change that reaches families and is not asked again; this
 * one is asked every time, because what goes with a row cannot be fetched again (a vikarie who had been told, a note to the substitute) and the
 * safety version holds the lessons and nothing of the days. `accepted` is the count the school was shown in the refusal and sent back; if more
 * is taken now than it was shown, the restore is refused again with the new count. The throw rolls the whole restore back.
 */
export function requireHandWorkAccepted(counts: RestoreCounts, accepted: number | undefined): void {
  if (counts.handChanged > (accepted ?? 0)) throw restoreLosesHandWork(counts);
}
