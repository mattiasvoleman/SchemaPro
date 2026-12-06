/**
 * What the schools that are not a probe's hold of the tables the probe writes, table by table and school by school: a probe that commits says with it that it touched its own
 * schools' rows only (probe-kasta-utkast (kc), probe-aterstall-skrivningar (rk)), and, when it did not, which table of which school moved and how many rows it held before and after.
 *
 * Kept by table and school rather than as one string of the whole: main's run of 2026-12-06 failed (kc) once, on a runner, and the check said only that something had moved, so
 * nothing could be followed up. (The rows of a UNION ALL also come in no promised order; keyed, the order does not matter.)
 */
import type { PrismaClient } from '@prisma/client';

/** A table, and the expression over its row `x` that tells its rows apart (the id, and whatever else of the row the probe wants to see unchanged). */
export interface HeldTable {
  table: string;
  key: string;
}

/** "CalendarLessons of rls-fixture-school" → the number of rows and a hash of their keys. */
export type Held = Map<string, { n: number; h: string }>;

export async function othersHold(owner: PrismaClient, marker: string, tables: HeldTable[]): Promise<Held> {
  const parts = tables.map(
    ({ table, key }) => `SELECT '${table}' AS t, x."schoolId" AS s, count(*)::int AS n, md5(string_agg(${key}, ',' ORDER BY ${key})) AS h FROM "${table}" x GROUP BY x."schoolId"`,
  );
  const rows = await owner.$queryRawUnsafe<Array<{ t: string; slug: string; n: number; h: string }>>(
    `SELECT u.t, sc.slug, u.n, u.h FROM (${parts.join(' UNION ALL ')}) u JOIN "Schools" sc ON sc."id" = u.s WHERE sc.slug NOT LIKE '${marker}-%'`,
  );
  return new Map(rows.map((row) => [`${row.t} of ${row.slug}`, { n: row.n, h: row.h }]));
}

/** What moved between two readings, one line for each table of a school: its rows before and after, or that it holds as many as before but not the same. */
export function othersMoved(before: Held, after: Held): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].sort().flatMap((key) => {
    const was = before.get(key);
    const is = after.get(key);
    if (was?.n === is?.n && was?.h === is?.h) return [];
    const same = was !== undefined && is !== undefined && was.n === is.n;
    return [`${key}: ${was?.n ?? 0} rows before, ${is?.n ?? 0} after${same ? ' (as many, but not the same rows or not the same values)' : ''}`];
  });
}
