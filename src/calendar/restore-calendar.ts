import { ConflictException } from '@nestjs/common';
import { Prisma, type LessonRecurrence, type PrismaClient } from '@prisma/client';
import { zonedTimeToUtc } from '../common/utils/time';
import type { NotificationsService } from '../notifications/notifications.service';
import { reapplyActiveBatches } from '../publication/cancellation-batches.service';
import type { RecurrenceWindow } from './lesson-recurrence';
import { exemptionsOf } from './lesson-exemption';
import { DAY_WEIGHT, dayWorkOf, reconcilableRowsSql, standingDays, standsAt, twinsOf, type Arrival } from './propagate-template';
import { isoWeekday } from './publish-days';
import { addDays, dayOf, parseDay } from './school-weeks';

/**
 * ÅTERSTÄLLNING I DIREKT: VAD SOM HÄNDER MED DE PUBLICERADE LEKTIONERNA (E9, g520 M-3, g522 M-4 och M-5).
 *
 * En återställning raderade årets alla grundschemalektioner och skapade versionens på nytt, med nya id (nu behåller en lektion som versionen håller
 * oförändrad eller på annan plats sitt id, se 1 och 2 nedan). CalendarLessons.masterLessonId är
 * ON DELETE SET NULL, och publiceringen nycklar på (masterLessonId, datum): en lektion i kalendern vars mall är borta matchar ingen nyckel.
 * Efter en återställning i Direkt stod därför varje publicerad lektion kvar som en föräldralös rad, och nästa publicering lade ut samma vecka
 * en gång till (sex lektioner blev tolv, två på varje tid). Generera undviker det genom att ta bort de framtida lektionerna i samma
 * transaktion; ett utkast genom att anta de föräldralösa vid nästa publicering. Direkt hade ingetdera.
 *
 * VAD ÅTERSTÄLLNINGEN GÖR NU, i samma transaktion som den byter ut grundschemat, är det en handredigering i Direkt gör, lektion för lektion:
 *
 *   1. En lektion vars mall versionen håller oförändrad ÄR den lektion året har: den görs inte om, och dess rader rörs inte. Dess id är
 *      aktivitetens id i SS12000-flödet och nyckeln raderna hänger på, så en lektion som görs om utan att ändras filas som borta och
 *      ny, och varje händelse i den flyttar till den nya aktiviteten, i en återställning som inget ändrar (g527). Så en vikarie, en ändrad
 *      sal, en anteckning och en lektionslogg på en rad står kvar där de står, och nästa publicering finner nyckeln (mall, datum) och lägger
 *      inget till. Det nyckeln lämnar utanför (låset, vem som äger lektionen, en förläggning, ett undantag) sätts till versionens där det skiljer. "Oförändrad" är allt kalenderraden görs av: ämne, klass, lärare, medlärare, sal,
 *      veckodag, tider, veckor och datum, de andra grupperna och de namngivna eleverna, och om lektionen står på brickan.
 *   2. En lektion som versionen har kvar men på annan plats (en annan sal, lärare, veckodag, tid eller andra veckor) är SAMMA lektion som
 *      flyttats: lektionen skrivs över på plats under sitt id (bara de kolumner som skiljer), och dess framtida rader flyttas på plats till den
 *      återställda tiden, som när lektionen flyttas för hand. I SS12000-flödet är det en ändrad aktivitet, inte en begravd och en född (C av g534);
 *      raderna lämnar aldrig sin lektion, så de som redan har hänt följer med utan särskild omläggning. Vikarien följer med, en
 *      sal som ändrats för en dag blir kvar, en anteckning följer med. En elev som är flyttad för dagen (Elevens lektion för dagen) följer med
 *      så länge de två lektionerna fortfarande överlappar i tid; annars släpper databasen flytten (CalendarLessons_pupil_moves_lapse, som
 *      när en lektion flyttas för hand), och det räknas som handarbete som går (6). Två saker görs INTE vid flytten, som när en lektion flyttas
 *      för hand i Direkt (propagateTemplateChange i läget 'update' gör dem inte heller, "avvikelse 3" där): landningsdagen frågas inte, så en rad
 *      som landar på ett lov eller en stängning varken tas bort eller ställs in av det, och medlärarens rad skrivs inte (bara ledarens). En rad
 *      som den nya mallen inte kan stå på (en dag som faller före i
 *      dag, en vecka mallen inte kör) tas bort. En rad som inte kan flyttas, för att den har hänt (närvaro, inställd, påbörjad), står kvar
 *      där den hände och följer sin lektion. Vilken lektion som är vilken avgör pairTemplates: samma ämne, samma klass och samma deltagare,
 *      och den av versionens som liknar den mest.
 *   3. En lektion som versionen inte har kvar förlorar sina framtida rader, som en handborttagning tar dem (reconcilableLessons): still-
 *      SCHEDULED, ännu inte påbörjade, utan närvaro. Det som redan har hänt står kvar som det hände och förlorar sin mall (SET NULL).
 *   4. En lektion som är ny i versionen får inga rader förrän kalendern nästa gång genereras, som en lektion som läggs till för hand.
 *   4b. En lektion som versionen har på brickan får tillbaka de rader den hade när versionen sparades, inte fler (S2, sweepTrayRows). En rad i
 *      en vecka där den då inte hade någon (publicerad sedan dess) tas bort, som en rad på en lektion versionen inte har: flyttad till brickans
 *      ihågkomna tid skulle lektionen stå där den aldrig stått i kalendern, och nästa publicering behåller den.
 *   5. Det som flyttades eller togs bort når elever och vårdnadshavare, så skolan frågas som varje annan ändring i Direkt
 *      (requireDirectReachAnswered), med antalen, efter att raderna har rörts och i transaktionen: nekas frågan rullas allt tillbaka. Och de
 *      får veta (tellFamilies, SCHEDULE_CHANGED): frågan lovar en notis, och en återställning som når familjer utan att säga det vore den enda
 *      vägen till den publicerade kalendern som tiger.
 *   6. Och tas rader bort som någon har arbetat med (en vikarie, en ändrad sal, en anteckning, en lektionslogg, en elev flyttad för dagen,
 *      ett beslut om en frånvaro) frågas skolan om det också, varje gång, även efter sitt svar i 5: det svaret gäller att familjer nås, inte
 *      det här (requireHandWorkAccepted). Utan handarbete på raderna som tas räcker svaret i 5.
 *
 * Så görs det inte i Utkast: där är grundschemat ett utkast och de publicerade raderna står kvar tills en publicering antar eller tar bort
 * dem (draft-publish.ts, settlePendingRemovals). Men samma parning gäller där (E9, g534; schedule-versions.service.ts, replaceKeepingIds): en lektion
 * versionen håller oförändrad behåller sitt id och en som den håller på annan plats skrivs över på plats under sitt, eftersom en publicering känner
 * en lektion på dess id. Gjordes de om skulle varje publicerad rad spelas in för att antas efter innehåll, en flyttad lektion skulle tappa vikarien
 * och SS12000 skulle begrava och föda varje aktivitet.
 *
 * VAD SOM HÅLLS FAST: att "oförändrad" är allt kalenderraden görs av. Tas ett fält bort ur nyckeln (en lektions sal, en medlärare) följer
 * raderna med till en mall som säger något annat än de, och ingenting i kalendern visar det. Bevakas av restore-calendar.spec.ts.
 * Och att en lektion bara följs åt med en rad den kan ha: kalenderraden bär sin egen kopia av extragrupperna och eleverna (CalendarLessonGroups,
 * CalendarLessonStudents). En handredigering skriver om kopian på raderna som bär det gamla (lesson-audience.ts, E9), men en återställning gör det inte:
 * en lektion vars deltagare ändras räknas inte som samma lektion utan ersätts (3 och 4), så ingen rad överlever med en gammal kopia, och den nya lektionen
 * läggs ut med rätt. (Att para ihop sådana lektioner och låta raderna följa med vore bättre för skolan, men rör pairTemplates: en egen post.)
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
 * What a lesson the version holds unchanged still takes from the version: the fields a version carries and `templateKey` leaves out because no calendar row is
 * made of them (the lock, who owns the lesson, whether a förläggning wrote it, the exemptions). Returns the columns to write, and none where the lesson already
 * has what the version says, so that a restore of what the school has writes nothing. Together with `templateKey` this is EVERY field a version carries
 * (VersionLesson): a lesson that differs in any of them is rewritten or made anew, and never keeps an old value unseen (g518 L-9;
 * schedule-versions.service.spec.ts holds each field of VersionLesson to it).
 */
export function ownershipChanges(
  current: { isLocked: boolean; isGenerated: boolean; fromPlacement: boolean; exemptFrom: readonly string[] },
  wanted: { isLocked: boolean; isGenerated?: boolean; fromPlacement?: boolean; exemptFrom?: readonly string[] | null },
): Partial<{ isLocked: boolean; isGenerated: boolean; fromPlacement: boolean; exemptFrom: string[] }> {
  const exempt = exemptionsOf(wanted.exemptFrom);
  const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().every((value, at) => value === [...b].sort()[at]);
  return {
    ...(current.isLocked !== wanted.isLocked ? { isLocked: wanted.isLocked } : {}),
    ...(current.isGenerated !== (wanted.isGenerated ?? false) ? { isGenerated: wanted.isGenerated ?? false } : {}),
    ...(current.fromPlacement !== (wanted.fromPlacement ?? false) ? { fromPlacement: wanted.fromPlacement ?? false } : {}),
    ...(sameSet(current.exemptFrom, exempt) ? {} : { exemptFrom: exempt }),
  };
}

/**
 * One string for "the same lesson, if it has been moved": the part of a template a calendar row cannot be moved out of. A row is one class's
 * lesson in one subject (CalendarLessons.subjectId, studentGroupId, which no edit of a lesson changes) and carries its own copy of the other
 * groups and the named pupils. Being on the tray is NOT in it (g527): a lesson that is parked keeps the rows it was published with (parking by hand
 * moves none and removes none, the lesson's day and time are the memory of where they stand), and a lesson laid back moves them as a drag does. A lesson
 * that was parked in the version and is placed now is the same lesson laid: the restore of the version from before a Ta in has to put its rows back where
 * they were, not take them off the calendar with the lesson that "went". Only the rows it had then: the ones laid since go (sweepTrayRows).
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
 *
 * What is still tied after both is decided by how far the hours are from each other (`gap`, in minutes, the start and the end together): a class with
 * two lessons of a subject on one morning (08:00 and 09:00), and a version that has one of them at 08:10, did not agree on a day, a start or an end
 * with either, and the lesson that was given the rows (and the vikarie on them) was the one with the lower id, whichever it was (g543). The nearer hour
 * is the lesson that was moved a little.
 */
export function likeness(a: TemplateFields, b: TemplateFields): { place: number; rest: number; gap: number } {
  const minutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  return {
    gap: Math.abs(minutes(a.startTime) - minutes(b.startTime)) + Math.abs(minutes(a.endTime) - minutes(b.endTime)),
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
  const candidates: Array<{ id: string; index: number; place: number; rest: number; gap: number }> = [];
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
  candidates.sort((a, b) => b.place - a.place || b.rest - a.rest || a.gap - b.gap || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || a.index - b.index);
  for (const candidate of candidates) {
    if (from[candidate.index] !== null || taken.has(candidate.id)) continue;
    from[candidate.index] = { id: candidate.id, exact: false };
    taken.add(candidate.id);
  }
  return { from, replaced: current.map((lesson) => lesson.id).filter((id) => !taken.has(id)) };
}

/**
 * The year's lessons, held FOR UPDATE before the restore moves a single row (g522).
 *
 * The rows of the calendar hang on a lesson by a key that is checked FOR KEY SHARE, and nothing a publication in Direkt takes stops it
 * from inserting rows under a lesson the restore is about to delete: a publication takes no lock on the year, only the shared publication
 * lock the restore takes too. A publication whose rows land between the restore's read of the rows and its delete of the lessons the version has
 * no counterpart for was never seen by it (not by the move of a lesson that is written over in place, not by the sweep of a lesson that goes), and the
 * delete (SET NULL) strands every one of them: the restore leaves the orphans it set out not to leave, and the next publication lays the same weeks out again. FOR UPDATE conflicts with the key lock: a publication that has rows in flight makes the
 * restore wait (and answer 409 SCHEDULE_BUSY after 5 s, as for any other writer of the year), and one that comes after waits for the
 * restore and is refused by the key when it commits, as it always was when the lessons it meant are gone.
 */
export async function lockYearLessons(tx: PrismaClient, academicYearId: string): Promise<void> {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "MasterLessons" WHERE "academicYearId" = ${academicYearId}::uuid ORDER BY "id" FOR UPDATE`);
}

/** A row somebody has worked on, and how many pupils' moves for the day hang on it. */
export interface HandWorkedRow {
  id: string;
  pupilMoves: number;
}

/**
 * The rows a restore may take or move that somebody has worked on since the publication: a vikarie, another room than the template's, a note,
 * a lesson log, a note to the substitute, a pupil moved to or from the lesson for the day (Elevens lektion för dagen: counted again after the
 * restore, since the database lets a move go when its two lessons no longer overlap, and a row that keeps its place but has lost its pupil is not
 * as it was worked), a decision on a
 * teacher's absence (a co-teacher who takes the lesson leaves no vikarie and no note behind), or a request to colleagues that is still open (a vikariefråga:
 * the colleagues have been asked, and a lesson that goes takes its place in the request with it, g527). Each of them goes with the row if the row goes (the
 * keys are ON DELETE CASCADE), and a family or a colleague has been told of most of them. Read BEFORE a lesson is written over, while the template
 * a room is compared with is still the one the row was made from. The note to the substitute is asked of app.substitute_noted_lessons, as the
 * publish asks it (no administrator reads that table).
 */
export async function handWorkedRows(tx: PrismaClient, masterLessonIds: readonly string[], now: Date): Promise<HandWorkedRow[]> {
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
  const rows = await tx.$queryRaw<Array<{ id: string; pupilMoves?: number | null }>>(Prisma.sql`
    WITH reconcilable AS (
      SELECT c."id",
             (SELECT count(*)::int FROM "LessonPupilMoves" mv WHERE mv."fromLessonId" = c."id" OR mv."toLessonId" = c."id") AS "pupilMoves",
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
    SELECT r."id", r."pupilMoves"
      FROM reconcilable r
     WHERE r."operated" OR r."id" IN (SELECT "id" FROM noted)
  `);
  return rows.map((row) => ({ id: row.id, pupilMoves: Number(row.pupilMoves ?? 0) }));
}

/**
 * How many of these rows are still in the calendar (`present`), and how many of those are still as somebody worked them (`intact`): holding every
 * pupil's move they held. A row that moves with its lesson keeps its vikarie, its room, its note and its log, but a pupil moved for the day (Elevens
 * lektion för dagen) is let go by the database when the two lessons no longer overlap (CalendarLessons_pupil_moves_lapse, which a hand edit meets too):
 * that is hand work gone as much as a row that is deleted, and is counted as it is. A row that is there but not intact has LAPSED, which the school is
 * told apart from a row that is gone (g531 L-5). A move can only lapse in this transaction, never be added (the rows are held FOR UPDATE), so a count that
 * is not lower than before is the same moves.
 */
export async function rowsStillThere(tx: PrismaClient, rows: ReadonlyArray<HandWorkedRow>): Promise<{ present: number; intact: number }> {
  if (rows.length === 0) return { present: 0, intact: 0 };
  const left = await tx.$queryRaw<Array<{ present: number; intact: number }>>(Prisma.sql`
    SELECT count(*)::int AS "present",
           (count(*) FILTER (WHERE (SELECT count(*) FROM "LessonPupilMoves" mv WHERE mv."fromLessonId" = c."id" OR mv."toLessonId" = c."id") >= w."pupilMoves"))::int AS "intact"
      FROM unnest(${rows.map((row) => row.id)}::uuid[], ${rows.map((row) => row.pupilMoves)}::int[]) AS w("id", "pupilMoves")
      JOIN "CalendarLessons" c ON c."id" = w."id"
  `);
  return { present: Number(left?.[0]?.present ?? 0), intact: Number(left?.[0]?.intact ?? 0) };
}

/**
 * What the calendar had of a lesson on the tray when a version was saved: the Mondays of the first and the last week it had a row in. Weeks and not
 * dates, since a move to another weekday carries a row within its week.
 */
export interface CalendarWeeks {
  from: string;
  to: string;
}

/** A lesson the version holds on the tray, by the id of the lesson of the year that has its rows now. */
export interface TrayLesson {
  id: string;
  /** As the version recorded it (VersionLesson.calendarWeeks): null where it had no row, absent for a version saved before it was recorded. */
  had: CalendarWeeks | null | undefined;
}

/**
 * THE TRAY (S2). A lesson on the tray keeps the rows it was published with (lessonKey), so a restore of a version that has it there puts them back.
 * A row it did not have when the version was saved is another thing: a publication has laid it since, or one in Utkast has given the lesson the rows
 * of another. Moved to the tray's remembered day and hour it would stand where the lesson never stood in the calendar, and the next publication keeps
 * it. Such rows go, as the rows of a lesson the version does not have (sweepReplacedRows): a row outside the weeks the version recorded and, for a
 * version saved before it recorded them, a row made after the save. The weeks come first because the day a row was made does not say whose it was
 * then: a row that was taken and laid again is newer than the version, and a row taken over from another lesson is older.
 */
export async function sweepTrayRows(
  tx: PrismaClient,
  tray: readonly TrayLesson[],
  savedAt: Date,
  now: Date,
): Promise<{ count: number; lessons: string[] }> {
  const gone: Array<{ masterLessonId: string }> = [];
  const recorded = tray.filter((lesson) => lesson.had !== undefined);
  if (recorded.length > 0) {
    // A lesson that had no row keeps none: two equal days are a span nothing is inside.
    const from = recorded.map((lesson) => lesson.had?.from ?? '1970-01-01');
    const to = recorded.map((lesson) => (lesson.had ? dayOf(addDays(parseDay(lesson.had.to), 7)) : '1970-01-01'));
    const rows = await tx.$queryRaw<Array<{ masterLessonId: string }>>(Prisma.sql`
      DELETE FROM "CalendarLessons" c
       USING unnest(${recorded.map((lesson) => lesson.id)}::uuid[], ${from}::date[], ${to}::date[]) AS w("id", "from", "to")
       WHERE c."masterLessonId" = w."id"
         AND (c."date" < w."from" OR c."date" >= w."to")
         AND ${reconcilableRowsSql(now)}
      RETURNING c."masterLessonId" AS "masterLessonId"
    `);
    gone.push(...(rows ?? []));
  }
  const older = tray.filter((lesson) => lesson.had === undefined).map((lesson) => lesson.id);
  if (older.length > 0) {
    const rows = await tx.$queryRaw<Array<{ masterLessonId: string }>>(Prisma.sql`
      DELETE FROM "CalendarLessons" c
       WHERE c."masterLessonId" = ANY(${older}::uuid[])
         AND c."createdAt" > ${savedAt}::timestamptz
         AND ${reconcilableRowsSql(now)}
      RETURNING c."masterLessonId" AS "masterLessonId"
    `);
    gone.push(...(rows ?? []));
  }
  return { count: gone.length, lessons: [...new Set(gone.map((row) => row.masterLessonId))] };
}

/**
 * The rows of lessons that no restored lesson takes over: the rows a hand deletion of the lesson takes. Returns how many went and from which lessons
 * (the ones the families are told of, tellFamilies): one DELETE … RETURNING, by the same rule as reconcilableLessons said in SQL.
 */
export async function sweepReplacedRows(
  tx: PrismaClient,
  replaced: readonly string[],
  now: Date,
): Promise<{ count: number; lessons: string[] }> {
  if (replaced.length === 0) return { count: 0, lessons: [] };
  const gone = await tx.$queryRaw<Array<{ masterLessonId: string }>>(Prisma.sql`
    DELETE FROM "CalendarLessons" c
     WHERE c."masterLessonId" = ANY(${[...replaced]}::uuid[])
       AND ${reconcilableRowsSql(now)}
    RETURNING c."masterLessonId" AS "masterLessonId"
  `);
  const rows = gone ?? [];
  return { count: rows.length, lessons: [...new Set(rows.map((row) => row.masterLessonId))] };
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
  /** The row has a note. Absent is none. */
  noted?: boolean;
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
  /** The rows that compete for one day that no row stays on (NO TWIN keeps the one that carries most of its day): what `extra` of planMoves is asked of. */
  rivals: string[];
}

const dateOrNull = (value: string | null): Date | null => (value ? new Date(`${value.slice(0, 10)}T00:00:00.000Z`) : null);

/**
 * Where each row of a moved lesson goes: the rule of a template change that is carried to rows the school has been running its days on
 * (propagateTemplateChange: the room and lead rules of its 'publish' mode, which this follows and the equivalence probe holds it to, and not its
 * 'update' mode's overwriting of a room and of a lead under a vikarie. Its landing date and the co-teacher are not asked or written: a hand edit in
 * Direkt, which is what a restore is held to, does neither):
 *
 *   - the date is the restored weekday of the row's own week, and the times are the restored ones in the school's clock;
 *   - a row the restored lesson cannot stand on (standsAt: not into the past, and only a day its weeks run) is stale and removed;
 *   - a row that changes day and would land where the lesson already has a row that stays (cancelled, held, with a register, or one that is already on the day) is removed as well:
 *     it would stand beside the day's row (NO TWIN, propagateTemplateChange, which a restore of a version made before a change of weekday meets as much as an edit that takes it back);
 *   - the room only on a row still in the room the lesson is leaving, so a room changed for one day stays;
 *   - the lead teacher only on a row whose lead is the teacher the lesson is leaving and that has no vikarie, and a teacher who already has
 *     a place on the row is not added a second time.
 *
 * Pure: what the restore reads in, and what it then writes.
 */
export function planMoves(
  rows: ReadonlyArray<MovableRow>,
  moved: MovedLesson,
  timezone: string,
  now: Date,
  /** The days (`YYYY-MM-DD`) on which the lesson has a row that no change reaches (standingDays): a row that would land on one of them is taken (NO TWIN). */
  standing: ReadonlySet<string> = new Set(),
  /** What the rows carry of their day that they do not say themselves (dayWorkOf), by id: added to the weight of a row that changes day. Asked of the `rivals` of a first plan. */
  extra: ReadonlyMap<string, number> = new Map(),
): MovePlan {
  const { from: before, to: after } = moved;
  const window: RecurrenceWindow = { recurrence: after.recurrence, startDate: dateOrNull(after.startDate), endDate: dateOrNull(after.endDate) };
  const plan: MovePlan = { writes: [], leads: [], stale: [], landedOn: [], moved: 0, rivals: [] };
  const arriving: Arrival[] = [];
  const staying = new Set(standing);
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
    if (newDay !== day) {
      plan.landedOn.push(newDay);
      // What the row carries of its day (NO TWIN keeps the heavier of two that land together): a vikarie, a note and a room of its own, which the row says; the rest the publication reads when it takes a row.
      const weight =
        Number(row.teachers.some((teacher) => teacher.role === 'SUBSTITUTE')) * DAY_WEIGHT.substitute +
        Number(row.noted === true) * DAY_WEIGHT.noted +
        Number(row.roomId !== before.roomId) * DAY_WEIGHT.room +
        (extra.get(row.id) ?? 0);
      arriving.push({ id: row.id, from: day, date: newDay, weight });
    } else staying.add(newDay);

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
  // NO TWIN: a row that changes day is taken, not carried, where the lesson has a row that stays on the day it would land on, or another row that carries more of its day (weight, with what dayWorkOf adds) or, of equals, stood earlier is carried there.
  if (arriving.length > 1) {
    const byDay = new Map<string, string[]>();
    for (const row of arriving) if (!staying.has(row.date)) byDay.set(row.date, [...(byDay.get(row.date) ?? []), row.id]);
    plan.rivals = [...byDay.values()].filter((ids) => ids.length > 1).flat();
  }
  if (arriving.length > 0 && (staying.size > 0 || arriving.length > 1)) {
    const twins = twinsOf(arriving, staying);
    if (twins.size > 0) {
      plan.writes = plan.writes.filter((write) => !twins.has(write.id));
      plan.leads = plan.leads.filter((lead) => !twins.has(lead.id));
      plan.stale.push(...arriving.filter((row) => twins.has(row.id)).map((row) => row.id));
      plan.landedOn = arriving.filter((row) => !twins.has(row.id)).map((row) => row.date);
      // Each of them changed day, so each was counted as moved once.
      plan.moved -= twins.size;
    }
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
 * rows are read under their lessons' ids (a lesson that is moved keeps its id, C of g534). Returns how many rows moved and how many were removed, and
 * the lessons (by id) that had a row moved or removed: the ones the families are told of (tellFamilies).
 */
export async function moveRows(
  tx: PrismaClient,
  lessons: ReadonlyArray<MovedLesson>,
  context: MoveContext,
): Promise<{ moved: number; removed: number; reached: string[] }> {
  if (lessons.length === 0) return { moved: 0, removed: 0, reached: [] };
  const lessonOf = new Map(lessons.map((lesson) => [lesson.to.id, lesson]));
  // Read in one statement with the teachers of each row: a Prisma relation read binds a parameter per row, and a year has tens of thousands.
  const rows = await tx.$queryRaw<Array<MovableRow & { masterLessonId: string }>>(Prisma.sql`
    SELECT c."id", c."masterLessonId", c."date", c."startsAt", c."endsAt", c."roomId", (c."note" IS NOT NULL AND c."note" <> '') AS "noted",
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
  const reached: string[] = [];
  let moved = 0;
  // The days on which a moved lesson has a row that stays (NO TWIN): one statement for all the lessons, and none when no lesson changes weekday.
  const changesWeekday = [...rowsOf.keys()].filter((lessonId) => lessonOf.get(lessonId)!.from.dayOfWeek !== lessonOf.get(lessonId)!.to.dayOfWeek);
  const standing = await standingDays(tx, changesWeekday, context.now);
  // NO TWIN keeps, of two rows that land on one day, the one that carries most of it. What a row says itself (a vikarie, a note, a room) planMoves weighs; the rest (a lesson log, a pupil moved, a
  // decision on an absence, a request, a lesson a klasslärare has moved) is asked once, of the rows that compete for a day no row stays on, so that a restore keeps the row an edit keeps.
  const plans = new Map(
    [...rowsOf].map(([lessonId, own]) => [lessonId, planMoves(own, lessonOf.get(lessonId)!, context.timezone, context.now, standing.get(lessonId))] as const),
  );
  const rivals = [...plans.values()].flatMap((plan) => plan.rivals);
  const extra = rivals.length > 0 ? await dayWorkOf(tx, rivals) : new Map<string, number>();
  for (const [lessonId, own] of rowsOf) {
    const first = plans.get(lessonId)!;
    const plan = first.rivals.length > 0 ? planMoves(own, lessonOf.get(lessonId)!, context.timezone, context.now, standing.get(lessonId), extra) : first;
    if (plan.moved > 0 || plan.stale.length > 0) reached.push(lessonId);
    writes.push(...plan.writes);
    leads.push(...plan.leads);
    stale.push(...plan.stale);
    landedOn.push(...plan.landedOn);
    moved += plan.moved;
  }

  if (writes.length > 0) {
    await tx.$executeRaw(Prisma.sql`
      UPDATE "CalendarLessons" c
         SET "date" = u."date", "startsAt" = u."startsAt", "endsAt" = u."endsAt", "roomId" = NULLIF(u."roomId", '')::uuid,
             "updatedAt" = ${new Date().toISOString()}::timestamptz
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
  return { moved, removed: stale.length, reached };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The families are told
// ---------------------------------------------------------------------------------------------------------------------------------

/** What tellFamilies reads of a lesson: who attends it, its subject, and the place the notice names. */
export type ToldLesson = { id: string } & Pick<TemplateFields, 'subjectId' | 'studentGroupId' | 'extraGroupIds' | 'studentIds' | 'dayOfWeek' | 'startTime' | 'endTime'>;

/**
 * SCHEDULE_CHANGED to the pupils and the guardians of the lessons whose published rows the restore moved or took, as a hand edit in Direkt
 * tells them (master-lessons.service, update(): the roster attending the lesson as it is after the change, its subject and its new time). The
 * school was asked for this (requireDirectReachAnswered promises a notice), and a restore that reached families without telling them would be the
 * one way to change the published calendar that does not.
 *
 * Once per person, whatever the number of lessons that reach them, as a publication in Draft tells them (publications.service, tellClasses):
 * a restore is one change, and a pupil whose whole week moved gets one notice, with the earliest lesson of the week that reached them, not
 * thirty. A moved lesson is told by its place now, a lesson that went by the place it had. The rosters and the guardians are read once for
 * all the lessons (NotificationsService.recipientsPerLesson). Written in the restore's transaction, so a restore that is refused or rolled
 * back tells nobody, and delivered after the commit like every other notice. Returns how many people were told.
 *
 * Flera på en gång and salsoptimeringens apply tell their families through this too.
 */
export async function tellFamilies(
  tx: PrismaClient,
  notifications: Pick<NotificationsService, 'recipientsPerLesson' | 'notifyUsers'>,
  schoolId: string,
  lessons: ReadonlyArray<ToldLesson>,
): Promise<number> {
  if (lessons.length === 0) return 0;
  const ordered = [...lessons].sort(
    (a, b) => a.dayOfWeek - b.dayOfWeek || (a.startTime < b.startTime ? -1 : a.startTime > b.startTime ? 1 : 0) || byId(a, b),
  );
  const recipients = await notifications.recipientsPerLesson(
    tx,
    ordered.map((lesson) => ({
      subjectId: lesson.subjectId,
      groupIds: [lesson.studentGroupId, ...lesson.extraGroupIds],
      participantIds: lesson.studentIds,
    })),
  );
  const subjects = await tx.subject.findMany({
    where: { id: { in: [...new Set(ordered.map((lesson) => lesson.subjectId))] } },
    select: { id: true, name: true },
  });
  const nameOf = new Map(subjects.map((subject) => [subject.id, subject.name]));
  const told = new Set<string>();
  for (const [index, lesson] of ordered.entries()) {
    const untold = [...new Set(recipients[index] ?? [])].filter((userId) => !told.has(userId));
    if (untold.length === 0) continue;
    for (const userId of untold) told.add(userId);
    await notifications.notifyUsers(tx, {
      schoolId,
      userIds: untold,
      type: 'SCHEDULE_CHANGED',
      meta: { subjectName: nameOf.get(lesson.subjectId) ?? '', dayOfWeek: lesson.dayOfWeek, startTime: lesson.startTime, endTime: lesson.endTime },
    });
  }
  return told.size;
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
  /** Of the rows the restore could take or move, those somebody had worked on by hand (handWorkedRows) that are gone, or no longer hold a pupil's move for the day. */
  handChanged: number;
  /** Of `handChanged`, the rows that are still in the calendar and have let go of a pupil's move: the rest are gone (g531 L-5). */
  lapsed: number;
}

/** The problem `code` of a restore that would take hand work with it before the school has accepted that. */
export const RESTORE_LOSES_HAND_WORK = 'RESTORE_LOSES_HAND_WORK';

export function restoreLosesHandWork(counts: RestoreCounts): ConflictException {
  return new ConflictException({
    message:
      'Återställningen tar bort publicerade lektioner som någon har arbetat med (en vikarie, en ändrad sal, en anteckning, en lektionslogg, en flyttad elev eller ett beslut om en frånvaro). Bekräfta antalet för att fortsätta.',
    code: RESTORE_LOSES_HAND_WORK,
    // Flat numbers, as the problem filter forwards only those. `lapsed` is part of `handChanged` (the rows that stay and lose a pupil's move); the others are gone.
    params: { removed: counts.removed, moved: counts.moved, handChanged: counts.handChanged, lapsed: counts.lapsed },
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
