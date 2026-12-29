import { ConflictException } from '@nestjs/common';
import { Prisma, type CoverDecisionKind, type PrismaClient, type TeacherAssignmentRole } from '@prisma/client';
import { coTeacherOf, keptTeachersOf, type LessonTeachers } from '../calendar/lesson-teacher-rows';
import { lessonTeachersNow } from '../publication/lesson-teachers-now';

/**
 * THE COVER DECISIONS, AS PLAIN FUNCTIONS OVER A TRANSACTION.
 *
 * CalendarLessonsService writes a decision when an assignment replaces an
 * absent teacher (so the old page and the day planner land on the board),
 * and CoverService writes and undoes them from the board. Both import these
 * helpers; neither is a Nest provider, so CoverModule can import
 * CalendarModule without a cycle.
 *
 * "cover" here is vikarie cover, never the timplan's Täckning (coverage):
 * nothing named coverage is touched.
 */

/** The note "självstudier under tillsyn" writes, as publish writes its own constant notes. */
export const SUPERVISED_STUDY_NOTE = 'Självstudier under tillsyn';

export const SUBSTITUTE_IS_ABSENT = 'SUBSTITUTE_IS_ABSENT';
export const SUBSTITUTE_ON_LESSON = 'SUBSTITUTE_ON_LESSON';
export const SUBSTITUTE_HAS_LESSON = 'SUBSTITUTE_HAS_LESSON';
export const REPLACED_TEACHER_NOT_ON_LESSON = 'REPLACED_TEACHER_NOT_ON_LESSON';

export interface RemovedTeacher {
  teacherId: string;
  role: TeacherAssignmentRole;
  /** They stood in the role their lesson gave them: an undo gives that place to whoever has the role then (held-undo.ts). Left out: they were given for the day, or the decision is older than the mark. */
  own?: true;
}

/** The entries of those who stood in the role their lesson gives them, marked. `lesson` is what the pass kept if it had stopped following, else the lesson as published for its date. */
export function markOwn(removed: readonly RemovedTeacher[], lesson: LessonTeachers | null): RemovedTeacher[] {
  if (!lesson) return [...removed];
  const co = coTeacherOf(lesson) ?? null;
  return removed.map((row) => ((row.role === 'LEAD' && row.teacherId === lesson.teacherId) || (row.role === 'ASSISTANT' && row.teacherId === co) ? { ...row, own: true } : row));
}

/** A notice to send once the transaction has committed (never inside it). */
export interface PendingNotice {
  kind: 'COVER' | 'WITHDRAWN';
  userId: string;
  lessonId: string;
}

export interface DecisionRow {
  id: string;
  absenceId: string;
  calendarLessonId: string;
  absentTeacherId: string;
  removedTeachers: RemovedTeacher[];
  decision: CoverDecisionKind;
  substituteId: string | null;
  previousNote: string | null;
  decidedAt: Date;
}

const ROLES: readonly TeacherAssignmentRole[] = ['LEAD', 'ASSISTANT', 'SUBSTITUTE'];

/** The jsonb column back as the list it is; anything else is read as nothing. */
export function parseRemoved(value: unknown): RemovedTeacher[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const row = entry as { teacherId?: unknown; role?: unknown; own?: unknown };
    return typeof row?.teacherId === 'string' && ROLES.includes(row.role as TeacherAssignmentRole)
      ? [{ teacherId: row.teacherId, role: row.role as TeacherAssignmentRole, ...(row.own === true ? { own: true as const } : {}) }]
      : [];
  });
}

/** removedTeachers, deduplicated by person, in a stable order. */
export function mergeRemoved(...lists: RemovedTeacher[][]): RemovedTeacher[] {
  const byTeacher = new Map<string, RemovedTeacher>();
  for (const list of lists) for (const entry of list) if (!byTeacher.has(entry.teacherId)) byTeacher.set(entry.teacherId, entry);
  return [...byTeacher.values()];
}

const DECISION_SELECT = {
  id: true,
  absenceId: true,
  calendarLessonId: true,
  absentTeacherId: true,
  removedTeachers: true,
  decision: true,
  substituteId: true,
  previousNote: true,
  decidedAt: true,
} as const;

function toRow(row: {
  id: string;
  absenceId: string;
  calendarLessonId: string;
  absentTeacherId: string;
  removedTeachers: unknown;
  decision: CoverDecisionKind;
  substituteId: string | null;
  previousNote: string | null;
  decidedAt: Date;
}): DecisionRow {
  return { ...row, removedTeachers: parseRemoved(row.removedTeachers) };
}

/** Every decision on the lessons, oldest first (the undo order). */
export async function decisionsOn(tx: PrismaClient, lessonIds: readonly string[]): Promise<DecisionRow[]> {
  if (lessonIds.length === 0) return [];
  const rows =
    (await tx.teacherAbsenceCover.findMany({
      where: { calendarLessonId: { in: [...lessonIds] } },
      select: DECISION_SELECT,
      orderBy: [{ decidedAt: 'asc' }, { id: 'asc' }],
    })) ?? [];
  return rows.filter((row) => row?.id).map(toRow);
}

/** One person a decision keeps off a lesson. */
export interface KeptOff {
  decision: CoverDecisionKind;
  /** The lesson had a teacher, any, when this was read. */
  staffed: boolean;
}

/** The rows a write of several lessons holds, and what was read of the decisions on them. */
const TOGETHER = new WeakMap<object, { rows: ReadonlySet<string>; read?: Promise<ReadonlyMap<string, ReadonlyMap<string, KeptOff>>> }>();

/**
 * The rows a write of several lessons has just held (holdRowsOfLessons, holdRowsForCarry): the decisions on them are read once, together, when the first lesson asks, and
 * not once for each lesson, which a mass edit's budget of statements has no room for. Read with the rows held, so a decision made meanwhile is read or comes after the
 * write; and before any of their teachers are written, so 'not on the lesson' means what it did before the transaction.
 */
export function askKeptOffOnce(tx: object, heldRowIds: readonly string[]): void {
  if (heldRowIds.length > 0) TOGETHER.set(tx, { rows: new Set(heldRowIds) });
}

/**
 * Who the decisions have taken off each of these lessons for their own absence: a decision's `absentTeacherId`, where that person is not on the lesson now (nobody
 * else: a vikarie a later decision replaced is not kept off, and somebody put back on by hand is not either). Every path that lets a row follow the grundschema
 * reads it before it writes and does not put them back (teacherFollow). One statement, whatever the number of lessons, and none for none; a write of several lessons
 * asks it once for all of them (askKeptOffOnce).
 */
export async function keptOffRows(tx: PrismaClient, lessonIds: readonly string[]): Promise<ReadonlyMap<string, ReadonlyMap<string, KeptOff>>> {
  const together = TOGETHER.get(tx);
  if (!together || !lessonIds.every((id) => together.rows.has(id))) return readKeptOff(tx, lessonIds);
  together.read ??= readKeptOff(tx, [...together.rows]);
  const all = await together.read;
  return new Map(lessonIds.flatMap((id) => (all.has(id) ? [[id, all.get(id)!] as const] : [])));
}

async function readKeptOff(tx: PrismaClient, lessonIds: readonly string[]): Promise<ReadonlyMap<string, ReadonlyMap<string, KeptOff>>> {
  const kept = new Map<string, Map<string, KeptOff>>();
  if (lessonIds.length === 0) return kept;
  const rows =
    (await tx.$queryRaw<Array<{ lessonId: string; teacherId: string; decision: CoverDecisionKind; staffed: boolean }>>(Prisma.sql`
      SELECT d."calendarLessonId" AS "lessonId", d."absentTeacherId" AS "teacherId", d."decision",
             EXISTS (SELECT 1 FROM "CalendarLessonTeachers" x WHERE x."calendarLessonId" = d."calendarLessonId") AS "staffed"
        FROM "TeacherAbsenceCovers" d
       WHERE d."calendarLessonId" = ANY(${[...lessonIds]}::uuid[])
         AND NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" x WHERE x."calendarLessonId" = d."calendarLessonId" AND x."teacherId" = d."absentTeacherId")
    `)) ?? [];
  for (const row of rows) {
    const onLesson = kept.get(row.lessonId) ?? new Map<string, KeptOff>();
    onLesson.set(row.teacherId, { decision: row.decision, staffed: row.staffed });
    kept.set(row.lessonId, onLesson);
  }
  return kept;
}

/**
 * The lesson's teachers a decision's entries are judged by (markOwn): what the pass kept if it has stopped following its lesson (held-passes.ts), else the lesson as published for its
 * date. Asked once the pass has kept them. The same statements for one pass as for a day's.
 */
export async function teachersToMarkBy(tx: PrismaClient, lessonIds: readonly string[]): Promise<ReadonlyMap<string, LessonTeachers | null>> {
  if (lessonIds.length === 0) return new Map();
  const rows =
    (await tx.$queryRaw<
      Array<{ id: string; schoolId: string; date: Date; masterLessonId: string | null; academicYearId: string; kept: unknown }>
    >(Prisma.sql`
      SELECT c."id", c."schoolId", c."date", c."masterLessonId", g."academicYearId", c."teachersWhenLeft" AS "kept"
        FROM "CalendarLessons" c
        JOIN "StudentGroups" g ON g."id" = c."studentGroupId"
       WHERE c."id" = ANY(${[...lessonIds]}::uuid[])
    `)) ?? [];
  const out = new Map<string, LessonTeachers | null>(rows.map((row) => [row.id, keptTeachersOf(row.kept)]));
  const unkept = rows.filter((row) => !out.get(row.id));
  if (unkept.length > 0) for (const [id, lesson] of await lessonTeachersNow(tx, unkept)) out.set(id, lesson);
  return out;
}

/**
 * Writes the decision for (absence, lesson): a new row, or the stale one
 * replaced in place (UNIQUE (absenceId, calendarLessonId)) with the rows it
 * already removed kept, so an undo still puts them back.
 */
export async function writeDecision(
  tx: PrismaClient,
  args: {
    schoolId: string;
    absenceId: string;
    lessonId: string;
    absentTeacherId: string;
    decision: CoverDecisionKind;
    removed: RemovedTeacher[];
    substituteId: string | null;
    previousNote?: string | null;
    decidedByUserId: string | null;
    existing: DecisionRow | undefined;
  },
): Promise<void> {
  const marked = args.removed.length === 0 ? args.removed : markOwn(args.removed, (await teachersToMarkBy(tx, [args.lessonId])).get(args.lessonId) ?? null);
  const removedTeachers = mergeRemoved(args.existing?.removedTeachers ?? [], marked) as unknown as Prisma.InputJsonValue;
  if (args.existing) {
    await tx.teacherAbsenceCover.update({
      where: { id: args.existing.id },
      data: {
        decision: args.decision,
        removedTeachers,
        substituteId: args.substituteId,
        previousNote: args.decision === 'SUPERVISED_STUDY' ? (args.previousNote ?? null) : null,
        decidedByUserId: args.decidedByUserId,
        decidedAt: new Date(),
      },
    });
    return;
  }
  await tx.teacherAbsenceCover.create({
    data: {
      schoolId: args.schoolId,
      absenceId: args.absenceId,
      calendarLessonId: args.lessonId,
      absentTeacherId: args.absentTeacherId,
      decision: args.decision,
      removedTeachers,
      substituteId: args.substituteId,
      previousNote: args.decision === 'SUPERVISED_STUDY' ? (args.previousNote ?? null) : null,
      decidedByUserId: args.decidedByUserId,
    },
  });
}

/**
 * THE ROWS A REMOVAL LOCKS FIRST, locked before a write of decisions touches anything else (U14). Removing a person locks their Users row, then cascades: their
 * absences, what hangs on them (the decisions, the lines of the questions to colleagues) and last their lesson rows. A write of decisions went the other way: it closed
 * the questions on the lessons it decided (which takes the lines of an absence), took the absent teacher off the lesson and only then, at the decision's insert, asked
 * for the absence. Removing the absent teacher while the day was written was a deadlock (40P01), and the removal was the one ended. FOR KEY SHARE, which nothing but a
 * delete (or a change of a key) waits for: the removal waits at its first step, holding nothing the write needs, and a withdrawal (an update) is not held up.
 *
 * The rows: the absences the request names and every active one over the time of its lessons (another absent teacher of a lesson leaves with the decision too), the
 * people first. Read under the caller's claims: every writer of decisions is an administrator (a colleague's yes is written as the sender), and the rows are theirs to lock.
 */
export async function lockAbsent(
  tx: PrismaClient,
  lessonIds: readonly string[],
  absenceIds: readonly string[] = [],
  /** The people the write will take the per-person cover lock of later (the vikarie put in, those an undo puts back): taken here with the absent people's, in one id order. */
  alongside: readonly string[] = [],
): Promise<void> {
  const lessons = [...new Set(lessonIds)];
  const absences = [...new Set(absenceIds)];
  const others = [...new Set(alongside)];
  const held = Prisma.sql`SELECT a."id", a."userId" FROM "TeacherAbsences" a
    WHERE a."id" = ANY(${absences}::uuid[])
       OR (a."status" = 'ACTIVE' AND EXISTS (SELECT 1 FROM "CalendarLessons" l WHERE l."id" = ANY(${lessons}::uuid[]) AND a."startsAt" < l."endsAt" AND a."endsAt" > l."startsAt"))`;
  // THE PER-PERSON COVER LOCK of every one of them (the absent, and `alongside`) before any row of theirs, in one statement in id order (uuid order, not text): users.remove, the
  // absences' own writes and a decision's restore all take it before the person's row, and a removal that holds it while it waits for the row must not meet a write that holds the
  // row while it waits for the lock. One batch for both kinds, so that two writers that each take a person the other holds queue on the first of them.
  const locked = await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended('cover-teacher:' || u."id"::text, 0))
    FROM (SELECT held."userId" AS "id" FROM (${held}) AS held UNION SELECT v FROM unnest(${others}::uuid[]) AS v ORDER BY 1) AS u`);
  if (locked === 0) return;
  const people = await tx.$executeRaw(Prisma.sql`SELECT 1 FROM "Users" WHERE "id" IN (SELECT held."userId" FROM (${held}) AS held) ORDER BY "id" FOR KEY SHARE`);
  if (people === 0) return;
  await tx.$executeRaw(Prisma.sql`SELECT 1 FROM "TeacherAbsences" WHERE "id" IN (SELECT held."id" FROM (${held}) AS held) ORDER BY "id" FOR KEY SHARE`);
}

/**
 * The row lock of each lesson, in id order (two writers taking several never
 * deadlock on each other). $executeRaw, not $queryRaw: nothing is read back.
 */
export async function lockLessons(tx: PrismaClient, lessonIds: readonly string[]): Promise<void> {
  for (const id of [...new Set(lessonIds)].sort()) {
    await tx.$executeRaw(Prisma.sql`SELECT 1 FROM "CalendarLessons" WHERE "id" = ${id}::uuid FOR UPDATE`);
  }
}

/**
 * THE PER-TEACHER COVER LOCK, in sorted id order: every write that puts a
 * person on a lesson (an assignment, a restore) or registers their absence
 * takes it for that person, after the lesson locks. Two admins putting one
 * substitute on two lessons at 10:00 then serialise, and the second's clash
 * check — a statement that starts after the first has committed — sees the
 * first's row; an absence registered meanwhile is seen the same way.
 */
export async function lockTeachers(tx: PrismaClient, teacherIds: readonly string[]): Promise<void> {
  for (const id of [...new Set(teacherIds)].sort()) {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended('cover-teacher:' || ${id}, 0))`);
  }
}

/** lockLessons' rows in one statement, locked in the same order (a day's apply). */
export async function lockLessonsTogether(tx: PrismaClient, lessonIds: readonly string[]): Promise<void> {
  const ids = [...new Set(lessonIds)].sort();
  if (ids.length === 0) return;
  await tx.$executeRaw(Prisma.sql`SELECT 1 FROM "CalendarLessons" WHERE "id" = ANY(${ids}::uuid[]) ORDER BY "id" FOR UPDATE`);
}

/** lockTeachers' locks in one statement, taken in the same order: unnest gives the sorted list row by row. */
export async function lockTeachersTogether(tx: PrismaClient, teacherIds: readonly string[]): Promise<void> {
  const ids = [...new Set(teacherIds)].sort();
  if (ids.length === 0) return;
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended('cover-teacher:' || v."id", 0)) FROM unnest(${ids}::text[]) AS v("id")`,
  );
}

/** One day's apply serialises with itself (the proposal's basis is the day's). */
export async function lockCoverDay(tx: PrismaClient, schoolId: string, date: string): Promise<void> {
  await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended('cover:' || ${schoolId} || ':' || ${date}, 0))`);
}

export function substituteIsAbsent(): ConflictException {
  return new ConflictException({
    message: 'Vikarien är själv frånvarande då.',
    code: SUBSTITUTE_IS_ABSENT,
  });
}
