import { NotFoundException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { IMPORT_TEACHING_POST_GONE } from '../common/problems';
import { INSERT_PIECE_ROWS } from '../common/insert-pieces';

/**
 * The writes of a requirements import, as set statements: one INSERT for each
 * piece (insert-pieces.ts) of the rows the file creates and one UPDATE for each
 * set of columns the file changes. The import wrote one statement for every row
 * (R of them, 17 ms each on the way to the production database), and a
 * file of 900 rows ran out of its 15 s.
 *
 * What a row writes is the same as before: a created row is the insert of the
 * columns it names (the others take the table's defaults), an updated row sets
 * exactly the columns its `values` name, and `updatedAt` as Prisma's own
 * update stamps it: the API's clock at the write. Rows that name the same
 * columns go in one statement, so a file that has the same columns on every
 * row (the normal file) is one UPDATE.
 *
 * The stamp is never the database's clock. now() is the start of the
 * transaction: a row an import changes late would be older than a write that
 * committed meanwhile, for the readers that take the year's last change as
 * their basis (board-fill). Two clocks in one column can do the same, and
 * every other writer of the table uses the API's.
 *
 * The rows an UPDATE changes are held first, ALL of them (the rows of every set of columns) in one statement in ascending id order (g586 L-4): the order an
 * UPDATE ... FROM unnest takes its row locks in is the plan's, and two imports of the same school that took the rows in different orders could end each other in
 * a deadlock (40P01, 409 WRITE_CONFLICT). Held in id order they queue instead. A hold for each set would not do it: the sets come in the order of the file's first
 * row of each, so two files with the same rows in another order take the sets (and so their rows) in another order. The same statement says which of the rows are still there (g586 L-2): a post another administrator
 * deleted between the read and the write used to be a 404 when each row was its own update, and as a set statement it matched no row and the report said
 * "updated". It is the 404 again, and nothing of the file is saved.
 */

/** A created row: its id is made here, so the staffing judge can count it for the rows after it before it is written. */
export interface CreatedRequirement {
  id: string;
  data: Prisma.TeachingRequirementUncheckedCreateInput;
}

/** An updated row: the columns it sets and what it sets them to. */
export interface UpdatedRequirement {
  id: string;
  values: Partial<Record<UpdatableColumn, unknown>>;
}

/** Rows per INSERT: the pieces of every bulk write (insert-pieces.ts), well under the driver's parameter limit at the table's width. */
export const CREATE_CHUNK = INSERT_PIECE_ROWS;

const UPDATABLE = {
  teacherId: 'uuid',
  coTeacherId: 'uuid',
  teacherLoadPercent: 'int',
  coTeacherLoadPercent: 'int',
  lessonsPerWeek: 'int',
  minutesPerLesson: 'int',
  lessonLengths: 'lengths',
  minutesBefore: 'int',
  minutesAfter: 'int',
  recurrence: 'recurrence',
  startDate: 'date',
  endDate: 'date',
} as const;
export type UpdatableColumn = keyof typeof UPDATABLE;

const asDate = (value: unknown): string | null => (value === null || value === undefined ? null : (value as Date).toISOString().slice(0, 10));

/** The array a column's values travel in, and the expression that turns one entry back into the column's own type. */
function column(name: UpdatableColumn, rows: readonly UpdatedRequirement[]): { values: unknown[]; cast: Prisma.Sql; set: Prisma.Sql } {
  const v = Prisma.raw(`v."${name}"`);
  const of = (row: UpdatedRequirement) => row.values[name];
  switch (UPDATABLE[name]) {
    case 'uuid':
      return { values: rows.map((row) => of(row) ?? null), cast: Prisma.raw('uuid[]'), set: v };
    case 'int':
      return { values: rows.map((row) => of(row) ?? null), cast: Prisma.raw('int[]'), set: v };
    case 'date':
      return { values: rows.map((row) => asDate(of(row))), cast: Prisma.raw('date[]'), set: v };
    case 'recurrence':
      return { values: rows.map((row) => of(row) ?? null), cast: Prisma.raw('text[]'), set: Prisma.raw(`v."${name}"::"LessonRecurrence"`) };
    case 'lengths':
      // A list per row: its minutes joined by commas, and an empty list is the empty string.
      return {
        values: rows.map((row) => ((of(row) as number[] | undefined) ?? []).join(',')),
        cast: Prisma.raw('text[]'),
        set: Prisma.raw(`COALESCE(string_to_array(NULLIF(v."${name}", ''), ',')::int[], '{}'::int[])`),
      };
  }
}

/** The rows the file creates, in one INSERT per CREATE_CHUNK. */
export async function createRequirements(tx: PrismaClient, rows: readonly CreatedRequirement[]): Promise<void> {
  for (let from = 0; from < rows.length; from += CREATE_CHUNK) {
    await tx.teachingRequirement.createMany({ data: rows.slice(from, from + CREATE_CHUNK).map((row) => ({ ...row.data, id: row.id })) });
  }
}

/** The rows the file changes: one UPDATE for each set of columns, whatever the number of rows. */
export async function updateRequirements(tx: PrismaClient, rows: readonly UpdatedRequirement[]): Promise<void> {
  const bySet = new Map<string, UpdatedRequirement[]>();
  for (const row of rows) {
    const key = (Object.keys(row.values) as UpdatableColumn[]).sort().join(',');
    bySet.set(key, [...(bySet.get(key) ?? []), row]);
  }
  // The rows of every set that writes something, held together before the first UPDATE.
  const written = [...bySet].filter(([key]) => key.split(',').some((name) => name in UPDATABLE)).flatMap(([, group]) => group.map((row) => row.id));
  if (written.length > 0) await holdRequirements(tx, written);
  for (const [key, group] of bySet) {
    const names = key.split(',').filter((name): name is UpdatableColumn => name in UPDATABLE);
    if (names.length === 0) continue;
    const columns = names.map((name) => ({ name, ...column(name, group) }));
    const sets = Prisma.join(columns.map((c) => Prisma.sql`${Prisma.raw(`"${c.name}"`)} = ${c.set}`));
    const arrays = Prisma.join([
      Prisma.sql`${group.map((row) => row.id)}::uuid[]`,
      ...columns.map((c) => Prisma.sql`${c.values}::${c.cast}`),
    ]);
    const names_ = Prisma.join([Prisma.raw('"id"'), ...columns.map((c) => Prisma.raw(`"${c.name}"`))]);
    await tx.$executeRaw(Prisma.sql`
      UPDATE "TeachingRequirements" AS t
         SET ${sets}, "updatedAt" = ${new Date()}::timestamptz
        FROM unnest(${arrays}) AS v(${names_})
       WHERE t."id" = v."id"`);
  }
}

/**
 * The rows a set statement is to change, held in ascending id order; a row that is gone is the 404 it was when each row was updated on its own. The statement is sent as
 * a command, like the hold of a lesson's rows (calendar/hold-lesson-rows.ts), and the database answers it with the number of rows it held.
 */
async function holdRequirements(tx: PrismaClient, ids: readonly string[]): Promise<void> {
  const asked = [...new Set(ids)];
  const held = await tx.$executeRaw(Prisma.sql`
    SELECT "id" FROM "TeachingRequirements" WHERE "id" = ANY(${asked}::uuid[]) ORDER BY "id" FOR NO KEY UPDATE`);
  if (held < asked.length) {
    throw new NotFoundException({ message: 'En timplanspost som filen ändrar har tagits bort av någon annan under tiden. Inget sparades.', code: IMPORT_TEACHING_POST_GONE });
  }
}
