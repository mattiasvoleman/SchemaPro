import type { Client } from 'pg';

/**
 * Waits until everything that is committed now is below the horizon the SS12000 notices are counted by.
 *
 * A notice covers the changes with an id below `pg_snapshot_xmin(pg_current_snapshot())` (app.ss12000_due_notifications): every transaction below it has ended, so one that
 * commits late is never skipped. ANY transaction in the server that holds an id keeps the horizon at its own, in another database too, an autovacuum's ANALYZE among them. While it
 * does, a change that has been committed is told by a later tick and not by this one. That is the design, and nothing is lost; but a probe that looks at what ONE tick tells
 * must wait here first. Otherwise it falls for a notice that is only late ((sp-d) on a loaded host, twice on 2026-12-01: "0 notices for one change"), and where it says that nothing was
 * told it passes just because the horizon had not got there.
 *
 * Before a subscription too, when its first notice is looked at: its watermark is the horizon when it is made. Behind an older transaction that takes in changes
 * from before the subscription, which costs a consumer one read too many and a probe its count.
 *
 * `owner` must be outside a transaction: one of its own with an id would be waited for in vain.
 */
export async function horizonPassed(owner: Client, waitMs = 30_000): Promise<void> {
  // An id of its own, taken after every change committed so far and given back at once: the horizon is past them when it is past this one.
  const taken = (await owner.query<{ xid: string }>('SELECT pg_current_xact_id()::text AS xid')).rows[0]!.xid;
  const until = Date.now() + waitMs;
  for (;;) {
    const { passed } = (
      await owner.query<{ passed: boolean }>('SELECT pg_snapshot_xmin(pg_current_snapshot()) > $1::text::xid8 AS passed', [taken])
    ).rows[0]!;
    if (passed) return;
    if (Date.now() > until) {
      const held = (
        await owner.query<{ line: string }>(
          `SELECT format('pid %s (%s, %s) has id %s since %s: %s', pid, backend_type, coalesce(state, '-'), backend_xid, xact_start, left(query, 160)) AS line
             FROM pg_stat_activity WHERE backend_xid IS NOT NULL ORDER BY xact_start`,
        )
      ).rows;
      throw new Error(
        `the horizon has not passed ${taken} in ${waitMs} ms: ${held.map((row) => row.line).join('; ') || 'no transaction holds an id (a prepared one?)'}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
