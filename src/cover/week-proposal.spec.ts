import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { DayRead } from './cover-context';
import type { PersonDay, PersonLesson } from './cover-rules';
import { ApplyWeekDto } from './dto/cover.dto';
import { addHeld, asWritten, countedAsWritten, datesFrom, heldBy, WEEK_PROPOSAL_CAP, type Taken } from './week-proposal';

const H = 3_600_000;
const MON = '2026-10-12';
const TUE = '2026-10-13';
const week = { from: MON, to: '2026-10-18' };

const lesson = (id: string, date: string, status: PersonLesson['status'] = 'SCHEDULED'): PersonLesson => ({
  id,
  date,
  start: Date.parse(`${date}T08:00:00Z`),
  end: Date.parse(`${date}T08:00:00Z`) + H,
  status,
  studentGroupId: 'g',
  subjectId: 's',
});
const person = (userId: string, lessons: PersonLesson[], weekTeachingDates?: string[]): PersonDay => ({
  userId,
  isActiveTeacher: true,
  lessons,
  closures: [],
  preferredFree: [],
  bookings: [],
  absences: [],
  lunch: null,
  minDailyRestMinutes: null,
  pool: { member: false, hasEmployment: false, windows: [] },
  ...(weekTeachingDates ? { weekTeachingDates } : {}),
});
const reading = (...people: PersonDay[]): DayRead => ({
  days: new Map(people.map((p) => [p.userId, p])),
  employments: new Map(),
  poolMembers: new Set(),
});
const taken = (userId: string, lessonId: string, date: string, extra: Partial<Taken> = {}): Taken => ({
  userId,
  lessonId,
  date,
  minutes: 60,
  asSubstitute: false,
  ...extra,
});

describe('Fördela veckan', () => {
  it('looks at the days from today to Sunday: all of a week to come, none of a week gone by', () => {
    expect(datesFrom(week, '2026-10-16')).toEqual(['2026-10-16', '2026-10-17', '2026-10-18']);
    expect(datesFrom(week, '2026-10-12')).toHaveLength(7);
    expect(datesFrom(week, '2026-09-30')).toHaveLength(7);
    expect(datesFrom(week, '2026-10-19')).toEqual([]);
  });

  describe('the day as it will be once the earlier days are written', () => {
    const mondays = [lesson('m1', MON), lesson('m2', MON)];
    const tuesday = lesson('t1', TUE);
    // A's Monday is both of its lessons and Tuesday is one; B is somebody else.
    const reads = () =>
      new Map([
        [MON, reading(person('A', [...mondays, tuesday], [MON, TUE]), person('B', [], []))],
        [TUE, reading(person('A', [...mondays, tuesday], [MON, TUE]), person('B', [], []))],
      ]);

    it('takes the covered lesson off the absent teacher, and keeps the day a teaching day while something is left on it', () => {
      const day = asWritten(reads(), TUE, [taken('A', 'm1', MON)]).days.get('A')!;
      expect(day.lessons.map((row) => row.id)).toEqual(['m2', 't1']);
      expect(day.weekTeachingDates).toEqual([MON, TUE]);
    });

    it('a day with everything taken over is no teaching day any more', () => {
      const day = asWritten(reads(), TUE, [taken('A', 'm1', MON), taken('A', 'm2', MON)]).days.get('A')!;
      expect(day.lessons.map((row) => row.id)).toEqual(['t1']);
      expect(day.weekTeachingDates).toEqual([TUE]);
    });

    it('a cancelled lesson left on the day holds no time: the day is still emptied', () => {
      const read = new Map([
        [MON, reading(person('A', [mondays[0]!, lesson('x', MON, 'CANCELLED')], [MON]))],
        [TUE, reading(person('A', [], [MON]))],
      ]);
      expect(asWritten(read, TUE, [taken('A', 'm1', MON)]).days.get('A')!.weekTeachingDates).toEqual([]);
    });

    it('leaves everybody else, and the readings themselves, as they were', () => {
      const before = reads();
      const after = asWritten(before, TUE, [taken('A', 'm1', MON)]);
      expect(after.days.get('B')).toBe(before.get(TUE)!.days.get('B'));
      expect(before.get(TUE)!.days.get('A')!.lessons).toHaveLength(3);
      expect(asWritten(before, TUE, [])).toBe(before.get(TUE));
      // Somebody who is not among those read for the day is nobody to change.
      expect(asWritten(before, TUE, [taken('Z', 'm1', MON)]).days.has('Z')).toBe(false);
    });

    it('a person without a limit on their days has no teaching dates to change', () => {
      const read = new Map([
        [MON, reading(person('A', mondays))],
        [TUE, reading(person('A', mondays))],
      ]);
      expect(asWritten(read, TUE, [taken('A', 'm1', MON)]).days.get('A')).not.toHaveProperty('weekTeachingDates');
    });
  });

  describe('the ranking’s figures', () => {
    const row = { userId: 'A', weekLessons: 3, weekMinutes: 180, termLessons: 7, termMinutes: 420, heldTermMinutes: 0 };
    const counted = { counter: new Map([['A', row]]), weekMinutes: new Map([['A', 600]]) };
    const year = { startDate: '2026-08-17', endDate: '2027-06-11' };

    it('the absent teacher’s week is lighter by the lesson; their counter only if they stood on it as a vikarie', () => {
      const plain = countedAsWritten(counted, [taken('A', 'm1', MON)], TUE, year);
      expect(plain.weekMinutes.get('A')).toBe(540);
      expect(plain.counter.get('A')).toEqual(row);
      const vikarie = countedAsWritten(counted, [taken('A', 'm1', MON, { asSubstitute: true })], TUE, year);
      expect(vikarie.counter.get('A')).toMatchObject({ weekLessons: 2, termLessons: 6 });
      expect(counted.counter.get('A')).toEqual(row);
    });

    it('a lesson of the term before is the week’s, not this term’s', () => {
      const newYear = countedAsWritten(counted, [taken('A', 'm1', '2026-12-31', { asSubstitute: true })], '2027-01-01', year);
      expect(newYear.counter.get('A')).toMatchObject({ weekLessons: 2, termLessons: 7 });
    });
  });
});

describe('who has the absent person’s lessons that week', () => {
  const row = (absentTeacherId: string, status: string, substituteId: string | null) => ({ absentTeacherId, status, substituteId });

  it('counts the covered rows per absent person and vikarie, and no other row', () => {
    const held = heldBy([
      row('a', 'COVERED', 's'),
      row('a', 'COVERED', 's'),
      row('a', 'COVERED', 't'),
      row('b', 'COVERED', 's'),
      row('a', 'OPEN', 's'),
      row('a', 'HANDLED', 's'),
      row('a', 'CANCELLED', null),
    ]);
    expect([...held.get('a')!]).toEqual([['s', 2], ['t', 1]]);
    expect([...held.get('b')!]).toEqual([['s', 1]]);
    addHeld(held, 'a', 't');
    addHeld(held, 'c', 't');
    expect(held.get('a')!.get('t')).toBe(2);
    expect([...held.get('c')!]).toEqual([['t', 1]]);
  });

  it('counts the vikarie this pair’s decision named when the lesson has two, and the calendar’s when they have left it', () => {
    const both = { status: 'COVERED', substituteId: 's', coveringSubstituteIds: ['s', 't'] };
    const held = heldBy([
      { ...both, absentTeacherId: 'a', decidedSubstituteId: 's' },
      { ...both, absentTeacherId: 'b', decidedSubstituteId: 't' },
      // Somebody else put on the lesson by hand since: the one decided is not on it any more.
      { ...both, absentTeacherId: 'c', decidedSubstituteId: 'gone' },
    ]);
    expect([...held].map(([absent, theirs]) => [absent, ...theirs.keys()])).toEqual([
      ['a', 's'],
      ['b', 't'],
      ['c', 's'],
    ]);
  });
});

describe('the most rows of a week', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const refused = async (count: number) =>
    (
      await validate(
        plainToInstance(ApplyWeekDto, {
          basis: [{ date: MON, basis: 'a'.repeat(64) }],
          items: Array.from({ length: count }, () => ({ lessonId: id, absenceId: id, userId: id })),
        }),
      )
    ).map((error) => error.property);

  it('are as many in one apply as in one proposal, and no more', async () => {
    await expect(refused(WEEK_PROPOSAL_CAP)).resolves.toEqual([]);
    await expect(refused(WEEK_PROPOSAL_CAP + 1)).resolves.toEqual(['items']);
  });
});
