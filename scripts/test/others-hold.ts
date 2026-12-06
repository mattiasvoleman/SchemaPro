/**
 * What the schools that are not a probe's hold of the tables the probe writes, table by table and school by school: a probe that commits says with it that it touched its own
 * schools' rows only (probe-kasta-utkast (kc), probe-aterstall-skrivningar (rk)), and, when it did not, which table of which school moved and how many rows it held before and after.
 *
 * Kept by table and school rather than as one string of the whole. (kc) used to compare the JSON of ONE `UNION ALL` of the five tables, and main's run of 2026-12-06 (47655171666)
 * failed it once, most likely with no row changed: the arms of a UNION ALL come in no promised order, and once the statistics of CalendarLessons (`discard` analyses them while the
 * school's 13 020 rows stand) and of PublicationPendingRemovals (an autovacuum may analyse them in the 1.6 s that school's recorded rows stand) have both been made on big tables,
 * the planner reads the five arms as a `Gather` over a `Parallel Append`, whose rows may come back in another order than before the probe's school was made (the old probe fails so
 * on a real database when PublicationPendingRemovals is analysed at that moment, with no row of another school written). Keyed by table and school, the order does not matter, and a
 * change says which table of which school moved, how many rows it held before and after, and, for a small one, which rows and the transaction that wrote them.
 */
import type { PrismaClient } from '@prisma/client';

/** A table, and the expression over its row `x` that tells its rows apart (the id, and whatever else of the row the probe wants to see unchanged). */
export interface HeldTable {
  table: string;
  key: string;
}

/** "CalendarLessons of rls-fixture-school" → the number of rows, a hash of their keys and, for a table of at most LISTED rows, each row's key with the transaction that wrote it. */
export type Held = Map<string, { n: number; h: string; w: string; rows: string[] | null }>;

/** A table of a school with at most this many rows is read with its rows (key and writer), so that a failure can say which rows went and which came; a larger one only by count and hash. */
const LISTED = 200;
/** How many rows of each kind a failure line names. */
const NAMED = 3;

export async function othersHold(owner: PrismaClient, marker: string, tables: HeldTable[]): Promise<Held> {
  const parts = tables.map(
    ({ table, key }) => `SELECT '${table}' AS t, x."schoolId" AS s, count(*)::int AS n, md5(string_agg(${key}, ',' ORDER BY ${key})) AS h,
            md5(string_agg(x.xmin::text, ',' ORDER BY ${key})) AS w,
            CASE WHEN count(*) <= ${LISTED} THEN array_agg(${key} || ' [transaction ' || x.xmin::text || ']' ORDER BY ${key}) END AS r FROM "${table}" x GROUP BY x."schoolId"`,
  );
  const rows = await owner.$queryRawUnsafe<Array<{ t: string; slug: string; n: number; h: string; w: string; r: string[] | null }>>(
    `SELECT u.t, sc.slug, u.n, u.h, u.w, u.r FROM (${parts.join(' UNION ALL ')}) u JOIN "Schools" sc ON sc."id" = u.s WHERE sc.slug NOT LIKE '${marker}-%'`,
  );
  return new Map(rows.map((row) => [`${row.t} of ${row.slug}`, { n: row.n, h: row.h, w: row.w, rows: row.r }]));
}

/** The rows that one reading has and the other has not, as a clause of a failure line (nothing when either reading is of a table too large to list). */
function named(label: string, from: string[] | null | undefined, against: string[] | null | undefined): string {
  if (!from || against === null) return '';
  const there = new Set(against ?? []);
  const differing = from.filter((row) => !there.has(row));
  if (differing.length === 0) return '';
  return `; ${label}: ${differing.slice(0, NAMED).join(', ')}${differing.length > NAMED ? `, and ${differing.length - NAMED} more` : ''}`;
}

/** What moved between two readings, one line for each table of a school: its rows before and after, or that it holds as many as before but not the same. */
export function othersMoved(before: Held, after: Held): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].sort().flatMap((key) => {
    const was = before.get(key);
    const is = after.get(key);
    if (was?.n === is?.n && was?.h === is?.h && was?.w === is?.w) return [];
    const same = was !== undefined && is !== undefined && was.n === is.n;
    const rewritten = was !== undefined && is !== undefined && was.n === is.n && was.h === is.h;
    return [`${key}: ${was?.n ?? 0} rows before, ${is?.n ?? 0} after${rewritten ? ' (the same rows, but written since: a row was updated, whatever it changed)' : same ? ' (as many, but not the same rows)' : ''}${named('gone', was?.rows, is?.rows)}${named('new', is?.rows, was?.rows)}`];
  });
}
