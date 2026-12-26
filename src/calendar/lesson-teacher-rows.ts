import { Prisma, type PrismaClient } from '@prisma/client';

/**
 * A CALENDAR ROW'S TEACHERS, WHEN THE LESSON'S CHANGE.
 *
 * A lesson of the grundschema has a teacher and may have a co-teacher; its calendar rows have them as LEAD and ASSISTANT. When either changes, the
 * rows a template change may rewrite (future, SCHEDULED, no register: reconcilableLessons) follow, by one rule in Direkt and in a publication:
 *
 *   - a row a vikarie holds, for whichever of them, is left as it is;
 *   - a teacher who becomes the lead and was listed as co-teacher on the row is listed once, as the lead. Without this a swap of the two, or the
 *     co-teacher taking over, left the row with no lead: the old one was removed and the new one, already on the row, was not added.
 *
 * Which rows follow differs between the two as it did for the lead before the co-teacher was carried: Direkt writes the lesson's teachers on every
 * row, a publication only where the row still has the teacher the lesson was published with, so that one given or taken off for a day stays.
 */

const WRITE_CHUNK = 5000;

export interface LessonTeachers {
  teacherId: string | null;
  /** Left out: the co-teacher rows are not asked about. */
  coTeacherId?: string | null;
}

export interface TeacherRow {
  teacherId: string;
  role: string;
}

/** Who stands beside the lead: nobody when the lesson names one person for both, which is how its rows are laid. */
export const coTeacherOf = (lesson: LessonTeachers): string | null | undefined =>
  lesson.coTeacherId !== null && lesson.coTeacherId === lesson.teacherId ? null : lesson.coTeacherId;

export const coTeacherChanged = (before: LessonTeachers, after: LessonTeachers): boolean => {
  const [was, is] = [coTeacherOf(before), coTeacherOf(after)];
  return was !== undefined && is !== undefined && was !== is;
};

export interface TeacherFollow {
  /** The row's lead assignment is taken off. */
  dropLead: boolean;
  /** Who is put there as lead, if anybody. */
  lead: string | null;
  /** The co-teacher assignments taken off, by person. */
  unassist: string[];
  /** Who is put there as co-teacher, if anybody. */
  assist: string | null;
}

export const followsNothing = (follow: TeacherFollow): boolean =>
  !follow.dropLead && follow.lead === null && follow.unassist.length === 0 && follow.assist === null;

/** What a publication changes among the teachers of one row, `before` being the teachers the lesson was published with. */
export function teacherFollow(teachers: ReadonlyArray<TeacherRow>, before: LessonTeachers, after: LessonTeachers): TeacherFollow {
  if (teachers.some((row) => row.role === 'SUBSTITUTE')) return { dropLead: false, lead: null, unassist: [], assist: null };
  const lead = teachers.find((row) => row.role === 'LEAD');
  const dropLead = after.teacherId !== before.teacherId && (lead === undefined ? before.teacherId === null : lead.teacherId === before.teacherId);
  const newLead = dropLead ? after.teacherId : null;
  const assistants = teachers.filter((row) => row.role === 'ASSISTANT').map((row) => row.teacherId);
  const was = coTeacherOf(before);
  const coFollows = coTeacherChanged(before, after) && (was === null ? assistants.length === 0 : assistants.includes(was!));
  const unassist = new Set<string>();
  if (coFollows && was) unassist.add(was);
  if (newLead !== null && assistants.includes(newLead)) unassist.add(newLead);
  // Who is on the row when the removals are made and the new lead is in.
  const stays = new Set(
    teachers.filter((row) => !(row.role === 'LEAD' && dropLead) && !(row.role === 'ASSISTANT' && unassist.has(row.teacherId))).map((row) => row.teacherId),
  );
  if (newLead !== null) stays.add(newLead);
  const coTeacher = coFollows ? (coTeacherOf(after) ?? null) : null;
  return { dropLead, lead: newLead, unassist: [...unassist], assist: coTeacher !== null && !stays.has(coTeacher) ? coTeacher : null };
}

/** The teacher assignments to take off and to make, of the rows of many lessons. */
export interface TeacherWrites {
  /** Rows whose lead assignment is taken off. */
  rewrite: string[];
  /** Lead assignments to make. */
  create: Array<{ id: string; teacherId: string }>;
  /** Co-teacher assignments to take off. */
  unassist?: Array<{ id: string; teacherId: string }>;
  /** Co-teacher assignments to make. */
  assist?: Array<{ id: string; teacherId: string }>;
}

export function addFollow(writes: TeacherWrites, id: string, follow: TeacherFollow): void {
  if (follow.dropLead) writes.rewrite.push(id);
  if (follow.lead !== null) writes.create.push({ id, teacherId: follow.lead });
  if (follow.unassist.length > 0) (writes.unassist ??= []).push(...follow.unassist.map((teacherId) => ({ id, teacherId })));
  if (follow.assist !== null) (writes.assist ??= []).push({ id, teacherId: follow.assist });
}

/** `from` added to `to`: what many lessons collected, written at once. */
export function appendWrites(to: TeacherWrites, from: TeacherWrites): void {
  to.rewrite.push(...from.rewrite);
  to.create.push(...from.create);
  if (from.unassist) (to.unassist ??= []).push(...from.unassist);
  if (from.assist) (to.assist ??= []).push(...from.assist);
}

/** The writes of the rows that are still to be written. */
export function withoutRows(writes: TeacherWrites, gone: ReadonlySet<string>): TeacherWrites {
  const keep = (entry: { id: string }) => !gone.has(entry.id);
  return {
    rewrite: writes.rewrite.filter((id) => !gone.has(id)),
    create: writes.create.filter(keep),
    ...(writes.unassist ? { unassist: writes.unassist.filter(keep) } : {}),
    ...(writes.assist ? { assist: writes.assist.filter(keep) } : {}),
  };
}

const chunks = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / WRITE_CHUNK) }, (_unused, at) => items.slice(at * WRITE_CHUNK, (at + 1) * WRITE_CHUNK));

/** What a publication collected (teacherFollow), in set statements: the removals first, so that nobody is on a row twice. */
export async function writeCollectedTeachers(tx: PrismaClient, schoolId: string, writes: TeacherWrites): Promise<void> {
  for (const chunk of chunks(writes.unassist ?? [])) {
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM "CalendarLessonTeachers" t
       USING unnest(${chunk.map((entry) => entry.id)}::uuid[], ${chunk.map((entry) => entry.teacherId)}::uuid[]) AS v("id", "teacherId")
       WHERE t."calendarLessonId" = v."id" AND t."teacherId" = v."teacherId" AND t."role" = 'ASSISTANT'
    `);
  }
  for (const chunk of chunks(writes.rewrite)) {
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = ANY(${chunk}::uuid[]) AND "role" = 'LEAD'
    `);
  }
  for (const chunk of chunks(writes.create)) {
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", "role")
      SELECT ${schoolId}::uuid, v."id", v."teacherId", 'LEAD'::"TeacherAssignmentRole"
        FROM unnest(${chunk.map((entry) => entry.id)}::uuid[], ${chunk.map((entry) => entry.teacherId)}::uuid[]) AS v("id", "teacherId")
    `);
  }
  for (const chunk of chunks(writes.assist ?? [])) {
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", "role")
      SELECT ${schoolId}::uuid, v."id", v."teacherId", 'ASSISTANT'::"TeacherAssignmentRole"
        FROM unnest(${chunk.map((entry) => entry.id)}::uuid[], ${chunk.map((entry) => entry.teacherId)}::uuid[]) AS v("id", "teacherId")
    `);
  }
}

/** A row no vikarie holds, for a statement over "CalendarLessonTeachers" as `t`. */
const NO_VIKARIE = Prisma.sql`NOT EXISTS (
  SELECT 1 FROM "CalendarLessonTeachers" x WHERE x."calendarLessonId" = t."calendarLessonId" AND x."role" = 'SUBSTITUTE')`;

/**
 * No register on the row, asked again by the statement that writes its teachers: the rows were read before they were held, and a register saved between the two keeps its
 * teachers. Once held, no further mark can be saved until the write commits (the save takes the row FOR SHARE). `lessonId` is the column of the row's id.
 */
const noRegister = (lessonId: Prisma.Sql) => Prisma.sql`NOT EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = ${lessonId})`;
const OF_ASSIGNMENT = Prisma.sql`t."calendarLessonId"`;
const OF_ROW = Prisma.sql`t."id"`;

/**
 * Direkt's edit, in set statements: the lesson's teachers written on `ids`, except where a vikarie holds the row. `lead` and `co` are given when that
 * one changed, with who it is now. Answers the rows whose co-teacher assignment changed, which an edit of the co-teacher alone counts as reached.
 */
export async function writeTeachersOfEdit(
  tx: PrismaClient,
  schoolId: string,
  ids: readonly string[],
  lead: { to: string | null } | null,
  co: { to: string | null } | null,
): Promise<Set<string>> {
  const coChanged = new Set<string>();
  const note = (rows: Array<{ id: string }> | undefined) => {
    for (const row of rows ?? []) coChanged.add(row.id);
  };
  if (co) {
    for (const chunk of chunks(ids)) {
      note(
        await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          DELETE FROM "CalendarLessonTeachers" t
           WHERE t."calendarLessonId" = ANY(${chunk}::uuid[]) AND t."role" = 'ASSISTANT' AND t."teacherId" IS DISTINCT FROM ${co.to}::uuid AND ${NO_VIKARIE} AND ${noRegister(OF_ASSIGNMENT)}
          RETURNING t."calendarLessonId" AS "id"
        `),
      );
    }
  }
  if (lead) {
    // The new lead's own co-teacher assignment goes with the old lead's: a row has a person once.
    const promoted = lead.to === null ? Prisma.empty : Prisma.sql`OR (t."role" = 'ASSISTANT' AND t."teacherId" = ${lead.to}::uuid)`;
    for (const chunk of chunks(ids)) {
      await tx.$executeRaw(Prisma.sql`
        DELETE FROM "CalendarLessonTeachers" t
         WHERE t."calendarLessonId" = ANY(${chunk}::uuid[]) AND (t."role" = 'LEAD' ${promoted}) AND ${NO_VIKARIE} AND ${noRegister(OF_ASSIGNMENT)}
      `);
    }
    if (lead.to !== null) {
      // Only where the row has no vikarie (assignSubstitute may replace every assignment with the one SUBSTITUTE, and a lead beside it put two
      // teachers on a lesson one person held) and the new teacher no assignment of their own.
      for (const chunk of chunks(ids)) {
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", "role")
          SELECT ${schoolId}::uuid, t."id", ${lead.to}::uuid, 'LEAD'::"TeacherAssignmentRole"
            FROM unnest(${chunk}::uuid[]) AS t("id")
           WHERE NOT EXISTS (
                   SELECT 1 FROM "CalendarLessonTeachers" x
                    WHERE x."calendarLessonId" = t."id" AND (x."role" = 'SUBSTITUTE' OR x."teacherId" = ${lead.to}::uuid))
             AND ${noRegister(OF_ROW)}
        `);
      }
    }
  }
  if (co && co.to !== null) {
    for (const chunk of chunks(ids)) {
      note(
        await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", "role")
          SELECT ${schoolId}::uuid, t."id", ${co.to}::uuid, 'ASSISTANT'::"TeacherAssignmentRole"
            FROM unnest(${chunk}::uuid[]) AS t("id")
           WHERE NOT EXISTS (
                   SELECT 1 FROM "CalendarLessonTeachers" x
                    WHERE x."calendarLessonId" = t."id" AND (x."role" = 'SUBSTITUTE' OR x."teacherId" = ${co.to}::uuid))
             AND ${noRegister(OF_ROW)}
          RETURNING "calendarLessonId" AS "id"
        `),
      );
    }
  }
  return coChanged;
}
