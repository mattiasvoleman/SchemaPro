import { createHash } from 'node:crypto';
import type { HandoverPreview } from './teacher-handover.service';

/**
 * WHAT THE SCHOOL SAW, IN A HASH (beslut 3): the start runs Pröva's own read again under the year's lock and refuses a start whose answer is not this one. What would be
 * written is in it: the date, the publication mode, the two teachers, and each post's and lesson's fate. The counts of the calendar and the duties are not: a register
 * saved since is no reason to ask again.
 */
export function handoverHash(preview: Pick<HandoverPreview, 'fromDate' | 'mode' | 'fromTeacher' | 'toTeacher' | 'posts' | 'lessons'>): string {
  const byId = (a: readonly unknown[], b: readonly unknown[]): number => (String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0);
  const seen = [
    preview.fromDate,
    preview.mode,
    preview.fromTeacher.id,
    preview.toTeacher.id,
    preview.posts.map((post) => [post.requirementId, post.status, post.selected, post.roles, post.successorRoles]).sort(byId),
    preview.lessons.map((lesson) => [lesson.lessonId, lesson.status, lesson.selected, lesson.cut, lesson.cutFrom]).sort(byId),
  ];
  return createHash('sha256').update(JSON.stringify(seen)).digest('hex');
}
