import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeWorld } from './__fixtures__/swap-world';
import { SwapContext } from './swap-context';
import type { SwapData } from './swap-snapshot';
import type { SwapLesson } from './swap-types';

/*
 * The board against the engine about one lesson and the days it may lie on (src/common/__fixtures__/board-week-rules-cases.json, written and held by
 * optimization-engine/tests/test_board_week_rules_oracle.py, which asks it with the requests of src/optimization/week-rules-request.engine.spec.ts). The engine reads a
 * post's locked weekdays with no weeks; the board counts week by week. So the board never refuses a day the engine takes, and where every lesson runs every week the two
 * answer alike.
 */

/** [day, start, end, weeks, of the post, the teacher: 0 not on it, 1 leads it, 2 co-teaches it] */
type Lock = [number, number, number, 'A' | 'O' | 'E', 0 | 1, 0 | 1 | 2];

interface Case {
  maxPerDay: number | null;
  minDaysBetween: number | null;
  cap: number | null;
  days: number | null;
  minutes: number;
  locks: Lock[];
  engine: number[];
}

const fixture = JSON.parse(readFileSync(join(__dirname, '../common/__fixtures__/board-week-rules-cases.json'), 'utf8')) as { laidAt: number; cases: Case[] };
const WEEKDAYS = [1, 2, 3, 4, 5];
const RECURRENCE = { A: 'ALL_WEEKS', O: 'ODD_WEEKS', E: 'EVEN_WEEKS' } as const;
const base = makeWorld({ seed: 1, classes: 1, perClass: 0 });

const lessonOf = (id: string, [day, start, end, weeks, ofPost, role]: Lock): SwapLesson => ({
  id,
  subjectId: ofPost ? 's1' : 's2',
  subjectName: '',
  studentGroupId: ofPost ? 'c1' : `g-${id}`,
  groupName: '',
  teacherId: role === 1 ? 't1' : 't2',
  coTeacherId: role === 2 ? 't1' : null,
  roomId: null,
  dayOfWeek: day,
  startMinutes: start,
  endMinutes: end,
  recurrence: RECURRENCE[weeks],
  startDate: null,
  endDate: null,
  isLocked: true,
  isGenerated: false,
  extraGroupIds: [],
  studentIds: [],
});

/** The weekdays the board lets the lesson lie on. */
function boardAllows(of: Case, laidAt: number): number[] {
  const data: SwapData = {
    ...base.data,
    lessons: of.locks.map((lock, at) => lessonOf(`l${at}`, lock)),
    posts: [{ studentGroupId: 'c1', subjectId: 's1', blockId: null, minutesBefore: 0, minutesAfter: 0, distribution: { maxLessonsPerDay: of.maxPerDay, minDaysBetween: of.minDaysBetween } }],
    teacherRules: new Map([['t1', { maxTeachingMinutesPerDay: of.cap, maxTeachingDaysPerWeek: of.days, maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null }]]),
    placementLocks: [],
  };
  const context = new SwapContext(data);
  const lesson = lessonOf('new', [1, laidAt, laidAt + of.minutes, 'A', 1, 1]);
  return WEEKDAYS.filter((dayOfWeek) => context.weekRulesPassedBy([{ lesson, to: { dayOfWeek, startMinutes: laidAt, endMinutes: laidAt + of.minutes } }], new Set()) === null);
}

/** Every lesson every week, and no two of the post's already closer than its days apart: there the two read one sentence. */
const readAlike = (of: Case): boolean =>
  of.locks.every((lock) => lock[3] === 'A') &&
  (of.minDaysBetween === null ||
    of.locks.filter((lock) => lock[4] === 1).every((one) => of.locks.filter((lock) => lock[4] === 1).every((two) => one[0] === two[0] || Math.abs(one[0] - two[0]) >= of.minDaysBetween!)));

describe('the board and the engine, about the days one lesson may lie on', () => {
  const answered = fixture.cases.map((of) => ({ of, board: boardAllows(of, fixture.laidAt) }));

  it('takes every day the engine takes', () => {
    expect(answered.filter(({ of, board }) => of.engine.some((day) => !board.includes(day)))).toEqual([]);
  });

  it('answers as the engine does where every lesson runs every week and the standing week keeps its days apart', () => {
    const alike = answered.filter(({ of }) => readAlike(of));
    expect(alike.filter(({ of, board }) => board.join() !== of.engine.join())).toEqual([]);
    // The worlds ask something: many days are refused, in many worlds, and by each rule alone as well.
    expect(alike.length).toBeGreaterThan(60);
    expect(alike.reduce((sum, { of }) => sum + WEEKDAYS.length - of.engine.length, 0)).toBeGreaterThan(80);
    const rules = ['maxPerDay', 'minDaysBetween', 'cap', 'days'] as const;
    for (const rule of rules) {
      expect(alike.some(({ of }) => of.engine.length < WEEKDAYS.length && rules.every((other) => (other === rule) === (of[other] !== null)))).toBe(true);
    }
  });

  it('is the looser one somewhere the weeks differ, which is what the difference is', () => {
    expect(answered.some(({ of, board }) => !readAlike(of) && board.length > of.engine.length)).toBe(true);
  });
});
