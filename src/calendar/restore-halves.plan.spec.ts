import { pairTemplates } from './restore-calendar';
import { cutRunsTheVersionHolds, runsToJoin, runsTheVersionHolds, type VersionTemplate, type YearTemplate } from './restore-halves';

/*
 * THE WHOLE PLAN OF A RESTORE, OVER RANDOM WORLDS, WITH NO DATABASE (g659). The unit tests of restore-halves.ts ask each function for what it finds; a restore runs them one after the other on
 * the state the one before left (joinHalvesTheVersionHolds, then runsToJoin and the joins, then cutRunsTheVersionHolds and the cuts, then pairTemplates), and what has to hold is that the three read the
 * same match of the year's chains with the version's. Here the rows are the dates each lesson's weeks give it; a row is LOST when its lesson ends up without the date in its weeks (or is replaced).
 * The worlds are one to three lessons of one class and subject (the same weeks, so the same whole), each on a weekday and an hour of its own, each cut at random Mondays in the version and,
 * independently, in the year. Every world is run with the ids in both orders.
 */
const DAY = 86_400_000;
const plus = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00.000Z`) + n * DAY).toISOString().slice(0, 10);
const Y0 = '2082-08-17'; // a Monday, in a year with 2026's calendar (2082-08-14 is a Friday)
const Y1 = '2083-06-14';
const MONDAYS = Array.from({ length: 43 }, (_unused, week) => plus(Y0, week * 7));

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Half = YearTemplate & { rows: Set<string> };
const SPOTS = [
  { dayOfWeek: 1, startTime: '08:00', endTime: '08:45' },
  { dayOfWeek: 3, startTime: '10:00', endTime: '10:45' },
  { dayOfWeek: 5, startTime: '13:00', endTime: '13:45' },
];

/** The halves of one lesson cut at `cuts` (week numbers), each cut from the half before, from the first, or from an earlier one. */
function halves(spot: number, cuts: number[], label: (index: number) => string, pick: () => number): Array<YearTemplate & { parent: number }> {
  const weeks = [...new Set(cuts)].sort((a, b) => a - b);
  return [null, ...weeks].map((from, index) => ({
    id: label(index),
    subjectId: 's',
    studentGroupId: 'g',
    teacherId: 't',
    coTeacherId: null,
    roomId: null,
    ...SPOTS[spot]!,
    isParked: false,
    recurrence: 'ALL_WEEKS' as const,
    startDate: from === null ? null : MONDAYS[from]!,
    endDate: index < weeks.length ? plus(MONDAYS[weeks[index]!]!, -1) : null,
    extraGroupIds: [],
    studentIds: [],
    parent: index === 0 ? -1 : [index - 1, index - 1, 0, Math.floor(pick() * index)][Math.floor(pick() * 4)]!,
  }));
}

const rowsOf = (half: YearTemplate): Set<string> => {
  const rows = new Set<string>();
  for (let day = Y0; day <= Y1; day = plus(day, 1)) {
    const weekday = new Date(`${day}T00:00:00.000Z`).getUTCDay() || 7;
    if (weekday === half.dayOfWeek && (half.startDate === null || day >= half.startDate) && (half.endDate === null || day <= half.endDate)) rows.add(`${half.dayOfWeek}@${day}`);
  }
  return rows;
};

/** One world: the year's halves (with their rows) and the version's, `order` giving the ids their order ('a' before 'z' or the reverse) and the lists theirs. */
function world(seed: number, lessons: number, order: 'forward' | 'backward') {
  const pick = random(seed);
  const cutsOf = () => Array.from({ length: [0, 1, 1, 2, 2, 3][Math.floor(pick() * 6)]! }, () => 1 + Math.floor(pick() * 40));
  const year: Half[] = [];
  const version: VersionTemplate[] = [];
  for (let lesson = 0; lesson < lessons; lesson += 1) {
    const rank = order === 'forward' ? lesson : lessons - 1 - lesson;
    const yearCuts = cutsOf();
    const versionCuts = pick() < 0.15 ? yearCuts : cutsOf();
    const y = halves(lesson, yearCuts, (index) => `y${rank}-${index}`, pick);
    const v = halves(lesson, versionCuts, (index) => `v${rank}-${index}`, pick);
    for (const half of y) year.push({ ...half, splitOfId: half.parent < 0 ? null : y[half.parent]!.id, rows: rowsOf(half) });
    for (const half of v) version.push({ ...half, versionId: half.id, splitOfVersionId: half.parent < 0 ? null : v[half.parent]!.id });
  }
  return order === 'forward' ? { year, version } : { year: [...year].reverse(), version: [...version].reverse() };
}

/** A restore's plan on the pure functions, and what it does to the rows. */
function restore(input: { year: Half[]; version: VersionTemplate[] }) {
  let current: Half[] = input.year.map((half) => ({ ...half, rows: new Set(half.rows) }));
  const restored = input.version.map(({ versionId: _versionId, splitOfVersionId: _splitOfVersionId, ...fields }) => fields);
  const byId = (id: string): Half => current.find((half) => half.id === id)!;
  const join = (first: Half, later: readonly YearTemplate[], endDate: string | null) => {
    const gone = new Set(later.map((half) => half.id));
    for (const half of later) for (const row of byId(half.id).rows) first.rows.add(row);
    first.endDate = endDate;
    for (const half of current) if (half.splitOfId && gone.has(half.splitOfId) && !gone.has(half.id)) half.splitOfId = first.id;
    current = current.filter((half) => !gone.has(half.id));
  };
  for (const run of runsTheVersionHolds(current, restored)) join(byId(run[0]!.id), run.slice(1), run[run.length - 1]!.endDate);
  for (const run of runsToJoin(current, input.version)) join(byId(run.first.id), run.later, run.later[run.later.length - 1]!.endDate);
  let made = 0;
  for (const run of cutRunsTheVersionHolds(current, input.version)) {
    const lesson = byId(run.lesson.id);
    const parts = run.halves.map((weeks, index) => (index === 0 ? lesson : { ...lesson, id: `cut${made++}`, startDate: weeks.startDate, endDate: weeks.endDate, splitOfId: lesson.id, rows: new Set<string>() }));
    for (const row of [...lesson.rows]) {
      const date = row.split('@')[1]!;
      const owner = [...run.halves.keys()].filter((index) => index === 0 || date >= run.halves[index]!.startDate!).pop()!;
      if (owner !== 0) {
        lesson.rows.delete(row);
        parts[owner]!.rows.add(row);
      }
    }
    lesson.endDate = run.halves[0]!.endDate;
    current.push(...parts.slice(1));
  }
  const pairing = pairTemplates(current, restored);
  const lost: string[] = [];
  for (const id of pairing.replaced) for (const row of byId(id).rows) lost.push(`replaced ${row}`);
  pairing.from.forEach((match, index) => {
    if (!match) {
      lost.push(`made ${index}`);
      return;
    }
    const want = input.version[index]!;
    for (const row of byId(match.id).rows) {
      const date = row.split('@')[1]!;
      if ((want.startDate && date < want.startDate) || (want.endDate && date > want.endDate)) lost.push(`outside ${row}`);
    }
  });
  const shape = pairing.from.map((match, index) => `${index}:${match ? (match.exact ? 'same' : 'moved') : 'new'}`).join(' ');
  return { lost, made, kept: current.filter((half) => input.year.some((own) => own.id === half.id)).length, shape };
}

describe('the plan of a restore over random worlds (g659)', () => {
  for (const lessons of [1, 2, 3]) {
    it(`loses no row and replaces no lesson, with the ids in either order, for ${lessons} lesson(s) of a class and subject with the same weeks`, () => {
      for (let seed = 1; seed <= 400; seed += 1) {
        const forward = restore(world(seed * 7919 + lessons, lessons, 'forward'));
        const backward = restore(world(seed * 7919 + lessons, lessons, 'backward'));
        expect({ seed, lost: forward.lost }).toEqual({ seed, lost: [] });
        expect({ seed, lost: backward.lost }).toEqual({ seed, lost: [] });
        // the lessons that are kept (and so their ids) are the same whatever the order of the ids is
        expect({ seed, kept: backward.kept, made: backward.made }).toEqual({ seed, kept: forward.kept, made: forward.made });
      }
    });
  }
});
