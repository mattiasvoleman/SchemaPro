/**
 * SS12000:s apply länkar personer och grupper med en mängdsats och inte en sats per rad (E5a, genomgången av tidsgränserna, administratörens apply). LINK, RELINK och GROUP LINK
 * i `applyChanges` är nu ett `UPDATE … FROM unnest(…) … RETURNING id` för varje parti om 500, och en ändring är tillämpad om dess rad finns bland dem som satsen länkade och
 * överhoppad (SS12000_TARGET_CHANGED) annars. Probet visar att det är samma sak som förut, mot en riktig databas som API-rollen:
 *
 *   (lk-a) slumpade världar (WORLDS, 60 här; var fjärde värld med en annan join, som planeraren kan välja, så att beviset inte hänger på planen): två lika skolor med lokala personer och grupper (aktiva och inaktiva, administratörer, redan länkade) och samma ändringslista i båda,
 *          med LINK, RELINK och GROUP LINK, två ändringar om samma rad (den första vinner, den andra hoppas över), en LINK och en RELINK av samma rad, rader i en annan skola, rader
 *          som inte finns, ändringar utan lokal rad eller utan källid, och ibland två rader med samma källid (unikindexet: båda vägarna faller, med samma fel). Den ena skolan
 *          får de gamla slingorna (en sats per rad, kvar här som facit), den andra `applyChanges`: samma tillämpade och överhoppade ändringar, i samma ordning och med samma
 *          skäl, och samma tabeller (ss12000Id och isActive för varje person, ss12000Id för varje grupp);
 *   (lk-b) en lokal rad som en annan session ändrar medan applyn väntar på den (raden hålls av en transaktion som commitar efter en stund) möts som förut: överhoppad, inte länkad;
 *   (lk-c) satserna: en apply av 100 och en av 1 200 länkar är lika många satser (plus ett parti till per 500), och inte en sats per rad.
 *
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   WORLDS=60 SEED=1 ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-ss12000-lank.ts
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { applyChanges, type ApplyOutcome, type StoredChange } from '../../src/integration/ss12000-sync/apply';
import { PrismaService } from '../../src/database/prisma.service';
import { sqlStateOf } from '../../src/cover/cover-errors';

const WORLDS = Number(process.env['WORLDS'] ?? '60');
const SEED = Number(process.env['SEED'] ?? '1');
const MARKER = 'probe-ss12000-lank';
const STAMP = new Date('2026-10-10T08:00:00Z');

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
/** A source id from a world's number, the change's number and a half (so that the two schools of a world never share one: the index is unique per school, and these are told apart by the half). */
const uuidOf = (seed: number, n: number, half: 'a' | 'b'): string =>
  `${half === 'a' ? 'aa' : 'bb'}${String(seed).padStart(6, '0')}-${String(n).padStart(4, '0')}-4000-8000-000000000000`;

interface Person {
  id: string;
  key: string;
  role: 'STUDENT' | 'TEACHER' | 'SCHOOL_ADMIN';
  active: boolean;
  linked: string | null;
}
interface Group {
  id: string;
  key: string;
  linked: string | null;
}
interface World {
  schoolId: string;
  admin: AuthenticatedUser;
  people: Person[];
  groups: Group[];
}

/** One school: the same people and groups for the same seed, whichever half it is, with ids of its own. */
async function plant(api: PrismaService, seed: number, half: 'a' | 'b', people = 36, groups = 8): Promise<World> {
  const roll = randomOf(seed);
  const slug = `${MARKER}-${half}-${seed}`;
  const school = (await owner.query<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $1, 'Europe/Stockholm', now()) RETURNING id`, [slug])).rows[0]!.id;
  const year = (
    await owner.query<{ id: string }>(
      `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES ($1, 'lank', current_date - 30, current_date + 300, true, 'NIOARIG', now()) RETURNING id`,
      [school],
    )
  ).rows[0]!.id;
  const made: Person[] = [];
  const preLinked: Array<{ table: 'Users' | 'StudentGroups'; id: string; ext: string }> = [];
  for (let n = 0; n < people; n += 1) {
    const role = n === 0 ? 'SCHOOL_ADMIN' : (['STUDENT', 'STUDENT', 'TEACHER', 'SCHOOL_ADMIN'] as const)[Math.floor(roll() * 4)]!;
    const active = n === 0 ? true : roll() > 0.25;
    const linked = n > 0 && roll() < 0.15 ? uuidOf(seed, 900 + n, half) : null;
    const row = (
      await owner.query<{ id: string }>(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "invitedAt", "updatedAt")
         VALUES ($1, $2, 'P', $3, $4::"UserRole", $5::"AdminProfile", gen_random_uuid(), $6, now() - interval '1 day', now() - interval '1 day') RETURNING id`,
        [school, `p${n}@${slug}.example.invalid`, `n${n}`, role, role === 'SCHOOL_ADMIN' ? 'FULL' : null, active],
      )
    ).rows[0]!;
    made.push({ id: row.id, key: `p${n}`, role, active, linked: linked === null ? null : `L${n}` });
    if (linked !== null) preLinked.push({ table: 'Users', id: row.id, ext: linked });
  }
  const kept: Group[] = [];
  for (let n = 0; n < groups; n += 1) {
    const linked = roll() < 0.2 ? uuidOf(seed, 800 + n, half) : null;
    const row = (
      await owner.query<{ id: string }>(
        `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'CLASS', 4, now() - interval '1 day') RETURNING id`,
        [school, year, `G${n}`],
      )
    ).rows[0]!;
    kept.push({ id: row.id, key: `g${n}`, linked: linked === null ? null : `L${n}` });
    if (linked !== null) preLinked.push({ table: 'StudentGroups', id: row.id, ext: linked });
  }
  const admin: AuthenticatedUser = { authId: '', userId: made[0]!.id, schoolId: school, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'WEB' } as AuthenticatedUser;
  admin.authId = (await owner.query<{ authId: string }>(`SELECT "authId" FROM "Users" WHERE id = $1`, [admin.userId])).rows[0]!.authId;
  // A source id is written by the school's administrator only (the database says so), so the rows that were linked before are linked as one.
  if (preLinked.length > 0) {
    await api.withRls(admin, async (tx) => {
      for (const one of preLinked) await tx.$executeRawUnsafe(`UPDATE "${one.table}" SET "ss12000Id" = $1::uuid WHERE id = $2::uuid`, one.ext, one.id);
    });
  }
  return { schoolId: school, admin, people: made, groups: kept };
}

/** The changes of a world: the same list for both halves (the local ids are each half's own, the source ids carry the half). Returns the changes and a name for each, so that the answers can be told apart across the halves. */
function changesOf(seed: number, half: 'a' | 'b', world: World, strangers: string[]): { changes: StoredChange[]; names: Map<string, string>; sameSourceId: boolean } {
  const roll = randomOf(seed * 7919 + 13);
  const changes: StoredChange[] = [];
  const names = new Map<string, string>();
  let sequence = 0;
  const push = (name: string, entity: 'PERSON' | 'GROUP', op: 'LINK' | 'RELINK', localId: string | null, externalId: string | null) => {
    const id = randomUUID();
    sequence += 1;
    names.set(id, name);
    changes.push({ id, seq: sequence, entity, op, externalId, localId, after: null, protectedIdentity: false });
  };
  const sameSourceId = seed % 10 === 0;
  for (let n = 0; n < 60; n += 1) {
    const kind = roll();
    const person = world.people[Math.floor(roll() * world.people.length)]!;
    const group = world.groups[Math.floor(roll() * world.groups.length)]!;
    const ext = uuidOf(seed, n, half);
    if (kind < 0.4) push(`link ${person.key}`, 'PERSON', 'LINK', person.id, ext);
    else if (kind < 0.55) push(`relink ${person.key}`, 'PERSON', 'RELINK', person.id, ext);
    else if (kind < 0.7) push(`group ${group.key}`, 'GROUP', 'LINK', group.id, ext);
    else if (kind < 0.8) {
      // The same row twice, in either order; and a link and a relink of one row.
      push(`link ${person.key} (1)`, 'PERSON', 'LINK', person.id, ext);
      push(`link ${person.key} (2)`, 'PERSON', 'LINK', person.id, uuidOf(seed, 500 + n, half));
      push(`relink ${person.key}`, 'PERSON', 'RELINK', person.id, uuidOf(seed, 600 + n, half));
    } else if (kind < 0.86) push(`no row ${n}`, 'PERSON', 'LINK', null, ext);
    else if (kind < 0.9) push(`no source id ${person.key}`, 'PERSON', 'LINK', person.id, null);
    else if (kind < 0.95) push(`another school's row ${n}`, 'PERSON', 'LINK', strangers[n % strangers.length] ?? randomUUID(), ext);
    else push(`a row that is not there ${n}`, 'PERSON', 'RELINK', randomUUID(), ext);
  }
  if (sameSourceId) {
    // Two rows given one source id: the unique index of the school.
    const a = world.people.find((person) => person.role !== 'SCHOOL_ADMIN' && person.active && person.linked === null && !changes.some((one) => one.localId === person.id))!;
    const b = world.people.find((person) => person !== a && person.role !== 'SCHOOL_ADMIN' && person.active && person.linked === null && !changes.some((one) => one.localId === person.id))!;
    if (a && b) {
      push('shared source id (1)', 'PERSON', 'LINK', a.id, uuidOf(seed, 777, half));
      push('shared source id (2)', 'PERSON', 'LINK', b.id, uuidOf(seed, 777, half));
    }
  }
  return { changes, names, sameSourceId };
}

/** The loops as they were before: a statement for each row, in `seq` order, LINK then RELINK of the persons and the groups before them (the order applyChanges takes them in). */
async function applyTheOldWay(tx: PrismaClient, schoolId: string, selected: StoredChange[], stamp: Date): Promise<ApplyOutcome> {
  const outcome: ApplyOutcome = { applied: [], skipped: [] };
  const of = (entity: 'PERSON' | 'GROUP', op: 'LINK' | 'RELINK') => selected.filter((change) => change.entity === entity && change.op === op).sort((a, b) => a.seq - b.seq);
  for (const change of of('GROUP', 'LINK')) {
    if (!change.localId || !change.externalId) continue;
    const { count } = await tx.studentGroup.updateMany({ where: { id: change.localId, schoolId, ss12000Id: null }, data: { ss12000Id: change.externalId, updatedAt: stamp } });
    if (count !== 1) outcome.skipped.push({ id: change.id, code: 'SS12000_TARGET_CHANGED', entity: change.entity, externalId: change.externalId });
    else outcome.applied.push(change.id);
  }
  for (const change of of('PERSON', 'LINK')) {
    if (!change.localId || !change.externalId) continue;
    const { count } = await tx.user.updateMany({ where: { id: change.localId, schoolId, ss12000Id: null, isActive: true }, data: { ss12000Id: change.externalId, updatedAt: stamp } });
    if (count !== 1) outcome.skipped.push({ id: change.id, code: 'SS12000_TARGET_CHANGED', entity: change.entity, externalId: change.externalId });
    else outcome.applied.push(change.id);
  }
  for (const change of of('PERSON', 'RELINK')) {
    if (!change.localId || !change.externalId) continue;
    const { count } = await tx.user.updateMany({ where: { id: change.localId, schoolId, ss12000Id: null, role: { not: 'SCHOOL_ADMIN' } }, data: { ss12000Id: change.externalId, isActive: true, updatedAt: stamp } });
    if (count !== 1) outcome.skipped.push({ id: change.id, code: 'SS12000_TARGET_CHANGED', entity: change.entity, externalId: change.externalId });
    else outcome.applied.push(change.id);
  }
  return outcome;
}

/** What a world looks like in the tables, by the names the halves share. */
async function lookOf(world: World, half: 'a' | 'b', seed: number): Promise<string> {
  const people = await owner.query<{ email: string; ext: string | null; active: boolean; updated: string }>(`SELECT split_part(email, '@', 1) AS email, "ss12000Id"::text AS ext, "isActive" AS active, CASE WHEN "updatedAt" = $2::timestamptz THEN 'stamp' ELSE 'untouched' END AS updated FROM "Users" WHERE "schoolId" = $1 ORDER BY email`, [world.schoolId, STAMP]);
  const groups = await owner.query<{ name: string; ext: string | null; updated: string }>(`SELECT name, "ss12000Id"::text AS ext, CASE WHEN "updatedAt" = $2::timestamptz THEN 'stamp' ELSE 'untouched' END AS updated FROM "StudentGroups" WHERE "schoolId" = $1 ORDER BY name`, [world.schoolId, STAMP]);
  const unhalf = (ext: string | null) => (ext === null ? null : ext.replace(/^(aa|bb)/, '__'));
  return JSON.stringify({ people: people.rows.map((row) => [row.email, unhalf(row.ext), row.active, row.updated]), groups: groups.rows.map((row) => [row.name, unhalf(row.ext), row.updated]) });
}

async function main(): Promise<void> {
  await owner.connect();
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  const sweep = () => owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${MARKER}-%`]);
  await sweep();
  const strangersBefore = (await owner.query<{ n: string }>(`SELECT (SELECT count(*) FROM "Users" WHERE "schoolId" NOT IN (SELECT id FROM "Schools" WHERE slug LIKE $1))::text || '/' || (SELECT count(*) FROM "StudentGroups" WHERE "schoolId" NOT IN (SELECT id FROM "Schools" WHERE slug LIKE $1))::text AS n`, [`${MARKER}-%`])).rows[0]!.n;
  /** A statement counted where pg sends it. */
  const sent = async (body: () => Promise<unknown>): Promise<number> => {
    let count = 0;
    const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
    const real = prototype.query;
    prototype.query = function (this: Client, ...args: unknown[]) {
      count += 1;
      return real.apply(this, args);
    };
    try {
      await body();
    } finally {
      prototype.query = real;
    }
    return count;
  };
  const shapeOf = (outcome: ApplyOutcome, names: Map<string, string>) => ({
    applied: outcome.applied.map((id) => names.get(id)),
    skipped: outcome.skipped.map((one) => [names.get(one.id), one.code]),
  });

  try {
    await check(`(lk-a) ${WORLDS} random worlds: the same applied and skipped changes, in the same order and with the same reasons, and the same tables, as a statement for each row`, async () => {
      let linked = 0;
      let refused = 0;
      let threw = 0;
      for (let world = 1; world <= WORLDS; world += 1) {
        const seed = SEED * 1000 + world;
        const a = await plant(api, seed, 'a');
        const b = await plant(api, seed, 'b');
        assert.equal(await lookOf(a, 'a', seed), await lookOf(b, 'b', seed), `world ${seed}: the two schools are planted alike`);
        const strangers = a.people.slice(1, 4).map((person) => person.id);
        const wantedA = changesOf(seed, 'a', a, [b.people[2]!.id, b.people[3]!.id]);
        const wantedB = changesOf(seed, 'b', b, [a.people[2]!.id, a.people[3]!.id]);
        void strangers;
        const facit = await api.withRls(a.admin, (tx) => applyTheOldWay(tx, a.schoolId, wantedA.changes, STAMP)).then(
          (outcome) => ({ outcome }),
          (error: unknown) => ({ error }),
        );
        // The join the planner takes decides which of two rows `UPDATE … FROM unnest` uses when it is given one id twice (a hash join of the array uses the second, a nested loop the first), so the worlds are run under each plan.
        // The new statement must give the same answer under every one of them: one row for each id is what `claims` is for.
        const planner = [
          '',
          'SET LOCAL enable_nestloop = off; SET LOCAL enable_mergejoin = off',
          'SET LOCAL enable_hashjoin = off; SET LOCAL enable_mergejoin = off',
          'SET LOCAL enable_hashjoin = off; SET LOCAL enable_nestloop = off',
        ][world % 4]!;
        const mine = await api.withRls(b.admin, async (tx) => {
          for (const setting of planner.split(';').filter((part) => part.trim() !== '')) await tx.$executeRawUnsafe(setting.trim());
          return applyChanges(tx, b.schoolId, wantedB.changes, STAMP);
        }).then(
          (outcome) => ({ outcome }),
          (error: unknown) => ({ error }),
        );
        if ('error' in facit || 'error' in mine) {
          // Two rows with one source id: the unique index, in the statement of the row or of the whole lot. Both fail, and the transaction takes everything back.
          assert.ok('error' in facit && 'error' in mine, `world ${seed}: one failed and the other did not (${'error' in facit ? 'the rows one at a time' : 'the statement'} failed alone)`);
          // The same refusal of the database (the unique index, 23505), whichever shape the client gives it (a model call's P2002, a raw statement's P2010): what the service reads is the SQLSTATE.
          assert.equal(sqlStateOf(mine.error), sqlStateOf(facit.error), `world ${seed}: the same error`);
          assert.equal(sqlStateOf(mine.error), '23505', `world ${seed}: the unique index of the school's source ids`);
          assert.equal(await lookOf(a, 'a', seed), await lookOf(b, 'b', seed), `world ${seed}: nothing was linked`);
          threw += 1;
        } else {
          assert.deepEqual(shapeOf(mine.outcome, wantedB.names), shapeOf(facit.outcome, wantedA.names), `world ${seed}: the applied and the skipped`);
          assert.equal(await lookOf(b, 'b', seed), await lookOf(a, 'a', seed), `world ${seed}: the tables`);
          linked += mine.outcome.applied.length;
          refused += mine.outcome.skipped.length;
        }
        await owner.query(`DELETE FROM "Schools" WHERE id = ANY($1::uuid[])`, [[a.schoolId, b.schoolId]]);
      }
      console.log(`       ${WORLDS} worlds: ${linked} changes applied, ${refused} skipped, ${threw} worlds where two rows were given one source id`);
      assert.ok(linked > 0 && refused > 0, 'the worlds have rows that link and rows that do not');
    });

    await check('(lk-b) a row another session changes while the apply waits for it is met as before: not linked, and skipped', async () => {
      for (const half of ['a', 'b'] as const) {
        const world = await plant(api, 9000, half, 12, 2);
        const target = world.people.find((person) => person.role === 'STUDENT' && person.active && person.linked === null)!;
        const other = world.people.find((person) => person !== target && person.role === 'STUDENT' && person.active && person.linked === null)!;
        const changes: StoredChange[] = [target, other].map((person, index) => ({ id: randomUUID(), seq: index + 1, entity: 'PERSON', op: 'LINK', externalId: uuidOf(9000, index, half), localId: person.id, after: null, protectedIdentity: false }));
        const holder = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
        await holder.connect();
        try {
          await holder.query('BEGIN');
          await holder.query(`UPDATE "Users" SET "isActive" = false WHERE id = $1`, [target.id]);
          const running = api.withRls(world.admin, (tx) => (half === 'a' ? applyTheOldWay(tx, world.schoolId, changes, STAMP) : applyChanges(tx, world.schoolId, changes, STAMP)));
          await new Promise((resolve) => setTimeout(resolve, 500));
          await holder.query('COMMIT');
          const outcome = await running;
          assert.deepEqual(outcome.applied, [changes[1]!.id], `${half}: the other row is linked`);
          assert.deepEqual(outcome.skipped.map((one) => [one.id, one.code]), [[changes[0]!.id, 'SS12000_TARGET_CHANGED']], `${half}: the row that was deactivated meanwhile is skipped`);
          const linkedNow = (await owner.query<{ ext: string | null }>(`SELECT "ss12000Id"::text AS ext FROM "Users" WHERE id = $1`, [target.id])).rows[0]!.ext;
          assert.equal(linkedNow, null, `${half}: and not linked`);
        } finally {
          await holder.query('ROLLBACK').catch(() => undefined);
          await holder.end();
        }
      }
    });

    await check('(lk-c) the statements: a lot of links are not a statement each', async () => {
      const world = await plant(api, 9100, 'b', 1_201, 4);
      const link = (n: number): StoredChange => ({ id: randomUUID(), seq: n + 1, entity: 'PERSON', op: 'LINK', externalId: uuidOf(9100, n, 'b'), localId: world.people[n + 1]!.id, after: null, protectedIdentity: false });
      const eligible = world.people.filter((person, index) => index > 0 && person.active && person.linked === null && person.role !== 'SCHOOL_ADMIN');
      const make = (count: number) => eligible.slice(0, count).map((person, index) => ({ ...link(index), localId: person.id }));
      const few = await sent(() => api.withRls(world.admin, (tx) => applyChanges(tx, world.schoolId, make(100), STAMP)));
      await api.withRls(world.admin, (tx) => tx.$executeRawUnsafe(`UPDATE "Users" SET "ss12000Id" = NULL WHERE "schoolId" = $1::uuid`, world.schoolId));
      const many = await sent(() => api.withRls(world.admin, (tx) => applyChanges(tx, world.schoolId, make(Math.min(eligible.length, 800)), STAMP)));
      console.log(`       ${few} statements for 100 links, ${many} for ${Math.min(eligible.length, 800)}`);
      assert.ok(few < 40, `100 links took ${few} statements`);
      assert.ok(many - few <= 2, `800 links took ${many - few} statements more than 100: one more batch of 500 at most`);
    });

    await check('(lk-e) more than one statement of 500: the same applied and skipped changes, and the same tables, as a statement for each row, over the edges of the batches (a row named again after 500 others)', async () => {
      // 501 rows linked (two statements: 500 and 1), and a row named again at the first place, at the last place of the first batch and at the one place of the second.
      const seed = 9200;
      const a = await plant(api, seed, 'a', 1_300, 2);
      const b = await plant(api, seed, 'b', 1_300, 2);
      const changesOf2 = (world: World, half: 'a' | 'b'): { changes: StoredChange[]; names: Map<string, string> } => {
        const eligible = world.people.filter((person, index) => index > 0 && person.active && person.linked === null && person.role !== 'SCHOOL_ADMIN').slice(0, 501);
        const names = new Map<string, string>();
        const changes: StoredChange[] = [];
        const push = (name: string, person: Person, ext: string) => {
          const id = randomUUID();
          names.set(id, name);
          changes.push({ id, seq: changes.length + 1, entity: 'PERSON', op: 'LINK', externalId: ext, localId: person.id, after: null, protectedIdentity: false });
        };
        // source ids from 4 000 up: the rows linked before (plant) have 900 and up, to 3 299 here
        eligible.forEach((person, index) => push(`link ${index}`, person, uuidOf(seed, 4_000 + index, half)));
        for (const index of [0, 499, 500]) push(`again ${index}`, eligible[index]!, uuidOf(seed, 6_000 + index, half));
        return { changes, names };
      };
      const wantedA = changesOf2(a, 'a');
      const wantedB = changesOf2(b, 'b');
      // the old way is a statement for each row (504 of them: the reason this is rewritten), so it is given the time of the apply (120 s)
      const facit = await api.withRls(a.admin, (tx) => applyTheOldWay(tx, a.schoolId, wantedA.changes, STAMP), { timeoutMs: 120_000 });
      const mine = await api.withRls(b.admin, (tx) => applyChanges(tx, b.schoolId, wantedB.changes, STAMP), { timeoutMs: 120_000 });
      assert.deepEqual(shapeOf(mine, wantedB.names), shapeOf(facit, wantedA.names), 'the applied and the skipped');
      assert.equal(mine.applied.length, 501, 'every one of the 501 rows is linked, in both batches');
      assert.equal(mine.skipped.length, 3, 'and the three rows named again are skipped');
      assert.equal(await lookOf(b, 'b', seed), await lookOf(a, 'a', seed), 'the tables');
      await owner.query(`DELETE FROM "Schools" WHERE id = ANY($1::uuid[])`, [[a.schoolId, b.schoolId]]);
    });

    await check('(lk-d) the probe touched no row of any other school', async () => {
      await sweep();
      const after = (await owner.query<{ n: string }>(`SELECT (SELECT count(*) FROM "Users" WHERE "schoolId" NOT IN (SELECT id FROM "Schools" WHERE slug LIKE $1))::text || '/' || (SELECT count(*) FROM "StudentGroups" WHERE "schoolId" NOT IN (SELECT id FROM "Schools" WHERE slug LIKE $1))::text AS n`, [`${MARKER}-%`])).rows[0]!.n;
      assert.equal(after, strangersBefore);
    });
  } finally {
    await sweep().catch((error) => console.error('sweep:', error));
    await api.$disconnect();
    await owner.end();
  }
  if (failures > 0) process.exit(1);
  console.log('probe-ss12000-lank passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
