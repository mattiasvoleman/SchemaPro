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

  it.each([
    ['all year (no window: laid before the post was narrowed to the spring)', {}],
    ['past the post\'s last day', { startDate: new Date('2027-01-11') }],
    ['from before the post\'s first day', { endDate: new Date('2027-06-11') }],
    ['a day wider at the start', { startDate: new Date('2027-01-10'), endDate: new Date('2027-06-11') }],
    ['a day wider at the end', { startDate: new Date('2027-01-11'), endDate: new Date('2027-06-12') }],
  ])('lets go a lesson that runs outside the post\'s period (OTHER_WEEKS): %s', (_label, window) => {
    const lessons = [lesson(window)];
    const spring = post({ lessonsPerWeek: 1, startDate: new Date('2027-01-11'), endDate: new Date('2027-06-11') });
    const choice = chooseHeldLessons(lessons, [], [spring]);
    expect(choice.held).toEqual([]);
    expect(releasedOf(choice)).toEqual({ [lessons[0]!.id]: 'OTHER_WEEKS' });
  });

  it('holds a lesson whose window is the post\'s period, as Generera wrote it', () => {
    const window = { startDate: new Date('2027-01-11'), endDate: new Date('2027-06-11') };
    const lessons = [lesson(window)];
    expect(chooseHeldLessons(lessons, [], [post({ lessonsPerWeek: 1, ...window })]).held).toEqual([lessons[0]!.id]);
  });

  it('lets go both halves of a lesson cut from a week when the post has been narrowed to a period they are not inside', () => {
    const first = lesson({ endDate: new Date('2027-01-31') });
    const second = lesson({ startDate: new Date('2027-02-01') });
    const choice = chooseHeldLessons([first, second], [], [post({ lessonsPerWeek: 1, startDate: new Date('2027-01-11'), endDate: new Date('2027-06-11') })]);
    expect(choice.held).toEqual([]);
    expect(releasedOf(choice)).toEqual({ [first.id]: 'OTHER_WEEKS', [second.id]: 'OTHER_WEEKS' });
  });

  it('holds both halves of a lesson cut from a week of a post with a period, when together they are the period', () => {
    const first = lesson({ startDate: new Date('2027-01-11'), endDate: new Date('2027-03-07') });
    const second = lesson({ startDate: new Date('2027-03-08'), endDate: new Date('2027-06-11') });
    const choice = chooseHeldLessons([first, second], [], [post({ lessonsPerWeek: 1, startDate: new Date('2027-01-11'), endDate: new Date('2027-06-11') })]);
    expect(choice.held.sort()).toEqual(idsOf([first, second]));
  });

  it('lets go both halves when the second runs past the post\'s last day, though the first is inside it', () => {
    const first = lesson({ startDate: new Date('2027-01-11'), endDate: new Date('2027-03-07') });
    const second = lesson({ startDate: new Date('2027-03-08') });
    const choice = chooseHeldLessons([first, second], [], [post({ lessonsPerWeek: 1, startDate: new Date('2027-01-11'), endDate: new Date('2027-06-11') })]);
    expect(releasedOf(choice)).toEqual({ [first.id]: 'OTHER_WEEKS', [second.id]: 'OTHER_WEEKS' });
  });

  it('lets go every lesson of a post whose length has been changed (OTHER_LENGTH): a 60 does not answer a post of 45', () => {
    const lessons = week();
    const choice = chooseHeldLessons(lessons, [], [post({ minutesPerLesson: 45 })]);
    expect(choice.held).toEqual([]);
    expect(Object.values(releasedOf(choice))).toEqual(['OTHER_LENGTH', 'OTHER_LENGTH', 'OTHER_LENGTH']);
  });

  it('lets go the one lesson that was dragged to another length on the board, and holds the others', () => {
    const lessons = week();
    lessons[1]!.minutes = 80;
    const choice = chooseHeldLessons(lessons, [], [post()]);
    expect(choice.held.sort()).toEqual([lessons[0]!.id, lessons[2]!.id].sort());
    expect(releasedOf(choice)).toEqual({ [lessons[1]!.id]: 'OTHER_LENGTH' });
  });

  it('holds the lengths a post of several lengths asks, each once: a second 40 where it asks one is one too many, a 60 is a length it does not ask', () => {
    const lengths = post({ lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [80, 40] });
    const lessons = [lesson({ minutes: 40 }), lesson({ minutes: 40, dayOfWeek: 2 }), lesson({ minutes: 60, dayOfWeek: 3 }), lesson({ minutes: 80, dayOfWeek: 4 })];
    const choice = chooseHeldLessons(lessons, [], [lengths]);
    expect(choice.held.sort()).toEqual([lessons[0]!.id, lessons[3]!.id].sort());
    expect(releasedOf(choice)).toEqual({ [lessons[1]!.id]: 'MORE_THAN_ASKED', [lessons[2]!.id]: 'OTHER_LENGTH' });
  });

  it('says another length when only another teacher of the post asks a lesson of it', () => {
    // 80 + 40: Anna has the 80, Bo the 40. A 40 of Anna's is not one too many of hers: the post asks her none of that length.
    const shared = post({ lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [80, 40], shares: [{ teacherId: 'bo', lessons: 1, minutes: 40 }] });
    const lessons = [lesson({ teacherId: 'anna', minutes: 40 })];
    expect(releasedOf(chooseHeldLessons(lessons, [], [shared]))).toEqual({ [lessons[0]!.id]: 'OTHER_LENGTH' });
  });

  it('asks the length of the lesson\'s own teacher on a shared post: the other teacher\'s length answers nothing of it', () => {
    const shared = post({ lessonsPerWeek: 3, shares: [{ teacherId: 'bo', lessons: 1, minutes: 60 }] });
    const lessons = [lesson({ teacherId: 'bo', minutes: 45 }), lesson({ teacherId: 'anna' })];
    const choice = chooseHeldLessons(lessons, [], [shared]);
    expect(choice.held).toEqual([lessons[1]!.id]);
    expect(releasedOf(choice)).toEqual({ [lessons[0]!.id]: 'OTHER_LENGTH' });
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

  it.each([
    ['the first half has the smaller id', 'l001', 'l002'],
    ['the second half has the smaller id', 'l009', 'l002'],
  ])('judges a lesson cut from a week by the half that begins first, as the fetch does: the second half has another teacher from the cut week, and %s', (_label, firstId, secondId) => {
    const first = lesson({ id: firstId, dayOfWeek: 1, endDate: new Date('2026-12-18') });
    const second = lesson({ id: secondId, dayOfWeek: 1, teacherId: 'bo', startDate: new Date('2026-12-19') });
    const choice = chooseHeldLessons([first, second], [], [post({ lessonsPerWeek: 1 })]);
    expect(choice.held.sort()).toEqual([firstId, secondId].sort());
    expect(releasedOf(choice)).toEqual({});
  });

  it('holds the half that is the machine when the other half has been taken over by hand, as the school half is kept whatever the post says', () => {
    const { first, second } = cut();
    const choice = chooseHeldLessons([second], [first], [post({ lessonsPerWeek: 1 })]);
    expect(choice.held).toEqual([second.id]);
  });
});

/*
 * A lesson cut from a week is two rows in the table and one lesson on the board, and a run says of itself how many lessons it held and let go as the board counts them (g669b L-3):
 * `heldLessons` and `releasedLessons` count the halves once, where `held` and `released` stay the rows the write and the fetch work with.
 */
describe('chooseHeldLessons: counted by the lesson as the board shows it (g669b L-3)', () => {
  const cut = (day: number) => ({
    first: lesson({ dayOfWeek: day, endDate: new Date('2026-12-18') }),
    second: lesson({ dayOfWeek: day, startDate: new Date('2026-12-19') }),
  });

  it('counts the halves of a held lesson as one, beside the lessons that are whole', () => {
    const { first, second } = cut(1);
    const other = lesson({ dayOfWeek: 2 });
    const choice = chooseHeldLessons([first, second, other], [], [post({ lessonsPerWeek: 2 })]);
    expect(choice.held).toHaveLength(3);
    expect(choice.heldLessons.map((ids) => [...ids].sort())).toEqual(expect.arrayContaining([[first.id, second.id].sort(), [other.id]]));
    expect(choice.heldLessons).toHaveLength(2);
    expect(choice.releasedLessons).toEqual({});
  });

  it('counts a cut lesson the post has no lesson for as one let go, whose two rows are both in `released`', () => {
    const { first, second } = cut(3);
    const other = lesson({ dayOfWeek: 1 });
    const choice = chooseHeldLessons([first, second, other], [], [post({ lessonsPerWeek: 1 })]);
    expect(choice.held).toEqual([other.id]);
    expect(choice.heldLessons).toEqual([[other.id]]);
    expect(releasedOf(choice)).toEqual({ [first.id]: 'MORE_THAN_ASKED', [second.id]: 'MORE_THAN_ASKED' });
    expect(choice.releasedLessons).toEqual({ MORE_THAN_ASKED: 1 });
  });

  it('counts the halves of a lesson whose post is gone as one', () => {
    const { first, second } = cut(1);
    const choice = chooseHeldLessons([first, second], [], []);
    expect(choice.released.size).toBe(2);
    expect(choice.releasedLessons).toEqual({ NO_POST: 1 });
  });

  it('counts the halves of a lesson outside the post\'s period as one, and two cut lessons as two', () => {
    const [a, b] = [cut(1), cut(2)];
    const narrowed = post({ lessonsPerWeek: 2, startDate: new Date('2027-01-11'), endDate: new Date('2027-06-11') });
    const choice = chooseHeldLessons([a.first, a.second, b.first, b.second], [], [narrowed]);
    expect(choice.released.size).toBe(4);
    expect(choice.releasedLessons).toEqual({ OTHER_WEEKS: 2 });
  });

  it('does not join two lessons that only share a day: their weeks do not follow on from each other', () => {
    const [x, y] = [lesson({ dayOfWeek: 1, endDate: new Date('2026-12-18') }), lesson({ dayOfWeek: 1, startDate: new Date('2027-01-11') })];
    const choice = chooseHeldLessons([x, y], [], []);
    expect(choice.releasedLessons).toEqual({ NO_POST: 2 });
  });

  it('counts a lesson once when one of its halves is held and the other let go (the post begins on the day the lesson was cut)', () => {
    const { first, second } = cut(1);
    const choice = chooseHeldLessons([first, second], [], [post({ lessonsPerWeek: 1, startDate: new Date('2026-12-19') })]);
    expect(choice.held).toEqual([second.id]);
    expect(releasedOf(choice)).toEqual({ [first.id]: 'OTHER_WEEKS' });
    expect(choice.heldLessons).toHaveLength(1);
    expect(choice.releasedLessons).toEqual({});
  });

  it('counts a chain with a half the school took over once, by the machine\'s half that is held', () => {
    const { first, second } = cut(1);
    const choice = chooseHeldLessons([second], [first], [post({ lessonsPerWeek: 1 })]);
    expect(choice.held).toEqual([second.id]);
    expect(choice.heldLessons).toEqual([[second.id]]);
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

describe('chooseHeldLessons: a samläst lesson of the school answers each class’s post', () => {
  it('lets go of the machine’s lesson of the other class that the school’s own lesson now answers', () => {
    const shared = lesson({ id: 'shared', studentGroupId: 'g2', extraGroups: [{ studentGroupId: 'g1' }] });
    const lessons = week();
    const choice = chooseHeldLessons(lessons, [shared], [post(), post({ studentGroupId: 'g2', lessonsPerWeek: 1 })]);
    expect(choice.held.sort()).toEqual([lessons[0]!.id, lessons[1]!.id].sort());
    expect(releasedOf(choice)).toEqual({ [lessons[2]!.id]: 'MORE_THAN_ASKED' });
  });

  it('reads the school’s lesson for each post as `seen` says, and the machine’s as they came', () => {
    const shared = lesson({ id: 'shared', studentGroupId: 'g2', teacherId: 'cilla', extraGroups: [{ studentGroupId: 'g1' }] });
    const asked: string[] = [];
    chooseHeldLessons(week(), [shared], [post()], (read, studentGroupId) => {
      asked.push(`${read.id} ${studentGroupId}`);
      return read;
    });
    expect(asked).toEqual(['shared g2', 'shared g1']);
  });
});
