import { ConflictException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { forBigKeyWrite, KEY_PLAN_ROWS, ROWS_PER_LESSON } from '../database/plan-hygiene';
import { OWN_DAY } from './moved-from';
import { reconcilableRowsSql } from './propagate-template';
import { handWorkedRows } from './restore-calendar';
import { addDays, dayOf, parseDay } from './school-weeks';

/*
 * THE CALENDAR OF A LESSON ON THE TRAY (S2 and S2b).
 *
 * A lesson on the tray keeps the rows it was published with: a hand edit that parks it takes none, and they stand where they stood. Putting a lesson BACK
 * on the tray (a restore of a version that has it there, the board's Ångra of a lift from the tray) is another thing: the lesson gets the rows it had
 * then, and not the ones that have been laid since, which stand at times the lesson had not been at. Weeks and not dates, since a move to another weekday
 * carries a row within its week.
 *
 * What the lesson is held to is said as TrayKeeps. In Direkt it is acted on at once (takeTrayRows). In Utkast the calendar does not change before the
 * publication, so it is written on the lesson (MasterLessons.trayRows) and the publication acts on it (draft-publish.ts). The database ends the note
 * when the lesson leaves or returns to the tray by any write (the trigger of 20270412090000).
 *
 * A row is only ever taken when it could be anyway: planned, not begun, with no register (reconcilableRowsSql).
 */

/** The Mondays of the first and the last week of a run of weeks with rows. */
export interface TrayWeeks {
  from: string;
  to: string;
}

/** What a version records of a lesson on the tray: the lesson, and the weeks it had rows in the calendar (an empty list: none). */
export interface CalendarWeeks {
  /** The lesson that had them: the restore pairs that lesson with this one (pairTemplates), where the year still has it. */
  lesson: string;
  weeks: TrayWeeks[];
}

/**
 * What a lesson on the tray may keep: the rows of these weeks, or (a version saved before the weeks were recorded) the rows made until this instant.
 */
export type TrayKeeps = { weeks: TrayWeeks[] } | { until: string };

/** One lesson and what it may keep. */
export interface TrayHold {
  id: string;
  keeps: TrayKeeps;
}

/** The weeks of these Mondays (`YYYY-MM-DD`, any order), a run of weeks that follow each other said once. */
export function weeksOfMondays(mondays: readonly string[]): TrayWeeks[] {
  const runs: TrayWeeks[] = [];
  for (const monday of [...new Set(mondays)].sort()) {
    const last = runs[runs.length - 1];
    if (last && dayOf(addDays(parseDay(last.to), 7)) === monday) last.to = monday;
    else runs.push({ from: monday, to: monday });
  }
  return runs;
}

/** Whether the row `c` of CalendarLessons is outside what `keeps` (a jsonb expression) lets the lesson keep. */
export const outsideTrayKeepsSql = (keeps: Prisma.Sql): Prisma.Sql => Prisma.sql`NOT (
  CASE WHEN ${keeps} ->> 'until' IS NOT NULL THEN c."createdAt" <= (${keeps} ->> 'until')::timestamptz
       ELSE EXISTS (SELECT 1 FROM jsonb_array_elements(${keeps} -> 'weeks') AS w(week)
                     WHERE ${OWN_DAY} >= (w.week ->> 'from')::date AND ${OWN_DAY} < (w.week ->> 'to')::date + 7)
  END)`;

/** The held lessons as a table `t("id", "keeps")`, one row for each, to join the calendar with. */
export const trayHoldsSql = (holds: readonly TrayHold[]): Prisma.Sql => Prisma.sql`(
  SELECT h."id", h."keeps"::jsonb AS "keeps"
    FROM unnest(${holds.map((hold) => hold.id)}::uuid[], ${holds.map((hold) => JSON.stringify(hold.keeps))}::text[]) AS h("id", "keeps")
) t`;

/**
 * The weeks each of these lessons has rows in, as the calendar would be if every note that is still waiting for a publication were acted on: what a version
 * saved now records, and what a lift from the tray answers the board. A lesson with none is not in the map.
 */
export async function trayWeeksOf(tx: PrismaClient, masterLessonIds: readonly string[]): Promise<Map<string, TrayWeeks[]>> {
  if (masterLessonIds.length === 0) return new Map();
  const rows = await tx.$queryRaw<Array<{ lesson: string; monday: string }>>(Prisma.sql`
    SELECT c."masterLessonId" AS "lesson", (date_trunc('week', ${OWN_DAY}::timestamp))::date::text AS "monday"
      FROM "CalendarLessons" c
      JOIN "MasterLessons" m ON m."id" = c."masterLessonId"
     WHERE c."masterLessonId" = ANY(${[...masterLessonIds]}::uuid[])
       AND (m."trayRows" IS NULL OR NOT (${outsideTrayKeepsSql(Prisma.sql`m."trayRows"`)}))
     GROUP BY 1, 2
  `);
  const mondays = new Map<string, string[]>();
  for (const row of rows ?? []) mondays.set(row.lesson, [...(mondays.get(row.lesson) ?? []), row.monday]);
  return new Map([...mondays].map(([lesson, own]) => [lesson, weeksOfMondays(own)]));
}

/** The rows these lessons may not keep are taken, in one statement. Says how many went and from which lessons (the ones the families are told of). */
export async function takeTrayRows(tx: PrismaClient, holds: readonly TrayHold[], now: Date): Promise<{ count: number; lessons: string[] }> {
  if (holds.length === 0) return { count: 0, lessons: [] };
  // A whole week laid back on the tray is thousands of rows (the Ångra of a fill, or of a first timetable). How many go is asked first, where the lessons are enough
  // to make it so, and the plans of the keys are made again for a removal that is big, and for no other (plan-hygiene.ts).
  const going = holds.length * ROWS_PER_LESSON >= KEY_PLAN_ROWS ? (await rowsTrayWouldTake(tx, holds, now)).length : 0;
  const rows = await forBigKeyWrite(tx, going, () =>
    tx.$queryRaw<Array<{ masterLessonId: string }>>(Prisma.sql`
      DELETE FROM "CalendarLessons" c
       USING ${trayHoldsSql(holds)}
       WHERE c."masterLessonId" = t."id"
         AND ${outsideTrayKeepsSql(Prisma.sql`t."keeps"`)}
         AND ${reconcilableRowsSql(now)}
      RETURNING c."masterLessonId" AS "masterLessonId"
    `),
  );
  const gone = rows ?? [];
  return { count: gone.length, lessons: [...new Set(gone.map((row) => row.masterLessonId))] };
}

/** The ids of the rows these lessons may not keep, asked before they are taken (the board's Ångra asks of the hand work on them). */
export async function rowsTrayWouldTake(tx: PrismaClient, holds: readonly TrayHold[], now: Date): Promise<string[]> {
  if (holds.length === 0) return [];
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT c."id" FROM "CalendarLessons" c
      JOIN ${trayHoldsSql(holds)} ON c."masterLessonId" = t."id"
     WHERE ${outsideTrayKeepsSql(Prisma.sql`t."keeps"`)}
       AND ${reconcilableRowsSql(now)}
  `);
  return (rows ?? []).map((row) => row.id);
}

/** Whether takeTrayRows would take a row: the same rows, asked for one of them (the question before a restore). */
export async function trayWouldTakeAny(tx: PrismaClient, holds: readonly TrayHold[], now: Date): Promise<boolean> {
  if (holds.length === 0) return false;
  const rows = await tx.$queryRaw<Array<{ found: boolean }>>(Prisma.sql`
    SELECT EXISTS (SELECT 1 FROM "CalendarLessons" c
      JOIN ${trayHoldsSql(holds)} ON c."masterLessonId" = t."id"
     WHERE ${outsideTrayKeepsSql(Prisma.sql`t."keeps"`)}
       AND ${reconcilableRowsSql(now)}) AS "found"
  `);
  return rows?.[0]?.found === true;
}

/**
 * Utkast: what each lesson may keep is written on it, for the publication to act on. A lesson that is written over in the same transaction is
 * written first: the database ends a note when a lesson leaves or returns to the tray, and this statement is the last that touches it.
 */
export async function noteTrayRows(tx: PrismaClient, academicYearId: string, holds: readonly TrayHold[]): Promise<void> {
  if (holds.length === 0) return;
  await tx.$executeRaw(Prisma.sql`
    UPDATE "MasterLessons" m SET "trayRows" = t."keeps"
      FROM ${trayHoldsSql(holds)}
     WHERE m."id" = t."id" AND m."academicYearId" = ${academicYearId}::uuid AND m."isParked"
  `);
}

/** Every note of the year is ended: the calendar has been brought to them, or the draft that said them is gone. */
export async function clearTrayNotes(tx: PrismaClient, academicYearId: string): Promise<void> {
  await tx.$executeRaw(Prisma.sql`UPDATE "MasterLessons" SET "trayRows" = NULL WHERE "academicYearId" = ${academicYearId}::uuid AND "trayRows" IS NOT NULL`);
}

/** A note with nothing left for it to take is ended: a publication that covered what was left of the year leaves none. */
export async function endSettledTrayNotes(tx: PrismaClient, academicYearId: string, now: Date): Promise<void> {
  await tx.$executeRaw(Prisma.sql`
    UPDATE "MasterLessons" m SET "trayRows" = NULL
     WHERE m."academicYearId" = ${academicYearId}::uuid AND m."trayRows" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "CalendarLessons" c WHERE c."masterLessonId" = m."id" AND ${outsideTrayKeepsSql(Prisma.sql`m."trayRows"`)} AND ${reconcilableRowsSql(now)})
  `);
}

/** How many rows of the year the next publication would take for the notes that are waiting. */
export async function pendingTrayRows(tx: PrismaClient, academicYearId: string, now: Date): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ pending: number }>>(Prisma.sql`
    SELECT count(*)::int AS "pending"
      FROM "CalendarLessons" c
      JOIN "MasterLessons" m ON m."id" = c."masterLessonId"
     WHERE m."academicYearId" = ${academicYearId}::uuid AND m."trayRows" IS NOT NULL AND m."isParked"
       AND ${outsideTrayKeepsSql(Prisma.sql`m."trayRows"`)}
       AND ${reconcilableRowsSql(now)}
  `);
  return Number(rows?.[0]?.pending ?? 0);
}

/** The problem `code` of an Ångra on the board that would take rows somebody has worked on, before that is accepted. */
export const TRAY_UNDO_LOSES_HAND_WORK = 'TRAY_UNDO_LOSES_HAND_WORK';

/**
 * The board's Ångra of a lift from the tray, in Direkt: the lesson goes back to the tray and the rows laid since go with it. Those somebody has worked on go only
 * when the request says how many it knows of, as in a restore (restore-calendar.ts). Says how many went, and how many of them had hand work.
 */
export async function takeTrayRowsOfUndo(
  tx: PrismaClient,
  hold: TrayHold,
  accepted: number | undefined,
  now: Date,
): Promise<{ removed: number; handChanged: number }> {
  const going = new Set(await rowsTrayWouldTake(tx, [hold], now));
  if (going.size === 0) return { removed: 0, handChanged: 0 };
  const handChanged = (await handWorkedRows(tx, [hold.id], now)).filter((row) => going.has(row.id)).length;
  if (handChanged > (accepted ?? 0)) {
    throw new ConflictException({
      message:
        'Ångra tar bort publicerade lektioner som någon har arbetat med (en vikarie, en ändrad sal, en anteckning, en lektionslogg, en tid som flyttats för dagen, en flyttad elev eller ett beslut om en frånvaro). Bekräfta antalet för att fortsätta.',
      code: TRAY_UNDO_LOSES_HAND_WORK,
      params: { removed: going.size, handChanged },
    });
  }
  const taken = await takeTrayRows(tx, [hold], now);
  return { removed: taken.count, handChanged };
}
