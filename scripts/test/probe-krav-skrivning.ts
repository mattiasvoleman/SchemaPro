/**
 * The adapter probe's check that a requirements import writes its rows as set statements and still writes the rows it wrote when it
 * made one statement for every row (ImportService.importRequirements, requirement-writes.ts), through the real writer on the API's
 * role and real Postgres as CI runs it. In a school of its own (slug <marker>-kravskrivning), swept whole before and after:
 *
 *   kw-a  WORLDS (500) random plans, each applied twice in the same state, once by the writer and once by the oracle (one `create` or
 *         `update` of the model for every row, as the import did), each in a transaction that is rolled back after its table is read:
 *         a year with 0-12 stored requirements, and a plan of rows to create (the importer's own defaults over random values) and rows
 *         to update (the columns a file names, the same for every row in the normal file and a random subset for some, always with the
 *         two lesson scalars, and a split list of lengths when the file has the column), a teacher or none, loads, ombyte, the weeks, a
 *         period. The tables are equal, column by column, and a plan the database refuses (a period turned the wrong way, a stated
 *         figure out of its bounds) is refused by both. A write stamps `updatedAt`, which both do.
 *   kw-b  a plan of 300 new rows and 300 changed rows is an INSERT for each CREATE_CHUNK of the new ones (two, common/insert-pieces.ts) and one UPDATE (and the hold of the rows), never
 *         a statement for a row.
 *   kw-c  a row the writer changes late in a transaction is stamped with the API's clock at the write, as Prisma's update stamps it, and
 *         not with the start of the transaction (board-fill's basis is the last change of the year's rows). Only this process's clock is
 *         compared, so a database whose clock is off does not decide it.
 *   kw-d  a post another administrator deleted between the read and the write is the 404 it was when each row was its own update, and
 *         nothing of the file is written (g586 L-2); the rows a statement changes are held first, in id order, by a statement the database
 *         answers with the number of rows it held (g586 L-4). That the count is the number is what kw-a leans on in every plan it writes.
 *   kw-e  two imports of the same rows whose files take the sets of columns in another order do not end each other in a deadlock (g586 L-4): the
 *         rows of every set are held together, in id order, before the first UPDATE.
 *
 * The seed is fixed (PROBE_SEED overrides it); a plan that differs is named by its number and seed.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import type { PrismaService } from '../../src/database/prisma.service';
import {
  createRequirements,
  updateRequirements,
  type CreatedRequirement,
  CREATE_CHUNK,
  type UpdatableColumn,
  type UpdatedRequirement,
} from '../../src/import/requirement-writes';
import type { PrismaClient } from '@prisma/client';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

export const kravSlug = (marker: string) => `${marker}-kravskrivning`;

export async function sweepKravSchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [kravSlug(marker)]);
}

function generator(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (low: number, high: number) => low + Math.floor(next() * (high - low + 1)),
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}
type Rng = ReturnType<typeof generator>;

const ALL_COLUMNS: UpdatableColumn[] = [
  'teacherId',
  'coTeacherId',
  'teacherLoadPercent',
  'coTeacherLoadPercent',
  'lessonsPerWeek',
  'minutesPerLesson',
  'lessonLengths',
  'minutesBefore',
  'minutesAfter',
  'recurrence',
  'startDate',
  'endDate',
];

interface World {
  schoolId: string;
  yearId: string;
  admin: AuthenticatedUser;
  groups: string[];
  subjects: string[];
  teachers: string[];
}

async function setup(owner: Client, marker: string): Promise<World> {
  const slug = kravSlug(marker);
  await sweepKravSchool(owner, marker);
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const school = await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`, [slug, slug]);
  const person = (role: string, key: string) =>
    one<{ id: string; authId: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
       VALUES ($1, $2, 'Krav', $4, $3::"UserRole", gen_random_uuid(), true, now()) RETURNING id, "authId"`,
      [school.id, `${slug}-${key}@example.invalid`, role, key],
    );
  const admin = await person('SCHOOL_ADMIN', 'admin');
  const teachers: string[] = [];
  for (let t = 0; t < 4; t += 1) teachers.push((await person('TEACHER', `t${t}`)).id);
  const year = await one<{ id: string }>(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, $2, '2096-08-13', '2097-06-11', true, 'NIOARIG', now()) RETURNING id`,
    [school.id, slug],
  );
  const groups: string[] = [];
  for (let g = 0; g < 6; g += 1) {
    groups.push((await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt") VALUES ($1, $2, $3, 7, 'CLASS', now()) RETURNING id`, [school.id, year.id, `${slug} ${g}`])).id);
  }
  const subjects: string[] = [];
  for (let s = 0; s < 8; s += 1) {
    subjects.push((await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`, [school.id, `${slug} ämne ${s}`])).id);
  }
  return {
    schoolId: school.id,
    yearId: year.id,
    admin: { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL' } as AuthenticatedUser,
    groups,
    subjects,
    teachers,
  };
}

/** The values of one row, over the columns `columns` (always with the two lesson scalars the import always writes). */
function valuesOf(rng: Rng, w: World, columns: readonly UpdatableColumn[], broken = false): Record<string, unknown> {
  const lessons = rng.int(1, 6);
  const minutes = rng.pick([30, 40, 45, 60, 80, 90] as const);
  const out: Record<string, unknown> = { lessonsPerWeek: lessons, minutesPerLesson: minutes };
  for (const column of columns) {
    switch (column) {
      case 'teacherId':
      case 'coTeacherId':
        out[column] = rng.chance(0.25) ? null : rng.pick(w.teachers);
        break;
      case 'teacherLoadPercent':
      case 'coTeacherLoadPercent':
        out[column] = rng.int(0, 200) + (broken && rng.chance(0.5) ? 100 : 0);
        break;
      case 'minutesBefore':
      case 'minutesAfter':
        out[column] = rng.int(0, 60);
        break;
      case 'recurrence':
        out[column] = rng.pick(['ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'] as const);
        break;
      case 'lessonLengths': {
        // Uniform ([]), or a canonical split: `lessons` entries, the first the longest, sorted down, two or three kinds.
        if (lessons < 2 || rng.chance(0.4)) out[column] = [];
        else {
          const lengths = [minutes, ...Array.from({ length: lessons - 1 }, () => rng.pick([15, 20, 30, 45, 60, 75, 90].filter((x) => x <= minutes) as number[]))].sort((a, b) => b - a);
          out[column] = new Set(lengths).size >= 2 && new Set(lengths).size <= 3 ? lengths : [];
        }
        break;
      }
      case 'startDate':
      case 'endDate':
        out[column] = undefined; // set together below
        break;
      default:
        break;
    }
  }
  if (columns.includes('startDate') || columns.includes('endDate')) {
    const from = rng.chance(0.3) ? null : new Date(Date.UTC(2096, rng.int(7, 11), rng.int(1, 28)));
    const to = rng.chance(0.3) ? null : new Date(Date.UTC(2097, rng.int(0, 5), rng.int(1, 28)));
    // A period turned the wrong way is the database's to refuse (a CHECK), for both writers.
    if (columns.includes('startDate')) out['startDate'] = broken && from && to ? to : from;
    if (columns.includes('endDate')) out['endDate'] = broken && from && to ? from : to;
    for (const key of ['startDate', 'endDate']) if (out[key] === undefined) delete out[key];
  }
  for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
  return out;
}

interface Plan {
  stored: Array<{ id: string; groupId: string; subjectId: string }>;
  creates: CreatedRequirement[];
  updates: UpdatedRequirement[];
}

function planOf(rng: Rng, w: World): Plan {
  const pairs = w.groups.flatMap((groupId) => w.subjects.map((subjectId) => ({ groupId, subjectId })));
  const shuffled = pairs.map((pair) => ({ pair, at: rng.int(0, 1_000_000) })).sort((a, b) => a.at - b.at).map((entry) => entry.pair);
  const stored = shuffled.slice(0, rng.int(0, 12)).map((pair) => ({ id: randomUUID(), ...pair }));
  const fresh = shuffled.slice(stored.length, stored.length + rng.int(0, 10));
  // The file's columns: the same for every row of the normal file; a row that names a random part of them is the odd one out.
  const fileColumns = ALL_COLUMNS.filter((column) => column !== 'lessonLengths' || rng.chance(0.5)).filter(() => rng.chance(0.55));
  const broken = rng.chance(0.06);
  const updates: UpdatedRequirement[] = stored
    .filter(() => rng.chance(0.7))
    .map((row, index) => {
      const columns = rng.chance(0.85) ? fileColumns : fileColumns.filter(() => rng.chance(0.5));
      return { id: row.id, values: valuesOf(rng, w, columns, broken && index === 0) as UpdatedRequirement['values'] };
    });
  const creates: CreatedRequirement[] = fresh.map((pair) => {
    const columns = fileColumns;
    const values = valuesOf(rng, w, columns);
    return {
      id: randomUUID(),
      data: {
        schoolId: w.schoolId,
        academicYearId: w.yearId,
        studentGroupId: pair.groupId,
        subjectId: pair.subjectId,
        minutesBefore: 0,
        minutesAfter: 0,
        teacherLoadPercent: 100,
        coTeacherLoadPercent: 100,
        ...(values as object),
      } as CreatedRequirement['data'],
    };
  });
  return { stored, creates, updates };
}

/** The import as it wrote: the model's `create` and `update` for every row, in file order (creates first here: they are independent rows). */
async function oneByOne(tx: PrismaClient, plan: Plan): Promise<void> {
  for (const row of plan.creates) await tx.teachingRequirement.create({ data: { ...row.data, id: row.id } });
  for (const row of plan.updates) await tx.teachingRequirement.update({ where: { id: row.id }, data: row.values as never });
}

const ROLLED_BACK = Symbol('rolled back');

/** Runs `write` in a transaction, reads the year's requirements (and whether each was stamped), and rolls back. */
async function written(api: PrismaService, w: World, write: (tx: PrismaClient) => Promise<void>): Promise<{ rows: unknown[] } | { refused: string }> {
  try {
    await api.withRls(w.admin, async (tx) => {
      await write(tx);
      const rows = await tx.$queryRaw<unknown[]>`
        SELECT id, "studentGroupId", "subjectId", "teacherId", "coTeacherId", "teacherLoadPercent", "coTeacherLoadPercent", "lessonsPerWeek", "minutesPerLesson",
               "lessonLengths", "minutesBefore", "minutesAfter", recurrence::text AS recurrence, "startDate"::text AS "startDate", "endDate"::text AS "endDate",
               "ownDistribution", "maxLessonsPerDay", "minDaysBetween", "blockId", ("updatedAt" > now() - interval '1 hour') AS stamped
          FROM "TeachingRequirements" WHERE "academicYearId" = ${w.yearId}::uuid ORDER BY id`;
      throw Object.assign(new Error('rolled back'), { [ROLLED_BACK]: rows });
    });
  } catch (error) {
    const rows = (error as { [ROLLED_BACK]?: unknown[] })[ROLLED_BACK];
    if (rows) return { rows };
    // Whatever refused it, and which rule: the constraint's name when the message has it.
    return { refused: (/"(TeachingRequirements_[a-z_]+)"/.exec(String((error as Error).message))?.[1] ?? 'refused') };
  }
  throw new Error('the write did not end in its own rollback');
}

export async function kravWritesChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  const seed = Number(process.env['PROBE_SEED'] ?? '20261130');
  const plans = Number(process.env['PROBE_WORLDS'] ?? '500');
  const rng = generator(seed);
  await sweepKravSchool(owner, marker);
  try {
    const w = await setup(owner, marker);
    const stats = { compared: 0, refused: 0, created: 0, updated: 0 };

    await check(`(kw-a) ${plans} random plans: the set statements write the rows one statement per row wrote (seed ${seed})`, async () => {
      for (let n = 0; n < plans; n += 1) {
        const plan = planOf(rng, w);
        await owner.query(`DELETE FROM "TeachingRequirements" WHERE "academicYearId" = $1`, [w.yearId]);
        if (plan.stored.length > 0) {
          await owner.query(
            `INSERT INTO "TeachingRequirements" (id, "schoolId", "academicYearId", "studentGroupId", "subjectId", "updatedAt")
             VALUES ${plan.stored.map((row) => `('${row.id}', '${w.schoolId}', '${w.yearId}', '${row.groupId}', '${row.subjectId}', now() - interval '1 day')`).join(', ')}`,
          );
        }
        const set = await written(api, w, async (tx) => {
          await createRequirements(tx, plan.creates);
          await updateRequirements(tx, plan.updates);
        });
        const each = await written(api, w, (tx) => oneByOne(tx, plan));
        assert.deepEqual(set, each, `plan ${n} (seed ${seed}) was written differently`);
        if ('refused' in set) stats.refused += 1;
        else {
          stats.compared += 1;
          stats.created += plan.creates.length;
          stats.updated += plan.updates.length;
        }
      }
      console.log(`  kw-a reached: ${JSON.stringify(stats)}`);
      if (plans >= 100) {
        assert.ok(stats.refused >= 1 && stats.refused <= plans / 4, `refused plans: ${stats.refused} of ${plans}`);
        assert.ok(stats.created >= plans && stats.updated >= plans, `the plans wrote too little: ${JSON.stringify(stats)}`);
      }
    });

    await check('(kw-b) 300 new rows and 300 changed rows are three writing statements: an INSERT for each CREATE_CHUNK new rows and one UPDATE (and the hold of the 300 rows)', async () => {
      await owner.query(`DELETE FROM "TeachingRequirements" WHERE "academicYearId" = $1`, [w.yearId]);
      // 300 pairs need more groups and subjects than the plans' pool: make them.
      const groups: string[] = [];
      for (let g = 0; g < 30; g += 1) {
        groups.push(
          (await owner.query<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt") VALUES ($1, $2, $3, 7, 'CLASS', now()) RETURNING id`, [w.schoolId, w.yearId, `bulk ${g}`])).rows[0]!.id,
        );
      }
      const subjects: string[] = [];
      for (let s = 0; s < 20; s += 1) {
        subjects.push((await owner.query<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`, [w.schoolId, `bulk ämne ${s}`])).rows[0]!.id);
      }
      const pairs = groups.flatMap((groupId) => subjects.map((subjectId) => ({ groupId, subjectId }))); // 600
      const stored = pairs.slice(0, 300).map((pair) => ({ id: randomUUID(), ...pair }));
      await owner.query(
        `INSERT INTO "TeachingRequirements" (id, "schoolId", "academicYearId", "studentGroupId", "subjectId", "updatedAt")
         VALUES ${stored.map((row) => `('${row.id}', '${w.schoolId}', '${w.yearId}', '${row.groupId}', '${row.subjectId}', now())`).join(', ')}`,
      );
      const creates: CreatedRequirement[] = pairs.slice(300).map((pair, index) => ({
        id: randomUUID(),
        data: { schoolId: w.schoolId, academicYearId: w.yearId, studentGroupId: pair.groupId, subjectId: pair.subjectId, minutesBefore: 0, minutesAfter: 0, teacherLoadPercent: 100, coTeacherLoadPercent: 100, lessonsPerWeek: 1 + (index % 4), minutesPerLesson: 60, teacherId: w.teachers[index % w.teachers.length]! },
      }));
      const updates: UpdatedRequirement[] = stored.map((row, index) => ({ id: row.id, values: { lessonsPerWeek: 1 + (index % 4), minutesPerLesson: 60, teacherId: w.teachers[index % w.teachers.length]!, minutesBefore: index % 20 } }));
      const sent: string[] = [];
      const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
      const original = prototype.query;
      prototype.query = function (this: Client, ...args: unknown[]) {
        const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
        if (!/^\s*(BEGIN|COMMIT|ROLLBACK|SET LOCAL|SELECT set_config)/i.test(String(text))) sent.push(String(text).replace(/\s+/g, ' ').slice(0, 60));
        return original.apply(this, args);
      };
      try {
        await api.withRls(w.admin, async (tx) => {
          sent.length = 0;
          await createRequirements(tx, creates);
          await updateRequirements(tx, updates);
          // The statements the writer sent, counted before the transaction's own: the claims, then these.
          assert.equal(sent.filter((text) => /^(INSERT|UPDATE)/i.test(text.trim())).length, Math.ceil(creates.length / CREATE_CHUNK) + 1, JSON.stringify(sent));
          assert.equal(Math.ceil(creates.length / CREATE_CHUNK), 2);
          // And the hold of the rows is one statement, however many rows (a hold for each row is 300 round trips to the production database).
          assert.equal(sent.filter((text) => /^SELECT "id" FROM "TeachingRequirements"/i.test(text.trim())).length, 1, JSON.stringify(sent));
          throw Object.assign(new Error('rolled back'), { [ROLLED_BACK]: [] });
        });
      } catch (error) {
        if (!(error as { [ROLLED_BACK]?: unknown })[ROLLED_BACK]) throw error;
      } finally {
        prototype.query = original;
      }
    });

    await check('(kw-c) a row changed late in a transaction is stamped with the clock of the API at the write, not with the start of the transaction', async () => {
      await owner.query(`DELETE FROM "TeachingRequirements" WHERE "academicYearId" = $1`, [w.yearId]);
      const id = randomUUID();
      await owner.query(
        `INSERT INTO "TeachingRequirements" (id, "schoolId", "academicYearId", "studentGroupId", "subjectId", "updatedAt") VALUES ($1, $2, $3, $4, $5, now() - interval '1 day')`,
        [id, w.schoolId, w.yearId, w.groups[0]!, w.subjects[0]!],
      );
      try {
        await api.withRls(w.admin, async (tx) => {
          // The transaction has begun (its claims are set); 600 ms pass before the write, as a long import's judging passes.
          await tx.$executeRaw`SELECT pg_sleep(0.6)`;
          const before = Date.now();
          await updateRequirements(tx, [{ id, values: { lessonsPerWeek: 3, minutesPerLesson: 60 } }]);
          const after = Date.now();
          const [row] = await tx.$queryRaw<Array<{ at: Date }>>`SELECT "updatedAt" AS at FROM "TeachingRequirements" WHERE id = ${id}::uuid`;
          assert.ok(row!.at.getTime() >= before && row!.at.getTime() <= after, `updatedAt is the API's clock at the write (${row!.at.toISOString()}, written between ${new Date(before).toISOString()} and ${new Date(after).toISOString()})`);
          throw Object.assign(new Error('rolled back'), { [ROLLED_BACK]: [] });
        });
      } catch (error) {
        if (!(error as { [ROLLED_BACK]?: unknown })[ROLLED_BACK]) throw error;
      }
    });

    await check('(kw-d) a post deleted meanwhile is the 404 it was, and nothing of the file is written', async () => {
      await owner.query(`DELETE FROM "TeachingRequirements" WHERE "academicYearId" = $1`, [w.yearId]);
      const id = randomUUID();
      await owner.query(
        `INSERT INTO "TeachingRequirements" (id, "schoolId", "academicYearId", "studentGroupId", "subjectId", "lessonsPerWeek", "updatedAt") VALUES ($1, $2, $3, $4, $5, 1, now())`,
        [id, w.schoolId, w.yearId, w.groups[0]!, w.subjects[0]!],
      );
      try {
        await api.withRls(w.admin, async (tx) => {
          const refused = await updateRequirements(tx, [
            { id, values: { lessonsPerWeek: 4, minutesPerLesson: 60 } },
            { id: randomUUID(), values: { lessonsPerWeek: 4, minutesPerLesson: 60 } },
          ]).then(() => null, (error: unknown) => error);
          assert.ok(refused instanceof NotFoundException, `a post that is gone was not refused as a 404: ${String(refused)}`);
          const [row] = await tx.$queryRaw<Array<{ lessonsPerWeek: number }>>`SELECT "lessonsPerWeek" FROM "TeachingRequirements" WHERE id = ${id}::uuid`;
          assert.equal(row!.lessonsPerWeek, 1, 'the post that is there was changed although the file was refused');
          // The same file without the vanished post is written, and the database answered the hold with the one row it held.
          await updateRequirements(tx, [{ id, values: { lessonsPerWeek: 4, minutesPerLesson: 60 } }]);
          const [after] = await tx.$queryRaw<Array<{ lessonsPerWeek: number }>>`SELECT "lessonsPerWeek" FROM "TeachingRequirements" WHERE id = ${id}::uuid`;
          assert.equal(after!.lessonsPerWeek, 4);
          throw Object.assign(new Error('rolled back'), { [ROLLED_BACK]: [] });
        });
      } catch (error) {
        if (!(error as { [ROLLED_BACK]?: unknown })[ROLLED_BACK]) throw error;
      }
    });

    await check('(kw-e) two imports of the same rows, the file of one taking the sets of columns in another order than the other, do not deadlock', async () => {
      await owner.query(`DELETE FROM "TeachingRequirements" WHERE "academicYearId" = $1`, [w.yearId]);
      const [x, y] = [randomUUID(), randomUUID()];
      for (const [id, subjectId] of [[x, w.subjects[0]!], [y, w.subjects[1]!]] as const) {
        await owner.query(
          `INSERT INTO "TeachingRequirements" (id, "schoolId", "academicYearId", "studentGroupId", "subjectId", "lessonsPerWeek", "updatedAt") VALUES ($1, $2, $3, $4, $5, 1, now())`,
          [id, w.schoolId, w.yearId, w.groups[0]!, subjectId],
        );
      }
      // x changes the lesson figures and y the teacher: two sets of columns. File A names x first, file B names y first.
      const fileA: UpdatedRequirement[] = [{ id: x, values: { lessonsPerWeek: 2, minutesPerLesson: 60 } }, { id: y, values: { teacherId: w.teachers[0]! } }];
      const fileB: UpdatedRequirement[] = [{ id: y, values: { teacherId: w.teachers[1]! } }, { id: x, values: { lessonsPerWeek: 3, minutesPerLesson: 60 } }];
      // Each import waits, after its first UPDATE, for the other to have made its own (a second and a half at most: where the rows are held together the other
      // is queued behind the first and never gets there), so that where each took its first set, both are holding something when they ask for the second.
      let arrived = 0;
      let release: () => void = () => undefined;
      const together = new Promise<void>((resolve) => {
        release = resolve;
      });
      const wrapped = (tx: PrismaClient): PrismaClient => {
        let first = true;
        return new Proxy(tx, {
          get(target, property) {
            if (property !== '$executeRaw') return Reflect.get(target, property, target) as unknown;
            return async (...args: unknown[]) => {
              const result = await (target.$executeRaw as (...a: unknown[]) => Promise<number>)(...args);
              if (first && /^\s*UPDATE/.test(String((args[0] as { sql?: string } | undefined)?.sql ?? ''))) {
                first = false;
                arrived += 1;
                if (arrived === 2) release();
                await Promise.race([together, new Promise((resolve) => setTimeout(resolve, 1500))]);
              }
              return result;
            };
          },
        });
      };
      const importOf = (file: UpdatedRequirement[]) =>
        api.withRls(w.admin, async (tx) => {
          await updateRequirements(wrapped(tx), file);
          throw Object.assign(new Error('rolled back'), { [ROLLED_BACK]: [] });
        });
      const settled = await Promise.allSettled([importOf(fileA), importOf(fileB)]);
      for (const outcome of settled) {
        assert.equal(outcome.status, 'rejected', 'an import is rolled back by the check itself');
        const reason = (outcome as PromiseRejectedResult).reason as { [ROLLED_BACK]?: unknown };
        assert.ok(reason[ROLLED_BACK], `an import ended otherwise than in its own rollback: ${String((reason as Error).message).slice(0, 200)}`);
      }
    });
  } finally {
    await sweepKravSchool(owner, marker);
  }
}
