/**
 * Statistiken i transaktionen, låset (E9, g580 M-1; 20270322090000). The two functions that ANALYZE the lesson tables take SHARE UPDATE EXCLUSIVE and hold it to the transaction's end,
 * so a second transaction that analyses the same tables waits, and two can wait for each other. Against a real database, the API's side as the API's role under row security:
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-statistik-las.ts
 *
 *   (sa) the calls answer through the Prisma adapter ($executeRaw, the functions answer void), the transaction goes on, and the lock on the two (parents) or eight (children) tables is
 *        held until it ends;
 *   (sb) the cap: while another transaction holds the lock and waits for nothing, a call gives up after 3 s, answers without an error, takes no lock, and the transaction goes on and commits;
 *   (sc) a deadlock, the OTHER party the victim: the API has analysed and waits for a row; the one that holds it then calls the function. The API's statement is refused (40P01), and
 *        what the user is answered is the 409 WRITE_CONFLICT "försök igen", not a 500. The function of the other goes on;
 *   (sd) a deadlock, the CALLER the victim: the other has analysed and waits for a row the API holds; the API calls the function. The function gives up with a NOTICE instead of failing,
 *        the API's transaction commits and the other gets its row.
 *   (se) the owner check the migration opens with (an ANALYZE by a function whose owner does not own the table is skipped with a warning and no error, so the migration must stop): the
 *        migration's own check, read from the file, is run as the owner against each of the ten tables in turn while that table is owned by another role (a transaction that is rolled back),
 *        and must refuse every one of them and pass when the owners are what they are.
 *
 * The victim is chosen by who looks for the deadlock first: the owner's side sets `SET LOCAL deadlock_timeout` (a superuser's setting) to 10 s, so the API's side, with the server's 1 s,
 * is the one that finds it. Its own school (slug probe-statistik-las-*), swept after and before; no other school's row is written (the last check says so).
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { HttpExceptionFilter } from '../../src/common/filters/http-exception.filter';
import { createPgAdapter } from '../../src/database/pool-config';
import { analyzeLessonChildren, analyzeLessonParents } from '../../src/database/plan-hygiene';
import { PrismaService } from '../../src/database/prisma.service';

const MARKER = 'probe-statistik-las';
const PARENTS = ['CalendarLessons', 'MasterLessons'];
const CHILDREN = ['AttendanceRecords', 'CalendarLessonGroups', 'CalendarLessonStudents', 'CalendarLessonTeachers', 'LessonLogs', 'LessonSubstituteNotes', 'PublicationPendingRemovals', 'ScheduleActivityLessons'];
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** A promise and its resolver: what lets two transactions be stepped one after the other. */
const gate = () => {
  let open!: () => void;
  const passed = new Promise<void>((resolve) => (open = resolve));
  return { passed, open };
};

/**
 * Rejects when the API's request has ended, with what it ended in: a step that waits for a gate the request opens is raced against it, so that a request that fails before it opens the gate (the
 * function is missing, a statement is refused) fails the check at once instead of leaving the probe waiting for ever. A request that is still going when the gate opens is not touched by it.
 */
function endedBefore(request: Promise<unknown>): Promise<never> {
  const ended = request.then((error) => {
    throw error instanceof Error ? error : new Error('the API\'s request ended before the step it was waited for');
  });
  ended.catch(() => undefined);
  return ended;
}

/** What the global filter answers to an error: the status and the code. */
function answered(error: unknown): string {
  let status = 0;
  let code = '';
  const response = {
    status(value: number) { status = value; return response; },
    setHeader() { return response; },
    json(body: { code?: string }) { code = body.code ?? ''; return response; },
  };
  const host = { switchToHttp: () => ({ getResponse: () => response, getRequest: () => ({ method: 'POST', url: '/probe', originalUrl: '/probe' }) }) };
  new HttpExceptionFilter().catch(error, host as never);
  return `${status} ${code}`.trim();
}

async function main(): Promise<void> {
  const ownerUrl = required('PROBE_OWNER_URL');
  const watch = new Client({ connectionString: ownerUrl });
  const other = new Client({ connectionString: ownerUrl });
  await watch.connect();
  await other.connect();
  const api = new PrismaService();
  const owner = new PrismaClient({ adapter: createPgAdapter(ownerUrl) });

  const sweep = () => watch.query(`DELETE FROM "Schools" WHERE slug LIKE '${MARKER}-%'`);
  const others = async () => (await watch.query(`SELECT md5(coalesce(string_agg(r.id::text || r.name || r."updatedAt"::text, ',' ORDER BY r.id), '')) AS d FROM "Rooms" r JOIN "Schools" s ON s.id = r."schoolId" WHERE s.slug NOT LIKE '${MARKER}-%'`)).rows[0].d as string;
  /** The tables the backend holds SHARE UPDATE EXCLUSIVE on, by name. */
  const held = async (pid: number) =>
    (await watch.query(`SELECT c.relname FROM pg_locks l JOIN pg_class c ON c.oid = l.relation WHERE l.pid = $1 AND l.mode = 'ShareUpdateExclusiveLock' AND l.granted ORDER BY 1`, [pid])).rows.map((row) => row.relname as string);
  /** Waits until the backend is waiting for a lock (its deadlock timer has then started). */
  const waiting = async (pid: number) => {
    for (let tries = 0; tries < 500; tries++) {
      const [row] = (await watch.query(`SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1`, [pid])).rows;
      if (row?.wait_event_type === 'Lock') return;
      await sleep(10);
    }
    throw new Error(`backend ${pid} never waited for a lock`);
  };

  let failed = false;
  const check = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
      console.log(`ok   ${name}`);
    } catch (error) {
      failed = true;
      console.error(`FAIL ${name}\n     ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      await other.query('ROLLBACK').catch(() => undefined);
    }
  };

  try {
    await sweep();
    const before = await others();
    const school = await owner.school.create({ data: { name: MARKER, slug: `${MARKER}-${process.pid}`, timezone: 'Europe/Stockholm' } });
    const admin = await owner.user.create({ data: { schoolId: school.id, authId: randomUUID(), role: 'SCHOOL_ADMIN', firstName: 'Admin', lastName: 'Las', email: `admin-${MARKER}-${process.pid}@probe.example.com`, adminProfile: 'FULL' } });
    const room = await owner.room.create({ data: { schoolId: school.id, name: 'L1' } });
    const user: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
    const [{ pid: otherPid }] = (await other.query('SELECT pg_backend_pid() AS pid')).rows as Array<{ pid: number }>;
    const touch = (name: string) => `UPDATE "Rooms" SET name = '${name}' WHERE id = '${room.id}'`;
    const nameNow = async () => (await watch.query(`SELECT name FROM "Rooms" WHERE id = $1`, [room.id])).rows[0].name as string;
    const backendOf = async (tx: PrismaClient) => (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0]!.pid;

    await check('(sa) the calls answer through the adapter, the transaction goes on, and the lock is held to its end', async () => {
      let pid = 0;
      await api.withRls(user, async (tx) => {
        pid = await backendOf(tx);
        await analyzeLessonParents(tx);
        assert.deepEqual(await held(pid), PARENTS);
        await analyzeLessonChildren(tx);
        assert.deepEqual(await held(pid), [...PARENTS, ...CHILDREN].sort());
        assert.equal((await tx.$queryRaw<Array<{ one: number }>>`SELECT 1 AS one`)[0]!.one, 1);
      });
      assert.deepEqual(await held(pid), [], 'the locks went with the transaction');
    });

    await check('(sb) behind a transaction that holds the lock and waits for nothing, a call gives up after 3 s, answers, and the transaction goes on', async () => {
      await other.query('BEGIN');
      await other.query('SELECT app.analyze_lesson_parents()');
      let seconds = 0;
      let taken: string[] = ['?'];
      await api.withRls(
        user,
        async (tx) => {
          const pid = await backendOf(tx);
          const started = performance.now();
          await analyzeLessonParents(tx);
          seconds = (performance.now() - started) / 1000;
          taken = await held(pid);
          await tx.$executeRawUnsafe(touch('L-sb'));
        },
        { timeoutMs: 30_000 },
      );
      await other.query('ROLLBACK');
      // One wait of 3 s and no more: a function that went on to the next table after the first gave up would wait 3 s for each (6 s for the parents, 24 s for the children). The bound
      // leaves 2 s for a slow runner, and still fails the parents' 6.
      assert.ok(seconds >= 2.5 && seconds < 5, `gave up the list after one wait of about 3 s (${seconds.toFixed(1)} s)`);
      assert.deepEqual(taken, [], 'and holds no lock of the tables');
      assert.equal(await nameNow(), 'L-sb', 'the transaction committed');
    });

    await check('(sb2) the same for the eight tables of the children: one wait of 3 s, and the other seven given up with it', async () => {
      await other.query('BEGIN');
      await other.query('SELECT app.analyze_lesson_children()');
      let seconds = 0;
      let taken: string[] = ['?'];
      await api.withRls(
        user,
        async (tx) => {
          const pid = await backendOf(tx);
          const started = performance.now();
          await analyzeLessonChildren(tx);
          seconds = (performance.now() - started) / 1000;
          taken = await held(pid);
        },
        { timeoutMs: 60_000 },
      );
      await other.query('ROLLBACK');
      assert.ok(seconds >= 2.5 && seconds < 5, `gave up the list after one wait of about 3 s (${seconds.toFixed(1)} s)`);
      assert.deepEqual(taken, [], 'and holds no lock of the tables');
    });

    await check('(sc) a deadlock with the other party the victim: the user is answered 409 WRITE_CONFLICT, and the caller of the function goes on', async () => {
      await other.query('BEGIN');
      await other.query(`SET LOCAL deadlock_timeout = '10s'`);
      await other.query(touch('L-other'));
      const analysed = gate();
      let apiPid = 0;
      const request = api
        .withRls(
          user,
          async (tx) => {
            apiPid = await backendOf(tx);
            await analyzeLessonParents(tx);
            analysed.open();
            await tx.$executeRawUnsafe(touch('L-api'));
          },
          { timeoutMs: 30_000 },
        )
        .then(() => null, (error: unknown) => error);
      await Promise.race([analysed.passed, endedBefore(request)]);
      await waiting(apiPid);
      // The one that holds the row now asks for the lock the API holds: the cycle is closed, and the API, whose timer runs first, finds it.
      const called = other.query('SELECT app.analyze_lesson_parents()').then(() => null, (error: unknown) => error);
      const error = await request;
      assert.ok(error, 'the API was the victim');
      assert.equal(answered(error), '409 WRITE_CONFLICT');
      assert.equal(await called, null, 'the caller of the function went on');
      assert.deepEqual(await held(otherPid), PARENTS, 'and took the lock the victim gave up');
      await other.query('COMMIT');
      assert.equal(await nameNow(), 'L-other', 'nothing of the victim\'s was saved');
    });

    await check('(sd) a deadlock with the caller of the function the victim: it gives up with a NOTICE, its transaction commits, and the other gets its row', async () => {
      await other.query('BEGIN');
      await other.query(`SET LOCAL deadlock_timeout = '10s'`);
      await other.query('SELECT app.analyze_lesson_parents()');
      const holdsRow = gate();
      const otherWaits = gate();
      let apiPid = 0;
      let seconds = 0;
      let taken: string[] = ['?'];
      const request = api
        .withRls(
          user,
          async (tx) => {
            apiPid = await backendOf(tx);
            await tx.$executeRawUnsafe(touch('L-api-sd'));
            holdsRow.open();
            await otherWaits.passed;
            const started = performance.now();
            await analyzeLessonParents(tx);
            seconds = (performance.now() - started) / 1000;
            taken = await held(apiPid);
          },
          { timeoutMs: 30_000 },
        )
        .then(() => null, (error: unknown) => error);
      await Promise.race([holdsRow.passed, endedBefore(request)]);
      const row = other.query(touch('L-other-sd')).then(() => null, (error: unknown) => error);
      await waiting(otherPid);
      otherWaits.open();
      assert.equal(await request, null, 'the caller was not failed');
      assert.ok(seconds >= 0.5 && seconds < 2.8, `it gave up when it found the deadlock, before the 3 s cap (${seconds.toFixed(1)} s)`);
      assert.deepEqual(taken, []);
      assert.equal(await row, null, 'the other got its row');
      await other.query('COMMIT');
      assert.equal(await nameNow(), 'L-other-sd');
    });

    await check('(se) the migration\'s owner check refuses each of the ten tables when another role owns it, and passes as things are', async () => {
      const migration = readFileSync(join(__dirname, '..', '..', 'prisma', 'migrations', '20270322090000_en_stor_transaktion_far_analysera_lektionstabellerna', 'migration.sql'), 'utf8');
      // The first DO block of the file is the check; the script has no `$$` inside it.
      const guard = /^DO \$\$[\s\S]*?^\$\$;?$/m.exec(migration)?.[0];
      assert.ok(guard !== undefined && /relowner/.test(guard) && !/CREATE FUNCTION/.test(guard), 'the migration opens with a DO block that reads the tables\' owners');
      const stranger = new Client({ connectionString: ownerUrl });
      await stranger.connect();
      try {
        await stranger.query('BEGIN');
        await stranger.query(`SET LOCAL lock_timeout = '5s'`);
        await stranger.query(guard);
        await stranger.query('CREATE ROLE probe_statistik_las_stranger');
        for (const table of [...PARENTS, ...CHILDREN]) {
          await stranger.query('SAVEPOINT owned_by_another');
          await stranger.query(`ALTER TABLE "${table}" OWNER TO probe_statistik_las_stranger`);
          const refused = await stranger.query(guard).then(() => null, (error: Error) => error);
          assert.ok(refused, `the check let ${table} through while another role owned it`);
          assert.match(refused.message, new RegExp(table), `and it names ${table}`);
          await stranger.query('ROLLBACK TO SAVEPOINT owned_by_another');
        }
        await stranger.query(guard);
      } finally {
        await stranger.query('ROLLBACK').catch(() => undefined);
        await stranger.end();
      }
    });

    await check('(xx) no row of another school was written', async () => {
      assert.equal(await others(), before);
    });
  } finally {
    await other.query('ROLLBACK').catch(() => undefined);
    await sweep().catch((error) => console.error('sweep:', error));
    await api.$disconnect().catch(() => undefined);
    await owner.$disconnect().catch(() => undefined);
    await other.end();
    await watch.end();
  }
  if (failed) process.exit(1);
  console.log('\nstatistiken i transaktionen, låset: probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
