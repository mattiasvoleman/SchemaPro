/**
 * SS12000:s spår är det samma efter 20270318090000 som före, i slumpade världar som COMMITTAS (E9, g571): triggerfunktionerna app.ss12000_v_lessons och app.ss12000_v_lesson_parts körs, i samma databas,
 * först som de stod (legacy-ss12000-lesson-triggers.sql) och sedan som migreringen skriver dem (eller NEW_SQL), på samma världar (ss12000-varldar.sql: egen slumpgenerator, id:n som bara hänger av
 * världens nummer, tre skolor med olika lägen och år, tjugotvå slags skrivningar, flera i samma transaktion, ibland rullade tillbaka till en sparpunkt eller helt). Efter varje värld hashas allt spåret
 * (versioner och gravstenar med rangen av sin transaktion, vad varje skrivning rörde, tabellernas innehåll) och de två hasharna ska vara lika. Probet kompletterar probe-ss12000-triggar.ts, som kör en fast värld
 * i återrullade transaktioner och bara jämför vad som rördes i den.
 *
 * Och för 20270321090000 (SS12000:s triggrar parar `n` med `o` utan nästlad slinga, E9): OLD_SQL=legacy-ss12000-pair-triggers.sql NEW_SQL=<den migreringen> WIDE=1 kör samma världar med de 25 funktionerna som
 * stod före och efter, och med skrivningar också mot personer, klasser, salar, ämnen, skolor, läsår, anställningar, närvaro och frånvaro (de 35 slagen i stället för de 24).
 *
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' WORLDS=60 SEED=2 \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-ss12000-varldar.ts
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const worlds = Number(process.env['WORLDS'] ?? '60');
const seed = Number(process.env['SEED'] ?? '2');
const url = process.env['PROBE_OWNER_URL'];
if (!url) throw new Error('Set PROBE_OWNER_URL.');
const wide = process.env['WIDE'] === '1';
const HARNESS = readFileSync(join(__dirname, 'ss12000-varldar.sql'), 'utf8');
const OLD = readFileSync(process.env['OLD_SQL'] ?? join(__dirname, 'legacy-ss12000-lesson-triggers.sql'), 'utf8');
const NEW = readFileSync(
  process.env['NEW_SQL'] ?? join(__dirname, '..', '..', 'prisma', 'migrations', '20270318090000_ss12000s_versioner_beror_inte_pa_hur_manga_borttagna_rader_skolan_har', 'migration.sql'),
  'utf8',
);

/** The tables the worlds write, and the trace. Their rows that are not the worlds' are the same after the probe as before it (each world's schools are removed at its end). */
const TABLES = [
  'Schools', 'MasterLessons', 'CalendarLessons', 'CalendarLessonTeachers', 'CalendarLessonGroups', 'CalendarLessonStudents', 'PublicationPendingRemovals', 'Ss12000EntityVersions', 'Ss12000Tombstones',
  ...(wide ? ['Users', 'StudentGroups', 'Rooms', 'Subjects', 'AcademicYears', 'AttendanceRecords', 'AbsenceReports', 'TeacherEmployments', 'StaffingPolicies', 'SchoolUnits', 'Ss12000Sources', 'PublicationSettings', 'AttendanceSharingDecisions'] : []),
];
async function fingerprints(db: Client): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const table of TABLES) {
    const rows = await db.query<{ f: string }>(`SELECT count(*)::text || ':' || md5(coalesce(string_agg(t::text, ',' ORDER BY t::text COLLATE "C"), '')) AS f FROM "${table}" t`);
    found[table] = rows.rows[0]!.f;
  }
  return found;
}

async function main(): Promise<void> {
  const db = new Client({ connectionString: url });
  await db.connect();
  const others = await fingerprints(db);
  // The functions the two files define, as they are in the database now (put back at the end).
  const names = [...new Set([...(OLD + NEW).matchAll(/CREATE OR REPLACE FUNCTION app\.(\w+)\(/g)].map((m) => m[1]!))];
  const originals = (await db.query(`SELECT pg_get_functiondef(p.oid) AS def FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace AND p.proname = ANY($1) ORDER BY p.proname`, [names])).rows.map((row) => row.def as string);
  assert.ok(originals.length === names.length && names.length > 0, 'every function the files define exists');
  let failed = false;
  try {
    // The worlds are random states of the school's tables, not timetables: a lesson parked and put back, a day changed by one, a teacher shared by chance. They are made to be compared
    // between two versions of the SS12000 functions, so the rule that a teacher, a room and a class are held once (20270328090000, D1) is off for them, and on again below.
    await db.query('ALTER TABLE "MasterLessons" DISABLE TRIGGER "MasterLessons_a_lesson_is_booked_once"');
    await db.query('ALTER TABLE "MasterLessonGroups" DISABLE TRIGGER "MasterLessonGroups_a_lesson_is_booked_once"');
    await db.query(HARNESS);
    if (wide) await db.query(`SELECT set_config('ss12000_h.wide', '1', false)`);
    const run = async (functions: string): Promise<Map<number, string>> => {
      await db.query(functions);
      await db.query('TRUNCATE ss12000_h.dump');
      for (let world = 1; world <= worlds; world += 1) await db.query('CALL ss12000_h.run_world($1, $2)', [world, seed]);
      return new Map((await db.query('SELECT w, md5 FROM ss12000_h.dump ORDER BY w')).rows.map((row) => [row.w as number, row.md5 as string]));
    };
    const before = await run(OLD);
    const after = await run(NEW);
    assert.equal(before.size, worlds, 'every world was run with the old functions');
    const differing = [...before].filter(([world, hash]) => after.get(world) !== hash).map(([world]) => world);
    assert.deepEqual(differing, [], `the trace differs in world(s) ${differing.slice(0, 5).join(', ')} (seed ${seed}): read ss12000_h.dump with the old functions installed and then with the new`);
    const [stats] = (await db.query(`SELECT sum(length(txt) - length(replace(txt, E'\\nV ', ''))) / 3 AS versions, sum(length(txt) - length(replace(txt, E'\\nT ', ''))) / 3 AS tombstones FROM ss12000_h.dump`)).rows;
    assert.ok(Number(stats.versions) > worlds * 20, 'the worlds write versions');
    assert.deepEqual(await fingerprints(db), others, "the worlds are committed: a row that is not theirs was changed or removed, or one of theirs was left");
    console.log(`ok   ${worlds} worlds (seed ${seed}), committed: the same trace from the old functions and the new (${stats.versions} versions and ${stats.tombstones} tombstones in all)`);
  } catch (error) {
    failed = true;
    console.error(`FAIL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  } finally {
    // The functions as they were found, and the probe's own schema gone.
    await db.query('ALTER TABLE "MasterLessons" ENABLE TRIGGER "MasterLessons_a_lesson_is_booked_once"').catch((error) => console.error(`could not turn the booking rule on again: ${error}`));
    await db.query('ALTER TABLE "MasterLessonGroups" ENABLE TRIGGER "MasterLessonGroups_a_lesson_is_booked_once"').catch((error) => console.error(`could not turn the booking rule on again: ${error}`));
    for (const def of originals) await db.query(def).catch((error) => console.error(`could not put a function back: ${error}`));
    await db.query('DROP SCHEMA IF EXISTS ss12000_h CASCADE').catch(() => undefined);
    await db.end();
  }
  if (failed) process.exit(1);
}

void main();
