import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The dates of the RLS suite's Rastvakt cluster (sections 200–213) and of the two schools whose fixtures they stand on are in 2058/59, and this holds them there.
 *
 * Section 213 asks whether a decided pass "still ahead" falls outside an absence a teacher ends early, and a pass is ahead by the database's clock. With the pass on
 * Monday 2 September 2030 the section failed from that day, 12:00 UTC, in every run after it (found by running the suite at moved clocks, rm 2026-12-10 ~06:35). The dates
 * were moved 28 years: the same date on the same weekday, the same ISO weeks and the same side of the summer-time switch, so nothing else in the sections moved.
 *
 * It is the same bomb in another year, and this is its fuse: three years before the earliest date of the cluster (the school year's start, 2058-08-15, so from 2055-08-15), a
 * unit test says so, while there is time to move them again (28 more years: add 28 to every year of the cluster in scripts/test/rls-policies.sql, sections 200–213, and of the
 * two schools' fixtures in scripts/test/rls-fixtures.sql, and run the suite). It reads two files and imports nothing, so a mutation run, which runs the specs that import a mutated file,
 * has no use for it.
 *
 * WHAT IT GUARDS: the Rastvakt cluster and the two schools' fixtures, and nothing else of the suite. The three SQL files hold some hundred and seventeen other fixed dates from 2026-12-14
 * to 2057 (and sentinels from 2070); none bites before 2058, as the suite run at moved clocks from 2027 to 2057 shows (granskning g730, 1c), and a date that begins to bite is found the
 * same way, by running the suite after it, not by this test.
 */

const read = (file: string): string[] => readFileSync(join(__dirname, '..', 'scripts', 'test', file), 'utf8').split(/\r?\n/);

/** The lines from the first that matches `from` up to, not with, the first after it that matches `to`. */
function between(lines: string[], from: RegExp, to: RegExp): string[] {
  const start = lines.findIndex((line) => from.test(line));
  if (start < 0) throw new Error(`no line ${from} (the suite has been rearranged: this spec reads its sections by their headers)`);
  const end = lines.findIndex((line, index) => index > start && to.test(line));
  if (end < 0) throw new Error(`no line ${to} after ${from}`);
  return lines.slice(start, end);
}

/** The full dates (`YYYY-MM-DD`) in the statements of the lines (a comment names a date as a date it is not), with the line each is on. */
function datesIn(lines: string[]): Array<{ date: string; line: string }> {
  return lines.filter((line) => !line.trimStart().startsWith('--')).flatMap((line) => [...line.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)].map((match) => ({ date: match[1]!, line: line.trim() })));
}

/** How far ahead of the real day the cluster must stand, in years: the warning's length. */
const YEARS_AHEAD = 3;

/** Whether `date` is at least `YEARS_AHEAD` years after `today`, by the day (and not by the year, which would speak from the 1st of January of the third year before). */
export function isAheadEnough(date: string, today: Date): boolean {
  const limit = new Date(Date.UTC(today.getUTCFullYear() + YEARS_AHEAD, today.getUTCMonth(), today.getUTCDate()));
  return new Date(`${date}T00:00:00Z`).getTime() >= limit.getTime();
}

const earliest = (found: Array<{ date: string; line: string }>) => found.reduce((first, next) => (next.date < first.date ? next : first));

describe('the RLS suite\'s Rastvakt dates are ahead of the clock (section 213)', () => {
  // Sections 200 to 213, up to the next one in the file (250).
  const sections = between(read('rls-policies.sql'), /^-- Section 200:/, /^-- Section 250:/);
  // The two schools' own block (their years and passes, sections 200-203) and the block that plants the absences and the decided passes after it (sections 210-213); the matrix
  // school's pass, last in each, stands on that school's own year and is not read.
  const toTheMatrixSchool = /SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school'/;
  const fixtures = [
    ...between(read('rls-fixtures.sql'), /^-- Rastvaktsschema \(20261207090000\), sections 200–203:/, toTheMatrixSchool),
    ...between(read('rls-fixtures.sql'), /^-- Rastvakt i vardagen \(20261210090000\)/, toTheMatrixSchool),
  ];
  const today = new Date();

  it('reads what it holds: the cluster and the block have dates in them, and not a few', () => {
    expect(datesIn(sections).length).toBeGreaterThan(40);
    expect(datesIn(fixtures).length).toBeGreaterThan(10);
  });

  it('has every date of sections 200–213 at least three years ahead', () => {
    const first = earliest(datesIn(sections));
    expect({ date: first.date, line: first.line, aheadEnough: isAheadEnough(first.date, today) }).toEqual({ date: first.date, line: first.line, aheadEnough: true });
  });

  it('has every date of the two schools\' fixtures (their years, their passes, the absences and the decided passes) at least three years ahead', () => {
    const first = earliest(datesIn(fixtures));
    expect({ date: first.date, line: first.line, aheadEnough: isAheadEnough(first.date, today) }).toEqual({ date: first.date, line: first.line, aheadEnough: true });
  });

  it('says so three years before the earliest date, on the day: the school year\'s start of 2058, which is the first of the cluster\'s dates', () => {
    const first = earliest([...datesIn(sections), ...datesIn(fixtures)]);
    expect(first.date).toBe('2058-08-15');
    expect(isAheadEnough(first.date, new Date('2055-08-14T12:00:00Z'))).toBe(true);
    expect(isAheadEnough(first.date, new Date('2055-08-15T12:00:00Z'))).toBe(true);
    expect(isAheadEnough(first.date, new Date('2055-08-16T12:00:00Z'))).toBe(false);
    // Not by the year: the first of January of the year before the margin begins is no earlier a warning than the day it is.
    expect(isAheadEnough(first.date, new Date('2056-01-01T00:00:00Z'))).toBe(false);
    expect(isAheadEnough(first.date, new Date('2026-12-13T12:00:00Z'))).toBe(true);
  });

  it('holds the pass of section 213 where the fixtures plant it: on the same Monday', () => {
    // The two files name the one date, and a half-done shift (one file moved, the other not) leaves a pass the section cannot find.
    const planted = /DATE '(\d{4}-\d{2}-\d{2})', garden, timestamptz/.exec(fixtures.join('\n'));
    expect(planted).not.toBeNull();
    const date = planted![1]!;
    expect(new Date(`${date}T00:00:00Z`).getUTCDay()).toBe(1);
    expect(sections.join('\n')).toContain(`timestamptz '${date} 07:00 UTC'`);
    expect(sections.join('\n')).toContain(`timestamptz '${date} 12:00 UTC'`);
  });
});
