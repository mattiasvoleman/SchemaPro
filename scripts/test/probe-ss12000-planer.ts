/**
 * SS12000:s triggrar läser ändringstabellerna en gång, inte en gång per rad (E9, SS12000:s triggrar). Prober läser PLANEN, inte tiden: ett statements-trigger på en tabell med ROWS rader
 * (CalendarLessons, Users, StudentGroups, MasterLessons) körs med auto_explain på (alla nästlade satser, `log_analyze`, noteringarna till klienten), och ingen `Named Tuplestore Scan` får ha
 * `loops` över 25 (satser som tar mindre än 5 ms loggas inte, och en nästlad slinga över ROWS rader tar mer): en nästlad slinga som söker i ändringstabellen en gång per rad har `loops` = antalet rader.
 *
 * Det som gör den nästlade slingan är anslutningens FÖRSTA skrivning: ändringstabellens radantal läses när satsen i triggerfunktionen först analyseras i anslutningen och sitter sedan i den sparade frågan, så en första
 * skrivning på EN rad gör `n JOIN o` till en nästlad slinga för alltid. Proben gör därför som anslutningen: två skrivningar på en rad, sedan en på ROWS rader, i samma anslutning. Den kör det
 * dels med funktionerna som de stod före 20270321090000 (legacy-ss12000-pair-triggers.sql), där varje tabell MÅSTE fällas (proben visar att den kan se felet), dels med de nya (migreringen,
 * eller NEW_SQL), där ingen får fällas. Allt görs i EN transaktion som rullas tillbaka: ingen rad och ingen funktion blir kvar.
 *
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' ROWS=3000 \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-ss12000-planer.ts
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const url = process.env['PROBE_OWNER_URL'];
if (!url) throw new Error('Set PROBE_OWNER_URL.');
const ROWS = Number(process.env['ROWS'] ?? '3000');
const MAX_LOOPS = 25;
const HARNESS = readFileSync(join(__dirname, 'ss12000-varldar.sql'), 'utf8');
const LEGACY = readFileSync(join(__dirname, 'legacy-ss12000-pair-triggers.sql'), 'utf8');
const NEW = readFileSync(
  process.env['NEW_SQL'] ?? join(__dirname, '..', '..', 'prisma', 'migrations', '20270321090000_ss12000s_triggrar_parar_andringstabellerna_utan_nastlad_slinga', 'migration.sql'),
  'utf8',
);
const functionsOf = (sql: string): string[] => [...sql.matchAll(/CREATE OR REPLACE FUNCTION app\.\w+\(\)[\s\S]*?\$function\$;/g)].map((m) => m[0]);

/** The tables, the column a no-op write sets to itself, and the triggers' functions the write runs. */
const TABLES = [
  { table: 'CalendarLessons', column: 'startsAt', functions: ['ss12000_v_lessons', 'ss12000_v_attendance_lessons'] },
  { table: 'Users', column: 'firstName', functions: ['ss12000_v_users', 'ss12000_v_attendance_pupils', 'ss12000_v_split_users'] },
  { table: 'StudentGroups', column: 'name', functions: ['ss12000_v_groups', 'ss12000_v_group_grades'] },
  { table: 'MasterLessons', column: 'dayOfWeek', functions: ['ss12000_v_masters'] },
];

async function main(): Promise<void> {
  const db = new Client({ connectionString: url });
  await db.connect();
  const notices: string[] = [];
  db.on('notice', (n) => notices.push(n.message ?? ''));
  let failed = false;
  try {
    await db.query('BEGIN');
    await db.query(HARNESS);
    await db.query(`SELECT set_config('ss12000_h.s', '12345', true)`);
    const school = (await db.query<{ s: string }>('SELECT (ss12000_h.build(1))[2] AS s')).rows[0]!.s;
    // the world's second school (its publish mode is DIRECT and it has an active year: the masters' filter lets rows through), with ROWS rows in each of the four tables
    await db.query(
      `INSERT INTO "StudentGroups"(id, "schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
       SELECT md5('plan:g:' || i)::uuid, $1, ss12000_h.id('year', 1, 2), 'PG' || i, 'CLASS', 5, now() FROM generate_series(1, $2::int) i`,
      [school, ROWS],
    );
    await db.query(
      `INSERT INTO "Users"(id, "schoolId", "authId", role, "firstName", "lastName", email, "updatedAt", "studentGroupId")
       SELECT md5('plan:u:' || i)::uuid, $1, md5('plan:a:' || i)::uuid, 'STUDENT', 'P' || i, 'X', 'plan' || i || '@ss12000-plan.example.com', now(), ss12000_h.id('g', 1, 21) FROM generate_series(1, $2::int) i`,
      [school, ROWS],
    );
    await db.query(
      `INSERT INTO "CalendarLessons"(id, "schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
       SELECT md5('plan:c:' || i)::uuid, $1, ss12000_h.id('sub', 1, 21), md5('plan:g:' || i)::uuid, date '2097-01-01' + (i % 300),
              ((date '2097-01-01' + (i % 300)) + time '08:00') AT TIME ZONE 'Europe/Stockholm', ((date '2097-01-01' + (i % 300)) + time '09:00') AT TIME ZONE 'Europe/Stockholm', 'SCHEDULED', now()
         FROM generate_series(1, $2::int) i`,
      [school, ROWS],
    );
    await db.query(
      `INSERT INTO "MasterLessons"(id, "schoolId", "academicYearId", "subjectId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "isGenerated", "updatedAt")
       SELECT md5('plan:m:' || i)::uuid, $1, ss12000_h.id('year', 1, 2), ss12000_h.id('sub', 1, 21), md5('plan:g:' || i)::uuid, 1 + i % 5, time '08:00', time '09:00', false, now() FROM generate_series(1, $2::int) i`,
      [school, ROWS],
    );
    await db.query(`LOAD 'auto_explain'`);
    await db.query('SET auto_explain.log_min_duration = 5');
    await db.query('SET auto_explain.log_nested_statements = on');
    await db.query('SET auto_explain.log_analyze = on');
    await db.query('SET auto_explain.log_timing = off');
    await db.query(`SET auto_explain.log_level = 'notice'`);
    await db.query('SET auto_explain.log_format = text');

    const seen: Record<string, Record<string, { scans: number; worst: number; flagged: string[] }>> = {};
    for (const variant of ['legacy', 'new'] as const) {
      seen[variant] = {};
      await db.query('SAVEPOINT variant');
      for (const fn of functionsOf(variant === 'legacy' ? LEGACY : NEW)) await db.query(fn);
      for (const { table, column } of TABLES) {
        await db.query('SAVEPOINT t');
        const one = (await db.query<{ id: string }>(`SELECT id FROM "${table}" WHERE "schoolId" = $1 ORDER BY id LIMIT 1`, [school])).rows[0]!.id;
        // the connection's first writes: one row each
        for (let i = 0; i < 2; i += 1) await db.query(`UPDATE "${table}" SET "${column}" = "${column}" WHERE id = $1`, [one]);
        notices.length = 0;
        const written = await db.query(`UPDATE "${table}" SET "${column}" = "${column}" WHERE "schoolId" = $1`, [school]);
        assert.ok((written.rowCount ?? 0) >= ROWS, `${table}: the write is ${ROWS} rows or more (${written.rowCount})`);
        const found = { scans: 0, worst: 0, flagged: [] as string[] };
        for (const message of notices) {
          for (const line of message.split('\n')) {
            const m = /Named Tuplestore Scan.*\(actual rows=(\d+) loops=(\d+)\)/.exec(line);
            if (!m) continue;
            found.scans += 1;
            const loops = Number(m[2]);
            found.worst = Math.max(found.worst, loops);
            if (loops > MAX_LOOPS) found.flagged.push(`${(/Query Text: (.*)/.exec(message)?.[1] ?? '?').slice(0, 90)} (loops=${loops}, rows=${m[1]})`);
          }
        }
        seen[variant]![table] = found;
        await db.query('ROLLBACK TO t');
      }
      await db.query('ROLLBACK TO variant');
    }
    for (const { table } of TABLES) {
      const old = seen['legacy']![table]!;
      const now = seen['new']![table]!;
      assert.ok(old.flagged.length > 0, `${table}: the probe sees the nested loop of the old functions (worst loops ${old.worst}, ${old.scans} scans seen)`);
      assert.deepEqual(now.flagged, [], `${table}: no scan of a transition table is repeated more than ${MAX_LOOPS} times in a write of ${ROWS} rows (worst ${now.worst})`);
      console.log(`ok   ${table.padEnd(16)} old: worst loops ${String(old.worst).padStart(5)} (${old.flagged.length} scans over ${MAX_LOOPS})   new: worst loops ${now.worst} (${now.scans} scans of 5 ms or more)`);
    }
    // The guard that is the migration's first statement: a function whose body is not the one the migration was written against stops it, by name, and nothing is changed
    // (a migration of another PR that rewrote one of the 25 must not be overwritten in silence). The right bodies pass, and all 25 are the new form afterwards.
    await db.query('SAVEPOINT guard');
    const legacy = functionsOf(LEGACY);
    for (const fn of legacy) await db.query(fn);
    const rooms = legacy.find((fn) => fn.includes('app.ss12000_v_rooms()'))!;
    const edited = rooms.replace('RETURN NULL;', 'RETURN NULL; -- edited by hand');
    assert.notEqual(edited, rooms, 'the edit of ss12000_v_rooms took');
    await db.query(edited);
    await db.query('SAVEPOINT attempt');
    await assert.rejects(db.query(NEW), /app\.ss12000_v_rooms har ändrats sedan migreringen skrevs/, 'the migration stops at a function that was edited');
    await db.query('ROLLBACK TO attempt');
    const newForm = async (): Promise<number> =>
      (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'app'::regnamespace AND proname LIKE 'ss12000\\_v\\_%' AND prosrc LIKE '%WITH pair AS MATERIALIZED%'`)).rows[0]!.n;
    assert.equal(await newForm(), 0, 'a stopped migration changed no function');
    await db.query(rooms);
    await db.query(NEW);
    assert.equal(await newForm(), 25, 'the migration replaces all 25 bodies when every body is the one it expects');
    await db.query('ROLLBACK TO guard');
    console.log('ok   the migration stops, by name and with nothing changed, at a function whose body is not the one it was written against, and replaces all 25 when they are');
    // The rule behind it, over every trigger function that reads transition tables, whatever table it is on: no plain join of `n` with `o` (only the FULL JOIN of the pair, which cannot be a nested loop).
    // The one that is left, app.ss12000_v_attendance_years, joins `o` to a school's own läsår (a handful of rows), so its loops are at most the years a school has.
    const offenders = (
      await db.query<{ proname: string }>(
        `SELECT DISTINCT p.proname FROM pg_proc p JOIN pg_trigger t ON t.tgfoid = p.oid
          WHERE NOT t.tgisinternal AND (t.tgoldtable IS NOT NULL OR t.tgnewtable IS NOT NULL)
            AND (p.prosrc ~* '(?<!FULL\\s)JOIN\\s+(o|n)\\M' OR p.prosrc ~* '\\mFROM\\s+(n|o)\\s*,')
            AND p.proname <> 'ss12000_v_attendance_years' ORDER BY 1`,
      )
    ).rows.map((row) => row.proname);
    assert.deepEqual(offenders, [], 'no trigger function joins its transition tables n and o with a plain join (use the pair of 20270321090000)');
    console.log('ok   no trigger function that reads transition tables joins n and o with a plain join');
  } catch (error) {
    failed = true;
    console.error(`FAIL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  } finally {
    await db.query('ROLLBACK').catch(() => undefined);
    await db.end();
  }
  if (failed) process.exit(1);
}

void main();
