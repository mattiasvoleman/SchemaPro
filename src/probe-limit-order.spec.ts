import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * A `LIMIT 1` with no ORDER BY picks the row the heap happens to return first, and the heap order is not the insertion order after a delete or an update (heap-order-is-not-insertion-order):
 * a probe that takes "the first lesson of the class" that way is green until the day a vacuum or an earlier statement moves a row, and then it is red on a CI run nobody can reproduce
 * (g639 F4/F6). This holds the probes to naming the order in the statement. A row of a statement that does not care which row it gets (any session that blocks another) is allowed by name, with
 * the reason beside it.
 */

const PROBES = join(__dirname, '..', 'scripts', 'test');
const WINDOW = 600;

/** The statements that take any row on purpose: file, the text before its LIMIT, and why. */
const ANY_ROW: ReadonlyArray<{ file: string; before: string; why: string }> = [
  { file: 'prisma-adapter-probe.ts', before: 'pg_blocking_pids(pid)) LIMIT 1', why: 'any session that waits on the holder is the one asked for' },
];

/** The LIMIT 1 of a text that has no ORDER BY in its own statement, as the few words before it say. */
export function unorderedLimitsIn(text: string, file = ''): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/\bLIMIT 1\b(?!\d)/g)) {
    const before = text.slice(Math.max(0, match.index - WINDOW), match.index);
    // The statement's own text: from the last place a statement can begin before it (a backtick opens it, a `;` ends the one before).
    const statement = before.slice(Math.max(before.lastIndexOf('`'), before.lastIndexOf(';')) + 1);
    if (/ORDER BY/i.test(statement)) continue;
    const quoted = `${before.slice(-70)}${match[0]}`.replace(/\s+/g, ' ');
    if (ANY_ROW.some((allowed) => allowed.file === file && quoted.includes(allowed.before))) continue;
    found.push(quoted.trim());
  }
  return found;
}

describe('the probes name the order of a LIMIT 1 (g639 F4/F6)', () => {
  const files = readdirSync(PROBES).filter((name) => name.endsWith('.ts'));

  it('reads the probes it holds', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it.each(files)('%s has no LIMIT 1 without an ORDER BY', (file) => {
    expect(unorderedLimitsIn(readFileSync(join(PROBES, file), 'utf8'), file)).toEqual([]);
  });

  it('finds a LIMIT 1 with no order, in a subselect and in a statement of its own, and passes one that names it', () => {
    expect(unorderedLimitsIn('await q(`SELECT id FROM "MasterLessons" WHERE "schoolId" = $1 LIMIT 1`)')).toHaveLength(1);
    expect(unorderedLimitsIn('`UPDATE "T" SET a = 1 WHERE id = (SELECT id FROM "T" WHERE b = $1 LIMIT 1)`')).toHaveLength(1);
    expect(unorderedLimitsIn('`SELECT id FROM "T" ORDER BY id LIMIT 1` and `SELECT id FROM "U" LIMIT 1`')).toHaveLength(1);
    expect(unorderedLimitsIn('`SELECT id FROM "T" WHERE b = $1 ORDER BY id LIMIT 1`')).toEqual([]);
    expect(unorderedLimitsIn('`SELECT id FROM "T"\n ORDER BY id\n LIMIT 1`')).toEqual([]);
    // LIMIT 10 is not LIMIT 1.
    expect(unorderedLimitsIn('`SELECT id FROM "T" LIMIT 10`')).toEqual([]);
  });
});
