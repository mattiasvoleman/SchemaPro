import { Prisma, type PrismaClient } from '@prisma/client';
import {
  addFollow,
  followsFrom,
  followsNothing,
  keptTeachersJson,
  keptTeachersOf,
  NOBODY_AWAY,
  teacherFollow,
  writeCollectedTeachers,
  type LessonTeachers,
  type TeacherRow,
  type TeacherWrites,
} from '../calendar/lesson-teacher-rows';
import { keptOffRows } from '../cover/cover-decisions';
import { lessonTeachersNow } from './lesson-teachers-now';
import { originTemplates } from './published-templates';

/**
 * A PASS THAT IS RELEASED FOLLOWS ITS LESSON.
 *
 * A pass stops following its lesson when it is cancelled or given a vikarie: no publication writes its teachers after that. What the lesson's teachers were then, as published for
 * the date, is kept on the row ("teachersWhenLeft"), and when the pass is released, neither cancelled nor with a vikarie, it follows the lesson from them as a publication would have
 * (teacherFollow): who the lesson has lost goes, who it has now comes, and whoever stood there for the day alone stays. Then it is forgotten. Without it (a pass locked before the
 * column, or no lesson of the grundschema's) a pass is released as before.
 *
 * A pass that is locked already keeps what it has: a second decision, or a cancellation over a vikarie, says nothing new about the lesson.
 */

interface PassRow {
  id: string;
  schoolId: string;
  date: Date;
  /** The day the pass was moved from, where it was moved: while that day is ahead, its publication says who the pass's teachers are (partDayOf). */
  movedFromDate?: Date | null;
  masterLessonId: string | null;
  academicYearId: string;
  kept: unknown;
  /** Ahead and without a register: what a publication would still write (reconcilableLessons). */
  open: boolean;
}

/** The passes among these that follow their lesson (neither cancelled nor with a vikarie), as a SELECT. */
function followingSql(lessonIds: readonly string[], only: Prisma.Sql = Prisma.empty): Prisma.Sql {
  return Prisma.sql`
      SELECT c."id", c."schoolId", c."date", c."movedFromDate", c."masterLessonId", g."academicYearId", c."teachersWhenLeft" AS "kept",
             (c."startsAt" > ${new Date().toISOString()}::timestamptz AND NOT EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = c."id")) AS "open"
        FROM "CalendarLessons" c
        JOIN "StudentGroups" g ON g."id" = c."studentGroupId"
       WHERE c."id" = ANY(${[...lessonIds]}::uuid[]) AND c."status" <> 'CANCELLED'
         AND NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" x WHERE x."calendarLessonId" = c."id" AND x."role" = 'SUBSTITUTE')
         ${only}`;
}

async function followingPasses(tx: PrismaClient, lessonIds: readonly string[], only: Prisma.Sql = Prisma.empty): Promise<PassRow[]> {
  if (lessonIds.length === 0) return [];
  return (await tx.$queryRaw<PassRow[]>(followingSql(lessonIds, only))) ?? [];
}

/**
 * Asked BEFORE the passes are cancelled or given a vikarie: those that still follow their lesson keep its teachers. The same statements for one pass as for a month of a school's.
 *
 * In Direkt the published lesson is the grundschema's own, so this is ONE statement: the passes are read and keep their master's teachers in it (the co-teacher nobody beside themselves,
 * keptTeachersJson). A school in utkast gets its passes back from the same statement, and they are read from the published snapshot of their dates.
 */
export async function rememberLessonTeachers(tx: PrismaClient, lessonIds: readonly string[]): Promise<void> {
  if (lessonIds.length === 0) return;
  const stamp = new Date().toISOString();
  const rows =
    (await tx.$queryRaw<PassRow[]>(Prisma.sql`
      WITH "following" AS (
        SELECT f.*, app.school_publish_mode(f."schoolId") AS "mode" FROM (${followingSql(lessonIds)}) f
      ), "direct" AS (
        SELECT f."id",
               CASE WHEN m."id" IS NULL THEN NULL
                    ELSE jsonb_build_object('lead', m."teacherId", 'co', NULLIF(m."coTeacherId", m."teacherId")) END AS "kept"
          FROM "following" f
          LEFT JOIN "MasterLessons" m ON m."id" = COALESCE(f."masterLessonId", (SELECT p."masterLessonId" FROM "PublicationPendingRemovals" p WHERE p."calendarLessonId" = f."id"))
         WHERE f."mode" = 'DIRECT'
      ), "written" AS (
        UPDATE "CalendarLessons" c SET "teachersWhenLeft" = d."kept", "updatedAt" = ${stamp}::timestamptz
          FROM "direct" d
         WHERE c."id" = d."id" AND c."teachersWhenLeft" IS DISTINCT FROM d."kept"
      )
      SELECT "id", "schoolId", "date", "movedFromDate", "masterLessonId", "academicYearId", "kept", "open" FROM "following" WHERE "mode" = 'DRAFT'
    `)) ?? [];
  if (rows.length === 0) return;
  const now = await lessonTeachersNow(tx, rows);
  const from = await teachersOfOrigin(tx, rows);
  const kept = rows.map((row) => {
    const lesson = now.get(row.id);
    const origin = from.get(row.id);
    return lesson ? keptTeachersJson(origin ? followsFrom(origin.has, lesson, origin.was) : lesson) : null;
  });
  await tx.$executeRaw(Prisma.sql`
    UPDATE "CalendarLessons" c SET "teachersWhenLeft" = v."kept"::jsonb, "updatedAt" = ${new Date().toISOString()}::timestamptz
      FROM unnest(${rows.map((row) => row.id)}::uuid[], ${kept}::text[]) AS v("id", "kept")
     WHERE c."id" = v."id" AND c."teachersWhenLeft" IS DISTINCT FROM v."kept"::jsonb
  `);
}

/**
 * For the passes moved from a day that has passed: what that day's part was published with, and whom the pass has. A pass left with those teachers follows the lesson from them (F9,
 * followsFrom), so they are what is kept of it.
 */
async function teachersOfOrigin(tx: PrismaClient, rows: readonly PassRow[]): Promise<Map<string, { was: LessonTeachers; has: TeacherRow[] }>> {
  const out = new Map<string, { was: LessonTeachers; has: TeacherRow[] }>();
  const moved = rows.filter((row) => row.movedFromDate);
  for (const academicYearId of new Set(moved.map((row) => row.academicYearId))) {
    const of = moved.filter((row) => row.academicYearId === academicYearId);
    for (const [id, template] of await originTemplates(tx, of[0]!.schoolId, academicYearId, of)) {
      out.set(id, { was: { teacherId: template.teacherId ?? null, coTeacherId: template.coTeacherId ?? null }, has: [] });
    }
  }
  if (out.size === 0) return out;
  const assigned =
    (await tx.$queryRaw<Array<TeacherRow & { calendarLessonId: string }>>(Prisma.sql`
      SELECT "calendarLessonId", "teacherId", "role" FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = ANY(${[...out.keys()]}::uuid[])
    `)) ?? [];
  for (const { calendarLessonId, ...teacher } of assigned) out.get(calendarLessonId)?.has.push(teacher);
  return out;
}

export interface Released {
  /** The passes that had kept their lesson's teachers and now follow it. */
  followed: ReadonlySet<string>;
  /** Those among them whose teachers the following wrote. */
  rewritten: ReadonlySet<string>;
  /** Who the following put on a pass they were not on, by pass. */
  arrived: ReadonlyMap<string, readonly string[]>;
}

/** Asked AFTER passes may have been released: those that now follow their lesson again follow it from what they kept, and forget it. */
export async function followReleasedPasses(tx: PrismaClient, lessonIds: readonly string[]): Promise<Released> {
  const rows = await followingPasses(tx, lessonIds, Prisma.sql`AND c."teachersWhenLeft" IS NOT NULL`);
  const rewritten = new Set<string>();
  const arrived = new Map<string, string[]>();
  if (rows.length === 0) return { followed: rewritten, rewritten, arrived };
  const ids = rows.map((row) => row.id);
  const now = await lessonTeachersNow(tx, rows);
  const onRow = new Map<string, TeacherRow[]>();
  const assigned =
    (await tx.$queryRaw<Array<TeacherRow & { calendarLessonId: string }>>(Prisma.sql`
      SELECT "calendarLessonId", "teacherId", "role" FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = ANY(${ids}::uuid[])
    `)) ?? [];
  for (const { calendarLessonId, ...teacher } of assigned) {
    const of = onRow.get(calendarLessonId);
    if (of) of.push(teacher);
    else onRow.set(calendarLessonId, [teacher]);
  }
  const keptOff = await keptOffRows(tx, ids);
  const writes: TeacherWrites = { rewrite: [], create: [] };
  for (const row of rows) {
    // A pass that has begun or has a register keeps its teachers, as under a publication; what it kept is forgotten all the same.
    if (!row.open) continue;
    const before = keptTeachersOf(row.kept);
    const after = now.get(row.id);
    // Nor does a pass on a date its lesson does not run on: a class teacher has moved it there.
    if (!before || !after || after.outside) continue;
    const follow = teacherFollow(onRow.get(row.id) ?? [], before, after, keptOff.get(row.id) ?? NOBODY_AWAY);
    if (followsNothing(follow)) continue;
    addFollow(writes, row.id, follow);
    rewritten.add(row.id);
    const were = new Set((onRow.get(row.id) ?? []).map((teacher) => teacher.teacherId));
    const came = [follow.lead, follow.assist].filter((teacherId): teacherId is string => teacherId !== null && !were.has(teacherId));
    if (came.length > 0) arrived.set(row.id, came);
  }
  await writeCollectedTeachers(tx, rows[0]!.schoolId, writes);
  await forgetKeptTeachers(tx, ids);
  return { followed: new Set(ids), rewritten, arrived };
}

export async function forgetKeptTeachers(tx: PrismaClient, lessonIds: readonly string[]): Promise<void> {
  if (lessonIds.length === 0) return;
  await tx.$executeRaw(Prisma.sql`
    UPDATE "CalendarLessons" SET "teachersWhenLeft" = NULL, "updatedAt" = ${new Date().toISOString()}::timestamptz
     WHERE "id" = ANY(${[...lessonIds]}::uuid[]) AND "teachersWhenLeft" IS NOT NULL
  `);
}

/** The parts of what a locked pass keeps that a write of its teachers moved; a part left out stands. */
export interface KeptChange {
  id: string;
  lead?: string | null;
  co?: string | null;
  /** Given: the part moves only where the pass keeps this for the role. A pass whose lesson changed while it was locked keeps what it has, and its release follows from it. */
  wasLead?: string | null;
  wasCo?: string | null;
}

/**
 * Whoever writes a lead or a co-teacher on a locked pass writes what it keeps for that role too, or the release would follow the lesson from a teacher the pass no longer has.
 * A pass that keeps nothing is left as it is. `only` narrows the passes to those the caller's own statements wrote.
 */
export async function setKeptTeachers(tx: PrismaClient, changes: readonly KeptChange[], only: Prisma.Sql = Prisma.empty): Promise<void> {
  if (changes.length === 0) return;
  const ids = changes.map((change) => change.id);
  await tx.$executeRaw(Prisma.sql`
    UPDATE "CalendarLessons" c SET "teachersWhenLeft" = c."teachersWhenLeft"
             || CASE WHEN v."setLead" AND (NOT v."ifLead" OR c."teachersWhenLeft"->>'lead' IS NOT DISTINCT FROM v."wasLead") THEN jsonb_build_object('lead', v."lead") ELSE '{}'::jsonb END
             || CASE WHEN v."setCo" AND (NOT v."ifCo" OR c."teachersWhenLeft"->>'co' IS NOT DISTINCT FROM v."wasCo") THEN jsonb_build_object('co', v."co") ELSE '{}'::jsonb END,
           "updatedAt" = ${new Date().toISOString()}::timestamptz
      FROM unnest(
             ${ids}::uuid[],
             ${changes.map((change) => change.lead !== undefined)}::boolean[],
             ${changes.map((change) => change.lead ?? null)}::text[],
             ${changes.map((change) => change.co !== undefined)}::boolean[],
             ${changes.map((change) => change.co ?? null)}::text[],
             ${changes.map((change) => change.wasLead !== undefined)}::boolean[],
             ${changes.map((change) => change.wasLead ?? null)}::text[],
             ${changes.map((change) => change.wasCo !== undefined)}::boolean[],
             ${changes.map((change) => change.wasCo ?? null)}::text[]
           ) AS v("id", "setLead", "lead", "setCo", "co", "ifLead", "wasLead", "ifCo", "wasCo")
     WHERE c."id" = ANY(${ids}::uuid[]) AND c."id" = v."id" AND c."teachersWhenLeft" IS NOT NULL ${only}
  `);
}

/** A person who is deleted leaves what the passes keep: their id becomes null, in the deletion's transaction, in one statement. */
export async function forgetPersonInPasses(tx: PrismaClient, schoolId: string, userIds: readonly string[]): Promise<void> {
  if (userIds.length === 0) return;
  const gone = [...userIds];
  await tx.$executeRaw(Prisma.sql`
    UPDATE "CalendarLessons" SET "teachersWhenLeft" = jsonb_build_object(
             'lead', CASE WHEN "teachersWhenLeft"->>'lead' = ANY(${gone}::text[]) THEN NULL ELSE "teachersWhenLeft"->>'lead' END,
             'co', CASE WHEN "teachersWhenLeft"->>'co' = ANY(${gone}::text[]) THEN NULL ELSE "teachersWhenLeft"->>'co' END),
           "updatedAt" = ${new Date().toISOString()}::timestamptz
     WHERE "schoolId" = ${schoolId}::uuid AND "teachersWhenLeft" IS NOT NULL
       AND ("teachersWhenLeft"->>'lead' = ANY(${gone}::text[]) OR "teachersWhenLeft"->>'co' = ANY(${gone}::text[]))
  `);
}

/**
 * Asked before people are deleted, for `followReleasedPasses` once they are gone: the passes ahead that they hold as vikarie. The deletion takes that row with it, and the pass is
 * released.
 */
export async function passesHeldByVikaries(tx: PrismaClient, schoolId: string, userIds: readonly string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const rows =
    (await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT c."id" FROM "CalendarLessonTeachers" t JOIN "CalendarLessons" c ON c."id" = t."calendarLessonId"
       WHERE c."schoolId" = ${schoolId}::uuid AND t."teacherId" = ANY(${[...userIds]}::uuid[]) AND t."role" = 'SUBSTITUTE'
         AND c."teachersWhenLeft" IS NOT NULL AND c."startsAt" > ${new Date().toISOString()}::timestamptz
    `)) ?? [];
  return rows.map((row) => row.id);
}
