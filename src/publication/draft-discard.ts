import { Prisma, type PrismaClient } from '@prisma/client';
import { exemptionsOf, keepExemptions } from '../calendar/lesson-exemption';
import { analyzeLessonParents, KEY_PLAN_ROWS, renewKeyPlans, ROWS_PER_LESSON, withoutBitmapScans } from '../database/plan-hygiene';
import { lockRowsInIdOrder } from './draft-publish';
import type { PublishedMaster } from './published-grundschema';
import { clearTrayNotes } from '../calendar/tray-rows';

/**
 * Kasta utkast, the part that puts the published snapshot's lessons back (E9, "Kasta utkast går inte efter en Generera"). It used to send a statement for each lesson
 * (an upsert, two deletes and up to two inserts: 4 or 5 for each of 25 lessons a week for each class) and one UPDATE for each recorded calendar row that was relinked, so
 * 12 classes that had been made again (13 020 rows to relink) took 7 716 statements and ran out the transaction's 60 s, and 60 classes did not get through even with
 * nothing to relink. Now the number of statements is that of the KINDS of write, whatever the number of lessons and rows: a few, in sets of at most SET_CHUNK (a bound
 * a school never reaches, not a batch size), and the result is the same rows.
 *
 *  1. the draft's own lessons go (those of the year that the snapshot does not hold; a lesson that was never published has no published row for the trigger to record);
 *  2. every lesson of the snapshot is written as it was published, under its own id: `INSERT … ON CONFLICT (id) DO UPDATE`, which is what Prisma's `upsert` sends, so a lesson
 *     the draft deleted is created again and one it changed is changed back, by the same statement and with the same triggers and the same row security;
 *  3. their extra groups and named pupils are what the snapshot says: the rows of those lessons deleted and written again (as they were, a set at a time);
 *  4. a lesson that is back under its own id has its published rows back: the calendar rows recorded for it (PublicationPendingRemovals) are relinked to it and the
 *     records deleted. The rows are held in ascending id order first, in one statement, as every other writer of lesson rows takes them (g556: a statement left to take them
 *     in its plan's order can close a cycle with one that holds them in id order).
 *
 * THE RELINK IS CUT IN SLICES OF RELINK_CHUNK (2 000), not sent whole, so that no statement is long and a slice that goes wrong costs a slice. It is NOT cut because of the SS12000 statement
 * triggers of CalendarLessons (app.ss12000_v_lessons and app.ss12000_v_attendance_lessons) pairing their two transition tables as a nested loop: that is what a connection's
 * plan is when its first call was a small one, and `renewKeyPlans` right before the first slice makes the first call of the connection the first slice itself, so the pairing is a hash
 * join (measured: one UPDATE of 13 020 rows is 27.8 s without that renewal and 1.45 s with it; a slice of 500 is 87 ms). What made a slice cost the school's size was the statement's own
 * join under row security (see the relink below), which is planned without nested loops and by the ids.
 *
 * `updatedAt` of every row written is the API's clock at the write (the calendar feed's version is made from the calendar rows' column, and Prisma's `update` stamped it
 * so): one instant for the call. Written by `DraftService.discard` after it has saved the safety version and read the snapshot's lessons.
 */
const SET_CHUNK = 20_000;
/** The slice of the relink: 60 classes (65 100 rows) are 33 statements for the relink and 103 in all, where slices of 500 are 131 and 299 (measured, g578). */
const RELINK_CHUNK = 2_000;

/** `items` in slices of `size`. */
function chunks<T>(items: readonly T[], size: number = SET_CHUNK): T[][] {
  const out: T[][] = [];
  for (let from = 0; from < items.length; from += size) out.push(items.slice(from, from + size));
  return out;
}

/** `HH:MM:SS` of a time column's value (a Date on 1970-01-01, UTC). */
const clock = (value: Date): string => value.toISOString().slice(11, 19);
/** `YYYY-MM-DD` of a date column's value, or null. */
const dayOf = (value: Date | null): string | null => (value === null ? null : value.toISOString().slice(0, 10));

export async function putPublishedMastersBack(
  tx: PrismaClient,
  input: { schoolId: string; academicYearId: string; published: readonly PublishedMaster[] },
): Promise<{ removed: number }> {
  const { schoolId, academicYearId, published } = input;
  const keep = published.map((row) => row.id);
  const stamp = new Date().toISOString();

  const groupRows = published.flatMap((row) => row.extraGroups.map((entry) => ({ masterLessonId: row.id, studentGroupId: entry.studentGroupId })));
  const studentRows = published.flatMap((row) => row.participants.map((entry) => ({ masterLessonId: row.id, studentId: entry.studentId })));

  // The trigger that records the published rows looks them up once for each lesson that goes and writes a row for each it finds, each checked against its calendar lesson by key,
  // and each of the lessons written below is checked by the keys to it: the plans a connection kept from tables of a page or two are thrown away first, always (plan-hygiene.ts,
  // DEPLOYMENT.md 47.2, g580).
  // The parents are analysed first when it matters: a plan made again is made against what the planner KNOWS of CalendarLessons and MasterLessons, and for a table analysed while it
  // was next to empty that is one row, so the lessons were read through for each row checked (measured, 6 classes: 490 000 rows of MasterLessons and 3.1 million of CalendarLessons
  // against 6 800 and 59 000). It matters from KEY_PLAN_ROWS rows checked or looked up (g626 L-2: the analysis holds its lock to the commit): the draft's own lessons that go, each
  // looked up against the dated rows (ROWS_PER_LESSON), the recorded rows that are relinked, and the extra groups and named pupils written again. One statement counts the first two.
  const [going] = await tx.$queryRaw<Array<{ own: number; pending: number; noted: boolean }>>(Prisma.sql`
    SELECT (SELECT count(*)::int FROM (SELECT 1 FROM "MasterLessons" WHERE "academicYearId" = ${academicYearId}::uuid AND NOT ("id" = ANY(${keep}::uuid[])) LIMIT ${KEY_PLAN_ROWS}) a) AS own,
           (SELECT count(*)::int FROM (SELECT 1 FROM "PublicationPendingRemovals" WHERE "academicYearId" = ${academicYearId}::uuid AND "masterLessonId" = ANY(${keep}::uuid[]) LIMIT ${KEY_PLAN_ROWS}) b) AS pending,
           EXISTS (SELECT 1 FROM "MasterLessons" WHERE "academicYearId" = ${academicYearId}::uuid AND "trayRows" IS NOT NULL) AS noted`);
  if (going!.own * ROWS_PER_LESSON + going!.pending + groupRows.length + studentRows.length >= KEY_PLAN_ROWS) await analyzeLessonParents(tx);
  await renewKeyPlans(tx);

  // 1. The draft's own lessons go; they were never published, so the trigger finds no published row of theirs to record.
  // With bitmap scans off: in the state the tables of a school's first year are in (CalendarLessons: relpages 0, reltuples 0) the planner takes the school's rows for two hundred and
  // answers "which rows of this lesson" by a BITMAP AND of the school's whole index and the lesson's, for each lesson that goes, both in the trigger that records the published rows
  // and in the key's own SET NULL: 1 500 lessons at 60 classes read the school's 65 100 index entries 3 000 times, 10 s where the lesson's own index takes 0.3 s (renewing the plans does
  // not change what the planner believes of the table). Nothing here cascades into the registers (a lesson that goes sets its rows free, it does not delete them).
  const removed = await withoutBitmapScans(tx, () =>
    tx.$executeRaw(Prisma.sql`DELETE FROM "MasterLessons" WHERE "academicYearId" = ${academicYearId}::uuid AND NOT ("id" = ANY(${keep}::uuid[]))`),
  );
  await putLessonsBack(tx, { schoolId, academicYearId, published, stamp });
  // What the draft noted of the lessons on the tray (tray-rows.ts) goes with the draft: the calendar stays as it was published.
  if (going!.noted) await clearTrayNotes(tx, academicYearId);
  return { removed };
}

/** What a lesson is written from: a published lesson without the names its readers show. */
export type LessonAsHeld = Omit<PublishedMaster, 'subject' | 'studentGroup'>;

/**
 * Steps 2 to 4: lessons written under their own ids as `published` holds them, with their bands, extra groups and named pupils, and the published rows recorded for them
 * (Utkast) their own again. `DraftService.discard` after its own lessons have gone, and the Ångra of Ta bort i mängd (MassEditService.createMany), which puts removed
 * lessons back as the version saved before the removal held them.
 */
export async function putLessonsBack(
  tx: PrismaClient,
  input: { schoolId: string; academicYearId: string; published: readonly LessonAsHeld[]; stamp?: string },
): Promise<void> {
  const { schoolId, academicYearId, published } = input;
  const stamp = input.stamp ?? new Date().toISOString();
  const keep = published.map((row) => row.id);
  const groupRows = published.flatMap((row) => row.extraGroups.map((entry) => ({ masterLessonId: row.id, studentGroupId: entry.studentGroupId })));
  const studentRows = published.flatMap((row) => row.participants.map((entry) => ({ masterLessonId: row.id, studentId: entry.studentId })));
  // A row put back across a changed time keeps its exemption only when the writer says so (MasterLessons_exemption_ends).
  await keepExemptions(tx);

  // 2. The snapshot's lessons, as published, under their own ids.
  for (const part of chunks(published)) {
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "MasterLessons" ("id", "schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "coTeacherId", "roomId", "dayOfWeek", "startTime", "endTime",
                                   "isLocked", "isGenerated", "fromPlacement", "exemptFrom", "isParked", "recurrence", "startDate", "endDate", "updatedAt")
      SELECT v."id", ${schoolId}::uuid, ${academicYearId}::uuid, v."subjectId", v."studentGroupId", v."teacherId", v."coTeacherId", v."roomId", v."dayOfWeek", v."startTime", v."endTime",
             v."isLocked", v."isGenerated", v."fromPlacement",
             CASE WHEN v."exemptFrom" = '' THEN ARRAY[]::text[] ELSE string_to_array(v."exemptFrom", ',') END,
             v."isParked", v."recurrence"::"LessonRecurrence", v."startDate", v."endDate", ${stamp}::timestamptz
        FROM unnest(
               ${part.map((row) => row.id)}::uuid[], ${part.map((row) => row.subjectId)}::uuid[], ${part.map((row) => row.studentGroupId)}::uuid[],
               ${part.map((row) => row.teacherId)}::uuid[], ${part.map((row) => row.coTeacherId)}::uuid[], ${part.map((row) => row.roomId)}::uuid[],
               ${part.map((row) => row.dayOfWeek)}::int[], ${part.map((row) => clock(row.startTime))}::time[], ${part.map((row) => clock(row.endTime))}::time[],
               ${part.map((row) => row.isLocked)}::boolean[], ${part.map((row) => row.isGenerated)}::boolean[], ${part.map((row) => row.fromPlacement ?? false)}::boolean[],
               ${part.map((row) => exemptionsOf(row.exemptFrom).join(','))}::text[], ${part.map((row) => row.isParked)}::boolean[],
               ${part.map((row) => row.recurrence)}::text[], ${part.map((row) => dayOf(row.startDate))}::date[], ${part.map((row) => dayOf(row.endDate))}::date[]
             ) AS v("id", "subjectId", "studentGroupId", "teacherId", "coTeacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "fromPlacement",
                    "exemptFrom", "isParked", "recurrence", "startDate", "endDate")
      ON CONFLICT ("id") DO UPDATE SET
        "subjectId" = EXCLUDED."subjectId", "studentGroupId" = EXCLUDED."studentGroupId", "teacherId" = EXCLUDED."teacherId", "coTeacherId" = EXCLUDED."coTeacherId",
        "roomId" = EXCLUDED."roomId", "dayOfWeek" = EXCLUDED."dayOfWeek", "startTime" = EXCLUDED."startTime", "endTime" = EXCLUDED."endTime",
        "isLocked" = EXCLUDED."isLocked", "isGenerated" = EXCLUDED."isGenerated", "fromPlacement" = EXCLUDED."fromPlacement", "exemptFrom" = EXCLUDED."exemptFrom",
        "isParked" = EXCLUDED."isParked", "recurrence" = EXCLUDED."recurrence", "startDate" = EXCLUDED."startDate", "endDate" = EXCLUDED."endDate", "updatedAt" = EXCLUDED."updatedAt"
    `);
  }

  // 2b. The band of a lesson cut from another (E6-2b), as published, once every lesson is back: a lesson written in one slice may name one of a later slice, and one that names a lesson
  // that is gone stays without. Nothing is written for a school whose lessons were never cut.
  for (const part of chunks(published.filter((row) => row.splitOfId))) {
    await tx.$executeRaw(Prisma.sql`
      UPDATE "MasterLessons" m SET "splitOfId" = v."splitOfId"
        FROM unnest(${part.map((row) => row.id)}::uuid[], ${part.map((row) => row.splitOfId)}::uuid[]) AS v("id", "splitOfId")
       WHERE m."id" = v."id" AND m."splitOfId" IS DISTINCT FROM v."splitOfId" AND EXISTS (SELECT 1 FROM "MasterLessons" p WHERE p."id" = v."splitOfId" AND p."schoolId" = m."schoolId")
    `);
  }

  // 3. Their extra groups and named pupils: the rows of these lessons replaced by the snapshot's.
  for (const part of chunks(keep)) {
    await tx.$executeRaw(Prisma.sql`DELETE FROM "MasterLessonGroups" WHERE "masterLessonId" = ANY(${part}::uuid[])`);
    await tx.$executeRaw(Prisma.sql`DELETE FROM "MasterLessonStudents" WHERE "masterLessonId" = ANY(${part}::uuid[])`);
  }
  for (const part of chunks(groupRows)) {
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "MasterLessonGroups" ("schoolId", "masterLessonId", "studentGroupId")
      SELECT ${schoolId}::uuid, v."masterLessonId", v."studentGroupId"
        FROM unnest(${part.map((row) => row.masterLessonId)}::uuid[], ${part.map((row) => row.studentGroupId)}::uuid[]) AS v("masterLessonId", "studentGroupId")
    `);
  }
  for (const part of chunks(studentRows)) {
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "MasterLessonStudents" ("schoolId", "masterLessonId", "studentId")
      SELECT ${schoolId}::uuid, v."masterLessonId", v."studentId"
        FROM unnest(${part.map((row) => row.masterLessonId)}::uuid[], ${part.map((row) => row.studentId)}::uuid[]) AS v("masterLessonId", "studentId")
    `);
  }

  // 4. A deleted lesson is back under its own id: its published rows are its own again, and nothing is pending for it.
  const relink = await tx.$queryRaw<Array<{ calendarLessonId: string; masterLessonId: string }>>(
    Prisma.sql`SELECT "calendarLessonId", "masterLessonId" FROM "PublicationPendingRemovals" WHERE "academicYearId" = ${academicYearId}::uuid AND "masterLessonId" = ANY(${keep}::uuid[]) ORDER BY "calendarLessonId"`,
  );
  if (relink.length > 0) {
    await lockRowsInIdOrder(tx, relink.map((row) => row.calendarLessonId));
    // Every row relinked is checked against its lesson by key: thousands of checks, and the lessons were just written again by this transaction.
    if (relink.length >= KEY_PLAN_ROWS) await renewKeyPlans(tx);
    // The join of the rows with the `unnest` is planned without nested loops (`enable_nestloop` off for these statements only, once for all the slices), and the ids are given beside the
    // join (`= ANY`) so that the rows are read by their key (draft-publish.ts, adoption, g556). Under row security the update's own conditions make the planner reach the rows
    // through the school's whole range of the table, and for a table it has no statistics of (`relpages 0, reltuples 0`, a school's first year) it expects one row there and
    // nested-loops the whole `unnest` against it: 65 100 rows of a 60-class school against 500 ids, 32.5 million comparisons and 3.4 s for ONE slice, 131 slices (measured at the
    // API role under row security; as the owner the same statement is 0.4 s). That is the quadratic of this relink (rows x the school's rows); a hash join over the same rows is 76 ms. The
    // statement triggers of the calendar pair their transition tables the same way and are planned with the setting too (a plan made while it is off is kept by the connection).
    // NO `try`/`finally`: a statement that fails has aborted the transaction, which is the end of the setting too (SET LOCAL; plan-hygiene.ts).
    await tx.$executeRaw`SET LOCAL enable_nestloop = off`;
    for (const part of chunks(relink, RELINK_CHUNK)) {
      const ids = part.map((row) => row.calendarLessonId);
      await tx.$executeRaw(Prisma.sql`
        UPDATE "CalendarLessons" c SET "masterLessonId" = v."masterLessonId", "updatedAt" = ${stamp}::timestamptz
          FROM unnest(${ids}::uuid[], ${part.map((row) => row.masterLessonId)}::uuid[]) AS v("calendarLessonId", "masterLessonId")
         WHERE c."id" = ANY(${ids}::uuid[]) AND c."id" = v."calendarLessonId"
      `);
      await tx.$executeRaw(Prisma.sql`DELETE FROM "PublicationPendingRemovals" WHERE "calendarLessonId" = ANY(${ids}::uuid[])`);
    }
    await tx.$executeRaw`SET LOCAL enable_nestloop = on`;
  }
}
