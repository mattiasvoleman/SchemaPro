import type { PrismaClient } from '@prisma/client';
import { audienceChange, audienceChanged, audienceRecipients, rewriteAudience } from './lesson-audience';

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const LESSON = '55555555-5555-4555-8555-555555555555';
const G1 = '10000000-0000-4000-8000-000000000001';
const G2 = '10000000-0000-4000-8000-000000000002';
const P1 = '20000000-0000-4000-8000-000000000001';
const P2 = '20000000-0000-4000-8000-000000000002';
const NOW = new Date('2096-09-01T08:00:00.000Z');

describe('audienceChange', () => {
  it('compares the classes and the pupils each as a set, whatever their order or doubles', () => {
    expect(audienceChange({ groupIds: [G1, G2], studentIds: [P1] }, { groupIds: [G2, G1], studentIds: [P1, P1] })).toEqual({ groups: false, students: false });
  });

  it('says which of the two changed, so that only that one is written', () => {
    expect(audienceChange({ groupIds: [G1], studentIds: [] }, { groupIds: [G1, G2], studentIds: [] })).toEqual({ groups: true, students: false });
    expect(audienceChange({ groupIds: [], studentIds: [P1] }, { groupIds: [], studentIds: [P2] })).toEqual({ groups: false, students: true });
    expect(audienceChanged({ groupIds: [], studentIds: [] }, { groupIds: [G1], studentIds: [P1] })).toBe(true);
    expect(audienceChanged({ groupIds: [G1], studentIds: [] }, { groupIds: [G1], studentIds: [] })).toBe(false);
  });
});

describe('audienceRecipients', () => {
  it('tells everybody the lesson had and everybody it has: those who come, those who leave and those who stay', () => {
    expect(audienceRecipients(['stays', 'leaves'], ['stays', 'comes']).sort()).toEqual(['comes', 'leaves', 'stays']);
  });

  it('tells nobody twice', () => {
    expect(audienceRecipients(['a', 'a', 'b'], ['b', 'b', 'c']).sort()).toEqual(['a', 'b', 'c']);
  });

  it('tells the pupils of a class that was taken off, though nobody is left on the lesson', () => {
    expect(audienceRecipients(['removed-class-pupil'], [])).toEqual(['removed-class-pupil']);
  });

  it('tells nobody when the lesson had nobody and has nobody (a class with no pupils)', () => {
    expect(audienceRecipients([], [])).toEqual([]);
  });
});

describe('rewriteAudience', () => {
  const sqlOf = (call: unknown[]): string => ((call[0] as { strings?: readonly string[] }).strings ?? []).join('?');
  const valuesOf = (call: unknown[]): unknown[] => (call[0] as { values: unknown[] }).values;
  let queries: jest.Mock;
  let executes: jest.Mock;
  let tx: PrismaClient;

  /** `chosen` is what the second statement (the choice of rows) answers. */
  const arrange = (chosen: string[]) => {
    queries = jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(chosen.map((id) => ({ id })));
    executes = jest.fn().mockResolvedValue(0);
    tx = { $queryRaw: queries, $executeRaw: executes } as unknown as PrismaClient;
  };
  const input = (over: Partial<Parameters<typeof rewriteAudience>[1]> = {}) => ({
    schoolId: SCHOOL,
    masterLessonId: LESSON,
    before: { groupIds: [], studentIds: [] },
    after: { groupIds: [G1], studentIds: [] },
    now: NOW,
    ...over,
  });

  it('sends nothing at all when nothing changed', async () => {
    arrange(['row-1']);
    await expect(rewriteAudience(tx, input({ after: { groupIds: [], studentIds: [] } }))).resolves.toEqual({ rows: 0 });
    expect(queries).not.toHaveBeenCalled();
    expect(executes).not.toHaveBeenCalled();
  });

  it('holds the upcoming planned rows FOR UPDATE in id order in a statement of its own, and chooses among them in the next', async () => {
    arrange(['row-1', 'row-2']);

    const result = await rewriteAudience(tx, input());

    expect(result).toEqual({ rows: 2 });
    expect(queries).toHaveBeenCalledTimes(2);
    const [hold, choose] = queries.mock.calls as unknown[][];
    expect(sqlOf(hold!)).toContain('FOR UPDATE OF c');
    expect(sqlOf(hold!)).toContain('ORDER BY c."id"');
    expect(sqlOf(hold!)).toContain(`c."status" IN ('SCHEDULED', 'CANCELLED')`);
    // The choice is made again after the lock, as a new statement: one made before it would not see an attendance registered while the lock was waited for.
    expect(sqlOf(choose!)).not.toContain('FOR UPDATE');
    expect(sqlOf(choose!)).toContain('NOT EXISTS (SELECT 1 FROM "AttendanceRecords"');
    expect(sqlOf(choose!)).toContain(`c."status" IN ('SCHEDULED', 'CANCELLED')`);
    expect(queries.mock.invocationCallOrder[0]!).toBeLessThan(queries.mock.invocationCallOrder[1]!);
    expect(queries.mock.invocationCallOrder[1]!).toBeLessThan(executes.mock.invocationCallOrder[0]!);
  });

  it('chooses only rows that bear the old classes and the old named pupils, the pupils without the arrivals', async () => {
    arrange(['row-1']);

    await rewriteAudience(tx, input({ before: { groupIds: [G2], studentIds: [P1] } }));

    const choose = queries.mock.calls[1]! as unknown[];
    expect(sqlOf(choose)).toContain('"CalendarLessonGroups" g WHERE g."calendarLessonId" = c."id"');
    expect(sqlOf(choose)).toContain('"CalendarLessonStudents" p WHERE p."calendarLessonId" = c."id" AND p."moveId" IS NULL');
    expect(valuesOf(choose)).toEqual(expect.arrayContaining([[G2], [P1]]));
  });

  it('writes nothing when no row bears the old: every row somebody changed keeps its own', async () => {
    arrange([]);

    await expect(rewriteAudience(tx, input())).resolves.toEqual({ rows: 0 });
    expect(executes).not.toHaveBeenCalled();
  });

  it('writes the classes only when only the classes changed: a delete of the ones that went, an insert of the ones that came', async () => {
    arrange(['row-1']);

    await rewriteAudience(tx, input({ before: { groupIds: [G1], studentIds: [P1] }, after: { groupIds: [G2], studentIds: [P1] } }));

    expect(executes).toHaveBeenCalledTimes(2);
    const [remove, add] = executes.mock.calls as unknown[][];
    expect(sqlOf(remove!)).toContain('DELETE FROM "CalendarLessonGroups"');
    expect(sqlOf(remove!)).toContain('<> ALL(');
    expect(sqlOf(add!)).toContain('INSERT INTO "CalendarLessonGroups"');
    expect(sqlOf(add!)).toContain('ON CONFLICT');
    expect(valuesOf(add!)).toEqual(expect.arrayContaining([SCHOOL, ['row-1'], [G2]]));
  });

  it('never deletes an arrival (a row with a moveId: the move owns it and a delete of it takes the move)', async () => {
    arrange(['row-1']);

    await rewriteAudience(tx, input({ before: { groupIds: [], studentIds: [P1] }, after: { groupIds: [], studentIds: [P2] } }));

    const remove = (executes.mock.calls as unknown[][]).find((call) => sqlOf(call).includes('DELETE FROM "CalendarLessonStudents"'));
    expect(remove).toBeDefined();
    expect(sqlOf(remove!)).toContain('p."moveId" IS NULL');
  });

  it('turns the arrival of a pupil the lesson now names into a copy, before the insert, so that the pupil stays when the move is taken away', async () => {
    arrange(['row-1']);

    await rewriteAudience(tx, input({ before: { groupIds: [], studentIds: [] }, after: { groupIds: [], studentIds: [P1] } }));

    const calls = executes.mock.calls as unknown[][];
    const convert = calls.findIndex((call) => sqlOf(call).includes('SET "moveId" = NULL'));
    const insert = calls.findIndex((call) => sqlOf(call).includes('INSERT INTO "CalendarLessonStudents"'));
    expect(convert).toBeGreaterThanOrEqual(0);
    expect(convert).toBeLessThan(insert);
    expect(sqlOf(calls[convert]!)).toContain('p."moveId" IS NOT NULL');
    expect(valuesOf(calls[convert]!)).toEqual(expect.arrayContaining([['row-1'], [P1]]));
    expect(sqlOf(calls[insert]!)).toContain('ON CONFLICT ("calendarLessonId", "studentId") DO NOTHING');
  });

  it('gives a pupil the lesson stops naming, who was moved here, the arrival back, before the delete, so that the move owns the row as before', async () => {
    arrange(['row-1']);

    await rewriteAudience(tx, input({ before: { groupIds: [], studentIds: [P1] }, after: { groupIds: [], studentIds: [] } }));

    const calls = executes.mock.calls as unknown[][];
    const restore = calls.findIndex((call) => sqlOf(call).includes('SET "moveId" = m."id"'));
    const remove = calls.findIndex((call) => sqlOf(call).includes('DELETE FROM "CalendarLessonStudents"'));
    expect(restore).toBeGreaterThanOrEqual(0);
    expect(restore).toBeLessThan(remove);
    expect(sqlOf(calls[restore]!)).toContain('m."toLessonId" = p."calendarLessonId" AND m."studentId" = p."studentId"');
    expect(sqlOf(calls[restore]!)).toContain('p."moveId" IS NULL');
  });

  it('writes both kinds when both changed, and takes every class off with an empty list', async () => {
    arrange(['row-1']);

    await rewriteAudience(tx, input({ before: { groupIds: [G1], studentIds: [P1] }, after: { groupIds: [], studentIds: [] } }));

    // The classes: a delete and an insert; the pupils: the two arrival statements, a delete and an insert.
    expect(executes).toHaveBeenCalledTimes(6);
    expect(valuesOf(executes.mock.calls[0]! as unknown[])).toEqual(expect.arrayContaining([['row-1'], []]));
  });

  it('keeps to the days it is given, one segment of a publication at a time', async () => {
    arrange(['row-1']);

    await rewriteAudience(tx, input({ range: { from: '2096-09-01', to: '2096-12-31' } }));

    for (const call of queries.mock.calls as unknown[][]) {
      // By the day that governs the row (moved-from.ts): a lesson moved out of a published part is still that part's.
      expect(sqlOf(call)).toContain('(CASE WHEN c."movedFromDate" >= (SELECT app.school_today()) THEN c."movedFromDate" ELSE c."date" END) >= ');
      expect(sqlOf(call)).toContain('(CASE WHEN c."movedFromDate" >= (SELECT app.school_today()) THEN c."movedFromDate" ELSE c."date" END) <= ');
      expect(valuesOf(call)).toEqual(expect.arrayContaining(['2096-09-01', '2096-12-31']));
    }
  });
});
