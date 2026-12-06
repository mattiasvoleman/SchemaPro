import type { PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { analyzeLessonChildren, analyzeLessonParents, forBigKeyWrite, KEY_PLAN_ROWS, lessonRowsOf, renewKeyPlans, renewKeyPlansForCascade, renewKeyPlansForRemoval, ROWS_PER_DATED_LESSON, ROWS_PER_LESSON, withoutBitmapScans } from './plan-hygiene';

/**
 * The plans a connection keeps for a foreign key's checks and cascades are thrown away right before a path writes or removes thousands of rows (E9, L-1: scripts/test/probe-sparade-planer.ts
 * is the proof against a database, in the state where it matters; this holds the statements).
 */
describe('plan-hygiene', () => {
  let tx: TxMock;
  /** The statements sent, in order, as the text they are (a tagged template's strings, or a Prisma.Sql's). */
  const sent = (): string[] =>
    [...(tx.$executeRaw.mock.calls as Array<[readonly string[] | { strings: readonly string[] }]>).map(([query], index) => ({ text: (Array.isArray(query) ? query : (query as { strings: readonly string[] }).strings).join('?'), order: tx.$executeRaw.mock.invocationCallOrder[index]! }))]
      .sort((a, b) => a.order - b.order)
      .map((entry) => entry.text.trim());
  beforeEach(() => {
    tx = createTxMock();
  });
  const db = () => tx as unknown as PrismaClient;

  it('is 200 rows that make a write one the plans matter to, and about forty-three rows to a lesson', () => {
    expect(KEY_PLAN_ROWS).toBe(200);
    expect(ROWS_PER_LESSON).toBe(43);
  });

  it('renewKeyPlans sends one DISCARD PLANS', async () => {
    await renewKeyPlans(db());
    expect(sent()).toEqual(['DISCARD PLANS']);
  });

  it('analyzeLessonParents and analyzeLessonChildren send one call each of their own function', async () => {
    await analyzeLessonParents(db());
    await analyzeLessonChildren(db());
    expect(sent()).toEqual(['SELECT app.analyze_lesson_parents()', 'SELECT app.analyze_lesson_children()']);
  });

  it('renewKeyPlansForRemoval analyses the lessons and what hangs on them, and then throws the plans away', async () => {
    await renewKeyPlansForRemoval(db());
    expect(sent()).toEqual(['SELECT app.analyze_lesson_parents()', 'SELECT app.analyze_lesson_children()', 'DISCARD PLANS']);
  });

  it('renewKeyPlansForCascade throws the plans away always, and analyses first only from 200 rows going with the removal (g626 L-2)', async () => {
    for (const rows of [0, KEY_PLAN_ROWS - 1]) {
      tx.$executeRaw.mockClear();
      await renewKeyPlansForCascade(db(), rows);
      expect(sent()).toEqual(['DISCARD PLANS']);
    }
    tx.$executeRaw.mockClear();
    await renewKeyPlansForCascade(db(), KEY_PLAN_ROWS);
    expect(sent()).toEqual(['SELECT app.analyze_lesson_parents()', 'SELECT app.analyze_lesson_children()', 'DISCARD PLANS']);
  });

  it('lessonRowsOf counts each dated lesson of the groups as 200 and each lesson of their grundschema as 43, by the ids; one dated lesson is enough by itself (g629)', async () => {
    const counted = async (dated: number, templates: number) => {
      tx.calendarLesson.count.mockReset().mockResolvedValue(dated);
      tx.masterLesson.count.mockReset().mockResolvedValue(templates);
      return lessonRowsOf(db(), [{ id: 'a' }, { id: 'b' }]);
    };
    expect(ROWS_PER_DATED_LESSON).toBe(KEY_PLAN_ROWS);
    expect(await counted(0, 0)).toBe(0);
    expect(await counted(1, 0)).toBe(200);
    expect(await counted(0, 4)).toBe(172);
    expect(await counted(0, 5)).toBe(215);
    // No dated lesson: the grundschema alone, 4 lessons (172) below and 5 (215) above.
    expect(await counted(0, 3)).toBe(129);
    const where = { studentGroupId: { in: ['a', 'b'] } };
    expect(tx.calendarLesson.count).toHaveBeenCalledWith({ where, take: 1 });
    expect(tx.masterLesson.count).toHaveBeenCalledWith({ where, take: 200 });
    // One dated lesson is 200 rows by itself: the grundschema is not asked.
    expect(await counted(1, 7)).toBe(200);
    expect(tx.masterLesson.count).not.toHaveBeenCalled();
  });

  it('withoutBitmapScans turns bitmap scans off for the statement and on after it, and answers what it answers', async () => {
    const answer = await withoutBitmapScans(db(), async () => {
      await tx.$executeRaw`SELECT 1`;
      return 42;
    });
    expect(answer).toBe(42);
    expect(sent()).toEqual(['SET LOCAL enable_bitmapscan = off', 'SELECT 1', 'SET LOCAL enable_bitmapscan = on']);
  });

  it("withoutBitmapScans sends no statement after a statement that failed (no finally: the transaction is aborted and a restoring statement would be refused 25P02 and replace the failure that matters)", async () => {
    const refusal = new Error('deadlock detected');
    await expect(
      withoutBitmapScans(db(), async () => {
        throw refusal;
      }),
    ).rejects.toBe(refusal);
    expect(sent()).toEqual(['SET LOCAL enable_bitmapscan = off']);
  });

  it('forBigKeyWrite analyses both and renews the plans right before the statement of a write of 200 rows or more and turns nothing off: with bitmap scans off the cascade into a table with no statistics reads the school\'s whole index (g580)', async () => {
    await forBigKeyWrite(db(), KEY_PLAN_ROWS, async () => {
      await tx.$executeRaw`DELETE FROM "CalendarLessons"`;
    });
    expect(sent()).toEqual(['SELECT app.analyze_lesson_parents()', 'SELECT app.analyze_lesson_children()', 'DISCARD PLANS', 'DELETE FROM "CalendarLessons"']);
  });

  it('forBigKeyWrite sends nothing of its own for fewer rows, and still runs the statement', async () => {
    const answer = await forBigKeyWrite(db(), KEY_PLAN_ROWS - 1, async () => {
      await tx.$executeRaw`DELETE FROM "CalendarLessons"`;
      return 'done';
    });
    expect(answer).toBe('done');
    expect(sent()).toEqual(['DELETE FROM "CalendarLessons"']);
  });
});
