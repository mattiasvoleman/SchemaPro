import { NotFoundException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { LESSON_FOR_ACTION_SELECT, type LessonForAction } from '../calendar/calendar-lessons.service';
import { LESSON_NOT_FOUND } from '../common/problems';
import { followReleasedPasses } from '../publication/held-passes';
import { decisionsOn, type writeDecision } from './cover-decisions';
import type { PairAbsence, PairReads } from './cover-store';
import { decisionBook, gone } from './decision-book';

/** What "Inställt" and "Självstudier" change of a lesson. */
export interface LessonChange {
  status?: 'CANCELLED';
  cancelCause?: LessonForAction['cancelCause'];
  note?: string | null;
}

/** What a decision that puts nobody new on a lesson writes: one at a time into the transaction (CoverService), or kept and written for all of a bulk at once (here). */
export interface BoardWrites {
  updateLesson(id: string, data: LessonChange): Promise<{ id: string; status: LessonForAction['status']; note: string | null }>;
  /** Takes the person off the lesson; with `role`, only a row of that role. */
  removeTeacher(lessonId: string, teacherId: string, role?: 'SUBSTITUTE'): Promise<void>;
  writeDecision(args: Parameters<typeof writeDecision>[1]): Promise<void>;
}

/** A pass that a decision of the bulk released: who came back onto it is said once the bulk is written. */
export interface PendingRelease {
  lessonId: string;
  /** The class notice of the decision: whoever the release puts on the pass supervises it, and is told with the class. */
  classNotice: { teacherIds: string[] };
  /** Who was taken off as vikarie, and is not told so when the release puts them on the pass as the lesson's teacher. */
  leaving: string | null;
}

export interface BoardStore {
  reads: PairReads;
  writes: BoardWrites;
  releaseLater(release: PendingRelease): void;
  /** Writes what the decisions made, as sets, and releases their passes. Called once, after the last decision. Answers who is not told that their cover is withdrawn, as `lessonId userId`. */
  flush(): Promise<Set<string>>;
}

const notRead = (what: string) => new Error(`A bulk decision asked for ${what} it had not read.`);

/**
 * THE STORE OF A BULK "Inställt" OR "Självstudier": what the decisions read of their pairs, read once for all of them; what they write, kept here so that each sees the ones
 * before it, and written at the end as sets. The rules stay CoverService.decideInTransaction's; only where they read and write is different (as day-apply-store.ts).
 *
 * A pass that a decision releases (a vikarie who was away leaves it) follows its lesson when all of the bulk is written, one call for all such passes. Under "Självstudier" a
 * lesson that has two rows in the bulk is not given to this store: the second row must see what the first released (CoverService.bulk).
 */
export async function loadBoardStore(tx: PrismaClient, schoolId: string, items: ReadonlyArray<{ lessonId: string; absenceId: string }>): Promise<BoardStore> {
  const lessonIds = [...new Set(items.map((item) => item.lessonId))];
  const lessons = new Map<string, LessonForAction>(
    (lessonIds.length === 0 ? [] : ((await tx.calendarLesson.findMany({ where: { id: { in: lessonIds } }, select: LESSON_FOR_ACTION_SELECT })) ?? [])).map((row) => [row.id, row]),
  );
  const notes = new Map([...lessons.values()].map((lesson) => [lesson.id, lesson.note]));
  const absences = new Map<string, PairAbsence>(
    (
      (lessonIds.length === 0
        ? []
        : await tx.teacherAbsence.findMany({
            where: { id: { in: [...new Set(items.map((item) => item.absenceId))] } },
            // The period only; never the reason.
            select: { id: true, userId: true, startsAt: true, endsAt: true, status: true },
          })) ?? []
    ).map((row) => [row.id, row]),
  );
  const book = decisionBook(schoolId, await decisionsOn(tx, lessonIds));

  // Of the teachers on these lessons, who is away over them: asked of the vikaries who stand on one.
  const spans = [...lessons.values()];
  const everyone = new Set(spans.flatMap((lesson) => (lesson.teachers ?? []).map((row) => row.teacherId)));
  const away =
    everyone.size === 0
      ? []
      : ((await tx.teacherAbsence.findMany({
          where: {
            status: 'ACTIVE',
            userId: { in: [...everyone] },
            startsAt: { lt: new Date(Math.max(...spans.map((lesson) => lesson.endsAt.getTime()))) },
            endsAt: { gt: new Date(Math.min(...spans.map((lesson) => lesson.startsAt.getTime()))) },
          },
          select: { userId: true, startsAt: true, endsAt: true },
        })) ?? []);

  // A cancellation makes every move to or from the lesson lapse, and the pupil's row on the lesson they were moved to goes with it (the trigger
  // CalendarLessons_pupil_moves_lapse). A later decision of the bulk must not name them there, as it would not have read them from the database.
  const moves = spans.some((lesson) => lesson.participants?.length)
    ? ((await tx.lessonPupilMove.findMany({
        where: { fromLessonId: { in: lessonIds }, toLessonId: { in: lessonIds } },
        select: { studentId: true, fromLessonId: true, toLessonId: true },
      })) ?? [])
    : [];
  const lapse = (cancelled: string): void => {
    for (const move of moves) {
      if (move.fromLessonId !== cancelled && move.toLessonId !== cancelled) continue;
      const to = lessons.get(move.toLessonId);
      if (to) to.participants = (to.participants ?? []).filter((row) => row.studentId !== move.studentId);
    }
  };

  const lessonOf = (id: string): LessonForAction => {
    const lesson = lessons.get(id);
    if (!lesson) throw new NotFoundException({ message: 'Lesson not found.', code: LESSON_NOT_FOUND });
    return lesson;
  };
  const changes = new Map<string, LessonChange>();
  const off: Array<{ lessonId: string; teacherId: string }> = [];
  const releases: PendingRelease[] = [];

  return {
    reads: {
      absence: async (absenceId) => absences.get(absenceId) ?? null,
      lesson: async (id) => {
        const lesson = lessonOf(id);
        return { ...lesson, teachers: (lesson.teachers ?? []).map((row) => ({ ...row })) };
      },
      decisionsOn: async (ids) => book.on(ids),
      absentAmong: async (userIds, span) => {
        for (const id of userIds) if (!everyone.has(id)) throw notRead('an absence');
        const wanted = new Set(userIds);
        return new Set(away.filter((row) => wanted.has(row.userId) && row.startsAt < span.endsAt && row.endsAt > span.startsAt).map((row) => row.userId));
      },
      // Only a vikarie's decision asks for these.
      openQuestions: async () => {
        throw notRead('the open questions');
      },
    },
    writes: {
      updateLesson: async (id, data) => {
        const lesson = lessonOf(id);
        Object.assign(lesson, data);
        changes.set(id, { ...changes.get(id), ...data });
        if (data.status === 'CANCELLED') lapse(id);
        return { id, status: lesson.status, note: lesson.note };
      },
      removeTeacher: async (lessonId, teacherId, role) => {
        const lesson = lessonOf(lessonId);
        const row = (lesson.teachers ?? []).find((candidate) => candidate.teacherId === teacherId && (role === undefined || candidate.role === role));
        if (!row) return;
        lesson.teachers = lesson.teachers.filter((candidate) => candidate !== row);
        off.push({ lessonId, teacherId });
      },
      writeDecision: async (args) => {
        book.write(args);
      },
    },
    releaseLater: (release) => {
      releases.push(release);
    },
    flush: async () => {
      // The lessons that change alike are written together: a cancellation keeps each lesson's note, so the note is left out where it is the one it had.
      const alike = new Map<string, { data: LessonChange; ids: string[] }>();
      for (const [id, change] of [...changes].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const { note, ...rest } = change;
        const data: LessonChange = rest.status !== undefined && note === notes.get(id) ? rest : change;
        const key = JSON.stringify(data);
        const group = alike.get(key);
        if (group) group.ids.push(id);
        else alike.set(key, { data, ids: [id] });
      }
      for (const { data, ids } of alike.values()) {
        // Named field by field, so that a room can never be among them without being read (room-writers.inventory.spec); what is undefined is not written.
        const { count } = await tx.calendarLesson.updateMany({ where: { id: { in: ids } }, data: { status: data.status, cancelCause: data.cancelCause, note: data.note } });
        if (count !== ids.length) throw gone();
      }
      if (off.length > 0) {
        // In the order of their lesson and then their person, so that the row locks are taken in the same order each time.
        const rows = [...off].sort((a, b) => (a.lessonId + a.teacherId < b.lessonId + b.teacherId ? -1 : 1));
        await tx.$executeRaw(Prisma.sql`
          DELETE FROM "CalendarLessonTeachers" AS t
           USING unnest(${rows.map((row) => row.lessonId)}::uuid[], ${rows.map((row) => row.teacherId)}::uuid[]) AS v("lessonId", "teacherId")
           WHERE t."calendarLessonId" = v."lessonId" AND t."teacherId" = v."teacherId"`);
      }
      await book.flush(tx);
      const back = new Set<string>();
      if (releases.length === 0) return back;
      // Asked after the decisions, which keep people off.
      const { arrived } = await followReleasedPasses(tx, releases.map((release) => release.lessonId));
      for (const release of releases) {
        const came = arrived.get(release.lessonId) ?? [];
        release.classNotice.teacherIds.push(...came);
        if (release.leaving && came.includes(release.leaving)) back.add(`${release.lessonId} ${release.leaving}`);
      }
      return back;
    },
  };
}
