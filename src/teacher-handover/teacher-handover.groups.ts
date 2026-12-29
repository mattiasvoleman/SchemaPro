/*
 * THE GROUPS OF A HANDOVER: a group is one step, written in one transaction. A post and the lessons that hang on it change teacher together, since a post whose teacher
 * differs from its lessons' is not covered by them and Generera would lay the lesson once more; a lesson that two classes share ties their posts together. A post with no
 * lesson is a group of its own, and so is a lesson of no post.
 */

export interface GroupPost {
  id: string;
  studentGroupId: string;
  subjectId: string;
}

export interface GroupLesson {
  id: string;
  studentGroupId: string;
  subjectId: string;
  extraGroupIds: readonly string[];
}

export interface HandoverGroup {
  posts: string[];
  lessons: string[];
}

/** The keys of the posts a lesson hangs on: its class's and each sharing class's, in its subject. */
export const postKeysOfLesson = (lesson: GroupLesson): string[] => [lesson.studentGroupId, ...lesson.extraGroupIds].map((group) => `${group}|${lesson.subjectId}`);

export const postKeyOf = (post: GroupPost): string => `${post.studentGroupId}|${post.subjectId}`;

/** The groups in the order their first member is given (posts before lessons), so that the same choice always gives the same steps. */
export function groupsOf(posts: readonly GroupPost[], lessons: readonly GroupLesson[]): HandoverGroup[] {
  const parent = new Map<number, number>();
  const members = posts.length + lessons.length;
  for (let index = 0; index < members; index += 1) parent.set(index, index);
  const find = (index: number): number => {
    let root = index;
    while (parent.get(root)! !== root) root = parent.get(root)!;
    parent.set(index, root);
    return root;
  };
  const join = (a: number, b: number): void => {
    const [left, right] = [find(a), find(b)];
    if (left !== right) parent.set(Math.max(left, right), Math.min(left, right));
  };

  const postsByKey = new Map<string, number[]>();
  posts.forEach((post, index) => {
    const key = postKeyOf(post);
    const list = postsByKey.get(key);
    if (list) list.push(index);
    else postsByKey.set(key, [index]);
  });
  // Posts of one class and subject (two terms of one year) share their lessons' key, and so one step.
  for (const indexes of postsByKey.values()) for (const index of indexes) join(indexes[0]!, index);
  lessons.forEach((lesson, at) => {
    for (const key of postKeysOfLesson(lesson)) for (const post of postsByKey.get(key) ?? []) join(post, posts.length + at);
  });

  const groups = new Map<number, HandoverGroup>();
  for (let index = 0; index < members; index += 1) {
    const root = find(index);
    let group = groups.get(root);
    if (!group) {
      group = { posts: [], lessons: [] };
      groups.set(root, group);
    }
    if (index < posts.length) group.posts.push(posts[index]!.id);
    else group.lessons.push(lessons[index - posts.length]!.id);
  }
  return [...groups.entries()].sort(([a], [b]) => a - b).map(([, group]) => group);
}
