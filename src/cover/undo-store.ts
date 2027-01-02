import { NotFoundException } from '@nestjs/common';
import { Prisma, type PrismaClient, type TeacherAssignmentRole } from '@prisma/client';
import { LESSON_FOR_ACTION_SELECT, type LessonActionResult, type LessonForAction } from '../calendar/calendar-lessons.service';
import { coTeacherOf, keptTeachersOf } from '../calendar/lesson-teacher-rows';
import { LESSON_NOT_FOUND } from '../common/problems';
import { publishedTemplates } from '../publication/cancellation-core';
import { forgetKeptTeachers, rememberLessonTeachers, setKeptTeachers, type KeptChange } from '../publication/held-passes';
import { outsideTheLesson, type SlotTemplate } from '../publication/published-templates';
import { decisionsOn, lockTeachers, type DecisionRow } from './cover-decisions';
import type { OpenQuestion, PairReads } from './cover-store';
import { decisionBook } from './decision-book';

export type Taught = { teacherId: string | null; coTeacherId: string | null };

/** Who the grundschema says has a pass's lesson now, what the pass kept of it when it stopped following it, and whether it lies on a date the lesson does not run on. */
export interface UndoFacts {
  now: Taught | null;
  kept: Taught | null;
  outside: boolean;
}

/** What an Ångra reads and writes: one at a time into the transaction (CoverService), or read once for a bulk and written as sets (here). */
export interface UndoIo {
  lesson(lessonId: string): Promise<LessonForAction>;
  decisionsOn(lessonId: string): Promise<DecisionRow[]>;
  teachersNow(lesson: LessonForAction): Promise<UndoFacts>;
  /** Whether a register has been taken on the lesson. */
  attended(lessonId: string): Promise<boolean>;
  /** Of these people, those who are still there. */
  known(userIds: readonly string[]): Promise<Set<string>>;
  lock(userIds: readonly string[]): Promise<void>;
  /** Whether the person teaches another lesson at the same time. */
  clash(lesson: LessonForAction, teacherId: string): Promise<boolean>;
  reinstate(lesson: LessonForAction): Promise<void>;
  setNote(lessonId: string, note: string | null): Promise<void>;
  /** Takes the vikarie off: the SUBSTITUTE row only. */
  removeSubstitute(lessonId: string, teacherId: string): Promise<void>;
  removeTeachers(lessonId: string, teacherIds: readonly string[]): Promise<void>;
  addTeachers(lessonId: string, rows: ReadonlyArray<{ teacherId: string; role: TeacherAssignmentRole }>): Promise<void>;
  rememberTeachers(lessonId: string): Promise<void>;
  forgetTeachers(lessonId: string): Promise<void>;
  keepTeachers(change: KeptChange): Promise<void>;
  openQuestions(absenceId: string, lessonId: string, substituteId: string): Promise<OpenQuestion[]>;
  retarget(decisionIds: readonly string[], substituteId: string): Promise<void>;
  removeDecision(decisionId: string): Promise<void>;
}

export interface UndoStore extends UndoIo {
  /** Writes what the undos made, as sets. Called once, after the last of them. */
  flush(): Promise<void>;
}

/** What a pass's row and its published lesson say of its teachers now (UndoFacts). */
export function undoFacts(
  row: { masterLessonId: string | null; teachersWhenLeft: unknown } | null,
  template: SlotTemplate | null | undefined,
  date: Date,
): UndoFacts {
  const kept = keptTeachersOf(row?.teachersWhenLeft);
  if (!row?.masterLessonId || !template) return { now: null, kept, outside: false };
  const teacherId = template.teacherId ?? null;
  const now = { teacherId, coTeacherId: coTeacherOf({ teacherId, coTeacherId: template.coTeacherId ?? null }) ?? null };
  return { now, kept, outside: outsideTheLesson(template, date) };
}

const HELD = ['SCHEDULED', 'COMPLETED'] as const;

const notRead = (what: string) => new Error(`A bulk undo asked for ${what} it had not read.`);

/**
 * THE STORE OF A BULK Ångra: what the undos read of their lessons, read once for all of them; what they write, kept here so that each sees the ones before it, and written at
 * the end as sets. The rules stay CoverService.undoInTransaction's; only where they read and write is different (as board-store.ts).
 *
 * ONE UNDO PER LESSON. A second decision on a lesson is undone after what the first wrote of the pass's teachers and of what it keeps of them is in the database, so the
 * caller flushes before it and loads a new store (CoverService.bulk). `reinstateInTransaction` and `openQuestions` are the service's own.
 */
export async function loadUndoStore(
  tx: PrismaClient,
  schoolId: string,
  items: ReadonlyArray<{ lessonId: string }>,
  service: {
    reinstate: (lesson: LessonForAction, write: (lessonId: string) => Promise<LessonActionResult>) => Promise<unknown>;
    openQuestions: PairReads['openQuestions'];
  },
): Promise<UndoStore> {
  const lessonIds = [...new Set(items.map((item) => item.lessonId))];
  if (lessonIds.length !== items.length) throw new Error('A bulk undo store holds one undo per lesson.');
  const rows =
    (lessonIds.length === 0
      ? []
      : await tx.calendarLesson.findMany({
          where: { id: { in: lessonIds } },
          select: { ...LESSON_FOR_ACTION_SELECT, masterLessonId: true, movedFromDate: true, teachersWhenLeft: true, studentGroup: { select: { academicYearId: true } } },
        })) ?? [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const book = decisionBook(schoolId, await decisionsOn(tx, lessonIds));
  const decisions = book.on(lessonIds);

  const templates = new Map<string, SlotTemplate | null>();
  const ofYear = new Map<string, typeof rows>();
  for (const row of rows) {
    if (!row.masterLessonId) continue;
    const year = row.studentGroup.academicYearId;
    ofYear.set(year, [...(ofYear.get(year) ?? []), row]);
  }
  for (const [year, of] of ofYear) {
    const found = await publishedTemplates(
      tx,
      schoolId,
      year,
      of.map((row) => ({ id: row.id, date: row.date, movedFromDate: row.movedFromDate, masterLessonId: row.masterLessonId })),
    );
    for (const [id, template] of found) templates.set(id, template);
  }

  const registered = new Set(
    (lessonIds.length === 0
      ? []
      : ((await tx.attendanceRecord.groupBy({ by: ['calendarLessonId'], where: { calendarLessonId: { in: lessonIds } } })) ?? [])
    ).map((row) => row.calendarLessonId),
  );

  const removed = [...new Set(decisions.flatMap((row) => row.removedTeachers.map((teacher) => teacher.teacherId)))];
  const there = new Set(removed.length === 0 ? [] : ((await tx.user.findMany({ where: { id: { in: removed } }, select: { id: true } })) ?? []).map((row) => row.id));

  // Everybody an undo may put on a lesson, and what else each of them teaches over these lessons' hours. The bulk's own lessons are judged as they stand in memory.
  const candidates = new Set<string>(removed);
  for (const row of decisions) {
    candidates.add(row.absentTeacherId);
    if (row.substituteId) candidates.add(row.substituteId);
  }
  for (const row of rows) {
    for (const teacher of row.teachers ?? []) candidates.add(teacher.teacherId);
    const facts = undoFacts(row, templates.get(row.id), row.date);
    for (const taught of [facts.now, facts.kept]) {
      if (taught?.teacherId) candidates.add(taught.teacherId);
      if (taught?.coTeacherId) candidates.add(taught.coTeacherId);
    }
  }
  // Each day's own hours, from its first lesson to its last: the lessons may lie weeks apart, and what is taught between them is nobody's clash.
  const hours = new Map<number, { from: Date; to: Date }>();
  for (const row of rows) {
    const day = row.date.getTime();
    const of = hours.get(day);
    hours.set(day, { from: of && of.from < row.startsAt ? of.from : row.startsAt, to: of && of.to > row.endsAt ? of.to : row.endsAt });
  }
  const elsewhere =
    candidates.size === 0 || rows.length === 0
      ? []
      : ((await tx.calendarLesson.findMany({
          where: {
            schoolId,
            id: { notIn: lessonIds },
            status: { in: [...HELD] },
            OR: [...hours.values()].map(({ from, to }) => ({ startsAt: { lt: to }, endsAt: { gt: from } })),
            teachers: { some: { teacherId: { in: [...candidates] } } },
          },
          select: { id: true, startsAt: true, endsAt: true, teachers: { select: { teacherId: true } } },
        })) ?? []);
  const theirs = new Map<string, Array<{ startsAt: Date; endsAt: Date }>>();
  for (const lesson of elsewhere) {
    for (const { teacherId } of lesson.teachers) {
      const of = theirs.get(teacherId);
      if (of) of.push(lesson);
      else theirs.set(teacherId, [lesson]);
    }
  }

  /** Who has been locked already: the bulk locks everybody its decisions took off before the first item. */
  const locked = new Set(removed);
  const lessonOf = (id: string) => {
    const lesson = byId.get(id);
    if (!lesson) throw new NotFoundException({ message: 'Lesson not found.', code: LESSON_NOT_FOUND });
    return lesson;
  };
  const reinstated: string[] = [];
  const notes = new Map<string, string | null>();
  const remember: string[] = [];
  const forget: string[] = [];
  const kept: KeptChange[] = [];
  const off: Array<{ lessonId: string; teacherId: string }> = [];
  const on: Array<{ lessonId: string; teacherId: string; role: TeacherAssignmentRole }> = [];
  /** Requests to colleagues: those read since the last vikarie was moved, and those a move has closed (the trigger on TeacherAbsenceCovers), none of it written yet. */
  const asked = new Set<string>();
  const closed = new Set<string>();

  const takeOff = (lessonId: string, teacherId: string): void => {
    const lesson = lessonOf(lessonId);
    lesson.teachers = (lesson.teachers ?? []).filter((row) => row.teacherId !== teacherId);
    off.push({ lessonId, teacherId });
  };

  return {
    lesson: async (id) => {
      const lesson = lessonOf(id);
      return { ...lesson, teachers: (lesson.teachers ?? []).map((row) => ({ ...row })) };
    },
    decisionsOn: async (id) => book.on([id]),
    teachersNow: async (lesson) => undoFacts(lessonOf(lesson.id), templates.get(lesson.id), lesson.date),
    attended: async (id) => registered.has(id),
    known: async (userIds) => {
      for (const id of userIds) if (!removed.includes(id)) throw notRead('a person');
      return new Set(userIds.filter((id) => there.has(id)));
    },
    lock: async (userIds) => {
      const fresh = userIds.filter((id) => !locked.has(id));
      await lockTeachers(tx, fresh);
      for (const id of fresh) locked.add(id);
    },
    clash: async (lesson, teacherId) => {
      if (!candidates.has(teacherId)) throw notRead('a teacher’s other lessons');
      const over = (other: { startsAt: Date; endsAt: Date }) => other.startsAt < lesson.endsAt && other.endsAt > lesson.startsAt;
      return (
        (theirs.get(teacherId) ?? []).some(over) ||
        [...byId.values()].some(
          (other) =>
            other.id !== lesson.id && (HELD as readonly string[]).includes(other.status) && over(other) && (other.teachers ?? []).some((row) => row.teacherId === teacherId),
        )
      );
    },
    reinstate: async (lesson) => {
      // The service's own check and refusal; the day's lock was taken for the whole bulk (lockDaysOfCancelled).
      await service.reinstate(lesson, async (id) => {
        const held = lessonOf(id);
        held.status = 'SCHEDULED';
        held.cancelCause = null;
        reinstated.push(id);
        return { id, status: held.status, note: held.note };
      });
    },
    setNote: async (id, note) => {
      lessonOf(id).note = note;
      notes.set(id, note);
    },
    removeSubstitute: async (lessonId, teacherId) => {
      if ((lessonOf(lessonId).teachers ?? []).some((row) => row.teacherId === teacherId && row.role === 'SUBSTITUTE')) takeOff(lessonId, teacherId);
    },
    removeTeachers: async (lessonId, teacherIds) => {
      for (const teacherId of teacherIds) {
        if ((lessonOf(lessonId).teachers ?? []).some((row) => row.teacherId === teacherId)) takeOff(lessonId, teacherId);
      }
    },
    addTeachers: async (lessonId, added) => {
      const lesson = lessonOf(lessonId);
      lesson.teachers = [...(lesson.teachers ?? []), ...added.map((row) => ({ teacherId: row.teacherId, role: row.role }))];
      on.push(...added.map((row) => ({ lessonId, teacherId: row.teacherId, role: row.role })));
    },
    rememberTeachers: async (id) => {
      remember.push(id);
    },
    forgetTeachers: async (id) => {
      forget.push(id);
    },
    keepTeachers: async (change) => {
      kept.push(change);
    },
    // Read before the writes: one that an earlier undo's move closes is not there for this one, as when each is written at once. A move closes the whole request, its
    // other lessons too, and the undo reads every pair it is about to move before it moves any of them (closeUndo).
    openQuestions: async (absenceId, lessonId, substituteId) => {
      const open = (await service.openQuestions(absenceId, lessonId, substituteId)).filter((row) => !closed.has(row.request.id));
      for (const row of open) asked.add(row.request.id);
      return open;
    },
    retarget: async (decisionIds, substituteId) => {
      for (const id of asked) closed.add(id);
      asked.clear();
      for (const id of decisionIds) book.retarget(id, substituteId);
    },
    removeDecision: async (id) => {
      book.remove(id);
    },
    flush: async () => {
      if (reinstated.length > 0) {
        const { count } = await tx.calendarLesson.updateMany({ where: { id: { in: [...reinstated].sort() } }, data: { status: 'SCHEDULED', cancelCause: null } });
        if (count !== reinstated.length) throw new NotFoundException({ message: 'Lesson not found.', code: LESSON_NOT_FOUND });
      }
      if (notes.size > 0) {
        const ids = [...notes.keys()].sort();
        await tx.$executeRaw(Prisma.sql`
          UPDATE "CalendarLessons" AS c SET "note" = v."note", "updatedAt" = ${new Date().toISOString()}::timestamptz
            FROM unnest(${ids}::uuid[], ${ids.map((id) => notes.get(id) ?? null)}::text[]) AS v("id", "note")
           WHERE c."id" = v."id"`);
      }
      // Before the teachers' rows are written, as one undo at a time: what a pass keeps is read with the rows it has (held-passes.ts).
      await rememberLessonTeachers(tx, remember);
      if (off.length > 0) {
        const pairs = [...off].sort((a, b) => (a.lessonId + a.teacherId < b.lessonId + b.teacherId ? -1 : 1));
        await tx.$executeRaw(Prisma.sql`
          DELETE FROM "CalendarLessonTeachers" AS t
           USING unnest(${pairs.map((row) => row.lessonId)}::uuid[], ${pairs.map((row) => row.teacherId)}::uuid[]) AS v("lessonId", "teacherId")
           WHERE t."calendarLessonId" = v."lessonId" AND t."teacherId" = v."teacherId"`);
      }
      if (on.length > 0) await tx.calendarLessonTeacher.createMany({ data: on.map((row) => ({ schoolId, calendarLessonId: row.lessonId, teacherId: row.teacherId, role: row.role })) });
      await forgetKeptTeachers(tx, forget);
      await setKeptTeachers(tx, kept);
      await book.flush(tx);
    },
  };
}
