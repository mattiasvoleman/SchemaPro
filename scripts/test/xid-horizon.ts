import { strict as assert } from 'node:assert';
import type { Client } from 'pg';

/**
 * Waits until everything that is committed now is below the horizon the SS12000 notices are counted by.
 *
 * A notice covers the changes with an id below `pg_snapshot_xmin(pg_current_snapshot())` (app.ss12000_due_notifications): every transaction below it has ended, so one that
 * commits late is never skipped. ANY transaction in the server that holds an id keeps the horizon at its own, in another database too: a write that has not been committed, a prepared
 * transaction, a VACUUM FULL, an ANALYZE for the moment it writes its statistics (a plain VACUUM does not). While it does, a change that has been committed is told by a later tick and not by this one. That is the design, and nothing is lost; but a probe that looks at what ONE tick tells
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
      // Only the ids up to the one taken can hold it: a newer one is above the horizon that is waited for. (An id is read as its lower 32 bits.)
      const held = (
        await owner.query<{ line: string }>(
          `SELECT format('pid %s (%s, %s) has id %s since %s: %s', pid, backend_type, coalesce(state, '-'), backend_xid, xact_start, left(query, 160)) AS line, backend_xid::text::bigint AS id
             FROM pg_stat_activity WHERE backend_xid IS NOT NULL AND backend_xid::text::bigint <= $1::text::bigint % 4294967296
           UNION ALL
           SELECT format('prepared transaction %s has id %s since %s', gid, transaction, prepared), transaction::text::bigint
             FROM pg_prepared_xacts WHERE transaction::text::bigint <= $1::text::bigint % 4294967296
            ORDER BY id`,
          [taken],
        )
      ).rows;
      throw new Error(`the horizon has not passed ${taken} in ${waitMs} ms: ${held.map((row) => row.line).join('; ') || 'it passed while this was asked, or the ids have wrapped'}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * What a tick logged, when it went wrong for the school. The webhook delivery's tick and its deliveries never throw: a pass that fell, a notice that was not delivered and one
 * that could not be settled are lines in the log, and the same notice is sent again by a later tick. A probe that counts the notices would read that as "nothing was told" and then
 * as "told again" (which could be why (sp-h) fell once in g598's 31 runs; it was not shown). It says so here instead.
 *
 * A tick is for every school in the database, and CI's holds others' subscriptions (rls-fixtures.sql has one whose key has no signing secret, which is WEBHOOK_SECRET_MISSING at every
 * tick): a line about a subscription counts only when it is the school's own. A line about no subscription is about the whole tick, and always counts.
 */
export async function tickWentWell(owner: Client, schoolId: string, logged: readonly string[]): Promise<void> {
  const lines = logged.filter((line) => line.startsWith('SS12000 webhook'));
  if (lines.length === 0) return;
  const own = new Set((await owner.query<{ id: string }>('SELECT id::text AS id FROM "Ss12000Subscriptions" WHERE "schoolId" = $1', [schoolId])).rows.map((row) => row.id));
  const wrong = lines.filter((line) => {
    const id = /\[subscription=([0-9a-f-]{36})/.exec(line)?.[1];
    return id === undefined || own.has(id);
  });
  assert.deepEqual(wrong, [], 'the tick went wrong, so what it told says nothing of what is due');
}
