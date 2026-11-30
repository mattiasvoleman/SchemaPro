import { insertedColumns } from '../../test/utils/set-writes';

/**
 * The reader of materialise's set statements (test/utils/set-writes.ts) takes each column from the SQL by name, not from the place of its array among the parameters: a statement
 * that writes startsAt into endsAt must not answer the tests what the right one answers.
 */
describe('insertedColumns', () => {
  const statement = (select: string, aliases: string) => ({
    strings: [`INSERT INTO "CalendarRasts" ("schoolId", "startsAt", "endsAt", "updatedAt") SELECT `, `::uuid, ${select}, now() FROM unnest(`, '::timestamptz[], ', `::timestamptz[]) AS v(${aliases})`],
    values: ['school-1', ['S1', 'S2'], ['E1', 'E2']],
  });

  it('gives each column the array that stands under its alias', () => {
    expect(insertedColumns(statement('v."a", v."b"', '"a", "b"'))).toEqual({ schoolId: 'school-1', startsAt: ['S1', 'S2'], endsAt: ['E1', 'E2'], updatedAt: 'now()' });
  });

  it('follows a select list that names the arrays in another order (startsAt written from the end array)', () => {
    expect(insertedColumns(statement('v."b", v."a"', '"a", "b"'))).toMatchObject({ startsAt: ['E1', 'E2'], endsAt: ['S1', 'S2'] });
  });

  it('follows an alias list that names the arrays in another order', () => {
    expect(insertedColumns(statement('v."a", v."b"', '"b", "a"'))).toMatchObject({ startsAt: ['E1', 'E2'], endsAt: ['S1', 'S2'] });
  });

  it('refuses a column that no alias names', () => {
    expect(() => insertedColumns(statement('v."a", v."zzz"', '"a", "b"'))).toThrow(/not in the alias list/);
  });
});
