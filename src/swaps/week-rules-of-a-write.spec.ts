import type { PrismaClient } from '@prisma/client';
import { testUser } from '../../test/utils/prisma-mock';
import { askedTimesOf } from '../calendar/board-rast-before';
import { noteAskingRast, noteRuledWrite, noteSchoolAsksBefore } from '../calendar/ruled-writes';
import type { LessonWarning } from '../calendar/master-lessons.service';
import { makeWorld } from './__fixtures__/swap-world';
import { SwapContext } from './swap-context';
import { readSwapData, type SwapData } from './swap-snapshot';
import type { SwapLesson, SwapSlot } from './swap-types';
import { broughtParams, rastBeforeWarnings, warnsOfWeekRules, weekRulesBroughtByWrite, type WrittenLesson } from './week-rules-of-a-write';

jest.mock('./swap-snapshot', () => ({ ...jest.requireActual('./swap-snapshot'), readSwapData: jest.fn() }));

const base = makeWorld({ seed: 3, classes: 2, perClass: 0 });
const user = testUser();

/** A transaction, and whether its writes stood under a rule. It sends nothing of its own: the warnings have counted the förläggningar (calendar/week-placements.ts). */
const transaction = (ruled = true) => {
  const tx = {};
  if (ruled) noteRuledWrite(tx);
  return tx as PrismaClient;
};

const lesson = (id: string, day: number, start: number, over: Partial<SwapLesson> = {}): SwapLesson => ({
  id,
  subjectId: 's1',
  subjectName: 'Matematik',
  studentGroupId: 'c1',
  groupName: 'C1',
  teacherId: 't1',
  coTeacherId: null,
  roomId: null,
  dayOfWeek: day,
  startMinutes: start,
  endMinutes: start + 60,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isLocked: true,
  isGenerated: false,
  extraGroupIds: [],
  studentIds: [],
  ...over,
});

const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** The lesson as a write answers it. */
const written = (of: SwapLesson, warnings: readonly string[] = []): WrittenLesson => ({
  id: of.id,
  academicYearId: base.data.academicYearId,
  subjectId: of.subjectId,
  studentGroupId: of.studentGroupId,
  dayOfWeek: of.dayOfWeek,
  startTime: clock(of.startMinutes),
  endTime: clock(of.endMinutes),
  roomId: of.roomId,
  teacherId: of.teacherId,
  coTeacherId: of.coTeacherId,
  isLocked: of.isLocked,
  isParked: false,
  recurrence: of.recurrence,
  startDate: of.startDate,
  endDate: of.endDate,
  extraGroupIds: [],
  studentIds: [],
  warnings: warnings.map((code) => ({ code, params: {} }) as unknown as LessonWarning),
});

/** One lesson of c1 in s1 a day at most, and t1 two teaching days a week at most. */
const school = (lessons: SwapLesson[]): SwapData => ({
  ...base.data,
  lessons,
  posts: [{ studentGroupId: 'c1', subjectId: 's1', blockId: null, minutesBefore: 0, minutesAfter: 0, distribution: { maxLessonsPerDay: 1, minDaysBetween: null } }],
  teacherRules: new Map([['t1', { maxTeachingMinutesPerDay: null, maxTeachingDaysPerWeek: 2, maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null }]]),
});

const slot = (of: SwapLesson): SwapSlot => ({ dayOfWeek: of.dayOfWeek, startMinutes: of.startMinutes, endMinutes: of.endMinutes });

const ask = (lessons: SwapLesson[], writes: WrittenLesson[], from = new Map<string, SwapSlot>(), tx = transaction()) => {
  (readSwapData as jest.Mock).mockResolvedValue(school(lessons));
  return weekRulesBroughtByWrite(tx, user, base.data.academicYearId, writes, from);
};

beforeEach(() => jest.clearAllMocks());

describe('weekRulesBroughtByWrite', () => {
  const monday = lesson('a', 1, 480);
  const second = lesson('b', 1, 600);

  it('asks nothing at all when no written lesson stands under a rule a proposal holds, warned or not', async () => {
    expect(await ask([monday, second], [written(second, ['DISTRIBUTION_TOO_MANY_ON_DAY'])], new Map(), transaction(false))).toBeNull();
    expect(readSwapData).not.toHaveBeenCalled();
  });

  it('reads no week when no write warned, whatever else they warned of', async () => {
    expect(await ask([monday, second], [written(second, ['LUNCH_BROKEN', 'TEACHER_CONSECUTIVE_TOO_LONG', 'TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN'])])).toBeNull();
    expect(await ask([monday, second], [written(second)])).toBeNull();
    expect(readSwapData).not.toHaveBeenCalled();
  });

  it.each(['DISTRIBUTION_TOO_MANY_ON_DAY', 'DISTRIBUTION_DAYS_TOO_CLOSE', 'TEACHER_DAY_TOO_LONG', 'TEACHER_WEEK_TOO_MANY_DAYS', 'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN'])('asks the week when a write warned %s', async (code) => {
    expect(warnsOfWeekRules([written(second), written(monday, [code])])).toBe(true);
    await ask([monday, second], [written(second, [code])]);
    expect(readSwapData).toHaveBeenCalledTimes(1);
  });

  it('takes a written lesson that stood nowhere out of the week before: a second lesson on the day is the write’s', async () => {
    expect(await ask([monday, second], [written(second, ['DISTRIBUTION_TOO_MANY_ON_DAY'])])).toMatchObject({ code: 'DISTRIBUTION', worse: { kind: 'PER_DAY', dayOfWeek: 1, count: 2 } });
    // The teachers of the written lessons are read, though none of their lessons stood.
    expect(readSwapData).toHaveBeenCalledWith(expect.anything(), user, base.data.academicYearId, { alsoTeacherIds: ['t1'] });
  });

  it('puts a moved lesson back where it stood: a day that was over before the write is not the write’s', async () => {
    // Both stood on Monday already, at other hours: the move left the count as it was, though the write warns of it.
    const moved = lesson('b', 1, 720);
    expect(await ask([monday, moved], [written(moved, ['DISTRIBUTION_TOO_MANY_ON_DAY'])], new Map([['b', slot(second)]]))).toBeNull();
    // Moved there from Tuesday, it is.
    expect(await ask([monday, moved], [written(moved, ['DISTRIBUTION_TOO_MANY_ON_DAY'])], new Map([['b', { dayOfWeek: 2, startMinutes: 720, endMinutes: 780 }]]))).toMatchObject({ code: 'DISTRIBUTION' });
  });

  it('asks the written lessons as one move: two days’ lessons changing places are no third day', async () => {
    const [mon, tue] = [lesson('x', 1, 480, { subjectId: 's2' }), lesson('y', 2, 480, { subjectId: 's3' })];
    const [nowTue, nowMon] = [{ ...mon, dayOfWeek: 2, startMinutes: 600, endMinutes: 660 }, { ...tue, dayOfWeek: 1, startMinutes: 600, endMinutes: 660 }];
    const from = new Map([['x', slot(mon)], ['y', slot(tue)]]);
    expect(await ask([nowTue, nowMon], [written(nowTue, ['TEACHER_WEEK_TOO_MANY_DAYS']), written(nowMon)], from)).toBeNull();
    const nowWed = { ...tue, dayOfWeek: 3 };
    expect(await ask([mon, nowWed, lesson('z', 2, 600, { subjectId: 's4' })], [written(nowWed, ['TEACHER_WEEK_TOO_MANY_DAYS'])], new Map([['y', slot(tue)]]))).toMatchObject({ code: 'TEACHER_DAYS' });
  });
});

// The classes of the world are year 7; the rast is 10:00-10:20 every day and asks for a lesson before it.
describe('a rast that asks for a lesson before it, asked of a write (L2c)', () => {
  const RAST = { name: 'Rasten', minGradeLevel: 7, maxGradeLevel: 7, dayOfWeek: null, startTime: new Date(Date.UTC(1970, 0, 1, 10, 0)), endTime: new Date(Date.UTC(1970, 0, 1, 10, 20)), requiresLessonBefore: true };
  const morning = lesson('m', 1, 480);
  const later = lesson('l', 1, 630);
  const week = (lessons: SwapLesson[]): SwapData => ({ ...school(lessons), posts: [], teacherRules: new Map(), rasts: [RAST], lunch: null });
  const askedOfThe = (tx = transaction(false), rasts: SwapData['rasts'] = [RAST]) => {
    noteAskingRast(tx, askedTimesOf(rasts)!);
    return tx;
  };
  const MONDAY_LOST = { code: 'NO_LESSON_BEFORE_RAST', params: { className: 'C1', day: 1, rast: 'Rasten' } };

  /** The morning lesson moved to Wednesday: Monday keeps the lesson after the rast. */
  const moved = lesson('m', 3, 480);
  const tell = (lessons: SwapLesson[], writes: WrittenLesson[], from: Map<string, SwapSlot>, tx = askedOfThe()) => {
    (readSwapData as jest.Mock).mockResolvedValue(week(lessons));
    return rastBeforeWarnings(tx, user, base.data.academicYearId, writes, from);
  };

  it('says nothing and reads no week where the judge met no rast that asks', async () => {
    expect(await tell([moved, later], [written(moved)], new Map([['m', slot(morning)]]), transaction())).toEqual([]);
    expect(readSwapData).not.toHaveBeenCalled();
  });

  it('names the class, the day and the rast a moved lesson leaves without one before it', async () => {
    expect(await tell([moved, later], [written(moved)], new Map([['m', slot(morning)]]))).toEqual([MONDAY_LOST]);
  });

  it('says nothing of a day that lacked the lesson before the write, or of a write that brings another', async () => {
    // Monday had only the lesson after the rast, and the write moved it within the afternoon.
    expect(await tell([later], [written(later)], new Map([['l', { dayOfWeek: 1, startMinutes: 720, endMinutes: 780 }]]))).toEqual([]);
    // Two written together: one leaves Monday morning and the other comes to it.
    const coming = lesson('c', 1, 480);
    const from = new Map([
      ['m', slot(morning)],
      ['c', { dayOfWeek: 2, startMinutes: 480, endMinutes: 540 }],
    ]);
    expect(await tell([moved, coming, later], [written(moved), written(coming)], from)).toEqual([]);
  });

  it('counts a lesson that stood nowhere as the write’s: laid after the rast on an empty day it is told of', async () => {
    expect(await tell([later], [written(later)], new Map())).toEqual([MONDAY_LOST]);
  });

  // A read of the week is some twenty statements: it is made only for a write that can have brought a day to miss its lesson.
  it.each<[string, SwapLesson, SwapSlot | undefined, boolean]>([
    ['a new lesson before the rast', lesson('n', 2, 480), undefined, false],
    ['a new lesson that starts while the rast is on', lesson('n', 2, 605, { endMinutes: 665 }), undefined, false],
    ['a new lesson from the minute the rast ends', lesson('n', 2, 620), undefined, true],
    ['a lesson that did not move, after the rast', lesson('n', 2, 630), { dayOfWeek: 2, startMinutes: 630, endMinutes: 690 }, false],
    ['a lesson that did not move, before the rast', lesson('n', 2, 480), { dayOfWeek: 2, startMinutes: 480, endMinutes: 540 }, false],
    ['a lesson moved to before the rast from after it', lesson('n', 2, 480), { dayOfWeek: 2, startMinutes: 630, endMinutes: 690 }, false],
    ['a lesson moved from before the rast to another day', lesson('n', 3, 480), { dayOfWeek: 2, startMinutes: 480, endMinutes: 540 }, true],
    ['a lesson moved within the morning, which the rule does not look into', lesson('n', 2, 500), { dayOfWeek: 2, startMinutes: 480, endMinutes: 540 }, true],
    ['a lesson made longer where it stands after the rast', lesson('n', 2, 630, { endMinutes: 720 }), { dayOfWeek: 2, startMinutes: 630, endMinutes: 690 }, false],
    ['a lesson before the rast made so long that it reaches into it', lesson('n', 2, 540, { endMinutes: 610 }), { dayOfWeek: 2, startMinutes: 540, endMinutes: 600 }, true],
    ['a lesson moved within the afternoon of its day', lesson('n', 2, 780), { dayOfWeek: 2, startMinutes: 630, endMinutes: 690 }, false],
    ['a lesson moved from the afternoon to another day’s', lesson('n', 3, 780), { dayOfWeek: 2, startMinutes: 630, endMinutes: 690 }, true],
    ['a lesson moved on its day from a time while the rast is on to after it', lesson('n', 2, 780), { dayOfWeek: 2, startMinutes: 605, endMinutes: 665 }, true],
  ])('reads the week for %s: %s', async (_name, now, stood, reads) => {
    (readSwapData as jest.Mock).mockClear().mockResolvedValue(week([now]));
    await rastBeforeWarnings(askedOfThe(), user, base.data.academicYearId, [written(now)], new Map(stood ? [[now.id, stood]] : []));
    expect(readSwapData).toHaveBeenCalledTimes(reads ? 1 : 0);
  });

  it('takes a rast that asks nothing into the afternoon it counts from: a lesson between the two rasts is not after every one', async () => {
    const lunchtime = { ...RAST, name: 'Lunchrasten', requiresLessonBefore: false, startTime: new Date(Date.UTC(1970, 0, 1, 12, 0)), endTime: new Date(Date.UTC(1970, 0, 1, 12, 20)) };
    (readSwapData as jest.Mock).mockClear().mockResolvedValue(week([lesson('n', 2, 780)]));
    await rastBeforeWarnings(askedOfThe(transaction(false), [RAST, lunchtime]), user, base.data.academicYearId, [written(lesson('n', 2, 780))], new Map([['n', { dayOfWeek: 2, startMinutes: 630, endMinutes: 690 }]]));
    expect(readSwapData).toHaveBeenCalledTimes(1);
  });

  it('counts a lesson before an AFTERNOON rast as one that can be taken away, though a morning rast asks too', async () => {
    const afternoon = { ...RAST, name: 'Fikan', startTime: new Date(Date.UTC(1970, 0, 1, 14, 0)), endTime: new Date(Date.UTC(1970, 0, 1, 14, 20)) };
    (readSwapData as jest.Mock).mockClear().mockResolvedValue(week([lesson('n', 3, 720)]));
    // 12:00 is after the morning rast and before the afternoon one: moved away from there, the day may lack the lesson before Fikan.
    await rastBeforeWarnings(askedOfThe(transaction(false), [RAST, afternoon]), user, base.data.academicYearId, [written(lesson('n', 3, 480))], new Map([['n', { dayOfWeek: 2, startMinutes: 720, endMinutes: 780 }]]));
    expect(readSwapData).toHaveBeenCalledTimes(1);
  });

  // The gate may only save the read: over random weeks with several rasts and random writes, it never skips one the board would report.
  it('never skips the week of a write the board would report, over random rasts, weeks and writes', async () => {
    let state = 20261229;
    const random = (below: number): number => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return Math.floor((state / 2147483648) * below);
    };
    const time = (minutes: number) => new Date(Date.UTC(1970, 0, 1, Math.floor(minutes / 60), minutes % 60));
    const startAt = () => 480 + 5 * random(84);
    let reported = 0;
    let skipped = 0;
    for (let round = 0; round < 3000; round += 1) {
      const rasts = Array.from({ length: 1 + random(3) }, (_, index) => {
        const from = 540 + 5 * random(66);
        return { name: `R${index}`, minGradeLevel: 7, maxGradeLevel: 7, dayOfWeek: random(3) === 0 ? 1 + random(2) : null, startTime: time(from), endTime: time(from + 5 + 5 * random(5)), requiresLessonBefore: index === 0 || random(2) === 0 };
      });
      const some = () => (random(2) === 0 ? 1 : 2);
      const stoodBefore = Array.from({ length: 5 }, (_, index) => lesson(`l${index}`, some(), startAt(), { studentGroupId: random(3) === 0 ? 'c2' : 'c1', endMinutes: 0 })).map((entry) => ({ ...entry, endMinutes: entry.startMinutes + 30 + 5 * random(8) }));
      // One or two of them written: moved (on its day or to another, or its length changed) or new.
      const writes = stoodBefore.slice(0, 1 + random(2)).map((entry) => {
        const start = startAt();
        return { now: { ...entry, dayOfWeek: random(2) === 0 ? entry.dayOfWeek : some(), startMinutes: start, endMinutes: start + 30 + 5 * random(8) }, isNew: random(5) === 0 };
      });
      const byId = new Map(writes.map((write) => [write.now.id, write]));
      const after = stoodBefore.map((entry) => byId.get(entry.id)?.now ?? entry);
      const data: SwapData = { ...week(after), rasts, lunch: random(2) === 0 ? { start: 660, end: 780, minutes: 30 } : null };
      const before = after.flatMap((entry) => {
        const write = byId.get(entry.id);
        return !write ? [entry] : write.isNew ? [] : [stoodBefore.find((old) => old.id === entry.id)!];
      });
      const direct = new SwapContext({ ...data, lessons: before }).rastBeforeLost(
        writes.map((write) => ({ lesson: write.now, to: slot(write.now) })),
        new Set(byId.keys()),
      );
      (readSwapData as jest.Mock).mockClear().mockResolvedValue(data);
      const from = new Map(writes.filter((write) => !write.isNew).map((write) => [write.now.id, slot(stoodBefore.find((old) => old.id === write.now.id)!)]));
      const said = await rastBeforeWarnings(askedOfThe(transaction(false), rasts), user, base.data.academicYearId, writes.map((write) => written(write.now)), from);
      expect({ round, told: said.length > 0 }).toEqual({ round, told: direct !== null });
      if (direct !== null) reported += 1;
      else if ((readSwapData as jest.Mock).mock.calls.length === 0) skipped += 1;
    }
    // Both answers occur often enough that the equality above says something.
    expect(reported).toBeGreaterThan(300);
    expect(skipped).toBeGreaterThan(100);
  });

  /** The lesson as a write that lifts it to the tray answers it: its time kept, and on the tray. */
  const lifted = (of: SwapLesson): WrittenLesson => ({ ...written(of), isParked: true });

  it('tells of the day a lift to the tray leaves without a lesson before the rast', async () => {
    expect(await tell([later], [lifted(morning)], new Map([['m', slot(morning)]]))).toEqual([MONDAY_LOST]);
    expect(readSwapData).toHaveBeenCalledWith(expect.anything(), user, base.data.academicYearId, { rastDays: [1] });
  });

  it('counts a lifted lesson as gone and never as arriving: a day it leaves empty is told nothing of', async () => {
    // Monday held only the lesson after the rast, which is lifted while Tuesday's morning lesson moves ten minutes.
    const tuesday = lesson('t', 2, 490, { endMinutes: 540 });
    const from = new Map([
      ['l', slot(later)],
      ['t', { dayOfWeek: 2, startMinutes: 480, endMinutes: 530 }],
    ]);
    expect(await tell([tuesday], [lifted(later), written(tuesday)], from)).toEqual([]);
  });

  it('asks no week for a lesson lifted from after every rast that asks, or for an edit of a lesson that stays on the tray', async () => {
    expect(await tell([morning], [lifted(later)], new Map([['l', slot(later)]]))).toEqual([]);
    expect(await tell([later], [lifted(morning)], new Map())).toEqual([]);
    expect(readSwapData).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<SwapLesson>]>([
    ['made odd weeks only', { recurrence: 'ODD_WEEKS' }],
    ['given a last date', { endDate: '2026-12-18' }],
    ['given a first date', { startDate: '2027-01-11' }],
  ])('tells of the weeks that lack the lesson before the rast once it is %s where it stands', async (_name, over) => {
    const now = { ...morning, ...over };
    const stood = { ...slot(morning), recurrence: morning.recurrence, startDate: morning.startDate, endDate: morning.endDate, extraGroupIds: [] };
    expect(await tell([now, later], [written(now)], new Map([['m', stood]]))).toEqual([MONDAY_LOST]);
  });

  it('tells of a class that is taken off the lesson that was its lesson before the rast', async () => {
    const theirs = lesson('k', 1, 630, { studentGroupId: 'c2' });
    const stood = { ...slot(morning), extraGroupIds: ['c2'] };
    expect(await tell([morning, theirs], [written(morning)], new Map([['m', stood]]))).toEqual([{ code: 'NO_LESSON_BEFORE_RAST', params: { className: 'C2', day: 1, rast: 'Rasten' } }]);
  });

  it('tells of a lesson lifted from before a LATER rast that asks, though it starts after the first one ends', async () => {
    const afternoonRast = { ...RAST, name: 'Fikan', startTime: new Date(Date.UTC(1970, 0, 1, 14, 0)), endTime: new Date(Date.UTC(1970, 0, 1, 14, 20)) };
    const noon = lesson('n', 1, 720);
    const late = lesson('z', 1, 870);
    (readSwapData as jest.Mock).mockResolvedValue({ ...week([morning, late]), rasts: [RAST, afternoonRast] });
    const said = await rastBeforeWarnings(askedOfThe(transaction(false), [RAST, afternoonRast]), user, base.data.academicYearId, [lifted(noon)], new Map([['n', slot(noon)]]));
    expect(said).toEqual([{ code: 'NO_LESSON_BEFORE_RAST', params: { className: 'C1', day: 1, rast: 'Fikan' } }]);
  });

  it('puts a lesson lifted AND changed in one request back with the classes and weeks it had', async () => {
    const theirs = lesson('k', 1, 630, { studentGroupId: 'c2' });
    const withClass = { ...slot(morning), recurrence: 'ALL_WEEKS' as const, startDate: null, endDate: null, extraGroupIds: ['c2'] };
    expect(await tell([theirs], [lifted(morning)], new Map([['m', withClass]]))).toEqual([{ code: 'NO_LESSON_BEFORE_RAST', params: { className: 'C2', day: 1, rast: 'Rasten' } }]);
    const evenLater = { ...later, recurrence: 'EVEN_WEEKS' as const };
    const allWeeks = { ...slot(morning), recurrence: 'ALL_WEEKS' as const, startDate: null, endDate: null, extraGroupIds: [] };
    expect(await tell([evenLater], [{ ...lifted(morning), recurrence: 'ODD_WEEKS' }], new Map([['m', allWeeks]]))).toEqual([MONDAY_LOST]);
  });

  it('says every class and day a write leaves without a lesson before the rast, each once', async () => {
    const theirs = lesson('k', 1, 630, { studentGroupId: 'c2' });
    const shared = { ...morning, extraGroupIds: ['c2'] };
    const tuesday = lesson('t', 2, 480);
    const tuesdayLater = lesson('u', 2, 630);
    const from = new Map([
      ['m', slot(shared)],
      ['t', slot(tuesday)],
    ]);
    const said = await tell([later, theirs, tuesdayLater], [{ ...lifted(shared), extraGroupIds: ['c2'] }, lifted(tuesday)], from);
    expect(said.map(({ params }) => `${params['className']}|${params['day']}`).sort()).toEqual(['C1|1', 'C1|2', 'C2|1']);
  });

  // A lift and a change of weeks ask the judge nothing, so it may have read no rast: the write says whether the school has one.
  it('asks the week of such a write where the school has a rast that asks, though the judge noted no times, and not otherwise', async () => {
    const counted = transaction(false);
    noteSchoolAsksBefore(counted);
    expect(await tell([later], [lifted(morning)], new Map([['m', slot(morning)]]), counted)).toEqual([MONDAY_LOST]);
    (readSwapData as jest.Mock).mockClear();
    expect(await tell([later], [lifted(morning)], new Map([['m', slot(morning)]]), transaction(false))).toEqual([]);
    expect(await tell([morning, later], [written(morning)], new Map([['m', slot(morning)]]), counted)).toEqual([]);
    expect(readSwapData).not.toHaveBeenCalled();
  });

  it('is asked of a Ta in too, with no rule of a week written under, and said with the class and the rast', async () => {
    (readSwapData as jest.Mock).mockResolvedValue(week([moved, later]));
    const tx = askedOfThe();
    const breach = await weekRulesBroughtByWrite(tx, user, base.data.academicYearId, [written(moved)], new Map([['m', slot(morning)]]));
    expect(breach).toEqual({ code: 'RAST_BEFORE', groupId: 'c1', className: 'C1', dayOfWeek: 1, rast: 'Rasten' });
    expect(broughtParams(breach!)).toEqual({ className: 'C1', rast: 'Rasten' });
  });
});
