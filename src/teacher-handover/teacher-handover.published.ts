import type { PrismaClient } from '@prisma/client';
import { NOBODY_AWAY, rowsAfter, teacherFollow } from '../calendar/lesson-teacher-rows';
import { rowsToBeAdopted } from '../publication/draft-publish';
import { publishedTemplates } from '../publication/published-templates';
import { publishModeOf } from '../publication/publish-mode';
import { publicationMoves, type DatedRow } from './teacher-handover.rows';

/**
 * The rows of these that the next publication moves the leaving teacher off (publicationMoves), each asked of the publication that holds on its own date. Asked by
 * Pröva, which counts, and by the job, which writes, of the rows whose lesson the draft does not give the leaving teacher. A school in Direkt has no such row: what
 * its grundschema says is what is published.
 */
export async function rowsAwaitingPublication(
  tx: PrismaClient,
  school: { schoolId: string; academicYearId: string },
  fromId: string,
  rows: ReadonlyArray<Pick<DatedRow, 'id' | 'date' | 'movedFromDate' | 'status' | 'subjectId' | 'studentGroupId' | 'masterLessonId' | 'teachers'>>,
): Promise<Set<string>> {
  if (rows.length === 0 || (await publishModeOf(tx, school.schoolId)) === 'DIRECT') return new Set();
  const published = await publishedTemplates(tx, school.schoolId, school.academicYearId, rows);
  const theirs = rows.filter((row) => publicationMoves(row.teachers, published.get(row.id) ?? null, fromId));
  if (theirs.length === 0) return new Set();
  const lessonIds = [...new Set(theirs.map((row) => row.masterLessonId).filter((id): id is string => id !== null))];
  const draft = new Map(
    (lessonIds.length === 0 ? [] : await tx.masterLesson.findMany({ where: { id: { in: lessonIds } }, select: { id: true, teacherId: true, coTeacherId: true } })).map((lesson) => [lesson.id, lesson]),
  );
  // A lesson gone from the draft: an open pass of it is taken at the publication, or adopted. A cancelled one is only let go of, unless a lesson made again on its time adopts it.
  const adopted = await rowsToBeAdopted(tx, school, theirs.filter((row) => row.masterLessonId === null && row.status === 'CANCELLED').map((row) => row.id));
  return new Set(
    theirs
      .filter((row) => {
        if (row.masterLessonId === null) return row.status !== 'CANCELLED' || adopted.has(row.id);
        const lesson = draft.get(row.masterLessonId);
        if (!lesson) return false;
        const before = published.get(row.id)!;
        // Asked of the publication's own rule: a co-teacher who holds a day whose lead a decision took off is not moved by a lesson that drops them and keeps its lead.
        const follow = teacherFollow(row.teachers, { teacherId: before.teacherId ?? null, coTeacherId: before.coTeacherId ?? null }, lesson, NOBODY_AWAY);
        return !rowsAfter(row.teachers, follow).some((teacher) => teacher.teacherId === fromId);
      })
      .map((row) => row.id),
  );
}
