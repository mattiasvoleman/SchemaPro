import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { teacherTimesBreaches, teacherTimesOf } from '../common/teacher-times';
import { makeWorld } from './__fixtures__/swap-world';
import { SwapContext } from './swap-context';
import type { SwapData } from './swap-snapshot';
import type { SwapLesson } from './swap-types';

/*
 * The board against the engine about one lesson and the places it may be laid at, under a teacher's lunch and rest (src/common/__fixtures__/board-teacher-times-cases.json, written and held
 * by optimization-engine/tests/test_board_teacher_times_oracle.py, which asks it with the requests of src/optimization/teacher-times-request.engine.spec.ts). Where the standing week keeps the
 * rules, and where two locked lessons already break a night, the two answer alike. Where the week is short of a lunch already, the engine refuses every place, and the board allows what takes
 * nothing more.
 */

/** [day, start, end, weeks] */
type Lock = [number, number, number, 'A' | 'O' | 'E'];

interface Case {
  lunch: [number, number, number] | null;
  rest: number | null;
  minutes: number;
  locks: Lock[];
  reserved: Array<[number, number, number]>;
  /** [day, start] */
  asked: Array<[number, number]>;
  engine: number[];
}

const { cases } = JSON.parse(readFileSync(join(__dirname, '../common/__fixtures__/board-teacher-times-cases.json'), 'utf8')) as { cases: Case[] };
const RECURRENCE = { A: 'ALL_WEEKS', O: 'ODD_WEEKS', E: 'EVEN_WEEKS' } as const;
const base = makeWorld({ seed: 1, classes: 1, perClass: 0 });

const lessonOf = (id: string, [day, start, end, weeks]: Lock): SwapLesson => ({
  id,
  subjectId: 's1',
  subjectName: '',
  studentGroupId: `g-${id}`,
  groupName: '',
  teacherId: 't1',
  coTeacherId: null,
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

const rulesOf = (of: Case) => teacherTimesOf({ lunchMinutes: of.lunch?.[2] ?? null, lunchStart: of.lunch?.[0] ?? null, lunchEnd: of.lunch?.[1] ?? null, restMinutes: of.rest })!;
const closedOf = (of: Case) => of.reserved.map(([dayOfWeek, startMinutes, endMinutes]) => ({ dayOfWeek, startMinutes, endMinutes }));

/** Which of the two the standing lessons alone leave short, in some week. */
function brokenAlready(of: Case): { lunch: boolean; rest: boolean } {
  const lessons = of.locks.map((lock, at) => lessonOf(`l${at}`, lock));
  const found = teacherTimesBreaches(rulesOf(of), lessons, closedOf(of), new Set(lessons.map((lesson) => lesson.id)));
  // A day with no lesson in it can be short by its reservation alone, which no lesson takes part in.
  const reservedAway =
    of.lunch !== null && of.reserved.some(([day, start, end]) => !(start <= of.lunch![0] && end >= of.lunch![1]) && Math.max(start - of.lunch![0], of.lunch![1] - end) < of.lunch![2]);
  return { lunch: reservedAway || found.some((breach) => breach.kind === 'LUNCH'), rest: found.some((breach) => breach.kind === 'REST') };
}

/** The places the board lets the lesson be laid at, by their index among those asked. */
function boardAllows(of: Case): number[] {
  const data: SwapData = {
    ...base.data,
    lessons: of.locks.map((lock, at) => lessonOf(`l${at}`, lock)),
    posts: [],
    constraints: of.reserved.map(([dayOfWeek, startMinutes, endMinutes]) => ({ resourceType: 'TEACHER', userId: 't1', roomId: null, studentGroupId: null, dayOfWeek, startMinutes, endMinutes })) as never,
    teacherRules: new Map(),
    teacherTimes: new Map([['t1', rulesOf(of)]]),
    rasts: [],
    lunch: null,
  };
  const context = new SwapContext(data, { unplaced: [], closedWeeks: null, sharedRooms: new Set() });
  const brick = lessonOf('fill:k', [1, 0, 0, 'A']);
  return of.asked.flatMap(([dayOfWeek, startMinutes], at) =>
    context.weekRulesPassedBy([{ lesson: brick, to: { dayOfWeek, startMinutes, endMinutes: startMinutes + of.minutes } }], new Set()) === null ? [at] : [],
  );
}

describe('the board and the engine about a teacher’s lunch and rest', () => {
  const standing = cases.map((of, at) => ({ at, of, broken: brokenAlready(of) }));
  const kept = standing.filter(({ broken }) => !broken.lunch && !broken.rest);
  const nights = standing.filter(({ broken }) => !broken.lunch && broken.rest);
  const lunches = standing.filter(({ broken }) => broken.lunch);
  const differing = (worlds: typeof standing) =>
    worlds.flatMap(({ at, of }) => {
      const board = boardAllows(of);
      return JSON.stringify(board) === JSON.stringify(of.engine) ? [] : [{ at, board: board.map((index) => of.asked[index]), engine: of.engine.map((index) => of.asked[index]) }];
    });

  it('answer alike where the standing week keeps the rules', () => {
    expect(differing(kept)).toEqual([]);
  });

  it('answer alike where two locked lessons already break a night', () => {
    expect(differing(nights)).toEqual([]);
  });

  it('refuses nothing the engine takes, where a lunch is short already', () => {
    for (const { at, of } of lunches) {
      const board = new Set(boardAllows(of));
      expect([at, of.engine.filter((index) => !board.has(index))]).toEqual([at, []]);
    }
  });

  it('has worlds of every kind, that ask something of both rules', () => {
    expect(kept.length).toBeGreaterThan(60);
    // Broken nights where the engine still refuses some places and takes others.
    expect(nights.filter(({ of }) => of.engine.length > 0 && of.engine.length < of.asked.length).length).toBeGreaterThan(15);
    expect(lunches.length).toBeGreaterThan(3);
    for (const rule of ['lunch', 'rest'] as const) {
      expect(kept.filter(({ of }) => of[rule] !== null && of.engine.length < of.asked.length).length).toBeGreaterThan(15);
    }
  });
});
