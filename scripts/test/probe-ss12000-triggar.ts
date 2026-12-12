/**
 * SS12000:s versionsspår är det samma efter 20270318090000 som före (E9, Genereras sparande): de två triggerfunktionerna app.ss12000_v_lessons och app.ss12000_v_lesson_parts
 * skrevs om så att deras tid inte beror på hur många borttagna rader tabellen PublicationPendingRemovals har. Det här visar att de skriver EXAKT samma spår.
 *
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-ss12000-triggar.ts       (WORLDS=80 SEED=1)
 *
 * Två skolor byggs en gång (skola A i Utkast med publicerade rader, inspelade borttagningar, fristående lektioner och föräldralösa rader; skola B i Direkt) och sedan, för varje
 * slumpad värld, kör samma slumpade följd av skrivningar (borttagande av mallar, flytt av tider, rader som får och förlorar sin mall, nya och borttagna rader, grupper och lärare på
 * raderna, och inspelade borttagningar som släpps) två gånger i var sin transaktion som alltid rullas tillbaka: en gång med de gamla funktionerna (legacy-ss12000-lesson-triggers.sql,
 * installerade i transaktionen) och en gång med de nya (migreringens text, installerad i transaktionen). Efteråt läses spåret: varje rad i Ss12000EntityVersions och
 * Ss12000Tombstones för de två skolorna, med om den skrevs i transaktionen (xid), utan klockslag. Skillnaden mellan de två ska vara tom, i varje värld. En skrivning gäller ibland
 * båda skolorna i ett och samma uttalande (triggrarna grupperar per skola).
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const worlds = Number(process.env['WORLDS'] ?? '80');
let seed = Number(process.env['SEED'] ?? '20270318');
const next = (limit: number): number => {
  seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
  return seed % limit;
};
const pick = <T>(items: readonly T[], count: number): T[] => {
  const pool = [...items];
  const out: T[] = [];
  while (out.length < count && pool.length > 0) out.push(pool.splice(next(pool.length), 1)[0]!);
  return out;
};
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};

const MARKER = 'probe-ss12000-triggar';
const OLD = readFileSync(join(__dirname, 'legacy-ss12000-lesson-triggers.sql'), 'utf8');
const NEW = readFileSync(
  process.env['NEW_SQL'] ??
    join(__dirname, '..', '..', 'prisma', 'migrations', '20270318090000_ss12000s_versioner_beror_inte_pa_hur_manga_borttagna_rader_skolan_har', 'migration.sql'),
  'utf8',
);

interface Side {
  id: string;
  year: string;
  groups: string[];
  teachers: string[];
  pupils: string[];
  masters: string[];
  keyed: string[];
  adhoc: string[];
  orphans: string[];
}

async function main(): Promise<void> {
  const db = new Client({ connectionString: process.env['PROBE_OWNER_URL'] ?? required('DATABASE_URL') });
  await db.connect();
  const q = async <T = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> => (await db.query(text, values)).rows as T[];
  await q(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${MARKER}-%`]);
  let failed = false;
  try {
    const build = async (key: string, mode: 'DRAFT' | 'DIRECT'): Promise<Side> => {
      const slug = `${MARKER}-${key}`;
      const [school] = await q<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $1, 'Europe/Stockholm', now()) RETURNING id`, [slug]);
      const S = school!.id;
      const [year] = await q<{ id: string }>(
        `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES ($1, $2, '2096-08-13', '2097-06-11', true, 'NIOARIG', now()) RETURNING id`,
        [S, slug],
      );
      const Y = year!.id;
      if (mode === 'DRAFT') await q(`INSERT INTO "PublicationSettings" ("schoolId", "publishMode", "updatedAt") VALUES ($1, 'DRAFT', now())`, [S]);
      const groups = (await q<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId","academicYearId",name,kind,"gradeLevel","updatedAt") SELECT $1,$2,'K'||g,'CLASS',5,now() FROM generate_series(1,3) g RETURNING id`, [S, Y])).map((r) => r.id);
      const [subject] = await q<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1,'Ä',now()) RETURNING id`, [S]);
      const teachers = (await q<{ id: string }>(`INSERT INTO "Users" ("schoolId","authId",role,"firstName","lastName",email,"updatedAt") SELECT $1, gen_random_uuid(),'TEACHER','L'||g,'T','l'||g||'-'||$2||'@probe.example.com',now() FROM generate_series(1,4) g RETURNING id`, [S, slug])).map((r) => r.id);
      const pupils = (await q<{ id: string }>(`INSERT INTO "Users" ("schoolId","authId",role,"firstName","lastName",email,"updatedAt","studentGroupId") SELECT $1, gen_random_uuid(),'STUDENT','E'||g,'T','e'||g||'-'||$2||'@probe.example.com',now(),$3 FROM generate_series(1,6) g RETURNING id`, [S, slug, groups[0]])).map((r) => r.id);
      const masters = (
        await q<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId","academicYearId","subjectId","studentGroupId","teacherId","dayOfWeek","startTime","endTime","updatedAt")
           SELECT $1,$2,$3,($4::uuid[])[1 + (g % 3)],($5::uuid[])[1 + (g % 4)], 1 + (g % 5), make_time(8 + (g % 6),0,0), make_time(9 + (g % 6),0,0), now() FROM generate_series(1,12) g RETURNING id`,
          [S, Y, subject!.id, groups, teachers],
        )
      ).map((r) => r.id);
      const keyed = (
        await q<{ id: string }>(
          `INSERT INTO "CalendarLessons" ("schoolId","masterLessonId","subjectId","studentGroupId","date","startsAt","endsAt","status","updatedAt")
           SELECT $1, m.id, m."subjectId", m."studentGroupId", d::date, (d::date + m."startTime") AT TIME ZONE 'Europe/Stockholm', (d::date + m."endTime") AT TIME ZONE 'Europe/Stockholm', 'SCHEDULED', now()
             FROM "MasterLessons" m, generate_series('2096-09-01'::date, '2096-11-30'::date, '7 days') d WHERE m."schoolId" = $1 AND extract(isodow from d) = m."dayOfWeek" OR (m."schoolId" = $1 AND d = '2096-09-01') RETURNING id`,
          [S],
        )
      ).map((r) => r.id);
      const adhoc = (
        await q<{ id: string }>(
          `INSERT INTO "CalendarLessons" ("schoolId","subjectId","studentGroupId","date","startsAt","endsAt","status","updatedAt")
           SELECT $1, $2, ($3::uuid[])[1 + (g % 3)], '2096-10-01'::date + g, ('2096-10-01'::date + g + time '08:00') AT TIME ZONE 'Europe/Stockholm', ('2096-10-01'::date + g + time '09:00') AT TIME ZONE 'Europe/Stockholm', 'SCHEDULED', now()
             FROM generate_series(1,12) g RETURNING id`,
          [S, subject!.id, groups],
        )
      ).map((r) => r.id);
      const orphans = (
        await q<{ id: string }>(
          `INSERT INTO "CalendarLessons" ("schoolId","subjectId","studentGroupId","date","startsAt","endsAt","status","updatedAt")
           SELECT $1, $2, ($3::uuid[])[1 + (g % 3)], '2095-01-01'::date + g, ('2095-01-01'::date + g + time '08:00') AT TIME ZONE 'Europe/Stockholm', ('2095-01-01'::date + g + time '09:00') AT TIME ZONE 'Europe/Stockholm', 'COMPLETED', now()
             FROM generate_series(1,20) g RETURNING id`,
          [S, subject!.id, groups],
        )
      ).map((r) => r.id);
      await q(`INSERT INTO "CalendarLessonTeachers" ("schoolId","calendarLessonId","teacherId",role) SELECT $1, c.id, ($2::uuid[])[1 + (row_number() OVER ())::int % 4], 'LEAD' FROM "CalendarLessons" c WHERE c."schoolId" = $1`, [S, teachers]);
      await q(`INSERT INTO "CalendarLessonGroups" ("schoolId","calendarLessonId","studentGroupId") SELECT $1, c.id, ($2::uuid[])[1 + (row_number() OVER ())::int % 3] FROM "CalendarLessons" c WHERE c."schoolId" = $1 AND c."masterLessonId" IS NULL AND c.status = 'SCHEDULED' ON CONFLICT DO NOTHING`, [S, groups]);
      // Some of the ad hoc lessons are already recorded as pending removals (the publication has not settled them).
      await q(`DO $$ BEGIN PERFORM set_config('app.recording_pending_removals','on',true);
        INSERT INTO "PublicationPendingRemovals" ("calendarLessonId","schoolId","academicYearId","masterLessonId","reconcilable")
        SELECT c.id, c."schoolId", '${Y}', gen_random_uuid(), true FROM "CalendarLessons" c WHERE c."schoolId" = '${S}' AND c.id = ANY('{${adhoc.slice(0, 5).join(',')}}'::uuid[]);
        PERFORM set_config('app.recording_pending_removals','off',true); END $$`);
      return { id: S, year: Y, groups, teachers, pupils, masters, keyed, adhoc, orphans };
    };
    const A = await build('a', 'DRAFT');
    const B = await build('b', 'DIRECT');

    /** The same list of statements for both variants of a world. */
    const opsOf = (): Array<{ sql: string; values: unknown[] }> => {
      const ops: Array<{ sql: string; values: unknown[] }> = [];
      const add = (sql: string, ...values: unknown[]) => ops.push({ sql, values });
      for (let step = 0; step < 2 + next(4); step += 1) {
        switch (next(10)) {
          case 0: // delete masters of both schools in one statement (the record trigger in A, the foreign key's set null in both)
            add(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [...pick(A.masters, 1 + next(5)), ...pick(B.masters, next(3))]);
            break;
          case 1:
            add(`UPDATE "CalendarLessons" SET "startsAt" = "startsAt" + interval '1 hour', "endsAt" = "endsAt" + interval '1 hour' WHERE id = ANY($1::uuid[])`, [
              ...pick(A.keyed, 3 + next(8)),
              ...pick(B.keyed, next(5)),
              ...pick(A.adhoc, next(4)),
            ]);
            break;
          case 2: // keyed rows lose their lesson
            add(`UPDATE "CalendarLessons" SET "masterLessonId" = NULL WHERE id = ANY($1::uuid[])`, [...pick(A.keyed, 2 + next(6)), ...pick(B.keyed, next(4))]);
            break;
          case 3: // ad hoc and orphan rows are given a lesson
            add(`UPDATE "CalendarLessons" SET "masterLessonId" = (SELECT m.id FROM "MasterLessons" m WHERE m."schoolId" = "CalendarLessons"."schoolId" ORDER BY m.id LIMIT 1) WHERE id = ANY($1::uuid[])`, [
              ...pick(A.adhoc, 1 + next(5)),
              ...pick(B.adhoc, next(4)),
            ]);
            break;
          case 4: // new ad hoc rows
            for (const side of [A, B]) {
              add(
                `INSERT INTO "CalendarLessons" (id, "schoolId","subjectId","studentGroupId","date","startsAt","endsAt","status","updatedAt")
                 SELECT $2::uuid, $1, (SELECT id FROM "Subjects" WHERE "schoolId" = $1 ORDER BY id LIMIT 1), $3, '2096-12-01', '2096-12-01 07:00+00', '2096-12-01 08:00+00', 'SCHEDULED', now()`,
                side.id,
                randomUUID(),
                side.groups[next(3)],
              );
            }
            break;
          case 5:
            add(`DELETE FROM "CalendarLessons" WHERE id = ANY($1::uuid[])`, [...pick(A.keyed, next(5)), ...pick(A.adhoc, next(4)), ...pick(B.adhoc, next(3)), ...pick(A.orphans, next(3))]);
            break;
          case 6: // groups on the lessons (each school's own classes)
            for (const [side, count] of [[A, 1 + next(5)], [B, next(3)]] as const) {
              add(
                `INSERT INTO "CalendarLessonGroups" ("schoolId","calendarLessonId","studentGroupId") SELECT c."schoolId", c.id, ($2::uuid[])[1 + abs(hashtext(c.id::text)) % 3] FROM "CalendarLessons" c WHERE c.id = ANY($1::uuid[]) ON CONFLICT DO NOTHING`,
                [...pick(side.adhoc, count), ...pick(side.keyed, next(3))],
                [...side.groups],
              );
            }
            break;
          case 7:
            add(`DELETE FROM "CalendarLessonGroups" WHERE "calendarLessonId" = ANY($1::uuid[])`, [...pick(A.adhoc, 1 + next(5)), ...pick(B.adhoc, next(3))]);
            break;
          case 8: // teachers and pupils on the lessons
            add(`UPDATE "CalendarLessonTeachers" SET role = 'ASSISTANT' WHERE "calendarLessonId" = ANY($1::uuid[])`, [...pick(A.keyed, 2 + next(5)), ...pick(B.keyed, next(3))]);
            add(`INSERT INTO "CalendarLessonStudents" ("schoolId","calendarLessonId","studentId") SELECT c."schoolId", c.id, ($2::uuid[])[1 + abs(hashtext(c.id::text)) % 6] FROM "CalendarLessons" c WHERE c.id = ANY($1::uuid[]) ON CONFLICT DO NOTHING`,
              pick(A.keyed, 1 + next(4)),
              [...A.pupils],
            );
            break;
          default: // recorded removals released, and recorded again (the trigger of the publication's settling)
            add(`DELETE FROM "PublicationPendingRemovals" WHERE "calendarLessonId" = ANY($1::uuid[])`, [...pick(A.adhoc, 1 + next(5)), ...pick(A.keyed, next(3))]);
        }
      }
      return ops;
    };

    const trace = async (ops: Array<{ sql: string; values: unknown[] }>, functions: string): Promise<unknown> => {
      await db.query('BEGIN');
      try {
        await db.query(functions);
        // The record of a removal is written by its trigger only; a statement that writes one itself says so, as the trigger does.
        await db.query(`SELECT set_config('app.recording_pending_removals', 'on', true)`);
        for (const op of ops) {
          try {
            await db.query(op.sql, op.values as never[]);
          } catch (error) {
            throw new Error(`${String(error)} in ${op.sql.slice(0, 120)} (${op.values.length} values)`);
          }
        }
        await db.query(`SELECT set_config('app.recording_pending_removals', 'off', true)`);
        const schools = [A.id, B.id];
        const versions = (
          await db.query(
            `SELECT "schoolId", resource, "entityId", ("xid" = pg_current_xact_id()) AS touched FROM "Ss12000EntityVersions" WHERE "schoolId" = ANY($1::uuid[]) ORDER BY "schoolId", resource, "entityId"`,
            [schools],
          )
        ).rows;
        const tombstones = (
          await db.query(
            `SELECT "schoolId", resource, "emittedId", ("xid" = pg_current_xact_id()) AS touched FROM "Ss12000Tombstones" WHERE "schoolId" = ANY($1::uuid[]) ORDER BY "schoolId", resource, "emittedId"`,
            [schools],
          )
        ).rows;
        return { versions, tombstones };
      } finally {
        await db.query('ROLLBACK');
      }
    };

    let compared = 0;
    let touchedTotal = 0;
    let tombstoneChanges = 0;
    for (let world = 0; world < worlds; world += 1) {
      const ops = opsOf();
      const before = (await trace(ops, OLD)) as { versions: Array<{ touched: boolean }>; tombstones: Array<{ touched: boolean }> };
      const after = (await trace(ops, NEW)) as typeof before;
      assert.deepEqual(after, before, `world ${world} (seed ${process.env['SEED'] ?? '20270318'}): the trace differs for ${JSON.stringify(ops.map((op) => op.sql.slice(0, 50)))}`);
      compared += 1;
      touchedTotal += before.versions.filter((row) => row.touched).length;
      tombstoneChanges += before.tombstones.filter((row) => row.touched).length;
    }
    assert.ok(compared === worlds && touchedTotal > worlds * 5, `the worlds touch something: ${touchedTotal} versions in ${worlds} worlds`);
    console.log(`ok   ${compared} worlds: the same versions and the same tombstones from the old functions and the new (${touchedTotal} versions and ${tombstoneChanges} tombstones written in all)`);
  } catch (error) {
    failed = true;
    console.error(`FAIL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  } finally {
    await q(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${MARKER}-%`]).catch(() => undefined);
    await db.end();
  }
  if (failed) process.exit(1);
}

void main();
