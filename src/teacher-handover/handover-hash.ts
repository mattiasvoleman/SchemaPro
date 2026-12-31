import { createHash } from 'node:crypto';
import type { HandoverPreview } from './teacher-handover.service';

/**
 * WHAT THE SCHOOL SAW, IN A HASH (beslut 3): the start runs Pröva's own read again under the year's lock and refuses a start whose answer is not this one. What would be
 * written is in it: the date, the publication mode, the two teachers, and the fate of each post, lesson, uppdrag, rota pass, klasslärarskap and exam. The counts of the
 * calendar are not: a register saved since is no reason to ask again.
 */
export function handoverHash(preview: Pick<HandoverPreview, 'fromDate' | 'mode' | 'fromTeacher' | 'toTeacher' | 'posts' | 'lessons' | 'duties' | 'shifts' | 'classes' | 'exams'>): string {
  const byId = (a: readonly unknown[], b: readonly unknown[]): number => (String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0);
  const seen = [
    preview.fromDate,
    preview.mode,
    preview.fromTeacher.id,
    preview.toTeacher.id,
    preview.posts.map((post) => [post.requirementId, post.status, post.selected, post.roles, post.successorRoles]).sort(byId),
    preview.lessons.map((lesson) => [lesson.lessonId, lesson.status, lesson.selected, lesson.cut, lesson.cutFrom]).sort(byId),
    preview.duties.map((duty) => [duty.dutyId, duty.selected, duty.action]).sort(byId),
    preview.shifts.map((shift) => [shift.shiftId, shift.selected, shift.action, shift.changesFrom, shift.blocked]).sort(byId),
    preview.classes.map((row) => [row.groupId, row.selected, row.blocked, row.adds, row.removes]).sort(byId),
    preview.exams.map((exam) => [exam.examId, exam.selected, exam.status, exam.blocked]).sort(byId),
  ];
  return createHash('sha256').update(JSON.stringify(seen)).digest('hex');
}
