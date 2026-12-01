/**
 * The adapter probe's checks for what withRls gives the database: the transaction's own time as the transaction's statement_timeout
 * (PrismaService.claimsFor), through the real service on the API's role and real Postgres as CI runs it. Nothing is written: the
 * transactions hold an advisory lock and sleep.
 *
 *   tt-a  a statement of 6 s in a transaction of 1.5 s is cancelled by the database at 1.5 s (57014, read as "ran out" by outOfTime),
 *         not after its 6 s, and the lock the transaction held is free for another session within half a second of the error;
 *   tt-b  the setting is local: on a pool of one connection, the next statement outside a transaction has the session's own
 *         statement_timeout again, and the next transaction has its own time, not the last one's;
 *   tt-c  never above the database's own gate: with the session's gate at 3 s a transaction of 15 s runs with 3 s, with it at 60 s or
 *         none it runs with 15 s;
 *   tt-d  it costs no statement: withRls and one read is two statements (the session's, and the read) besides BEGIN and COMMIT;
 *   tt-e  the gate is read from the session's own setting and gives what pg_settings gives, for every spelling of it (ms, s, min, h, d) and under
 *         every IntervalStyle, and the setting is read without pg_settings (which builds a row for each of the database's settings);
 *   tt-f  a transaction time that is not a whole number of milliseconds (Prisma takes 1500.5) does not fail the request that sets the claims;
 *   tt-g  a statement that STARTS late in the transaction has its whole time from its own start: of a transaction of 1.5 s, a statement begun 1 s in is cancelled
 *         about 1.5 s after it began (2.5 s into the transaction), not at the transaction's end and not after the statement's own 6 s.
 */
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { outOfTime } from '../../src/common/bulk';
import { PrismaService } from '../../src/database/prisma.service';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

export const transactionTimeSlug = (marker: string) => `${marker}-transaktionstid`;

export async function sweepTransactionTimeSchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [transactionTimeSlug(marker)]);
}

export async function transactionTimeChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  await sweepTransactionTimeSchool(owner, marker);
  const slug = transactionTimeSlug(marker);
  const school = (await owner.query<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $1, 'Europe/Stockholm', now()) RETURNING id`, [slug])).rows[0]!;
  const admin = (
    await owner.query<{ id: string; authId: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "adminProfile", "updatedAt")
       VALUES ($1, $2, 'Tid', 'Tid', 'SCHOOL_ADMIN', gen_random_uuid(), true, 'FULL', now()) RETURNING id, "authId"`,
      [school.id, `${slug}@example.invalid`],
    )
  ).rows[0]!;
  const user = { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL' } as AuthenticatedUser;
  const shown = (tx: { $queryRaw: PrismaService['$queryRaw'] }) => tx.$queryRaw<Array<{ statement_timeout: string }>>`SHOW statement_timeout`.then((rows) => rows[0]!.statement_timeout);
  // A pool of one connection: the next statement is the same session's.
  const url = new URL(process.env['DATABASE_URL']!);
  url.searchParams.set('connection_limit', '1');
  const previous = process.env['DATABASE_URL'];
  process.env['DATABASE_URL'] = url.toString();
  const solo = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  try {
    await check('(tt-a) a statement longer than the transaction\'s time is cancelled by the database at that time, and the lock it held is free at once', async () => {
      const LOCK = 424_242;
      const watcher = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
      await watcher.connect();
      try {
        const started = performance.now();
        let holding = false;
        let freeAfter = -1;
        const poll = (async () => {
          while (freeAfter < 0 && performance.now() - started < 12_000) {
            await new Promise((resolve) => setTimeout(resolve, 20));
            if (!holding) continue;
            if ((await watcher.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK])).rows[0]!.ok) {
              freeAfter = performance.now() - started;
              await watcher.query(`SELECT pg_advisory_unlock($1)`, [LOCK]);
            }
          }
        })();
        let error: unknown;
        try {
          await api.withRls(
            user,
            async (tx) => {
              await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(${LOCK})) l`;
              holding = true;
              await tx.$queryRaw`SELECT 1 AS slept FROM pg_sleep(6)`;
            },
            { timeoutMs: 1500 },
          );
        } catch (caught) {
          error = caught;
        }
        const failedAfter = performance.now() - started;
        await poll;
        assert.equal(outOfTime(error), 'ran out', `the error was ${String(error)}`);
        assert.ok(failedAfter < 3500, `the statement ran on for ${failedAfter} ms in a transaction of 1 500`);
        assert.ok(freeAfter >= 0 && freeAfter - failedAfter < 500, `the lock was free after ${freeAfter} ms, the error came after ${failedAfter} ms`);
      } finally {
        await watcher.end();
      }
    });

    await check('(tt-b) the setting is local to the transaction: the next statement and the next transaction on the same connection have their own', async () => {
      const own = await solo.$queryRaw<Array<{ statement_timeout: string }>>`SHOW statement_timeout`.then((rows) => rows[0]!.statement_timeout);
      assert.equal(await solo.withRls(user, (tx) => shown(tx), { timeoutMs: 2000 }), '2s');
      assert.equal((await solo.$queryRaw<Array<{ statement_timeout: string }>>`SHOW statement_timeout`)[0]!.statement_timeout, own);
      assert.equal(await solo.withRls(user, (tx) => shown(tx), { timeoutMs: 15_000 }), '15s');
      assert.equal(await solo.withRls(user, (tx) => shown(tx), { timeoutMs: 120_000 }), '2min');
      assert.equal((await solo.$queryRaw<Array<{ statement_timeout: string }>>`SHOW statement_timeout`)[0]!.statement_timeout, own);
    });

    await check('(tt-c) never above the database\'s own gate: the lower of the two, and the transaction\'s time where there is no gate', async () => {
      try {
        for (const [gate, expected] of [['3s', '3s'], ['60s', '15s'], ['0', '15s']] as const) {
          await solo.$executeRawUnsafe(`SET statement_timeout = '${gate}'`);
          assert.equal(await solo.withRls(user, (tx) => shown(tx), { timeoutMs: 15_000 }), expected, `with the gate at ${gate}`);
        }
      } finally {
        await solo.$executeRawUnsafe(`RESET statement_timeout`);
      }
    });

    await check('(tt-d) it costs no statement: the session\'s one statement and the read, besides BEGIN and COMMIT', async () => {
      const sent: string[] = [];
      const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
      const original = prototype.query;
      prototype.query = function (this: Client, ...args: unknown[]) {
        const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
        if (!/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(String(text))) sent.push(String(text).replace(/\s+/g, ' ').slice(0, 60));
        return original.apply(this, args);
      };
      try {
        await solo.withRls(user, async (tx) => tx.$queryRaw`SELECT 1 AS one`);
      } finally {
        prototype.query = original;
      }
      assert.equal(sent.length, 2, JSON.stringify(sent));
      assert.match(sent[0]!, /set_config/);
    });

    await check('(tt-e) the gate is read from the session\'s own setting and gives what pg_settings gives, in every spelling of it and every IntervalStyle', async () => {
      const unit = { ms: 1, s: 1000, min: 60_000, h: 3_600_000, d: 86_400_000 } as const;
      const msOf = (text: string): number => {
        const read = /^(\d+)(ms|s|min|h|d)?$/.exec(text);
        assert.ok(read, `a statement_timeout shown as ${text}`);
        return Number(read[1]) * unit[(read[2] ?? 'ms') as keyof typeof unit];
      };
      const reference = async (): Promise<number> =>
        Number(
          (
            await solo.$queryRaw<Array<{ ms: string }>>`
              SELECT (CASE WHEN gate.ms = 0 THEN 15000 ELSE LEAST(gate.ms, 15000) END)::text AS ms
                FROM (SELECT setting::bigint AS ms FROM pg_settings WHERE name = 'statement_timeout') AS gate`
          )[0]!.ms,
        );
      // Gates of 2 s and up: a gate of a few milliseconds would cancel the statements of this very check.
      const gates = [0, 2000, 2500, 14_999, 15_000, 15_001, 59_999, 60_000, 90_000, 120_000, 3_599_999, 3_600_000, 5_400_000, 86_399_999, 86_400_000, 172_800_000, 2_147_483_647];
      try {
        for (const style of ['postgres', 'postgres_verbose', 'sql_standard', 'iso_8601']) {
          await solo.$executeRawUnsafe(`SET intervalstyle = '${style}'`);
          for (const gate of gates) {
            await solo.$executeRawUnsafe(`SET statement_timeout = ${gate}`);
            const expected = await reference();
            const given = msOf(await solo.withRls(user, (tx) => shown(tx), { timeoutMs: 15_000 }));
            assert.equal(given, expected, `with the gate at ${gate} ms under ${style}`);
          }
          // The reading of the text alone, for the small spellings no gate may be set to: whole ms, s, min, h and d.
          for (const text of ['0', '1ms', '999ms', '1500ms', '59s', '2min', '90min', '25h', '24d']) {
            const [row] = await solo.$queryRawUnsafe<Array<{ ms: string }>>(`SELECT (extract(epoch FROM '${text}'::interval) * 1000)::bigint::text AS ms`);
            assert.equal(Number(row!.ms), msOf(text), `${text} read as an interval under ${style}`);
          }
        }
      } finally {
        await solo.$executeRawUnsafe(`RESET statement_timeout`);
        await solo.$executeRawUnsafe(`RESET intervalstyle`);
      }
      // And the statement does not read pg_settings: what the database's own text shows is read as it is.
      const sent: string[] = [];
      const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
      const original = prototype.query;
      prototype.query = function (this: Client, ...args: unknown[]) {
        const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
        sent.push(String(text));
        return original.apply(this, args);
      };
      try {
        await solo.withRls(user, async (tx) => tx.$queryRaw`SELECT 1 AS one`);
      } finally {
        prototype.query = original;
      }
      assert.ok(sent.some((text) => /set_config\('statement_timeout'/.test(text)), 'the claims statement was seen');
      assert.ok(!sent.some((text) => /pg_settings/.test(text)), 'and it reads no pg_settings');
    });

    await check('(tt-f) a transaction time that is not a whole number of milliseconds does not fail the request that sets the claims', async () => {
      assert.equal(await solo.withRls(user, (tx) => shown(tx), { timeoutMs: 1500.5 }), '1501ms');
      assert.equal(await solo.withRls(user, (tx) => shown(tx), { timeoutMs: 14_999.000001 }), '15s');
    });

    await check('(tt-g) a statement that starts late in the transaction is cancelled one time after it began, not at the transaction\'s end and not after its own length', async () => {
      const started = performance.now();
      let error: unknown;
      try {
        await solo.withRls(
          user,
          async (tx) => {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            await tx.$queryRaw`SELECT 1 AS slept FROM pg_sleep(6)`;
          },
          { timeoutMs: 1500 },
        );
      } catch (caught) {
        error = caught;
      }
      const after = performance.now() - started;
      assert.equal(outOfTime(error), 'ran out', `the error was ${String(error)}`);
      assert.ok(after >= 2300 && after < 4500, `cancelled after ${Math.round(after)} ms: one begun 1000 ms in, with 1500 ms, is cancelled at about 2500 ms`);
    });
  } finally {
    await solo.$disconnect();
    await sweepTransactionTimeSchool(owner, marker);
  }
}
