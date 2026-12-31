import { Prisma, type CoverDecisionKind, type PrismaClient } from '@prisma/client';

/**
 * A CALENDAR ROW'S TEACHERS, WHEN THE LESSON'S CHANGE.
 *
 * A lesson of the grundschema has a teacher and may have a co-teacher; its calendar rows have them as LEAD and ASSISTANT. When either changes, the
 * rows a template change may rewrite (future, SCHEDULED, no register: reconcilableLessons) follow, by one rule in Direkt and in a publication:
 *
 *   - a row a vikarie holds, for whichever of them, is left as it is;
 *   - a teacher who becomes the lead and was listed as co-teacher on the row is listed once, as the lead. Without this a swap of the two, or the
 *     co-teacher taking over, left the row with no lead: the old one was removed and the new one, already on the row, was not added;
 *   - a co-teacher dropped from the lesson with nobody in their place stays on a day whose lead a decision took off (they may be holding it), and
 *     gives way there when the lesson names a co-teacher again;
 *   - somebody a day's decision has taken off the row for their own absence (the decision's `absentTeacherId`, TeacherAbsenceCovers) is not put back on it,
 *     in any role, for as long as the decision is there: an undone decision is gone, and somebody put back on the row by hand moves between its roles like
 *     anybody else. The lead the lesson is leaving goes as usual, so the day may be left with nobody: the board says that it is open (deriveStatus).
 *
 * The two give the same rows. A publication asks who the row has: one given for a day, another than the lesson was published with, stays. A role a day's
 * decision has emptied is the lesson's new teacher's in both, and stays empty while the lesson keeps its teacher in that role.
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

/** What a pass keeps of its lesson when it stops following it ("teachersWhenLeft", publication/held-passes.ts): the lead and the one beside, nobody beside themselves. */
export function keptTeachersJson(lesson: LessonTeachers): string {
  return JSON.stringify({ lead: lesson.teacherId, co: coTeacherOf(lesson) ?? null });
}

export function keptTeachersOf(value: unknown): { teacherId: string | null; coTeacherId: string | null } | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const { lead, co } = value as { lead?: unknown; co?: unknown };
  const id = (part: unknown) => (typeof part === 'string' ? part : null);
  return { teacherId: id(lead), coTeacherId: id(co) };
}

/** Who stands beside the lead: nobody when the lesson names one person for both, which is how its rows are laid. */
export const coTeacherOf = (lesson: LessonTeachers): string | null | undefined =>
  lesson.coTeacherId !== null && lesson.coTeacherId === lesson.teacherId ? null : lesson.coTeacherId;

/**
 * Which published lesson a row follows from: the part it stands in, or, for a row moved from a day that has passed, the part of that day (`origin`), whichever it has (F9). A row left with
 * the teachers of its own day when that day passed would otherwise read as a decision for the day, and follow nothing ever after. Asked of the lead and of the one beside, each by itself.
 */
export function followsFrom(teachers: ReadonlyArray<TeacherRow>, standing: LessonTeachers, origin: LessonTeachers | null | undefined): LessonTeachers {
  if (!origin) return standing;
  const lead = teachers.find((row) => row.role === 'LEAD')?.teacherId ?? null;
  const beside = teachers.filter((row) => row.role === 'ASSISTANT').map((row) => row.teacherId);
  const hasLead = (lesson: LessonTeachers) => lead === lesson.teacherId;
  const hasCo = (lesson: LessonTeachers) => {
    const co = coTeacherOf(lesson) ?? null;
    return co === null ? beside.length === 0 : beside.includes(co);
  };
  return {
    teacherId: !hasLead(standing) && hasLead(origin) ? origin.teacherId : standing.teacherId,
    coTeacherId: !hasCo(standing) && hasCo(origin) ? (coTeacherOf(origin) ?? null) : standing.coTeacherId,
  };
}

/** The rows of a pass that has exactly its lesson's two teachers. */
export function rowsOfLesson(lesson: LessonTeachers): TeacherRow[] {
  const co = coTeacherOf(lesson);
  return [...(lesson.teacherId ? [{ teacherId: lesson.teacherId, role: 'LEAD' }] : []), ...(co ? [{ teacherId: co, role: 'ASSISTANT' }] : [])];
}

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

/** Who the day's decisions keep off one row: the teachers they name as absent (keptOffRows, cover-decisions.ts). */
export interface Away {
  has(teacherId: string): boolean;
}

/** A row no day's decision keeps anybody off. */
export const NOBODY_AWAY: Away = new Set<string>();

/** Whether a change of a lesson's teachers can put anybody on a row: only then are the rows' decisions worth reading. */
export const putsSomebody = (before: LessonTeachers, after: LessonTeachers): boolean => after.teacherId !== before.teacherId || coTeacherChanged(before, after);

/**
 * What a publication changes among the teachers of one row, `before` being the teachers the lesson was published with and `away` who a day's decision keeps off
 * the row (asked of every caller, so that none forgets it).
 */
export function teacherFollow(teachers: ReadonlyArray<TeacherRow>, before: LessonTeachers, after: LessonTeachers, away: Away): TeacherFollow {
  if (teachers.some((row) => row.role === 'SUBSTITUTE')) return { dropLead: false, lead: null, unassist: [], assist: null };
  const lead = teachers.find((row) => row.role === 'LEAD');
  // The lesson's new lead takes the published one's place, and a place nobody holds: a day whose lead a decision took off is the new one's, as Direkt writes it. Another lead given for the
  // day stays.
  const leadGoes = after.teacherId !== before.teacherId && (lead === undefined || lead.teacherId === before.teacherId);
  const dropLead = leadGoes && (lead !== undefined || before.teacherId === null);
  // Somebody a day's decision has taken off is not put back on it (see the top). Who is on the row all the same is moved as anybody else.
  const keptOff = (teacherId: string | null | undefined): boolean => teacherId != null && away.has(teacherId) && !teachers.some((row) => row.teacherId === teacherId);
  const newLead = leadGoes && !keptOff(after.teacherId) ? after.teacherId : null;
  // The lesson's co-teacher kept off is, for this row, a lesson that names nobody beside: the one the lesson leaves goes, or stays to hold the day.
  const beside: LessonTeachers = keptOff(coTeacherOf(after)) ? { ...after, coTeacherId: null } : after;
  const assistants = teachers.filter((row) => row.role === 'ASSISTANT').map((row) => row.teacherId);
  const was = coTeacherOf(before);
  // The co-teacher by the same rule. Dropped with nobody in their place, the one who holds a day whose lead a decision took off stays on it, as a vikarie does: the day would be left with
  // nobody, and nothing would say so.
  const holdsTheDay = lead === undefined && newLead === null && after.teacherId !== null && coTeacherOf(beside) === null;
  // And the one so held gives way when the lesson names a co-teacher again: on such a day, a lesson that had none beside has nobody else's to keep.
  const heldOver = lead === undefined && was === null && coTeacherOf(beside) != null;
  const coFollows = coTeacherChanged(before, beside) && !holdsTheDay && (assistants.length === 0 || heldOver || (was != null && assistants.includes(was)));
  const unassist = new Set<string>();
  if (coFollows && was != null && assistants.includes(was)) unassist.add(was);
  if (coFollows && heldOver) for (const held of assistants) unassist.add(held);
  if (newLead !== null && assistants.includes(newLead)) unassist.add(newLead);
  // Who is on the row when the removals are made and the new lead is in.
  const stays = new Set(
    teachers.filter((row) => !(row.role === 'LEAD' && dropLead) && !(row.role === 'ASSISTANT' && unassist.has(row.teacherId))).map((row) => row.teacherId),
  );
  if (newLead !== null) stays.add(newLead);
  const coTeacher = coFollows ? (coTeacherOf(beside) ?? null) : null;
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

/** The teachers a row has once a follow is made. */
export function rowsAfter(rows: ReadonlyArray<TeacherRow>, follow: TeacherFollow): TeacherRow[] {
  const gone = new Set(follow.unassist);
  const out = rows.filter((row) => !(row.role === 'LEAD' && follow.dropLead) && !(row.role === 'ASSISTANT' && gone.has(row.teacherId)));
  if (follow.lead !== null) out.push({ teacherId: follow.lead, role: 'LEAD' });
  if (follow.assist !== null) out.push({ teacherId: follow.assist, role: 'ASSISTANT' });
  return out;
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

/** What Direkt's write of the teachers came to. */
export interface TeachersWritten {
  /** The rows whose co-teacher assignment changed, which an edit of the co-teacher alone counts as reached. */
  coChanged: Set<string>;
  /** The rows this write left with nobody because a day's decision keeps the new teacher off them: they are open now (the board says so). */
  leftOpen: number;
}

/**
 * Direkt's edit, in set statements: the lesson's teachers written on `ids`, except where a vikarie holds the row. `lead` and `co` are given when that
 * one changed, with who it is now; `lessonHasLead` says whether the lesson has a teacher once written. `keptOff` is who a day's decision has taken off each
 * row (keptOffRows, read before this writes), and the rows end as teacherFollow would leave them: the one kept off is not put there, and a co-teacher holding a
 * day that would be left with nobody stays.
 */
export async function writeTeachersOfEdit(
  tx: PrismaClient,
  schoolId: string,
  ids: readonly string[],
  lead: { to: string | null } | null,
  co: { to: string | null } | null,
  lessonHasLead: boolean,
  keptOff: ReadonlyMap<string, ReadonlyMap<string, { decision: CoverDecisionKind; staffed: boolean }>>,
): Promise<TeachersWritten> {
  const coChanged = new Set<string>();
  const note = (rows: Array<{ id: string }> | undefined) => {
    for (const row of rows ?? []) coChanged.add(row.id);
  };
  const keptFrom = (teacherId: string | null | undefined): string[] => (teacherId ? ids.filter((id) => keptOff.get(id)?.has(teacherId)) : []);
  const [leadKept, coKept] = [keptFrom(lead?.to), keptFrom(co?.to)];
  if (co) {
    // Dropped with nobody in their place, the co-teacher stays on a day whose lead a decision took off (teacherFollow says why): where the row has no lead, gets no new
    // one and gets nobody beside. A decision keeps the new one off as surely as a lesson that names nobody. 'every' is a condition every row meets, null one no row meets.
    const noNewLead = lead === null ? 'every' : leadKept.length > 0 ? leadKept : null;
    const nobodyBeside = co.to === null ? 'every' : coKept.length > 0 ? coKept : null;
    let notHolding = Prisma.empty;
    if (lessonHasLead && noNewLead !== null && nobodyBeside !== null) {
      const hasLead = Prisma.sql`EXISTS (SELECT 1 FROM "CalendarLessonTeachers" l WHERE l."calendarLessonId" = t."calendarLessonId" AND l."role" = 'LEAD')`;
      const elsewhere = [noNewLead, nobodyBeside].flatMap((rows) => (rows === 'every' ? [] : [Prisma.sql`OR NOT (t."calendarLessonId" = ANY(${rows}::uuid[]))`]));
      notHolding = elsewhere.length === 0 ? Prisma.sql`AND ${hasLead}` : Prisma.sql`AND (${hasLead} ${Prisma.join(elsewhere, ' ')})`;
    }
    for (const chunk of chunks(ids)) {
      note(
        await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          DELETE FROM "CalendarLessonTeachers" t
           WHERE t."calendarLessonId" = ANY(${chunk}::uuid[]) AND t."role" = 'ASSISTANT' AND t."teacherId" IS DISTINCT FROM ${co.to}::uuid AND ${NO_VIKARIE} AND ${noRegister(OF_ASSIGNMENT)} ${notHolding}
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
      // teachers on a lesson one person held), the new teacher no assignment of their own, and no day's decision has taken them off.
      for (const chunk of chunks(ids.filter((id) => !leadKept.includes(id)))) {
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
    for (const chunk of chunks(ids.filter((id) => !coKept.includes(id)))) {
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
  // Open is a row that had a teacher and has nobody now because somebody was kept off it, unless the decision is that nobody should teach it (självstudier under tillsyn).
  const keptFromRow = (teacherId: string | null | undefined, kept: readonly string[]) =>
    kept.filter((id) => keptOff.get(id)!.get(teacherId!)!.staffed && keptOff.get(id)!.get(teacherId!)!.decision !== 'SUPERVISED_STUDY');
  const emptied = [...new Set([...keptFromRow(lead?.to, leadKept), ...keptFromRow(co?.to, coKept)])];
  if (emptied.length === 0) return { coChanged, leftOpen: 0 };
  const [open] = await tx.$queryRaw<Array<{ open: number }>>(Prisma.sql`
    SELECT count(*)::int AS "open" FROM unnest(${emptied}::uuid[]) AS t("id")
     WHERE NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" x WHERE x."calendarLessonId" = t."id")
  `);
  return { coChanged, leftOpen: open?.open ?? 0 };
}
