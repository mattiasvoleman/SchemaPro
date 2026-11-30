/**
 * SS12000:s triggrar parar `n` med `o` utan nästlad slinga (E9, SS12000:s triggrar): de 37 frågorna i de 25 triggerfunktionerna som förr skrev `FROM n JOIN o ON o."id" = n."id"`
 * (legacy-ss12000-pair-triggers.sql) och som migreringen 20270321090000 skriver om (eller NEW_SQL) ger SAMMA svar. Frågorna tas ur de två filerna (varje `FOR r IN … LOOP` som läser paret),
 * körs mot slumpade `n` och `o` (ss12000-par.sql: tillfälliga tabeller med tabellens kolumner, återkommande värden, rader som bara finns i den ena) och jämförs som mängder.
 * Resten av varje funktion är oförändrad, och det kontrolleras också: tas de omskrivna frågorna bort ur båda filerna är resten av texten identisk.
 *
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' TRIALS=24 \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-ss12000-par.ts
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const url = process.env['PROBE_OWNER_URL'];
if (!url) throw new Error('Set PROBE_OWNER_URL.');
const trialsPerStatement = Number(process.env['TRIALS'] ?? '24');
const seedBase = process.env['SEED'] ?? '1';
const only = process.env['ONLY'];
const OLD = readFileSync(process.env['OLD_SQL'] ?? join(__dirname, 'legacy-ss12000-pair-triggers.sql'), 'utf8');
const NEW = readFileSync(
  process.env['NEW_SQL'] ?? join(__dirname, '..', '..', 'prisma', 'migrations', '20270321090000_ss12000s_triggrar_parar_andringstabellerna_utan_nastlad_slinga', 'migration.sql'),
  'utf8',
);

/** The table whose transition tables each function's pairing reads. */
const TABLE: Record<string, string> = {
  ss12000_v_absence_timezone: 'Schools',
  ss12000_v_absences: 'AbsenceReports',
  ss12000_v_attendance: 'AttendanceRecords',
  ss12000_v_attendance_lessons: 'CalendarLessons',
  ss12000_v_attendance_pupils: 'Users',
  ss12000_v_attendance_years: 'AcademicYears',
  ss12000_v_employments: 'TeacherEmployments',
  ss12000_v_group_grades: 'StudentGroups',
  ss12000_v_groups: 'StudentGroups',
  ss12000_v_lessons: 'CalendarLessons',
  ss12000_v_masters: 'MasterLessons',
  ss12000_v_publication_settings: 'PublicationSettings',
  ss12000_v_rooms: 'Rooms',
  ss12000_v_school_types: 'LocalTimplans',
  ss12000_v_school_units: 'SchoolUnits',
  ss12000_v_schools: 'Schools',
  ss12000_v_sources: 'Ss12000Sources',
  ss12000_v_split_employments: 'TeacherEmployments',
  ss12000_v_split_policies: 'StaffingPolicies',
  ss12000_v_split_users: 'Users',
  ss12000_v_split_years: 'AcademicYears',
  ss12000_v_staffing_policies: 'StaffingPolicies',
  ss12000_v_subjects: 'Subjects',
  ss12000_v_users: 'Users',
  ss12000_v_years: 'AcademicYears',
};

type Fn = { name: string; body: string };
function functionsOf(sql: string): Fn[] {
  return [...sql.matchAll(/CREATE OR REPLACE FUNCTION app\.(\w+)\(\)[\s\S]*?\$function\$([\s\S]*?)\$function\$;/g)].map((m) => ({ name: m[1]!, body: m[2]! }));
}
/** Every `FOR r IN <query> LOOP` of a body that reads the pair (the old form joins n with o, the new one is a full join of them). */
const LOOPS = /FOR\s+\w+\s+IN\s+([\s\S]*?)\s+LOOP/g;
function pairQueries(body: string, form: 'old' | 'new'): { query: string; start: number; end: number }[] {
  const found: { query: string; start: number; end: number }[] = [];
  for (const m of body.matchAll(LOOPS)) {
    const q = m[1]!;
    const isPair = form === 'old' ? /\bFROM\s+n(\s+\w+)?\s+JOIN\s+o\b/.test(q) : /\bFULL\s+JOIN\s+o\b/.test(q);
    if (isPair) found.push({ query: q, start: m.index! + m[0].indexOf(q), end: m.index! + m[0].indexOf(q) + q.length });
  }
  return found;
}

async function main(): Promise<void> {
  const oldFns = functionsOf(OLD);
  const newFns = functionsOf(NEW);
  assert.deepEqual(oldFns.map((f) => f.name).sort(), Object.keys(TABLE).sort(), 'the legacy file has the 25 functions');
  assert.deepEqual(newFns.map((f) => f.name).sort(), Object.keys(TABLE).sort(), 'the migration rewrites the 25 functions');
  const db = new Client({ connectionString: url });
  await db.connect();
  let failed = false;
  let statements = 0;
  try {
    await db.query(readFileSync(join(__dirname, 'ss12000-par.sql'), 'utf8'));
    const sizes = [0, 1, 2, 3, 5, 8, 13, 40, 120];
    const keeps = [30, 70, 95];
    for (const name of Object.keys(TABLE).sort().filter((fn) => !only || fn === only)) {
      const o = oldFns.find((f) => f.name === name)!;
      const n = newFns.find((f) => f.name === name)!;
      const oq = pairQueries(o.body, 'old');
      const nq = pairQueries(n.body, 'new');
      assert.ok(oq.length > 0, `${name}: the legacy function has a pair query`);
      assert.equal(nq.length, oq.length, `${name}: as many pair queries after as before`);
      // The rest of the function is the same text.
      const strip = (body: string, qs: { start: number; end: number }[]) => qs.reduceRight((text, q) => text.slice(0, q.start) + '<<pair>>' + text.slice(q.end), body).replace(/\s+/g, ' ');
      assert.equal(strip(n.body, nq), strip(o.body, oq), `${name}: everything but the pair queries is unchanged`);
      for (let i = 0; i < oq.length; i += 1) {
        statements += 1;
        let nonEmpty = 0;
        let empty = 0;
        for (let t = 0; t < trialsPerStatement; t += 1) {
          const total = sizes[t % sizes.length]!;
          const keep = keeps[Math.floor(t / sizes.length) % keeps.length]!;
          const seed = `${seedBase}:${name}:${i}:${t}`;
          await db.query('BEGIN');
          try {
            await db.query('SELECT ss12000_p.stubs()');
            const r = (await db.query(`SELECT * FROM ss12000_p.trial($1, $2, $3, $4, $5, $6, $7, $8)`, [TABLE[name], oq[i]!.query, nq[i]!.query, total, keep, [0, 30, 60][t % 3]!, t % 7, seed])).rows[0]!;
            assert.ok(r.same, `${name} #${i + 1}, trial ${t} (${total} rows, keep ${keep}%): the old query gave ${r.rows_old} rows and the new ${r.rows_new}, and they differ`);
            if (r.rows_old > 0) nonEmpty += 1;
            else empty += 1;
          } finally {
            await db.query('ROLLBACK');
          }
        }
        assert.ok(nonEmpty >= 3, `${name} #${i + 1}: the trials give an answer in at least three (${nonEmpty} did)`);
        assert.ok(empty >= 1, `${name} #${i + 1}: and none in at least one (${empty} did)`);
      }
    }
    console.log(`ok   ${statements} pair queries in ${Object.keys(TABLE).length} functions: the same answer from the old and the new on ${trialsPerStatement} random inputs each; the rest of every function is unchanged`);
  } catch (error) {
    failed = true;
    console.error(`FAIL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  } finally {
    await db.query('DROP SCHEMA IF EXISTS ss12000_p CASCADE').catch(() => undefined);
    await db.end();
  }
  if (failed) process.exit(1);
}

void main();
