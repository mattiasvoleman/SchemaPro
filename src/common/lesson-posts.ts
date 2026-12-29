/*
 * WHICH POSTS A LESSON ANSWERS (samläsning).
 *
 * A timplanspost is a class (or group) and a subject. A lesson of 7A with 7B as its extra class is one lesson of 7A's post in the subject AND one of 7B's:
 * both classes sit it, the timplan counts it for both and each post carries its share of the teacher's time. So whoever counts what a post still lacks looks
 * for the lesson under both, or Generera lays it once more for 7B.
 *
 * The rule is only WHERE a lesson is looked for. Whether it then answers the post is the reader's own test, the same for both classes: the weeks and periods
 * (lockCoversDemand, coveringGroups), the length (coverLockedLessons) and, on a post shared between teachers, the teacher (coverLockedSharedLessons).
 *
 * The pupils a lesson names one by one are no class and have no post here. A school where no lesson has an extra class gets the lists it got before.
 */

/** A lesson as this rule reads it. */
export interface LessonOfClasses {
  studentGroupId: string;
  subjectId: string;
  extraGroups?: readonly { studentGroupId: string }[] | null;
}

/** The key of a post, and of the lessons looked for under it. */
export const postKey = (studentGroupId: string, subjectId: string): string => `${studentGroupId}:${subjectId}`;

/** The classes whose post in the lesson's subject it answers: its own first, then each extra class, each once. */
export function classesAnswered(lesson: LessonOfClasses): string[] {
  return classesOf(lesson.studentGroupId, lesson.extraGroups?.map((entry) => entry.studentGroupId) ?? []);
}

/** The same classes where the extra classes are held as bare ids, as the board and the check before publication hold them. */
export const classesOf = (studentGroupId: string, extraGroupIds: readonly string[]): string[] =>
  extraGroupIds.length === 0 ? [studentGroupId] : [...new Set([studentGroupId, ...extraGroupIds])];

/** Whether the lesson is looked for under this post. */
export function answersPost(lesson: LessonOfClasses, post: { studentGroupId: string; subjectId: string }): boolean {
  if (lesson.subjectId !== post.subjectId) return false;
  return lesson.studentGroupId === post.studentGroupId || (lesson.extraGroups?.some((entry) => entry.studentGroupId === post.studentGroupId) ?? false);
}

/**
 * The lessons under the post key of every class they answer, each list in the order the lessons were given. `seen` is how the lesson reads for one of its
 * posts: a post that has changed teacher reads the half before the date as its successor's (HandoverHistory.seenAsNow), and that is per post.
 * `classes` narrows the classes a lesson is looked for under, for a reader that already counts its own class's post another way.
 */
export function lessonsByPost<T extends LessonOfClasses>(
  lessons: readonly T[],
  seen: (lesson: T, studentGroupId: string) => T = (lesson) => lesson,
  classes: (lesson: T) => readonly string[] = classesAnswered,
): Map<string, T[]> {
  const byPost = new Map<string, T[]>();
  for (const lesson of lessons) {
    for (const studentGroupId of classes(lesson)) {
      const key = postKey(studentGroupId, lesson.subjectId);
      const counted = seen(lesson, studentGroupId);
      const list = byPost.get(key);
      if (list) list.push(counted);
      else byPost.set(key, [counted]);
    }
  }
  return byPost;
}

/** A lesson under a post that is not its class's own: the post's class sits it as an extra group. */
export const isSharedInto = (lesson: { studentGroupId: string }, post: { studentGroupId: string }): boolean => lesson.studentGroupId !== post.studentGroupId;

/**
 * The lessons of other classes that a post's class sits, when the post answers more lessons than it gives: the class then gets more than the timplan asks,
 * and nothing under the class says so. Null when it does not give too many, or does with its own class's lessons alone (that is nothing samläsning did).
 */
export function overBySharing<T extends { studentGroupId: string }>(answering: readonly T[], post: { studentGroupId: string; lessonsPerWeek: number }): T[] | null {
  if (answering.length <= post.lessonsPerWeek) return null;
  const shared = answering.filter((lesson) => isSharedInto(lesson, post));
  return shared.length > 0 ? shared : null;
}

/**
 * Whether a lesson is held by teachers none of whom is the post's: not the huvudlärare and, on a post shared between teachers, none of the shares'. A lesson
 * nobody teaches is not another teacher's, and a post nobody teaches has no teacher to lose it. A medlärare of the lesson counts as holding it.
 */
export function heldByOtherTeacher(
  lesson: { teacherId: string | null; coTeacherId?: string | null },
  post: { teacherId: string | null; shares?: readonly { teacherId: string | null }[] | null },
): boolean {
  const ofPost = new Set([post.teacherId, ...(post.shares ?? []).map((share) => share.teacherId)].filter((id): id is string => id !== null));
  const holders = [lesson.teacherId, lesson.coTeacherId].filter((id): id is string => id != null);
  return ofPost.size > 0 && holders.length > 0 && !holders.some((id) => ofPost.has(id));
}
