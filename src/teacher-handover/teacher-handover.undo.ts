import type { PrismaClient } from '@prisma/client';
import { addFollow, followsNothing, NOBODY_AWAY, teacherFollow, writeCollectedTeachers, type LessonTeachers, type TeacherWrites } from '../calendar/lesson-teacher-rows';
import { reconcilableLessons } from '../calendar/propagate-template';
import { tellFamilies, type ToldLesson } from '../calendar/restore-calendar';
import { judgeTeacherChanges, type TeacherChange } from '../calendar/teacher-change-judge';
import type { LessonShare } from '../common/lesson-shares';
import { TEACHER_HANDOVER_PERSON_GONE } from '../common/problems';
import { keptOffRows } from '../cover/cover-decisions';
import { lockApplyYearKey } from '../optimization/regeneration-lock';
import { rememberLessonTeachers, setKeptTeachers, type KeptChange } from '../publication/held-passes';
import { carryPlacementTeachers, type PostTeachersChange } from '../requirement-placements/placement-teachers';
import { clearShares, insertShares, lockPostsForShares, SHARE_SELECT } from '../resources/requirement-shares';
import { takeBackReleasesAfterHandChange } from '../staffing/engine-release-handover';
import { lockEmploymentsOf } from '../staffing/staffing-enforcement';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { handoverPost } from './handover-plan';
import { rowRolesOf, sameRoles, type RowRole, type RowRoles } from './teacher-handover.rows';
import { advance, enterStep, holdRows, placeOf, ROW_SELECT, StepRefused, writeItems, writeRowRoles, type HandoverRun, type ItemWrite } from './teacher-handover.run';
import { stepRef, type StepDeps, type StepOutcome } from './teacher-handover.step';
import { undoRest } from './teacher-handover.rest-write';
import { putBackPlacements, type TakenPlacements } from './teacher-handover.placements';

/*
 * ONE STEP BACK, in one transaction, the steps in reverse order under the same locks: what a step wrote is put back where it still stands as the step left it, and what
 * somebody has changed since is left and said. A lesson held (begun, or with a register) stays the successor's: it was theirs.
 */

interface LessonItemWrote {
  g: number;
  cut: string | null;
  gen: boolean;
  /** It was locked when the step read it: a lesson laid by Generera and locked is given back locked and Generera's. */
  lk?: boolean;
  /** Where the lesson stood when the step read it (placeOf). */
  at: string | null;
  b: LessonRoles | null;
  a: LessonRoles | null;
  /** The förläggning the cut took away (teacher-handover.placements.ts). */
  fp?: boolean;
  pl?: TakenPlacements['pl'];
  bpl?: TakenPlacements['bpl'];
  u?: boolean;
}

interface LessonRoles {
  from: 'LEAD' | 'CO' | null;
  to: 'LEAD' | 'CO' | null;
}

interface RowItemWrote {
  g: number;
  b: RowRoles;
  a: RowRoles;
  /** Where the two stood in what the locked pass kept of its lesson, when the step moved it. */
  k?: LessonRoles;
  u?: boolean;
}

const asDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
const clock = (value: Date): string => value.toISOString().slice(11, 16);

/** Both teachers still exist: a change cannot be put back on a person the school has removed. The successor may no longer be active. */
async function checkPeople(tx: PrismaClient, run: HandoverRun): Promise<void> {
  const rows = await tx.user.findMany({ where: { id: { in: [run.fromId, run.toId] } }, select: { id: true } });
  if (!rows.some((row) => row.id === run.fromId)) throw new StepRefused(TEACHER_HANDOVER_PERSON_GONE, { who: 'FROM' });
  if (!rows.some((row) => row.id === run.toId)) throw new StepRefused(TEACHER_HANDOVER_PERSON_GONE, { who: 'TO' });
}

/** What is left as it is, and why. */
const left = (refId: string, reason: string, g: number): ItemWrite => ({ kind: 'UNDO_LEFT', refId, wrote: { g }, reason });

/** The step's items are marked as put back, so that *Fortsätt* takes the ones that are not. */
async function markUndone(tx: PrismaClient, run: HandoverRun, g: number): Promise<void> {
  await tx.$executeRaw`
    UPDATE "TeacherHandoverItems" SET "wrote" = "wrote" || '{"u": true}'::jsonb
     WHERE "handoverId" = ${run.runId}::uuid AND ("wrote"->>'g')::int = ${g} AND "kind" <> 'UNDO_LEFT'`;
}

/** The steps that are written and not yet put back, the latest first. */
export async function stepsToUndo(tx: PrismaClient, runId: string): Promise<number[]> {
  const items = await tx.teacherHandoverItem.findMany({ where: { handoverId: runId, kind: { in: ['GROUP', 'HAND', 'REST'] } }, select: { wrote: true } });
  return items
    .map((item) => item.wrote as { g?: number; u?: boolean })
    .filter((wrote) => wrote.u !== true && typeof wrote.g === 'number')
    .map((wrote) => wrote.g!)
    .sort((a, b) => b - a);
}

export async function undoStep(tx: PrismaClient, deps: StepDeps, run: HandoverRun, g: number): Promise<StepOutcome> {
  const mode = await enterStep(tx, run);
  await checkPeople(tx, run);
  const items: ItemWrite[] = [];
  const told = new Set(run.told);
  const group = run.selection.groups[g];
  // The last step's things are its own; it wrote no posts, rows or lessons, so what follows finds none for it.
  if (stepRef(run, g).kind === 'REST') await undoRest(tx, deps, run, g, items);
  if (group && group.posts.length > 0) await undoPosts(tx, run, g, group.posts, items);
  const reached = await undoRows(tx, run, g, items);
  const { restored, followed } = await undoLessons(tx, deps, run, g, items);
  if (mode === 'DIRECT') {
    for (const lessonId of await followRows(tx, run, followed)) reached.add(lessonId);
    if (reached.size > 0) {
      await tellFamilies(tx, deps.notifications, run.schoolId, restored.filter((lesson) => reached.has(lesson.id) || (lesson.halfId !== null && reached.has(lesson.halfId))), told);
    }
  }
  await markUndone(tx, run, g);
  await writeItems(tx, run, items);
  await advance(tx, run, -1, 'UNDO');
  return { told };
}

/** After the steps: a post the year split in two since (V2a) carries the history on both halves, under posts no group names. */
export async function undoRemainingPosts(tx: PrismaClient, run: HandoverRun): Promise<void> {
  await enterStep(tx, run);
  await checkPeople(tx, run);
  const records = await tx.teacherHandoverPost.findMany({ where: { handoverId: run.runId }, select: { requirementId: true } });
  const items: ItemWrite[] = [];
  if (records.length > 0) await undoPosts(tx, run, run.selection.groups.length, records.map((record) => record.requirementId), items);
  await writeItems(tx, run, items);
  await advance(tx, run, 0, 'UNDO');
}

// --------------------------------------------------------------------------------------------------------------------- posts

const shareKey = (shares: readonly LessonShare[]): string =>
  JSON.stringify(shares.map((share) => `${share.teacherId ?? ''}|${share.minutes}|${share.lessons}`).sort());

const POST_SELECT = {
  id: true,
  academicYearId: true,
  teacherId: true,
  coTeacherId: true,
  lessonsPerWeek: true,
  minutesPerLesson: true,
  lessonLengths: true,
  recurrence: true,
  blockId: true,
  shares: SHARE_SELECT,
} as const;

/**
 * The posts whose history this run wrote: put back where the post is still what the handover made of it, and then the history row goes with the change, in the same
 * transaction. A post changed by hand since keeps what it has, history and all.
 */
async function undoPosts(tx: PrismaClient, run: HandoverRun, g: number, requirementIds: readonly string[], items: ItemWrite[]): Promise<void> {
  const records = await tx.teacherHandoverPost.findMany({
    where: { handoverId: run.runId, requirementId: { in: [...requirementIds] } },
    select: { id: true, requirementId: true, fromTeacherId: true, toTeacherId: true, beforeTeacherId: true, beforeCoTeacherId: true, shares: { select: { teacherId: true, lessons: true, minutes: true } } },
    orderBy: { requirementId: 'asc' },
  });
  if (records.length === 0) return;
  await lockApplyYearKey(tx, 'staffing-proposal', run.academicYearId);
  await lockEmploymentsOf(tx, run.academicYearId, [run.fromId, run.toId]);
  await lockPostsForShares(tx, records.map((record) => record.requirementId));
  const posts = await tx.teachingRequirement.findMany({ where: { id: { in: records.map((record) => record.requirementId) } }, select: POST_SELECT, orderBy: { id: 'asc' } });
  const changes: PostTeachersChange[] = [];
  const leadChanged: string[] = [];
  for (const record of records) {
    const post = posts.find((row) => row.id === record.requirementId);
    if (!post) continue;
    const before = { teacherId: record.beforeTeacherId, coTeacherId: record.beforeCoTeacherId, shares: record.shares };
    const made = handoverPost(before, record.fromTeacherId ?? run.fromId, record.toTeacherId ?? run.toId);
    if (made.teacherId !== post.teacherId || made.coTeacherId !== post.coTeacherId || shareKey(made.shares) !== shareKey(post.shares)) {
      items.push(left(record.requirementId, 'POST_CHANGED', g));
      continue;
    }
    const rewritten = shareKey(before.shares) !== shareKey(post.shares);
    if (rewritten) await clearShares(tx, post.id);
    await tx.teachingRequirement.update({ where: { id: post.id }, data: { teacherId: before.teacherId, coTeacherId: before.coTeacherId }, select: { id: true } });
    if (rewritten) await insertShares(tx, run.schoolId, post.id, before.shares);
    if (before.teacherId !== post.teacherId) leadChanged.push(post.id);
    const shape = {
      lessonsPerWeek: post.lessonsPerWeek,
      minutesPerLesson: post.minutesPerLesson,
      lessonLengths: post.lessonLengths,
      recurrence: post.recurrence,
      blockId: post.blockId,
    };
    changes.push({
      requirementId: post.id,
      before: { ...shape, teacherId: post.teacherId, shares: post.shares },
      after: { ...shape, teacherId: before.teacherId, shares: before.shares },
    });
    await tx.teacherHandoverPost.delete({ where: { id: record.id } });
  }
  await takeBackReleasesAfterHandChange(tx, { schoolId: run.schoolId, academicYearId: run.academicYearId, actorId: run.user.userId ?? null, requirementIds: leadChanged });
  await carryPlacementTeachers(tx, changes);
}

// --------------------------------------------------------------------------------------------------------------------- dated rows

/**
 * Whether somebody else has since got a place that putting the row back would give one of the two: the lead or the second teacher's place where the run emptied it of
 * both and the lesson's teachers have changed, or a vikarie on a row the run left with neither of them (the successor was away that day). The row is theirs now: putting
 * the two back beside them would give it two leads, or two second teachers. A place one of the two still holds is not emptied: whoever stands beside them there
 * was put there by hand and stays.
 */
function takenByAnother(teachers: ReadonlyArray<{ teacherId: string; role: RowRole }>, wrote: RowItemWrote, run: Pick<HandoverRun, 'fromId' | 'toId'>): boolean {
  const emptied = [wrote.b.from, wrote.b.to].filter((role) => role === 'LEAD' || role === 'ASSISTANT').filter((role) => role !== wrote.a.from && role !== wrote.a.to);
  const leftEmpty = wrote.a.from === null && wrote.a.to === null;
  return teachers.some(
    (teacher) => teacher.teacherId !== run.fromId && teacher.teacherId !== run.toId && (teacher.role === 'SUBSTITUTE' ? leftEmpty : emptied.includes(teacher.role)),
  );
}

/** The rows the step wrote, put back where they still are as it left them and are not held. Returns the lessons of the grundschema whose rows were put back. */
async function undoRows(tx: PrismaClient, run: HandoverRun, g: number, items: ItemWrite[]): Promise<Set<string>> {
  const written = (await tx.teacherHandoverItem.findMany({ where: { handoverId: run.runId, kind: 'CALENDAR_ROW' }, select: { refId: true, wrote: true } }))
    .map((item) => ({ id: item.refId, wrote: item.wrote as unknown as RowItemWrote }))
    .filter((item) => item.wrote.g === g && item.wrote.u !== true);
  const reached = new Set<string>();
  if (written.length === 0) return reached;
  const ids = written.map((item) => item.id);
  await holdRows(tx, ids);
  const rows = new Map((await tx.calendarLesson.findMany({ where: { id: { in: ids } }, select: ROW_SELECT })).map((row) => [row.id, row]));
  const now = new Date();
  const back: { id: string; roles: RowRoles; k?: LessonRoles }[] = [];
  for (const item of written) {
    const row = rows.get(item.id);
    if (!row) continue;
    if (row.startsAt <= now || row._count.attendanceRecords > 0) items.push(left(row.id, 'HELD', g));
    else if (!sameRoles(rowRolesOf(row.teachers, run.fromId, run.toId), item.wrote.a)) items.push(left(row.id, 'ROW_CHANGED', g));
    else if (takenByAnother(row.teachers, item.wrote, run)) items.push(left(row.id, 'ROW_CHANGED', g));
    else {
      back.push({ id: row.id, roles: item.wrote.b, ...(item.wrote.k ? { k: item.wrote.k } : {}) });
      if (row.masterLessonId !== null) reached.add(row.masterLessonId);
    }
  }
  // A vikarie put back where the step made them ordinary locks the pass again: it keeps what its lesson has now, and that is then moved back with the rest (held-passes.ts).
  await rememberLessonTeachers(tx, back.filter((row) => row.roles.to === 'SUBSTITUTE').map((row) => row.id));
  await writeRowRoles(tx, run, back);
  await setKeptTeachers(tx, keptPutBack(back, run));
  return reached;
}

/** What the locked passes among those put back keep again: the leaver and the successor where each stood in it before the step; a place neither stood in is left as it is. */
export function keptPutBack(back: ReadonlyArray<{ id: string; k?: LessonRoles }>, run: Pick<HandoverRun, 'fromId' | 'toId'>): KeptChange[] {
  return back.flatMap(({ id, k }) => {
    if (!k) return [];
    const person = (place: 'LEAD' | 'CO') => (k.from === place ? run.fromId : k.to === place ? run.toId : undefined);
    return [{ id, lead: person('LEAD'), co: person('CO') }];
  });
}

// --------------------------------------------------------------------------------------------------------------------- Direkt, after a publication

/** A lesson whose teachers were put back: what it had as the run left it, and what it has now. */
type Followed = ReadonlyMap<string, { before: LessonTeachers; after: LessonTeachers }>;

/**
 * A publication writes the successor on rows the run never wrote (a run made in Utkast writes none of its own). Undone in Direkt there is no publication to take them back, so
 * the rows that still have the successor follow the lesson, by the rule a change of teacher has (teacherFollow: a row a vikarie holds is left, another given for the day
 * stays). Only where the year has been published since the run: before that, a row with the successor that the run did not write was a decision about that day. A row the run
 * did write is put back, or said as changed, by its own item. Answers the lessons whose rows changed.
 */
async function followRows(tx: PrismaClient, run: HandoverRun, followed: Followed): Promise<Set<string>> {
  const reached = new Set<string>();
  if (followed.size === 0) return reached;
  const { createdAt } = await tx.teacherHandover.findUniqueOrThrow({ where: { id: run.runId }, select: { createdAt: true } });
  const published = await tx.timetablePublication.count({ where: { academicYearId: run.academicYearId, outcome: 'PUBLISHED', kind: { not: 'REFILL' }, publishedAt: { gt: createdAt } } });
  if (published === 0) return reached;
  const where = { ...reconcilableLessons([...followed.keys()]), teachers: { some: { teacherId: run.toId, role: { not: 'SUBSTITUTE' as const } } } };
  const found = (await tx.calendarLesson.findMany({ where, select: { id: true } })).map((row) => row.id);
  if (found.length === 0) return reached;
  await holdRows(tx, found);
  // The rows the run wrote have their own items, and the rows the successor stood on before a step wrote (ROW_HAD) were theirs without the handover.
  const theirs = new Set((await tx.teacherHandoverItem.findMany({ where: { handoverId: run.runId, kind: { in: ['CALENDAR_ROW', 'ROW_HAD'] }, refId: { in: found } }, select: { refId: true } })).map((item) => item.refId));
  const rows = await tx.calendarLesson.findMany({ where: { ...where, id: { in: found.filter((id) => !theirs.has(id)) } }, select: { id: true, masterLessonId: true, teachers: { select: { teacherId: true, role: true } } } });
  // Who a day's decision keeps off a row is not put back on it (teacherFollow): the leaving teacher's absence, or anybody else's.
  const keptOff = await keptOffRows(tx, rows.map((row) => row.id));
  const writes: TeacherWrites = { rewrite: [], create: [] };
  for (const row of rows) {
    const change = followed.get(row.masterLessonId!)!;
    const follow = teacherFollow(row.teachers, change.before, change.after, keptOff.get(row.id) ?? NOBODY_AWAY);
    if (followsNothing(follow)) continue;
    addFollow(writes, row.id, follow);
    reached.add(row.masterLessonId!);
  }
  await writeCollectedTeachers(tx, run.schoolId, writes);
  return reached;
}

// --------------------------------------------------------------------------------------------------------------------- lessons

type Restored = ToldLesson & { halfId: string | null };

const LESSON_SELECT = {
  id: true,
  academicYearId: true,
  teacherId: true,
  coTeacherId: true,
  studentGroupId: true,
  subjectId: true,
  dayOfWeek: true,
  startTime: true,
  endTime: true,
  recurrence: true,
  startDate: true,
  endDate: true,
  isLocked: true,
  isParked: true,
  isGenerated: true,
  roomId: true,
  subject: { select: { name: true } },
  studentGroup: { select: { name: true, gradeLevel: true } },
  extraGroups: { select: { studentGroupId: true } },
  participants: { select: { studentId: true } },
} as const;

/** Who a person's place makes the lead and the co-teacher of: what the items' roles say, over whoever else is on the lesson. */
export function teachersFromRoles(
  current: { teacherId: string | null; coTeacherId: string | null },
  roles: LessonRoles,
  fromId: string,
  toId: string,
): { teacherId: string | null; coTeacherId: string | null } {
  const other = (id: string | null): string | null => (id === fromId || id === toId ? null : id);
  return {
    teacherId: roles.from === 'LEAD' ? fromId : roles.to === 'LEAD' ? toId : other(current.teacherId),
    coTeacherId: roles.from === 'CO' ? fromId : roles.to === 'CO' ? toId : other(current.coTeacherId),
  };
}

/**
 * A block's card is Generera's whole or the school's whole: Generera refuses a block with some of its lessons kept and some to place. Where one lesson of a card that the handover
 * took from Generera is not given back (moved or given another room since, its förläggning kept away), the others of the card stay the school's with it. A card is named by its
 * block and by where it stood when the run read it (`at`, without the room).
 */
async function keepCardsWhole(
  tx: PrismaClient,
  run: HandoverRun,
  written: ReadonlyArray<{ id: string; wrote: LessonItemWrote }>,
  rows: ReadonlyMap<string, { studentGroupId: string; subjectId: string }>,
  given: ReadonlySet<string>,
): Promise<void> {
  if (given.size === 0) return;
  // A lesson that is gone is on no card any more.
  const kept = written.filter((item) => item.wrote.gen && !given.has(item.id) && rows.has(item.id));
  if (kept.length === 0) return;
  const posts = await tx.teachingRequirement.findMany({
    where: { academicYearId: run.academicYearId, blockId: { not: null } },
    select: { studentGroupId: true, subjectId: true, blockId: true },
  });
  const blockOf = new Map(posts.map((post) => [`${post.studentGroupId}|${post.subjectId}`, post.blockId!]));
  const cardOf = (item: { id: string; wrote: LessonItemWrote }): string | null => {
    const row = rows.get(item.id);
    const block = row && blockOf.get(`${row.studentGroupId}|${row.subjectId}`);
    if (!block || item.wrote.at === null) return null;
    const [day, start, end, , recurrence] = item.wrote.at.split('|');
    return [block, day, start, end, recurrence].join('|');
  };
  const held = new Set(kept.flatMap((item) => cardOf(item) ?? []));
  const withdrawn = written.filter((item) => given.has(item.id) && held.has(cardOf(item) ?? '')).map((item) => item.id);
  if (withdrawn.length > 0) await tx.masterLesson.updateMany({ where: { id: { in: withdrawn } }, data: { isGenerated: false } });
}

const rolesNow = (lesson: { teacherId: string | null; coTeacherId: string | null }, fromId: string, toId: string): LessonRoles => ({
  from: lesson.teacherId === fromId ? 'LEAD' : lesson.coTeacherId === fromId ? 'CO' : null,
  to: lesson.teacherId === toId ? 'LEAD' : lesson.coTeacherId === toId ? 'CO' : null,
});

async function undoLessons(tx: PrismaClient, deps: StepDeps, run: HandoverRun, g: number, items: ItemWrite[]): Promise<{ restored: Restored[]; followed: Followed }> {
  const written = (await tx.teacherHandoverItem.findMany({ where: { handoverId: run.runId, kind: 'LESSON' }, select: { refId: true, newRefId: true, wrote: true }, orderBy: { refId: 'asc' } }))
    .map((item) => ({ id: item.refId, halfId: item.newRefId, wrote: item.wrote as unknown as LessonItemWrote }))
    .filter((item) => item.wrote.g === g && item.wrote.u !== true);
  const followed = new Map<string, { before: LessonTeachers; after: LessonTeachers }>();
  if (written.length === 0) return { restored: [], followed };
  const ids = written.flatMap((item) => [item.id, ...(item.halfId === null ? [] : [item.halfId])]);
  const year = await tx.academicYear.findUniqueOrThrow({ where: { id: run.academicYearId }, select: { startDate: true, endDate: true } });
  await tx.$queryRaw`SELECT "id" FROM "MasterLessons" WHERE "id" = ANY(${ids}::uuid[]) ORDER BY "id" FOR NO KEY UPDATE`;
  const rows = new Map((await tx.masterLesson.findMany({ where: { id: { in: ids } }, select: LESSON_SELECT })).map((row) => [row.id, row]));

  // ---------------------------------------------------------------- the teachers, judged as any change of teacher
  const changes: TeacherChange[] = [];
  const pending: { id: string; next: { teacherId: string | null; coTeacherId: string | null }; refId: string }[] = [];
  for (const item of written) {
    const target = item.halfId ?? item.id;
    if (!item.wrote.a || !item.wrote.b) continue;
    const row = rows.get(target);
    if (!row) {
      items.push(left(target, 'LESSON_GONE', g));
      continue;
    }
    const now = rolesNow(row, run.fromId, run.toId);
    if (now.from !== item.wrote.a.from || now.to !== item.wrote.a.to) {
      items.push(left(target, 'LESSON_CHANGED', g));
      continue;
    }
    const next = teachersFromRoles(row, item.wrote.b, run.fromId, run.toId);
    changes.push({ lesson: row, ...next, from: item.wrote.cut === null ? null : asDate(item.wrote.cut), ...(row.isParked ? { parked: true } : {}) });
    pending.push({ id: target, next, refId: item.id });
  }
  const basis = await rostersOfYear(tx, run.user, run.academicYearId);
  const verdicts = await judgeTeacherChanges(
    tx,
    deps.lessons,
    {
      academicYearId: run.academicYearId,
      schoolId: run.schoolId,
      basis,
      year: { startDate: year.startDate.toISOString().slice(0, 10), endDate: year.endDate.toISOString().slice(0, 10) },
    },
    changes,
    { forWrite: true },
  );
  const restoredTeachers = new Set<string>();
  for (const [index, change] of pending.entries()) {
    const verdict = verdicts[index]!;
    if (!verdict.ok) {
      items.push(left(change.id, verdict.obstacles[0]?.kind ?? 'CLASH', g));
      continue;
    }
    await deps.lessons.updateIn(tx, change.id, { teacherId: change.next.teacherId, coTeacherId: change.next.coTeacherId, propagate: false }, run.user, undefined, { judged: true });
    restoredTeachers.add(change.id);
    const was = rows.get(change.id)!;
    const teachers = { before: { teacherId: was.teacherId, coTeacherId: was.coTeacherId }, after: change.next };
    // Under both ids: where the halves come together the rows of the second move to the first.
    followed.set(change.id, teachers).set(change.refId, teachers);
  }

  // ---------------------------------------------------------------- the halves back together, where nobody has made them differ
  // All pairs at once, then one read of what came out: neither grows with the card (M2).
  const pairs = written.flatMap((item) => (item.halfId !== null && item.wrote.cut !== null && rows.has(item.id) && rows.has(item.halfId) ? [{ firstId: item.id, secondId: item.halfId }] : []));
  const { refused } = pairs.length > 0 ? await deps.splits.mergeManyIn(tx, pairs, run.user) : { refused: new Set<string>() };
  const now = new Map(
    (
      await tx.masterLesson.findMany({
        where: { id: { in: written.map((item) => item.id) } },
        select: { id: true, dayOfWeek: true, startTime: true, endTime: true, recurrence: true, roomId: true, teacherId: true, isLocked: true },
      })
    ).map((row) => [row.id, row]),
  );
  const restored: Restored[] = [];
  const announced: string[] = [...restoredTeachers];
  const placed: { lessonId: string; taken: TakenPlacements; whole: boolean; generated: boolean; leadId: string | null }[] = [];
  /** What Generera laid is Generera's again, where the lesson stands as the handover found it: a lesson moved, locked or given another room or other weeks by hand since stays kept. */
  const laid: string[] = [];
  for (const item of written) {
    const target = item.halfId ?? item.id;
    const row = rows.get(target);
    if (!row) continue;
    let whole = item.wrote.cut === null;
    if (item.halfId !== null && item.wrote.cut !== null && rows.has(item.id)) {
      // The halves differ: they stay as two, and are said.
      if (refused.has(item.halfId)) items.push(left(item.halfId, 'HALVES_DIFFER', g));
      else {
        whole = true;
        announced.push(item.id);
      }
    }
    // A lesson whose teacher was put back, or one the step only cut (a card's sibling).
    const putBack = restoredTeachers.has(target) || item.wrote.a === null;
    const found = now.get(item.id);
    if (item.wrote.fp === true) {
      // Written from its förläggning again only where it comes out whole and where the handover found it. A lesson a förläggning writes has its class alone: one that has got
      // another class or named pupils since is not as it was found, and the next Generera would keep it for them and lay its förläggning beside it.
      const first = rows.get(item.id);
      const alone = !!first && first.extraGroups.length === 0 && first.participants.length === 0;
      const asFound = whole && !!found && putBack && placeOf(found) === item.wrote.at && alone;
      placed.push({ lessonId: item.id, taken: { fp: true, pl: item.wrote.pl, bpl: item.wrote.bpl }, whole: asFound, generated: item.wrote.gen, leadId: found?.teacherId ?? null });
    }
    if (whole && item.wrote.gen && putBack && found && found.isLocked === (item.wrote.lk === true) && placeOf(found) === item.wrote.at) laid.push(item.id);
    if (restoredTeachers.has(target)) {
      restored.push({
        id: item.id,
        halfId: item.halfId,
        subjectId: row.subjectId,
        studentGroupId: row.studentGroupId,
        extraGroupIds: row.extraGroups.map((extra) => extra.studentGroupId),
        studentIds: row.participants.map((participant) => participant.studentId),
        dayOfWeek: row.dayOfWeek,
        startTime: clock(row.startTime),
        endTime: clock(row.endTime),
      });
    }
  }
  if (laid.length > 0) await tx.masterLesson.updateMany({ where: { id: { in: laid } }, data: { isGenerated: true } });
  const without = await putBackPlacements(tx, run, placed);
  for (const lessonId of without) items.push(left(lessonId, 'PLACEMENT_KEPT_AWAY', g));
  const givenBack = [...laid, ...placed.filter((lesson) => lesson.whole && lesson.generated).map((lesson) => lesson.lessonId)].filter((id) => !without.includes(id));
  await keepCardsWhole(tx, run, written, rows, new Set(givenBack));
  if (announced.length > 0) deps.splits.announce(tx, run.schoolId, [...new Set(announced)]);
  return { restored, followed };
}
