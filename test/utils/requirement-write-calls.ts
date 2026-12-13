import type { TxMock } from './prisma-mock';

/**
 * The requirements import writes the rows of a file as set statements (src/import/requirement-writes.ts: one createMany, one UPDATE for
 * each set of columns). The specs of the import read what it DECIDED, row by row, as the model's create and update calls show it; this puts
 * the set statements back into those calls, with the columns in the types the model call had them (dates as dates, a list of lengths as a
 * list, the id the import made left out of a create). That the statements say the same to the database is the writer's own spec and the
 * adapter probe's (probe-krav-skrivning.ts).
 *
 * `tx.$executeRaw` answers the hold of the rows (g586) with their number, and 0 for anything else: a tagged template is not the writer's.
 */
export function writeRowsOneByOne(tx: TxMock): void {
  tx.teachingRequirement.createMany.mockImplementation(async ({ data }: { data: Array<Record<string, unknown>> }) => {
    for (const { id: _id, ...row } of data) await tx.teachingRequirement.create({ data: row });
    return { count: data.length };
  });
  tx.$executeRaw.mockImplementation(async (statement: unknown) => {
    if (Array.isArray(statement)) return 0;
    const { sql, values: sent } = statement as { sql: string; values: unknown[] };
    // The hold of the rows before each UPDATE: a database answers with the rows it held, all of those it was asked for.
    if (/FROM "TeachingRequirements" WHERE .* FOR NO KEY UPDATE/s.test(sql)) return (sent[0] as unknown[]).length;
    if (!sql.includes('UPDATE "TeachingRequirements"')) return 0;
    // The columns are the arrays; updatedAt's stamp is a date of its own, wherever the statement names it.
    const values = sent.filter((value): value is unknown[] => Array.isArray(value));
    const names = [...(/AS v\(([^)]*)\)/.exec(sql)?.[1] ?? '').matchAll(/"(\w+)"/g)].map((m) => m[1]!);
    const ids = values[0] as string[];
    for (const [index, id] of ids.entries()) {
      const data: Record<string, unknown> = {};
      names.slice(1).forEach((name, column) => {
        const value = values[column + 1]![index] ?? null;
        data[name] =
          name === 'lessonLengths'
            ? String(value) === ''
              ? []
              : String(value).split(',').map(Number)
            : name === 'startDate' || name === 'endDate'
              ? value === null
                ? null
                : new Date(`${value as string}T00:00:00.000Z`)
              : value;
      });
      await tx.teachingRequirement.update({ where: { id }, data });
    }
    return ids.length;
  });
}
