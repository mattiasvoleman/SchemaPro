import {
  REGENERATION_WRITE_BASE_MS,
  REGENERATION_WRITE_MAX_MS,
  REGENERATION_WRITE_PER_LESSON_MS,
  regenerationWriteBudgetMs,
} from './regeneration-write-budget';

/*
 * E9, Genereras sparande: the write of a regeneration has the time its size asks for, and the engine's answer does not go lost to a limit that the school's size alone sets.
 * The measurement behind the numbers is scripts/test/probe-genereras-sparande.ts (see regeneration-write-budget.ts).
 */
describe('regenerationWriteBudgetMs', () => {
  it('is the 15 s of a transaction for a school with no lessons, and for what is not a count', () => {
    expect(regenerationWriteBudgetMs(0)).toBe(15_000);
    for (const odd of [-5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) expect(regenerationWriteBudgetMs(odd)).toBe(15_000);
  });

  it('grows with the lessons the write deletes: 150 ms a lesson over the base', () => {
    expect(regenerationWriteBudgetMs(150)).toBe(15_000 + 150 * 150);
    expect(regenerationWriteBudgetMs(600)).toBe(105_000);
    expect(regenerationWriteBudgetMs(1_500)).toBe(240_000);
    expect(regenerationWriteBudgetMs(10.9)).toBe(15_000 + 10 * 150);
  });

  it('holds a school of sixty classes (1 500 lessons, 65 100 rows at 17 ms a lesson the slow way: 26 s) well inside its time', () => {
    expect(regenerationWriteBudgetMs(1_500)).toBeGreaterThan(1_500 * 30 * 2);
  });

  it('holds twice the slowest write measured (E9, g571): Direkt, 24 classes, 524 lessons deleted: 34.5 s in the database and 227 statements at 20 ms (4.5 s), as the API role', () => {
    expect(regenerationWriteBudgetMs(524)).toBeGreaterThanOrEqual((34_470 + 4_540) * 2);
  });

  it('stops at five minutes, whatever the count', () => {
    expect(regenerationWriteBudgetMs(100_000)).toBe(REGENERATION_WRITE_MAX_MS);
    expect(REGENERATION_WRITE_MAX_MS).toBe(300_000);
  });

  it('takes another base (the candidate apply has its own 60 s) and never gives less than the base it was given', () => {
    expect(regenerationWriteBudgetMs(100, 60_000)).toBe(75_000);
    expect(regenerationWriteBudgetMs(0, 400_000)).toBe(400_000);
    expect(regenerationWriteBudgetMs(1_000_000, 400_000)).toBe(400_000);
  });

  it('keeps the constants the comment and the PR say', () => {
    expect([REGENERATION_WRITE_BASE_MS, REGENERATION_WRITE_PER_LESSON_MS]).toEqual([15_000, 150]);
  });
});
