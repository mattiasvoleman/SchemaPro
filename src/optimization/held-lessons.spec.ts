import { chooseHeldLessons, type HoldLesson, type HoldPost } from './held-lessons';

/*
 * Håll resten holds the machine's lessons only while they still answer their post (the review of #669, M3): the post is there, the teacher is one it names, the lesson runs its weeks, and
 * the post has a lesson left for it once the school's own have answered theirs. The rest are let go, and the write replaces them.
 */

const post = (over: Partial<HoldPost> = {}): HoldPost => ({
  studentGroupId: 'g1',
  subjectId: 's1',
  teacherId: 'anna',
  lessonsPerWeek: 3,
  minutesPerLesson: 60,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  ...over,
});

let serial = 0;
const lesson = (over: Partial<HoldLesson> = {}): HoldLesson => {
  serial += 1;
  return {
    id: `l${String(serial).padStart(3, '0')}`,
    studentGroupId: 'g1',
    subjectId: 's1',
    teacherId: 'anna',
    dayOfWeek: 1,
    startMinutes: 480,
    minutes: 60,
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    ...over,
  };
};
/** Three lessons on three days, the week a post of three lessons had. */
const week = (over: Partial<HoldLesson> = {}): HoldLesson[] => [1, 2, 3].map((day) => lesson({ dayOfWeek: day, ...over }));

const idsOf = (lessons: readonly HoldLesson[]): string[] => lessons.map((l) => l.id).sort();
const releasedOf = (choice: ReturnType<typeof chooseHeldLessons>): Record<string, string> => Object.fromEntries(choice.released);

beforeEach(() => {
  serial = 0;
});

describe('chooseHeldLessons: a lesson that still answers its post stays', () => {
  it('holds every lesson of a post as it was laid, and lets none go', () => {
    const lessons = week();
    const choice = chooseHeldLessons(lessons, [], [post()]);
    expect(choice.held.sort()).toEqual(idsOf(lessons));
    expect(choice.released.size).toBe(0);
  });

  it('holds a lesson of a post that asks fewer than the week has laid for it only up to the post: the earliest are held, the last goes (the count was lowered)', () => {
    const lessons = week();
    const choice = chooseHeldLessons(lessons, [], [post({ lessonsPerWeek: 2 })]);
    expect(choice.held.sort()).toEqual([lessons[0]!.id, lessons[1]!.id].sort());
    expect(releasedOf(choice)).toEqual({ [lessons[2]!.id]: 'MORE_THAN_ASKED' });
  });

  it('chooses the same lessons whatever order they are read in: where they stand decides, then the id', () => {
    const lessons = week();
    const forwards = chooseHeldLessons(lessons, [], [post({ lessonsPerWeek: 1 })]);
    const backwards = chooseHeldLessons([...lessons].reverse(), [], [post({ lessonsPerWeek: 1 })]);
    expect(forwards.held).toEqual([lessons[0]!.id]);
    expect(backwards.held).toEqual(forwards.held);
    expect([...backwards.released.keys()].sort()).toEqual([...forwards.released.keys()].sort());
  });

  it('breaks a tie between two lessons at the same hour by their ids', () => {
    const [a, b] = [lesson({ id: 'b' }), lesson({ id: 'a' })];
    const choice = chooseHeldLessons([a, b], [], [post({ lessonsPerWeek: 1 })]);
    expect(choice.held).toEqual(['a']);
    expect(releasedOf(choice)).toEqual({ b: 'MORE_THAN_ASKED' });
  });
});

describe('chooseHeldLessons: the post has changed', () => {
  it('lets go every lesson of a post that is gone (NO_POST), and holds those of the posts that are there', () => {
    const gone = week({ subjectId: 'removed' });
    const there = week();
    const choice = chooseHeldLessons([...gone, ...there], [], [post()]);
    expect(choice.held.sort()).toEqual(idsOf(there));
    expect(Object.values(releasedOf(choice))).toEqual(['NO_POST', 'NO_POST', 'NO_POST']);
  });

  it('lets go the lessons of a post that now runs odd weeks only (OTHER_WEEKS): an every-week lesson does not answer it', () => {
    const lessons = week();
    const choice = chooseHeldLessons(lessons, [], [post({ recurrence: 'ODD_WEEKS' })]);
    expect(choice.held).toEqual([]);
    expect(Object.values(releasedOf(choice))).toEqual(['OTHER_WEEKS', 'OTHER_WEEKS', 'OTHER_WEEKS']);
  });

  it('lets go a lesson whose weeks stop short of the post (a window that begins after the post does)', () => {
    const lessons = [lesson({ startDate: new Date('2026-09-14') })];
    const choice = chooseHeldLessons(lessons, [], [post({ lessonsPerWeek: 1, startDate: new Date('2026-08-24') })]);
    expect(releasedOf(choice)).toEqual({ [lessons[0]!.id]: 'OTHER_WEEKS' });
  });

  it('holds a lesson with no window on a post that has one (it runs every week the post does)', () => {
    const lessons = [lesson()];
    const choice = chooseHeldLessons(lessons, [], [post({ lessonsPerWeek: 1, startDate: new Date('2027-01-11'), endDate: new Date('2027-06-11') })]);
    expect(choice.held).toEqual([lessons[0]!.id]);
  });

  it('lets go the lessons of a post whose teacher has been changed (TEACHER_CHANGED), all of them', () => {
    const lessons = week();
    const choice = chooseHeldLessons(lessons, [], [post({ teacherId: 'bo' })]);
    expect(choice.held).toEqual([]);
    expect(Object.values(releasedOf(choice))).toEqual(['TEACHER_CHANGED', 'TEACHER_CHANGED', 'TEACHER_CHANGED']);
  });

  it('holds a lesson laid for a post that had no teacher while the post still has none, and lets it go once the post has one', () => {
    const lessons = [lesson({ teacherId: null })];
    expect(chooseHeldLessons(lessons, [], [post({ teacherId: null, lessonsPerWeek: 1 })]).held).toEqual([lessons[0]!.id]);
    expect(releasedOf(chooseHeldLessons(lessons, [], [post({ teacherId: 'anna', lessonsPerWeek: 1 })]))).toEqual({ [lessons[0]!.id]: 'TEACHER_CHANGED' });
  });

  it('lets go the lessons of a post that was unstaffed when they were laid and has a teacher now, and holds the ones of the teacher it has', () => {
    const [kept, other] = [lesson({ teacherId: 'anna' }), lesson({ teacherId: 'bo', dayOfWeek: 2 })];
    const choice = chooseHeldLessons([kept, other], [], [post({ teacherId: 'anna', lessonsPerWeek: 2 })]);
    expect(choice.held).toEqual([kept.id]);
    expect(releasedOf(choice)).toEqual({ [other.id]: 'TEACHER_CHANGED' });
  });

  it('says another teacher and not too many when a post names the teacher but has no lesson of theirs left, and the other way round', () => {
    const shared = post({ lessonsPerWeek: 3, shares: [{ teacherId: 'bo', lessons: 1, minutes: 60 }] });
    // Anna has two lessons and Bo one. Three of Anna's: one too many (she is named), and one of Cleo's, who is not named.
    const lessons = [
      lesson({ teacherId: 'anna', dayOfWeek: 1 }),
      lesson({ teacherId: 'anna', dayOfWeek: 2 }),
      lesson({ teacherId: 'anna', dayOfWeek: 3 }),
      lesson({ teacherId: 'cleo', dayOfWeek: 4 }),
    ];
    const choice = chooseHeldLessons(lessons, [], [shared]);
    expect(choice.held.sort()).toEqual([lessons[0]!.id, lessons[1]!.id].sort());
    expect(releasedOf(choice)).toEqual({ [lessons[2]!.id]: 'MORE_THAN_ASKED', [lessons[3]!.id]: 'TEACHER_CHANGED' });
  });
});

describe('chooseHeldLessons: lessons the school made answer the post first', () => {
  it('lets the school own lesson take one of the post lessons, so that one machine lesson goes', () => {
    const lessons = week();
    const byHand = [lesson({ dayOfWeek: 4 })];
    const choice = chooseHeldLessons(lessons, byHand, [post()]);
    expect(choice.held.sort()).toEqual([lessons[0]!.id, lessons[1]!.id].sort());
    expect(releasedOf(choice)).toEqual({ [lessons[2]!.id]: 'MORE_THAN_ASKED' });
  });

  it('lets a lesson by hand that runs other weeks answer nothing: the machine lessons are all held', () => {
    const lessons = week();
    const byHand = [lesson({ dayOfWeek: 4, recurrence: 'ODD_WEEKS' })];
    expect(chooseHeldLessons(lessons, byHand, [post()]).held.sort()).toEqual(idsOf(lessons));
  });

  it('lets go every machine lesson of a post the school has covered by hand, more than it asks', () => {
    const lessons = week();
    const byHand = [1, 2, 3].map((day) => lesson({ dayOfWeek: day + 3 }));
    const choice = chooseHeldLessons(lessons, byHand, [post()]);
    expect(choice.held).toEqual([]);
    expect(Object.values(releasedOf(choice))).toEqual(['MORE_THAN_ASKED', 'MORE_THAN_ASKED', 'MORE_THAN_ASKED']);
  });
});

describe('chooseHeldLessons: a lesson cut from a week is one lesson', () => {
  const cut = () => ({
    first: lesson({ dayOfWeek: 1, endDate: new Date('2026-12-18') }),
    second: lesson({ dayOfWeek: 1, startDate: new Date('2026-12-19') }),
  });

  it('holds both halves, and counts them as one of the post lessons', () => {
    const { first, second } = cut();
    const other = lesson({ dayOfWeek: 2 });
    const choice = chooseHeldLessons([first, second, other], [], [post({ lessonsPerWeek: 2 })]);
    expect(choice.held.sort()).toEqual(idsOf([first, second, other]));
  });

  it('lets both halves go together when the post has no lesson for them', () => {
    const { first, second } = cut();
    const other = lesson({ dayOfWeek: 2 });
    const choice = chooseHeldLessons([first, second, other], [], [post({ lessonsPerWeek: 1 })]);
    // The earliest lesson, the cut one on day 1, is the one held; the lesson on day 2 goes.
    expect(choice.held.sort()).toEqual(idsOf([first, second]));
    expect(releasedOf(choice)).toEqual({ [other.id]: 'MORE_THAN_ASKED' });
  });

  it('holds the half that is the machine when the other half has been taken over by hand, as the school half is kept whatever the post says', () => {
    const { first, second } = cut();
    const choice = chooseHeldLessons([second], [first], [post({ lessonsPerWeek: 1 })]);
    expect(choice.held).toEqual([second.id]);
  });
});

describe('chooseHeldLessons: lengths', () => {
  it('holds each lesson of a post with two lengths at the length it answers, and lets go a second lesson of the longer length', () => {
    const long = lesson({ minutes: 80, dayOfWeek: 1 });
    const short = lesson({ minutes: 40, dayOfWeek: 2 });
    const extra = lesson({ minutes: 80, dayOfWeek: 3 });
    const mixed = post({ lessonsPerWeek: 2, lessonLengths: [80, 40] });
    const choice = chooseHeldLessons([long, short, extra], [], [mixed]);
    expect(choice.held.sort()).toEqual([long.id, short.id].sort());
    expect(releasedOf(choice)).toEqual({ [extra.id]: 'MORE_THAN_ASKED' });
  });
});
