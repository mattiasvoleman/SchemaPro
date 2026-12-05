import type { PrismaClient } from '@prisma/client';
import { rewriteCopies, type CopyRewrite } from './lesson-audience';

/**
 * rewriteCopies, the write of a lesson's participants onto the cancelled rows a publication in Utkast adopts (E9, #561). It had no test of its own: only the database probes (tk) and
 * (tm), which a change of the statements' shape does not always reach (the choice of rows, the arrivals, the chunks, the planner setting).
 */

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2096-09-01T08:00:00.000Z');
const G1 = '10000000-0000-4000-8000-000000000001';
const G2 = '10000000-0000-4000-8000-000000000002';
const P1 = '20000000-0000-4000-8000-000000000001';
const P2 = '20000000-0000-4000-8000-000000000002';
const row = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

type Call = unknown[];
const sqlOf = (call: Call): string => ((call[0] as { strings?: readonly string[] }).strings ?? []).join('?');
const valuesOf = (call: Call): unknown[] => (call[0] as { values: unknown[] }).values;

describe('rewriteCopies', () => {
  let queries: jest.Mock;
  let executes: jest.Mock;
  let unsafe: jest.Mock;
  let tx: PrismaClient;

  /** `live` is what the choice of rows answers for every chunk (the rows that are still upcoming, planned or cancelled and without attendance). */
  const arrange = (live: string[]) => {
    queries = jest.fn().mockResolvedValue(live.map((id) => ({ id })));
    executes = jest.fn().mockResolvedValue(0);
    unsafe = jest.fn().mockResolvedValue(0);
    tx = { $queryRaw: queries, $executeRaw: executes, $executeRawUnsafe: unsafe } as unknown as PrismaClient;
  };
  const item = (n: number, has: Partial<CopyRewrite['has']>, after: Partial<CopyRewrite['after']>): CopyRewrite => ({
    id: row(n),
    has: { groupIds: [], studentIds: [], ...has },
    after: { groupIds: [], studentIds: [], ...after },
  });
  const statements = (kind: string) => (executes.mock.calls as Call[]).filter((call) => sqlOf(call).includes(kind));

  it('chooses the rows to write by the one rule of a hand edit in Direkt (rewritableRowsSql): upcoming, planned or cancelled, without attendance, asked again in a statement of its own', async () => {
    arrange([row(1)]);
    await rewriteCopies(tx, SCHOOL, NOW, [item(1, {}, { groupIds: [G1] })]);

    expect(queries).toHaveBeenCalledTimes(1);
    const choose = queries.mock.calls[0] as Call;
    expect(sqlOf(choose)).toContain(`c."status" IN ('SCHEDULED', 'CANCELLED')`);
    expect(sqlOf(choose)).toContain('c."startsAt" >');
    expect(sqlOf(choose)).toContain('NOT EXISTS (SELECT 1 FROM "AttendanceRecords"');
    expect(sqlOf(choose)).not.toContain('FOR UPDATE');
    expect(valuesOf(choose)).toEqual(expect.arrayContaining([NOW]));
    expect(queries.mock.invocationCallOrder[0]!).toBeLessThan(executes.mock.invocationCallOrder[0]!);
  });

  it('writes only the rows the choice answers: a row that was given attendance, or marked held, since the read is left as it was', async () => {
    arrange([row(1), row(3)]);
    const result = await rewriteCopies(tx, SCHOOL, NOW, [item(1, {}, { groupIds: [G1] }), item(2, {}, { groupIds: [G1] }), item(3, {}, { groupIds: [G1] })]);

    expect(result).toEqual({ rows: 2, skipped: [row(2)] });
    const [add] = statements('INSERT INTO "CalendarLessonGroups"');
    expect(valuesOf(add!)).toEqual(expect.arrayContaining([[row(1), row(3)], [G1, G1]]));
    expect(JSON.stringify(valuesOf(add!))).not.toContain(row(2));
  });

  it('writes nothing, and turns nothing on or off, when no row is chosen', async () => {
    arrange([]);
    await expect(rewriteCopies(tx, SCHOOL, NOW, [item(1, {}, { groupIds: [G1] })])).resolves.toEqual({ rows: 0, skipped: [row(1)] });
    expect(executes).not.toHaveBeenCalled();
    expect(unsafe).not.toHaveBeenCalled();
  });

  it('writes the difference as pairs of row and id: the classes taken off and put on, the pupils taken off and put on, one statement for each (at most four writes for a chunk)', async () => {
    arrange([row(1), row(2)]);
    await rewriteCopies(tx, SCHOOL, NOW, [item(1, { groupIds: [G1], studentIds: [P1] }, { groupIds: [G2], studentIds: [P2] }), item(2, { groupIds: [], studentIds: [] }, { groupIds: [G2], studentIds: [P1] })]);

    const [groupsOff] = statements('DELETE FROM "CalendarLessonGroups"');
    const [groupsOn] = statements('INSERT INTO "CalendarLessonGroups"');
    const [pupilsOff] = statements('DELETE FROM "CalendarLessonStudents"');
    const [pupilsOn] = statements('INSERT INTO "CalendarLessonStudents"');
    expect(executes).toHaveBeenCalledTimes(4);
    expect(valuesOf(groupsOff!)).toEqual(expect.arrayContaining([[row(1)], [G1]]));
    expect(valuesOf(groupsOn!)).toEqual(expect.arrayContaining([SCHOOL, [row(1), row(2)], [G2, G2]]));
    expect(valuesOf(pupilsOff!)).toEqual(expect.arrayContaining([[row(1)], [P1]]));
    expect(valuesOf(pupilsOn!)).toEqual(expect.arrayContaining([SCHOOL, [row(1), row(2)], [P2, P1]]));
  });

  it('sends no statement for a kind that does not differ', async () => {
    arrange([row(1)]);
    await rewriteCopies(tx, SCHOOL, NOW, [item(1, { groupIds: [G1], studentIds: [P1] }, { groupIds: [G1], studentIds: [P2] })]);

    expect(statements('"CalendarLessonGroups"')).toEqual([]);
    expect(statements('DELETE FROM "CalendarLessonStudents"')).toHaveLength(1);
    expect(statements('INSERT INTO "CalendarLessonStudents"')).toHaveLength(1);
  });

  it('never deletes an arrival (a row with a moveId belongs to the move, and a delete of it takes the move), and leaves a pupil who is there by a move as the move has them', async () => {
    arrange([row(1)]);
    await rewriteCopies(tx, SCHOOL, NOW, [item(1, { studentIds: [P1] }, { studentIds: [P2] })]);

    const [remove] = statements('DELETE FROM "CalendarLessonStudents"');
    const [add] = statements('INSERT INTO "CalendarLessonStudents"');
    expect(sqlOf(remove!)).toContain('p."moveId" IS NULL');
    expect(sqlOf(add!)).toContain('ON CONFLICT ("calendarLessonId", "studentId") DO NOTHING');
    expect(statements('"CalendarLessonGroups"')).toEqual([]);
  });

  it('joins the rows with the pairs on both the row and the id, and keeps the `= ANY` beside the join so that the rows are read by their key', async () => {
    arrange([row(1), row(2)]);
    await rewriteCopies(tx, SCHOOL, NOW, [item(1, { groupIds: [G1] }, {}), item(2, { groupIds: [G2] }, {})]);

    const [remove] = statements('DELETE FROM "CalendarLessonGroups"');
    expect(sqlOf(remove!)).toContain('g."calendarLessonId" = ANY(');
    expect(sqlOf(remove!)).toContain('g."calendarLessonId" = v."rowId" AND g."studentGroupId" = v."groupId"');
  });

  it('plans the writes without nested loops and puts the setting back after them, as the adoption does', async () => {
    arrange([row(1)]);
    await rewriteCopies(tx, SCHOOL, NOW, [item(1, {}, { groupIds: [G1] })]);

    expect(unsafe.mock.calls.map((call) => call[0])).toEqual(['SET LOCAL enable_nestloop = off', 'SET LOCAL enable_nestloop = on']);
    expect(unsafe.mock.invocationCallOrder[0]!).toBeLessThan(executes.mock.invocationCallOrder[0]!);
    expect(unsafe.mock.invocationCallOrder[1]!).toBeGreaterThan(executes.mock.invocationCallOrder[executes.mock.calls.length - 1]!);
  });

  it('chooses and writes 5 000 rows at a time, so that the statements are few and none is long: 5 001 rows are two choices', async () => {
    const rows = Array.from({ length: 5_001 }, (_, n) => item(n + 1, {}, { groupIds: [G1] }));
    queries = jest.fn().mockImplementation(async (query: { values: unknown[] }) => (query.values[0] as string[]).map((id) => ({ id })));
    executes = jest.fn().mockResolvedValue(0);
    unsafe = jest.fn().mockResolvedValue(0);
    tx = { $queryRaw: queries, $executeRaw: executes, $executeRawUnsafe: unsafe } as unknown as PrismaClient;

    const result = await rewriteCopies(tx, SCHOOL, NOW, rows);

    expect(result).toEqual({ rows: 5_001, skipped: [] });
    expect(queries).toHaveBeenCalledTimes(2);
    expect((valuesOf(queries.mock.calls[0] as Call)[0] as string[]).length).toBe(5_000);
    expect((valuesOf(queries.mock.calls[1] as Call)[0] as string[]).length).toBe(1);
    expect(executes).toHaveBeenCalledTimes(2);
  });

  it('names the rows it left alone in every chunk, each once and in the order they were given: two of the first chunk and the one row of the second (g561 L-6)', async () => {
    const left = [row(1), row(2), row(5_001)];
    const rows = Array.from({ length: 5_001 }, (_, n) => item(n + 1, {}, { groupIds: [G1] }));
    queries = jest.fn().mockImplementation(async (query: { values: unknown[] }) => (query.values[0] as string[]).filter((id) => !left.includes(id)).map((id) => ({ id })));
    executes = jest.fn().mockResolvedValue(0);
    unsafe = jest.fn().mockResolvedValue(0);
    tx = { $queryRaw: queries, $executeRaw: executes, $executeRawUnsafe: unsafe } as unknown as PrismaClient;

    const result = await rewriteCopies(tx, SCHOOL, NOW, rows);

    expect(result).toEqual({ rows: 4_998, skipped: left });
    expect(executes).toHaveBeenCalledTimes(1);
  });
});
