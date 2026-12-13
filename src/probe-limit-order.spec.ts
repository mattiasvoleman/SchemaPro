import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * A `LIMIT 1` with no ORDER BY picks the row the heap happens to return first, and the heap order is not the insertion order after a delete or an update (heap-order-is-not-insertion-order):
 * a probe that takes "the first lesson of the class" that way is green until the day a vacuum or an earlier statement moves a row, and then it is red on a CI run nobody can reproduce
 * (g639 F4/F6). This holds the probes to naming the order in the statement. A row of a statement that does not care which row it gets (any session that blocks another) is allowed by name, with
 * the reason beside it.
 *
 * WHAT IT READS: `scripts/test/*.ts`, and nothing else. The `.sql` files of that folder are not read: the suite and its owner checks hold some seventy `LIMIT 1` with no order of their own
 * (the review of g702 counted 67 in rls-policies.sql and 6 in rls-owner-checks.sql), most of them a row of a table the statement before it has just emptied or made, and a rule that read them
 * would be red on all of them at once. They are a follow-up, a file at a time, and not something this spec says is fine (g702 F1).
 */

const PROBES = join(__dirname, '..', 'scripts', 'test');
const WINDOW = 600;

/** The statements that take any row on purpose: file, the text before its LIMIT, and why. */
const ANY_ROW: ReadonlyArray<{ file: string; before: string; why: string }> = [
  { file: 'prisma-adapter-probe.ts', before: 'pg_blocking_pids(pid)) LIMIT 1', why: 'any session that waits on the holder is the one asked for' },
];

/**
 * The LIMIT 1 of a text that has no ORDER BY of its own, as the few words before it say. "Of its own" is the LIMIT's own level: a group in parentheses is another level (a window function's or an
 * aggregate's ORDER BY, the ORDER BY of the subselect beside it), and the `(` that opens the LIMIT's own subselect, a backtick or a `;` ends the statement. Any case and any white space
 * between LIMIT and 1.
 */
export function unorderedLimitsIn(text: string, file = ''): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/\bLIMIT\s+1\b(?![\d.])/gi)) {
    const before = text.slice(Math.max(0, match.index - WINDOW), match.index);
    let depth = 0;
    let own = '';
    for (let at = before.length - 1; at >= 0; at--) {
      const char = before[at]!;
      if (char === ')') depth++;
      else if (char === '(') {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0) {
        if (char === '`' || char === ';') break;
        // A list of statements in single quotes (`['… ORDER BY id', '… LIMIT 1']`): the comma between two string literals ends the one before it, as a `;` would.
        if (char === ',' && before[at - 1] === "'" && own.trimStart().startsWith("'")) break;
        own = char + own;
      }
    }
    if (/\bORDER\s+BY\b/i.test(own)) continue;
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

  it('finds the LIMIT 1 whose own level has no order, though an ORDER BY stands elsewhere in the same statement, and in any case', () => {
    // The ORDER BY of the subselect beside it, of an aggregate and of a window function is not the LIMIT's.
    expect(unorderedLimitsIn('`UPDATE "T" SET a = (SELECT a FROM "U" ORDER BY id LIMIT 1) WHERE id = (SELECT id FROM "V" LIMIT 1)`')).toHaveLength(1);
    expect(unorderedLimitsIn('`SELECT array_agg(id ORDER BY id) FROM "T" WHERE x = (SELECT y FROM "U" LIMIT 1)`')).toHaveLength(1);
    expect(unorderedLimitsIn('`SELECT row_number() OVER (ORDER BY id), (SELECT id FROM "U" LIMIT 1) FROM "T"`')).toHaveLength(1);
    expect(unorderedLimitsIn('`WITH x AS (SELECT id FROM "T" ORDER BY id) SELECT id FROM x LIMIT 1`')).toHaveLength(1);
    expect(unorderedLimitsIn('`select id from "T" limit 1`')).toHaveLength(1);
    expect(unorderedLimitsIn('`SELECT id FROM "T"\n LIMIT\n 1`')).toHaveLength(1);
    expect(unorderedLimitsIn('`SELECT id FROM "T" ORDER BY lower(name), id LIMIT 1`')).toEqual([]);
    expect(unorderedLimitsIn('`select id from "T" order by id limit 1`')).toEqual([]);
    // A `;` ends the statement before it: the order of the first is not the second's.
    expect(unorderedLimitsIn('`SELECT id FROM "T" ORDER BY id; SELECT id FROM "U" LIMIT 1`')).toHaveLength(1);
  });

  it('ends a statement at the comma between two single-quoted ones, and only there (g702 F1)', () => {
    // A list of statements: the first one's order is not the second's.
    expect(unorderedLimitsIn(`['SELECT id FROM "T" ORDER BY id LIMIT 1', 'SELECT id FROM "U" LIMIT 1']`)).toHaveLength(1);
    expect(unorderedLimitsIn(`[\n  'SELECT id FROM "T" ORDER BY id LIMIT 1',\n  'SELECT id FROM "U" LIMIT 1',\n]`)).toHaveLength(1);
    expect(unorderedLimitsIn(`['SELECT id FROM "T" LIMIT 1', 'SELECT id FROM "U" ORDER BY id LIMIT 1']`)).toHaveLength(1);
    expect(unorderedLimitsIn(`['SELECT id FROM "T" ORDER BY id LIMIT 1', 'SELECT id FROM "U" ORDER BY id LIMIT 1']`)).toEqual([]);
    // A comma inside one statement, after a literal or not, is not the end of it.
    expect(unorderedLimitsIn(`'SELECT id FROM "T" ORDER BY status = 'A', id LIMIT 1'`)).toEqual([]);
    expect(unorderedLimitsIn(`'SELECT id FROM "T" ORDER BY a, id LIMIT 1'`)).toEqual([]);
    expect(unorderedLimitsIn(`'SELECT id FROM "T" WHERE s IN ('A', 'B') ORDER BY id LIMIT 1'`)).toEqual([]);
  });

  it('lets through the statements it names, in the file it names, and nothing else of that file', () => {
    const waiting = "'SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid)) LIMIT 1'";
    expect(unorderedLimitsIn(waiting, 'prisma-adapter-probe.ts')).toEqual([]);
    expect(unorderedLimitsIn(waiting, 'probe-brickor.ts')).toHaveLength(1);
    expect(unorderedLimitsIn('`SELECT id FROM "T" LIMIT 1`', 'prisma-adapter-probe.ts')).toHaveLength(1);
    expect(unorderedLimitsIn('`UPDATE "T" SET a = 1 WHERE id = (SELECT id FROM "T" WHERE b = $1 ORDER BY id LIMIT 1)`')).toEqual([]);
  });
});
