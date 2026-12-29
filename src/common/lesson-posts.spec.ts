import { HandoverHistory } from '../teacher-handover/handover-history';
import { answersPost, classesAnswered, lessonsByPost, heldByOtherTeacher, overBySharing, postKey, type LessonOfClasses } from './lesson-posts';

interface Row extends LessonOfClasses {
  id: string;
}

const row = (id: string, studentGroupId: string, subjectId: string, extra: readonly string[] = []): Row => ({
  id,
  studentGroupId,
  subjectId,
  extraGroups: extra.map((group) => ({ studentGroupId: group })),
});

const idsOf = (byPost: Map<string, Row[]>): Record<string, string[]> =>
  Object.fromEntries([...byPost].map(([key, lessons]) => [key, lessons.map((lesson) => lesson.id)]));

describe('a lesson answers the post of every class it is for', () => {
  it('its own class and each extra class, each once, in the lesson\'s subject', () => {
    expect(classesAnswered(row('l', '7A', 'hk', ['7B', '7C', '7B', '7A']))).toEqual(['7A', '7B', '7C']);
    expect(classesAnswered({ studentGroupId: '7A', subjectId: 'hk' })).toEqual(['7A']);
    expect(classesAnswered({ studentGroupId: '7A', subjectId: 'hk', extraGroups: null })).toEqual(['7A']);
  });

  it('is looked for under 7B\'s post as well as 7A\'s, and under no post of another subject or class', () => {
    const shared = row('l', '7A', 'hk', ['7B']);
    expect(answersPost(shared, { studentGroupId: '7A', subjectId: 'hk' })).toBe(true);
    expect(answersPost(shared, { studentGroupId: '7B', subjectId: 'hk' })).toBe(true);
    expect(answersPost(shared, { studentGroupId: '7C', subjectId: 'hk' })).toBe(false);
    expect(answersPost(shared, { studentGroupId: '7B', subjectId: 'sl' })).toBe(false);
  });

  it('keeps the order the lessons were given, in each post\'s list', () => {
    const byPost = lessonsByPost([row('1', '7B', 'hk'), row('2', '7A', 'hk', ['7B']), row('3', '7B', 'hk'), row('4', '7A', 'sl', ['7B'])]);
    expect(idsOf(byPost)).toEqual({
      [postKey('7B', 'hk')]: ['1', '2', '3'],
      [postKey('7A', 'hk')]: ['2'],
      [postKey('7A', 'sl')]: ['4'],
      [postKey('7B', 'sl')]: ['4'],
    });
  });

  it('reads a half before a handover\'s date as each post\'s own successor', () => {
    // 7B's post went from A to B on the 2nd of February; 7A's post never changed hands.
    const history = new HandoverHistory(
      [{ id: 'post-7b', studentGroupId: '7B', subjectId: 'hk', teacherId: 'B', coTeacherId: null }],
      [{ requirementId: 'post-7b', fromDate: '2027-02-01', fromTeacherId: 'A', toTeacherId: 'B', beforeTeacherId: 'A', beforeCoTeacherId: null, beforeShares: [] }],
    );
    const half = { ...row('l', '7A', 'hk', ['7B']), teacherId: 'A', coTeacherId: null, dayOfWeek: 2, endDate: '2027-01-31' };
    const byPost = lessonsByPost([half], (lesson, group) => history.seenAsNow(lesson, group));
    expect(byPost.get(postKey('7A', 'hk'))![0]).toBe(half);
    expect(byPost.get(postKey('7B', 'hk'))![0]).toEqual({ ...half, teacherId: 'B' });
  });
});

/*
 * THE CONDITION FOR THE CHANGE: a school where no lesson has an extra class gets exactly the lists it got before. `asBefore` is the loop Generera's fetch ran,
 * copied as it stood; the two are compared on drawn weeks, list for list and lesson for lesson (the same objects, the same order).
 */
function asBefore<T extends LessonOfClasses>(lessons: readonly T[]): Map<string, T[]> {
  const byDemand = new Map<string, T[]>();
  for (const lesson of lessons) {
    const key = `${lesson.studentGroupId}:${lesson.subjectId}`;
    const forDemand = byDemand.get(key);
    if (forDemand) forDemand.push(lesson);
    else byDemand.set(key, [lesson]);
  }
  return byDemand;
}

const drawing = (seed: number) => {
  let state = seed;
  return (bound: number): number => {
    state = (state * 48271) % 2147483647;
    return state % bound;
  };
};

describe('a school without samläsning', () => {
  it('gets the lists it got before, on 2000 drawn weeks', () => {
    const draw = drawing(2027);
    for (let week = 0; week < 2000; week += 1) {
      const lessons = Array.from({ length: draw(40) }, (_, index) => ({
        id: `${week}-${index}`,
        studentGroupId: `group-${draw(6)}`,
        subjectId: `subject-${draw(5)}`,
        // Every shape a reader hands in: no list, an empty one, and none at all.
        ...[{}, { extraGroups: [] }, { extraGroups: null }][draw(3)]!,
      }));
      const now = lessonsByPost(lessons);
      const before = asBefore(lessons);
      expect([...now.keys()]).toEqual([...before.keys()]);
      for (const [key, list] of before) {
        expect(now.get(key)!.length).toBe(list.length);
        list.forEach((lesson, index) => expect(now.get(key)![index]).toBe(lesson));
      }
    }
  });
});

describe('overBySharing: a post that gives fewer lessons than its class gets, through another class’s lesson', () => {
  const post = { studentGroupId: '7B', lessonsPerWeek: 2 };
  const own = { studentGroupId: '7B' };
  const shared = { studentGroupId: '7A' };

  it('names the shared ones when the post answers more than it gives', () => {
    expect(overBySharing([own, own, shared], post)).toEqual([shared]);
    expect(overBySharing([shared, shared, shared], post)).toHaveLength(3);
  });

  it('is null when it does not give too many, and when only its own lessons do', () => {
    expect(overBySharing([own, shared], post)).toBeNull();
    expect(overBySharing([own, own, own], post)).toBeNull();
    expect(overBySharing([], { ...post, lessonsPerWeek: 0 })).toBeNull();
  });
});

describe('heldByOtherTeacher: a lesson none of the post’s teachers holds', () => {
  const post = { teacherId: 'lead', shares: [{ teacherId: 'share' }] };

  it.each([
    ['the lead', { teacherId: 'lead' }],
    ['a share’s teacher', { teacherId: 'share' }],
    ['a medlärare of the lesson who is the post’s', { teacherId: 'other', coTeacherId: 'lead' }],
    ['nobody', { teacherId: null, coTeacherId: null }],
  ])('is not held by another when %s holds it', (_, lesson) => {
    expect(heldByOtherTeacher(lesson, post)).toBe(false);
  });

  it('is held by another when neither teacher of the lesson is the post’s', () => {
    expect(heldByOtherTeacher({ teacherId: 'other', coTeacherId: 'another' }, post)).toBe(true);
    expect(heldByOtherTeacher({ teacherId: 'share' }, { teacherId: 'lead' })).toBe(true);
  });

  it('has nobody to lose it on a post nobody teaches', () => {
    expect(heldByOtherTeacher({ teacherId: 'other' }, { teacherId: null, shares: [] })).toBe(false);
  });
});
