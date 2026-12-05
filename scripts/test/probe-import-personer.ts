/**
 * Elev- och lärarfilen skrivs med en mängdsats och inte en transaktion och fem satser för varje rad (E5a, genomgången av tidsgränserna). `ImportService.importPeople` dömer varje rad
 * som förut och lämnar de nya personerna till `UsersService.createUninvitedMany`: en transaktion och en `INSERT … ON CONFLICT DO NOTHING` för varje 500. Probet visar att det är
 * samma sak som förut, mot en riktig databas som API-rollen:
 *
 *   (ip-a) slumpade världar (WORLDS, 40 här): två lika skolor med personer, klasser och elever utan adress, och samma fil i båda (nya adresser, adresser i olika skrivsätt två gånger,
 *          adresser som skolan redan har, elever utan adress, en adress till en elev utan adress, en klass som inte finns, en undervisningsgrupp som klass). Den ena skolan får
 *          den gamla vägen (en `create` för varje person: kvar här som facit), den andra mängdsatsen: **samma rapport (created, skipped, updated, errors i samma ordning och med
 *          samma texter, varningar) och samma rader i varje tabell som har skolans id**, jämförda tabell för tabell med ids översatta till adress och namn och utan tider:
 *          Users, StudentEnrollments (klasshistoriken), UserRoleChanges, Ss12000EntityVersions och allt annat utlösarna skriver;
 *   (ip-b) ett COMMIT vars svar går förlorat: mängdsatsen skriver, och svaret blir ett fel. Rapporten är samma som facits och ingen person skrevs två gånger (de som finns
 *          räknas som skapade, `create` anropas bara för de andra);
 *   (ip-c) en rad som databasen vägrar (en utlösare som kastar för förnamnet Boom): batchen faller och rullas tillbaka, raderna skrivs en i taget, och rapporten är facits;
 *   (ip-d) satserna: 100 och 500 nya personer är lika många satser (500 är högsta filen), och inte fem för varje rad; 1 100 är ett parti till per 500;
 *   (ip-e) två filer som skriver överlappande personer samtidigt, i olika ordning och med förskjutna starter: inget dödläge (40P01), ingen person två gånger, summan stämmer;
 *   (ip-f) inget annat än provets egna skolor rörs.
 *
 * Facit kan också vara den gamla koden själv: `OLD_IMPORT_MODULE=../../src/import/import.service.old` (en kopia av main:s `import.service.ts` i samma mapp) byter den lokala
 * ImportService:s facit mot den, och då är det inte provets egen `create`-slinga som är facit utan det som var i produktion.
 *
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=6' \
 *   WORLDS=40 SEED=1 ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-import-personer.ts
 */
import { strict as assert } from 'node:assert';
import { ConflictException } from '@nestjs/common';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../../src/database/prisma.service';
import { ImportService } from '../../src/import/import.service';
import { StudentGroupsService } from '../../src/resources/student-groups.service';
import { UsersService, type UninvitedOutcome, type UninvitedPerson } from '../../src/users/users.service';

const WORLDS = Number(process.env['WORLDS'] ?? '40');
const SEED = Number(process.env['SEED'] ?? '1');
const MARKER = 'probe-import-personer';
const DOMAIN = 'probe.invalid';

const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
let failures = 0;
const check = async (label: string, body: () => Promise<void>): Promise<void> => {
  try {
    await body();
    console.log(`  ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`  FAIL ${label}\n       ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  }
};

/** A tiny seeded generator: the same worlds in every run. */
const randomOf = (seed: number) => {
  let state = (seed * 2654435761) >>> 0;
  return () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
};

interface World {
  schoolId: string;
  admin: AuthenticatedUser;
  yearId: string;
  classes: Map<string, string>;
  /** The addresses the school had before the file: who holds them. */
  held: Array<{ email: string; role: 'TEACHER' | 'STUDENT' | 'GUARDIAN'; active: boolean }>;
  unaddressed: Array<{ first: string; last: string; className: string }>;
}

const CLASS_NAMES = ['7A', '7B', '8A', '9C'];

/** One school: the same people, classes and pupils with no address for the same seed, whichever half it is (emails are unique per school, so both halves can hold the same ones). */
async function plant(seed: number, half: 'a' | 'b'): Promise<World> {
  const roll = randomOf(seed);
  const slug = `${MARKER}-${half}-${seed}`;
  const schoolId = (await owner.query<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $1, 'Europe/Stockholm', now()) RETURNING id`, [slug])).rows[0]!.id;
  const yearId = (
    await owner.query<{ id: string }>(
      `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES ($1, 'import', current_date - 30, current_date + 300, true, 'NIOARIG', now()) RETURNING id`,
      [schoolId],
    )
  ).rows[0]!.id;
  const classes = new Map<string, string>();
  for (const name of CLASS_NAMES) {
    const row = await owner.query<{ id: string }>(
      `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'CLASS', 7, now() - interval '1 day') RETURNING id`,
      [schoolId, yearId, name],
    );
    classes.set(name, row.rows[0]!.id);
  }
  // A teaching group has a name a file can give as a class, and is not one.
  await owner.query(
    `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, 'Matte7', 'TEACHING_GROUP', 7, now() - interval '1 day')`,
    [schoolId, yearId],
  );
  const person = async (email: string | null, first: string, last: string, role: string, active: boolean, groupId: string | null) =>
    owner.query(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "invitedAt", "studentGroupId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5::"UserRole", $6::"AdminProfile", gen_random_uuid(), $7, CASE WHEN $2::text IS NULL THEN NULL ELSE now() - interval '1 day' END, $8, now() - interval '1 day')`,
      [schoolId, email, first, last, role, role === 'SCHOOL_ADMIN' ? 'FULL' : null, active, groupId],
    );
  await person(`admin@${DOMAIN}`, 'Ada', 'Admin', 'SCHOOL_ADMIN', true, null);
  const held: World['held'] = [];
  const kinds = ['TEACHER', 'STUDENT', 'GUARDIAN'] as const;
  const count = 6 + Math.floor(roll() * 8);
  for (let n = 0; n < count; n += 1) {
    const role = kinds[n % 3]!;
    const active = roll() > 0.2;
    const email = `held${n}@${DOMAIN}`;
    await person(email, `Har${n}`, `Redan${n}`, role, active, role === 'STUDENT' ? classes.get(CLASS_NAMES[n % CLASS_NAMES.length]!)! : null);
    held.push({ email, role, active });
  }
  const unaddressed: World['unaddressed'] = [];
  const without = Math.floor(roll() * 5);
  for (let n = 0; n < without; n += 1) {
    const className = CLASS_NAMES[Math.floor(roll() * CLASS_NAMES.length)]!;
    // Sometimes two of one name in one class: a row that gives the address cannot choose between them.
    const copies = roll() < 0.25 ? 2 : 1;
    for (let copy = 0; copy < copies; copy += 1) {
      await person(null, `Utan${n}`, `Adress${n}`, 'STUDENT', true, classes.get(className)!);
    }
    unaddressed.push({ first: `Utan${n}`, last: `Adress${n}`, className });
  }
  const admin = { authId: '', userId: '', schoolId, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'WEB' } as AuthenticatedUser;
  const me = (await owner.query<{ id: string; authId: string }>(`SELECT id, "authId" FROM "Users" WHERE "schoolId" = $1 AND email = $2`, [schoolId, `admin@${DOMAIN}`])).rows[0]!;
  admin.userId = me.id;
  admin.authId = me.authId;
  return { schoolId, admin, yearId, classes, held, unaddressed };
}

type PupilRow = { firstName: string; lastName: string; email?: string | null; phone?: string | null; className?: string };
type TeacherRow = { firstName: string; lastName: string; email: string; phone?: string | null };

const CASES = ['ÅÄÖ', 'Å Ä', 'Öberg'];

/** The pupil file of a world, the same for both halves: every kind of row the judging knows, in a random order, and a file of at most 500 rows. */
function pupilFile(seed: number, world: World, size: number): PupilRow[] {
  const roll = randomOf(seed * 7919 + 17);
  const rows: PupilRow[] = [];
  const pick = <T>(list: readonly T[]): T => list[Math.floor(roll() * list.length)]!;
  const name = (n: number) => ({ firstName: `${roll() < 0.1 ? ' ' : ''}Nya${n}${roll() < 0.1 ? ` ${pick(CASES)}` : ''}`, lastName: `Elev${n} ` });
  for (let n = 0; n < size; n += 1) {
    const kind = roll();
    const className = pick(['', ...CLASS_NAMES, ...CLASS_NAMES]);
    const phone = roll() < 0.3 ? ` 07${Math.floor(roll() * 90000000 + 10000000)} ` : roll() < 0.1 ? null : undefined;
    if (kind < 0.45) rows.push({ ...name(n), email: `nya${n}@${DOMAIN}`, phone, className });
    else if (kind < 0.55 && rows.length > 0) {
      // The address of an earlier row, in another spelling or the same.
      const earlier = rows.filter((row) => row.email);
      const row = earlier.length > 0 ? pick(earlier) : { email: `nya0@${DOMAIN}` };
      rows.push({ ...name(n), email: roll() < 0.5 ? row.email!.toUpperCase() : ` ${row.email} `, className });
    } else if (kind < 0.65) {
      const taken = pick(world.held);
      rows.push({ ...name(n), email: roll() < 0.3 ? taken.email.toUpperCase() : taken.email, className });
    } else if (kind < 0.75) rows.push({ ...name(n), email: null, className: className === '' ? '7A' : className });
    else if (kind < 0.8 && rows.length > 0) {
      // Twice the same name in the same class, with no address.
      const earlier = rows.filter((row) => !row.email);
      if (earlier.length > 0) rows.push({ ...pick(earlier), email: '' });
      else rows.push({ ...name(n), email: null, className: '7B' });
    } else if (kind < 0.86 && world.unaddressed.length > 0) {
      // A pupil the school has with no address: the same row again (known), or the address now.
      const one = pick(world.unaddressed);
      rows.push({ firstName: one.first, lastName: one.last, email: roll() < 0.5 ? null : `nu${n}@${DOMAIN}`, className: one.className });
    } else if (kind < 0.92) rows.push({ ...name(n), email: `okand${n}@${DOMAIN}`, className: 'Klass som inte finns' });
    else if (kind < 0.96) rows.push({ ...name(n), email: `grupp${n}@${DOMAIN}`, className: 'Matte7' });
    else rows.push({ ...name(n), email: `nya${n}@${DOMAIN}`, className: '' });
  }
  return rows;
}

function teacherFile(seed: number, world: World, size: number): TeacherRow[] {
  const roll = randomOf(seed * 104729 + 3);
  const rows: TeacherRow[] = [];
  const pick = <T>(list: readonly T[]): T => list[Math.floor(roll() * list.length)]!;
  for (let n = 0; n < size; n += 1) {
    const kind = roll();
    const base = { firstName: `Lärare${n}`, lastName: `Ek${n}`, phone: roll() < 0.3 ? ' 070-123 ' : undefined };
    if (kind < 0.6) rows.push({ ...base, email: `larare${n}@${DOMAIN}` });
    else if (kind < 0.75 && rows.length > 0) rows.push({ ...base, email: roll() < 0.5 ? pick(rows).email.toUpperCase() : ` ${pick(rows).email}` });
    else if (kind < 0.9) rows.push({ ...base, email: pick(world.held).email });
    else rows.push({ ...base, email: '' });
  }
  return rows;
}

/** A user with `createUninvitedMany` as it was done before: a `create` for each person, a Conflict is KNOWN and any other refusal is the person's own. Kept here as the facit. */
function theOldWay(real: UsersService, created?: string[]): UsersService {
  const facit = Object.create(real) as UsersService;
  facit.createUninvitedMany = async (people: readonly UninvitedPerson[], user: AuthenticatedUser): Promise<UninvitedOutcome[]> => {
    const outcomes: UninvitedOutcome[] = [];
    for (const person of people) {
      try {
        await real.create(
          { role: person.role, firstName: person.firstName, lastName: person.lastName, email: person.email, phone: person.phone, studentGroupId: person.studentGroupId, sendInvitation: false },
          user,
        );
        created?.push(person.email ?? person.id);
        outcomes.push({ outcome: 'CREATED' });
      } catch (error) {
        outcomes.push(error instanceof ConflictException ? { outcome: 'KNOWN' } : { outcome: 'REFUSED', error });
      }
    }
    return outcomes;
  };
  return facit;
}

/** What every table with a school's id holds for it, as strings that two schools hold alike: ids by name, no times. Every table a trigger writes is in it. */
async function dumpOf(world: World): Promise<string[]> {
  const tables = (
    await owner.query<{ table_name: string }>(
      `SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.table_schema = 'public' AND c.column_name = 'schoolId' AND t.table_type = 'BASE TABLE' ORDER BY 1`,
    )
  ).rows.map((row) => row.table_name);
  const dropped = new Map<string, string[]>();
  for (const row of (
    await owner.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND (data_type LIKE 'timestamp%' OR data_type = 'date' OR data_type LIKE 'time %' OR column_name IN ('xid', 'authId'))`,
    )
  ).rows) {
    dropped.set(row.table_name, [...(dropped.get(row.table_name) ?? []), row.column_name]);
  }
  const sql = tables
    .map((table) => `SELECT '${table}' AS t, (to_jsonb(x) - ARRAY[${(dropped.get(table) ?? []).map((column) => `'${column}'`).join(', ') || ''}]::text[])::text AS j FROM "${table}" x WHERE x."schoolId" = $1::uuid`)
    .join('\nUNION ALL\n');
  const rows = (await owner.query<{ t: string; j: string }>(sql, [world.schoolId])).rows;
  const alias = new Map<string, string>([[world.schoolId, 'SCHOOL'], [world.yearId, 'YEAR']]);
  for (const [name, id] of world.classes) alias.set(id, `CLASS:${name}`);
  const users = (await owner.query<{ id: string; email: string | null; firstName: string; lastName: string; studentGroupId: string | null }>(`SELECT id, email, "firstName", "lastName", "studentGroupId" FROM "Users" WHERE "schoolId" = $1`, [world.schoolId])).rows;
  for (const user of users) alias.set(user.id, `USER:${user.email ?? `${user.firstName} ${user.lastName}/${user.studentGroupId === null ? '-' : (alias.get(user.studentGroupId) ?? '?')}`}`);
  for (const group of (await owner.query<{ id: string; name: string }>(`SELECT id, name FROM "StudentGroups" WHERE "schoolId" = $1`, [world.schoolId])).rows) if (!alias.has(group.id)) alias.set(group.id, `GROUP:${group.name}`);
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
  return rows.map((row) => `${row.t} ${row.j.replace(uuid, (id) => alias.get(id) ?? '<uuid>')}`).sort();
}

const asJson = (value: unknown): string => JSON.stringify(value, (_, v: unknown) => (v instanceof Error ? `${v.name}: ${v.message}` : v));

async function main(): Promise<void> {
  await owner.connect();
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  const real = new UsersService(api, { isConfigured: false } as never);
  const sweep = () => owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${MARKER}-%`]);
  await sweep();
  const strangersBefore = async (): Promise<string> =>
    (await owner.query<{ n: string }>(`SELECT (SELECT count(*) FROM "Users" WHERE "schoolId" NOT IN (SELECT id FROM "Schools" WHERE slug LIKE $1))::text AS n`, [`${MARKER}-%`])).rows[0]!.n;
  const before = await strangersBefore();

  // The old code itself, when a copy of it is beside the service.
  const oldModule = process.env['OLD_IMPORT_MODULE'];
  const OldImport = oldModule ? (require(oldModule) as { ImportService: typeof ImportService }).ImportService : null;
  const facitService = (users: UsersService): ImportService => (OldImport ? new OldImport(api, real) : new ImportService(api, users));
  if (OldImport) console.log(`  (the facit is the old ImportService of ${oldModule})`);

  /** A statement counted where pg sends it. */
  const sent = async (body: () => Promise<unknown>): Promise<number> => {
    let count = 0;
    const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
    const original = prototype.query;
    prototype.query = function (this: Client, ...args: unknown[]) {
      count += 1;
      return original.apply(this, args);
    };
    try {
      await body();
    } finally {
      prototype.query = original;
    }
    return count;
  };

  const run = async (service: ImportService, world: World, file: 'students' | 'teachers', rows: PupilRow[] | TeacherRow[]) =>
    (file === 'students'
      ? service.importStudents({ academicYearId: world.yearId, rows: rows as never }, world.admin)
      : service.importTeachers({ rows: rows as never }, world.admin)
    ).then(
      (report) => ({ report }),
      (error: unknown) => ({ error }),
    );

  const same = async (label: string, a: World, b: World, wanted: { students?: PupilRow[]; teachers?: TeacherRow[] }, mine: ImportService, facit: ImportService) => {
    for (const file of ['students', 'teachers'] as const) {
      const rows = wanted[file];
      if (!rows) continue;
      const old = await run(facit, a, file, rows);
      const now = await run(mine, b, file, rows);
      assert.equal(asJson(now), asJson(old), `${label} ${file}: the report`);
      if ('report' in now && now.report) {
        const errors = (now.report as { errors: Array<{ row: number }> }).errors.map((error) => error.row);
        assert.deepEqual(errors, [...errors].sort((x, y) => x - y), `${label} ${file}: the errors are in the order of the file`);
      }
    }
    assert.deepEqual(await dumpOf(b), await dumpOf(a), `${label}: every table of the school`);
  };

  try {
    await check(`(ip-a) ${WORLDS} random worlds: the same report and the same rows in every table with a school's id, as a create for each person`, async () => {
      let created = 0;
      let skipped = 0;
      let errors = 0;
      const tables = new Map<string, number>();
      for (let world = 1; world <= WORLDS; world += 1) {
        const seed = SEED * 1000 + world;
        const a = await plant(seed, 'a');
        const b = await plant(seed, 'b');
        assert.deepEqual(await dumpOf(b), await dumpOf(a), `world ${seed}: the two schools are planted alike`);
        const size = 3 + Math.floor(randomOf(seed)() * 55);
        const students = pupilFile(seed, a, size);
        const teachers = teacherFile(seed, a, 2 + Math.floor(randomOf(seed + 1)() * 20));
        const facit = facitService(theOldWay(real));
        const mine = new ImportService(api, real);
        for (const file of ['students', 'teachers'] as const) {
          const rows = file === 'students' ? students : teachers;
          const old = await run(facit, a, file, rows);
          const now = await run(mine, b, file, rows);
          assert.equal(asJson(now), asJson(old), `world ${seed} ${file}: the report`);
          if ('report' in now && now.report) {
            const report = now.report as { created: number; skipped: number; errors: Array<{ row: number }> };
            created += report.created;
            skipped += report.skipped;
            errors += report.errors.length;
            const rowsOfErrors = report.errors.map((error) => error.row);
            assert.deepEqual(rowsOfErrors, [...rowsOfErrors].sort((x, y) => x - y), `world ${seed} ${file}: the errors are in the order of the file`);
          }
        }
        const after = await dumpOf(b);
        assert.deepEqual(after, await dumpOf(a), `world ${seed}: every table of the school`);
        for (const line of after) tables.set(line.split(' ')[0]!, (tables.get(line.split(' ')[0]!) ?? 0) + 1);
        await owner.query(`DELETE FROM "Schools" WHERE id = ANY($1::uuid[])`, [[a.schoolId, b.schoolId]]);
      }
      console.log(`       ${WORLDS} worlds: ${created} people created, ${skipped} skipped, ${errors} errors, all as before`);
      console.log(`       rows compared, by table: ${[...tables].sort().map(([table, rows]) => `${table} ${rows}`).join(', ')}`);
      assert.ok(created > 0 && skipped > 0 && errors > 0, 'the files have rows of each kind');
      for (const table of ['Users', 'StudentEnrollments', 'Ss12000EntityVersions']) assert.ok((tables.get(table) ?? 0) > 0, `${table} was compared, and was not empty`);
    });

    await check('(ip-b) a COMMIT whose answer is lost: the same report, and nobody written twice', async () => {
      for (let n = 1; n <= Math.max(5, Math.floor(WORLDS / 4)); n += 1) {
        const seed = SEED * 1000 + 500 + n;
        const a = await plant(seed, 'a');
        const b = await plant(seed, 'b');
        const students = pupilFile(seed, a, 30);
        const teachers = teacherFile(seed, a, 12);
        const lost = Object.create(real) as UsersService;
        const resent: string[] = [];
        const facitMade: string[] = [];
        lost.createUninvitedMany = async (people, user) => {
          await real.createUninvitedMany(people, user);
          throw new Error('Connection terminated unexpectedly');
        };
        const create = real.create.bind(real);
        lost.create = (async (...args: Parameters<UsersService['create']>) => {
          resent.push(args[0].email ?? '');
          return create(...args);
        }) as UsersService['create'];
        await same(`world ${seed}`, a, b, { students, teachers }, new ImportService(api, lost), facitService(theOldWay(real, facitMade)));
        // `create` was only asked about people the batch did not write: the facit made nobody the batch had written.
        for (const email of resent) assert.ok(email === '' || !facitMade.includes(email), `world ${seed}: ${email} was written by the batch and asked again`);
        await owner.query(`DELETE FROM "Schools" WHERE id = ANY($1::uuid[])`, [[a.schoolId, b.schoolId]]);
      }
    });

    await check('(ip-b2) a COMMIT whose answer is lost and a table that cannot be read after it: the people are written again with the ids of the batch, so nobody is written twice, and the tables and the report are the facit\'s', async () => {
      let unreadable = 0;
      const flaky = new Proxy(api, {
        get(target, key) {
          if (key === 'withRls') return (...args: Parameters<PrismaService['withRls']>) => (unreadable > 0 ? ((unreadable -= 1), Promise.reject(new Error('Connection refused'))) : target.withRls(...args));
          const value = (target as unknown as Record<string | symbol, unknown>)[key];
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }) as PrismaService;
      let said = 0;
      for (let n = 1; n <= 4; n += 1) {
        const seed = SEED * 1000 + 600 + n;
        const a = await plant(seed, 'a');
        const b = await plant(seed, 'b');
        const students = pupilFile(seed, a, 40);
        const lost = Object.create(real) as UsersService;
        lost.createUninvitedMany = async (people, user) => {
          await real.createUninvitedMany(people, user);
          unreadable = 3;
          throw new Error('Connection terminated unexpectedly');
        };
        const old = await run(facitService(theOldWay(real)), a, 'students', students);
        const now = await run(new ImportService(flaky, lost), b, 'students', students);
        assert.ok('report' in now && 'report' in old, `world ${seed}: both answered`);
        assert.deepEqual(await dumpOf(b), await dumpOf(a), `world ${seed}: the tables are the facit's: nobody twice`);
        // The connection is back when the rows are written again, and the primary key answers for each person whose batch had been written: the report is the facit's, and nobody is "not known".
        assert.equal(asJson(now), asJson(old), `world ${seed}: the report`);
        said += (now as { report: { errors: Array<{ message: string }> } }).report.errors.filter((error) => error.message.includes('okänt om raden sparades')).length;
        await owner.query(`DELETE FROM "Schools" WHERE id = ANY($1::uuid[])`, [[a.schoolId, b.schoolId]]);
      }
      assert.equal(said, 0, 'no row says that it is not known whether it was saved: the id decides');
    });

    await check('(ip-b3) a COMMIT that is STILL RUNNING when its answer is lost and the table is read again: nobody is written twice, and every person is told as created', async () => {
      // A COMMIT that takes its time (a deferred constraint trigger that sleeps for the row named Slowcommit), and an answer that is lost 50 ms after it was sent (the socket of the
      // connection that wrote is destroyed; the server goes on and commits). The read-back that follows sees nothing, because nothing is committed yet. A pupil with no address has
      // nothing but its id to be known by, so the rows written again must carry the id the batch gave.
      const world = await plant(SEED * 1000 + 800, 'b');
      await owner.query(`CREATE TABLE IF NOT EXISTS public.probe_import_ctl (k text PRIMARY KEY, v int NOT NULL)`);
      await owner.query(`CREATE OR REPLACE FUNCTION public.probe_import_slow_commit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
        UPDATE public.probe_import_ctl SET v = v - 1 WHERE k = 'times' AND v > 0;
        IF FOUND THEN PERFORM pg_sleep((SELECT v FROM public.probe_import_ctl WHERE k = 'ms') / 1000.0); END IF;
        RETURN NULL; END $$`);
      await owner.query(`DROP TRIGGER IF EXISTS probe_import_slow ON "Users"`);
      await owner.query(
        `CREATE CONSTRAINT TRIGGER probe_import_slow AFTER INSERT ON "Users" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."lastName" = 'Slowcommit') EXECUTE FUNCTION public.probe_import_slow_commit()`,
      );
      const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
      const original = prototype.query;
      const inserted = new WeakSet<object>();
      let armed = false;
      prototype.query = function (this: { connection?: { stream?: { destroy: (error?: Error) => void } } }, ...args: unknown[]) {
        const first = args[0] as string | { text?: string } | undefined;
        const text = typeof first === 'string' ? first : first?.text;
        if (armed && typeof text === 'string') {
          if (/^\s*INSERT INTO ("public"\.)?"Users"/i.test(text)) inserted.add(this);
          if (/^\s*COMMIT\s*;?\s*$/i.test(text) && inserted.has(this)) {
            armed = false;
            const socket = this.connection?.stream;
            setTimeout(() => socket?.destroy(new Error('the answer is lost')), 50);
          }
        }
        return original.apply(this, args);
      };
      try {
        for (const slowMs of [400, 1500]) {
          await owner.query(`INSERT INTO public.probe_import_ctl VALUES ('ms', $1), ('times', 1) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`, [slowMs]);
          const tag = `slow${slowMs}`;
          const rows: PupilRow[] = [
            { firstName: 'Alva', lastName: 'Slowcommit', email: null, className: '7A' },
            { firstName: 'Bo', lastName: `Utan${tag}`, email: null, className: '7A' },
            { firstName: 'Cia', lastName: `Utan${tag}`, email: null, className: '7B' },
            { firstName: 'Dag', lastName: `Med${tag}`, email: `dag-${tag}@${DOMAIN}`, className: '7B' },
          ];
          armed = true;
          const result = await run(new ImportService(api, real), world, 'students', rows);
          armed = false;
          assert.ok('report' in result, `the import answered: ${asJson(result)}`);
          await new Promise((resolve) => setTimeout(resolve, slowMs + 500));
          const written = (
            await owner.query<{ first: string; last: string; n: string }>(
              `SELECT "firstName" AS first, "lastName" AS last, count(*)::text AS n FROM "Users" WHERE "schoolId" = $1 AND role = 'STUDENT' AND ("lastName" LIKE $2 OR "lastName" = 'Slowcommit') GROUP BY 1, 2`,
              [world.schoolId, `%${tag}`],
            )
          ).rows;
          assert.deepEqual(written.map((row) => row.n), ['1', '1', '1', '1'], `${slowMs} ms: each person once: ${asJson(written)}`);
          const report = (result as { report: { created: number; skipped: number; errors: unknown[] } }).report;
          assert.deepEqual([report.created, report.skipped, report.errors.length], [4, 0, 0], `${slowMs} ms: the report: ${asJson(report)}`);
          await owner.query(`DELETE FROM "Users" WHERE "schoolId" = $1 AND role = 'STUDENT' AND ("lastName" LIKE $2 OR "lastName" = 'Slowcommit')`, [world.schoolId, `%${tag}`]);
        }
      } finally {
        prototype.query = original;
        await owner.query(`DROP TRIGGER IF EXISTS probe_import_slow ON "Users"`);
        await owner.query(`DROP FUNCTION IF EXISTS public.probe_import_slow_commit()`);
        await owner.query(`DROP TABLE IF EXISTS public.probe_import_ctl`);
        await owner.query(`DELETE FROM "Schools" WHERE id = $1`, [world.schoolId]);
      }
    });

    await check('(ip-c) a row the database refuses: the batch is rolled back, the rows are written one at a time, and the report is the one a create for each person gave', async () => {
      await owner.query(`CREATE OR REPLACE FUNCTION public.probe_import_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."firstName" = 'Boom' THEN RAISE EXCEPTION 'boom: refused by the probe' USING ERRCODE = 'P0001'; END IF; RETURN NEW; END $$`);
      await owner.query(`CREATE TRIGGER probe_import_boom BEFORE INSERT ON "Users" FOR EACH ROW EXECUTE FUNCTION public.probe_import_boom()`);
      try {
        for (let n = 1; n <= 4; n += 1) {
          const seed = SEED * 1000 + 700 + n;
          const a = await plant(seed, 'a');
          const b = await plant(seed, 'b');
          const students = pupilFile(seed, a, 20);
          students.splice(7, 0, { firstName: 'Boom', lastName: 'Elev', email: `boom${n}@${DOMAIN}`, className: '7A' });
          const teachers = teacherFile(seed, a, 8);
          teachers.splice(3, 0, { firstName: 'Boom', lastName: 'Lärare', email: `boomlarare${n}@${DOMAIN}` });
          await same(`world ${seed}`, a, b, { students, teachers }, new ImportService(api, real), facitService(theOldWay(real)));
          const boomed = (await owner.query<{ n: string }>(`SELECT count(*)::text AS n FROM "Users" WHERE "schoolId" = $1 AND "firstName" = 'Boom'`, [b.schoolId])).rows[0]!.n;
          assert.equal(boomed, '0', `world ${seed}: the refused person was not written`);
          await owner.query(`DELETE FROM "Schools" WHERE id = ANY($1::uuid[])`, [[a.schoolId, b.schoolId]]);
        }
      } finally {
        await owner.query(`DROP TRIGGER IF EXISTS probe_import_boom ON "Users"`);
        await owner.query(`DROP FUNCTION IF EXISTS public.probe_import_boom()`);
      }
    });

    await check('(ip-d) the statements: a file of 500 is not five statements for each row', async () => {
      const world = await plant(SEED * 1000 + 900, 'b');
      const file = (count: number, tag: string): TeacherRow[] => Array.from({ length: count }, (_, n) => ({ firstName: `T${n}`, lastName: tag, email: `${tag}${n}@${DOMAIN}` }));
      const service = new ImportService(api, real);
      const few = await sent(() => service.importTeachers({ rows: file(100, 'few') }, world.admin));
      const many = await sent(() => service.importTeachers({ rows: file(500, 'many') }, world.admin));
      const old = await sent(() => facitService(theOldWay(real)).importTeachers({ rows: file(100, 'old') }, world.admin));
      // Past the file's own limit of 500: the service takes a part of 500 at a time.
      const people = Array.from({ length: 1100 }, (_, n): UninvitedPerson => ({ id: crypto.randomUUID(), role: 'TEACHER', firstName: 'Stor', lastName: `${n}`, email: `stor${n}@${DOMAIN}`, phone: null }));
      const big = await sent(() => real.createUninvitedMany(people, world.admin));
      console.log(`       100 teachers: ${few} statements (${old} one at a time), 500: ${many}, 1 100 in one transaction: ${big}`);
      assert.ok(many - few <= 2, `500 teachers took ${many - few} statements more than 100`);
      assert.ok(few < 30, `100 teachers took ${few} statements`);
      assert.ok(old > 3 * 100, `a create for each took ${old}: the facit is the old way, a transaction and four statements for each person`);
      assert.ok(big - many <= 6, `1 100 people took ${big} statements`);
    });

    await check('(ip-e) two files writing overlapping people at once, in different orders and with staggered starts: no deadlock, nobody twice, the sums add up', async () => {
      const world = await plant(SEED * 1000 + 950, 'b');
      let deadlocks = 0;
      for (let round = 0; round < 8; round += 1) {
        const offset = [0, 3, 10, 30][round % 4]!;
        const tag = `race${round}`;
        const rows = (from: number, to: number): TeacherRow[] => Array.from({ length: to - from }, (_, n) => ({ firstName: `R${from + n}`, lastName: tag, email: `${tag}-${String(from + n).padStart(4, '0')}@${DOMAIN}` }));
        const first = rows(0, 400);
        const second = rows(200, 600).reverse();
        const service = new ImportService(api, real);
        const [x, y] = await Promise.all([
          run(service, world, 'teachers', first),
          new Promise((resolve) => setTimeout(resolve, offset)).then(() => run(service, world, 'teachers', second)),
        ]);
        for (const result of [x, y]) {
          if ('error' in result) {
            if (/40P01|deadlock/i.test(String(result.error))) deadlocks += 1;
            throw result.error;
          }
        }
        const reports = [x, y].map((result) => (result as { report: { created: number; skipped: number; errors: unknown[] } }).report);
        assert.equal(reports[0]!.created + reports[1]!.created, 600, `round ${round}: the sum of what was created`);
        assert.equal(reports[0]!.skipped + reports[1]!.skipped, 200, `round ${round}: the overlap is skipped once`);
        assert.equal(reports[0]!.errors.length + reports[1]!.errors.length, 0, `round ${round}: no errors`);
        const written = (await owner.query<{ n: string; d: string }>(`SELECT count(*)::text AS n, count(DISTINCT email)::text AS d FROM "Users" WHERE "schoolId" = $1 AND email LIKE $2`, [world.schoolId, `${tag}-%`])).rows[0]!;
        assert.deepEqual([written.n, written.d], ['600', '600'], `round ${round}: each person once`);
      }
      assert.equal(deadlocks, 0);
    });

    await check('(ip-e2) two files that cross: one writes the overlap upwards and the other downwards, both held at one address by a third session and let go together: the database finds no deadlock', async () => {
      const world = await plant(SEED * 1000 + 960, 'b');
      const tag = 'cross';
      const address = (n: number) => `${tag}-${String(n).padStart(4, '0')}@${DOMAIN}`;
      const rows = (from: number, to: number): TeacherRow[] => Array.from({ length: to - from }, (_, n) => ({ firstName: `X${from + n}`, lastName: tag, email: address(from + n) }));
      const deadlocks = async () => Number((await owner.query<{ d: string }>(`SELECT deadlocks::text AS d FROM pg_stat_database WHERE datname = current_database()`)).rows[0]!.d);
      const blocker = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
      await blocker.connect();
      try {
        const before = await deadlocks();
        // A person at the address in the middle of the overlap, not committed: both files stop there, each having written what comes before it in its own order.
        await blocker.query('BEGIN');
        await blocker.query(
          `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES ($1, $2, 'Hålls', 'Kvar', 'TEACHER', gen_random_uuid(), true, now())`,
          [world.schoolId, address(300)],
        );
        const service = new ImportService(api, real);
        const upwards = run(service, world, 'teachers', rows(0, 400));
        const downwards = run(service, world, 'teachers', rows(200, 600).reverse());
        // Let go when both are waiting for a row of somebody else's.
        for (let waited = 0; waited < 150; waited += 1) {
          const waiting = Number((await owner.query<{ n: string }>(`SELECT count(*)::text AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`)).rows[0]!.n);
          if (waiting >= 2) break;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        await blocker.query('ROLLBACK');
        const answers = await Promise.all([upwards, downwards]);
        for (const answer of answers) if ('error' in answer) throw answer.error;
        const reports = answers.map((answer) => (answer as { report: { created: number; skipped: number; errors: unknown[] } }).report);
        assert.equal(reports[0]!.created + reports[1]!.created, 600, 'the sum of what was created');
        assert.equal(reports[0]!.skipped + reports[1]!.skipped, 200, 'the overlap is skipped once');
        assert.equal(reports[0]!.errors.length + reports[1]!.errors.length, 0, 'no errors');
        const written = (await owner.query<{ n: string; d: string }>(`SELECT count(*)::text AS n, count(DISTINCT email)::text AS d FROM "Users" WHERE "schoolId" = $1 AND email LIKE $2`, [world.schoolId, `${tag}-%`])).rows[0]!;
        assert.deepEqual([written.n, written.d], ['600', '600'], 'each person once');
        // The statistics reach the view a moment after the transaction that was a victim ended.
        await new Promise((resolve) => setTimeout(resolve, 1500));
        assert.equal((await deadlocks()) - before, 0, 'the database found no deadlock between the two files');
      } finally {
        await blocker.query('ROLLBACK').catch(() => undefined);
        await blocker.end();
      }
    });

    await check('(ip-e3) pupils into two classes against bulkRemove of those two classes: the classes are held in id order, so there is no deadlock and the removal is not the victim', async () => {
      // The file is in the order of the address, the class with the HIGHER id first; once, after the first pupil's enrolment (its class's foreign keys are held), the writer sleeps while the
      // removal starts and takes the lower class FOR UPDATE. Without the classes held first, in id order, the writer then reaches the lower class and each waits for the other (40P01).
      const world = await plant(SEED * 1000 + 970, 'b');
      const groups = new StudentGroupsService(api);
      const [low, high] = [world.classes.get('7A')!, world.classes.get('7B')!].sort() as [string, string];
      const nameOf = (id: string) => (id === world.classes.get('7A') ? '7A' : '7B');
      const rows: PupilRow[] = [
        ...Array.from({ length: 20 }, (_, n) => ({ firstName: `P${n}`, lastName: 'hold', email: `hold-a-${String(n).padStart(3, '0')}@${DOMAIN}`, className: nameOf(high) })),
        ...Array.from({ length: 20 }, (_, n) => ({ firstName: `Q${n}`, lastName: 'hold', email: `hold-b-${String(n).padStart(3, '0')}@${DOMAIN}`, className: nameOf(low) })),
      ];
      await owner.query(`CREATE TABLE IF NOT EXISTS public.probe_import_ctl (k text PRIMARY KEY, v int NOT NULL)`);
      await owner.query(`INSERT INTO public.probe_import_ctl VALUES ('pause', 1) ON CONFLICT (k) DO UPDATE SET v = 1`);
      await owner.query(`CREATE OR REPLACE FUNCTION public.probe_import_pause() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
        IF NEW."studentGroupId" = '${high}'::uuid AND (SELECT v FROM public.probe_import_ctl WHERE k = 'pause') > 0 THEN
          UPDATE public.probe_import_ctl SET v = 0 WHERE k = 'pause'; PERFORM pg_sleep(1.2); END IF; RETURN NULL; END $$`);
      await owner.query(`DROP TRIGGER IF EXISTS probe_import_pause ON "StudentEnrollments"`);
      await owner.query(`CREATE TRIGGER probe_import_pause AFTER INSERT ON "StudentEnrollments" FOR EACH ROW EXECUTE FUNCTION public.probe_import_pause()`);
      const deadlocks = async () => Number((await owner.query<{ d: string }>(`SELECT deadlocks::text AS d FROM pg_stat_database WHERE datname = current_database()`)).rows[0]!.d);
      try {
        const before = await deadlocks();
        const writing = run(new ImportService(api, real), world, 'students', rows);
        await new Promise((resolve) => setTimeout(resolve, 500));
        const removing = groups.bulkRemove({ ids: [low, high], dryRun: false }, world.admin).then(
          () => 'ok',
          (error: unknown) => String(error),
        );
        const [imported, removed] = await Promise.all([writing, removing]);
        assert.ok('report' in imported, `the import answered: ${asJson(imported)}`);
        assert.equal((imported as { report: { created: number } }).report.created, 40, 'all forty pupils were written');
        assert.equal(removed, 'ok', 'the removal of the two classes was not the victim of a deadlock');
        await new Promise((resolve) => setTimeout(resolve, 1500));
        assert.equal((await deadlocks()) - before, 0, 'the database found no deadlock');
      } finally {
        await owner.query(`DROP TRIGGER IF EXISTS probe_import_pause ON "StudentEnrollments"`);
        await owner.query(`DROP FUNCTION IF EXISTS public.probe_import_pause()`);
        await owner.query(`DROP TABLE IF EXISTS public.probe_import_ctl`);
        await owner.query(`DELETE FROM "Schools" WHERE id = $1`, [world.schoolId]);
      }
    });

    await check('(ip-f) the probe touched no row of any other school', async () => {
      await sweep();
      assert.equal(await strangersBefore(), before);
    });
  } finally {
    await sweep().catch((error) => console.error('sweep:', error));
    await owner.query(`DROP TRIGGER IF EXISTS probe_import_boom ON "Users"`).catch(() => undefined);
    await owner.query(`DROP FUNCTION IF EXISTS public.probe_import_boom()`).catch(() => undefined);
    await api.$disconnect();
    await owner.end();
  }
  if (failures > 0) process.exit(1);
  console.log('probe-import-personer passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
