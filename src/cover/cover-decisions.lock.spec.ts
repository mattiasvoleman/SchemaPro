import type { PrismaClient } from '@prisma/client';
import { lockAbsent } from './cover-decisions';

/*
 * The rows a removal locks first (U14): the people, then their absences, FOR KEY SHARE and in id order, before a write of decisions touches anything else. What it does against a real
 * database (the removal waits, and no 40P01) is scripts/test/probe-fordela-dagen.ts (fd-f).
 */
describe('lockAbsent', () => {
  const run = async (people: number) => {
    const executeRaw = jest.fn().mockResolvedValue(people);
    await lockAbsent({ $executeRaw: executeRaw } as unknown as PrismaClient, ['lesson-1', 'lesson-1'], ['absence-1', 'absence-1']);
    return executeRaw.mock.calls.map(([statement]) => statement as { sql: string; values: unknown[] });
  };

  it('locks the absent people first and then their absences, both FOR KEY SHARE in id order, with each lesson and absence named once', async () => {
    const [users, absences, ...rest] = await run(2);
    expect(rest).toEqual([]);
    expect(users!.sql).toMatch(/FROM "Users" .*ORDER BY "id" FOR KEY SHARE$/s);
    expect(absences!.sql).toMatch(/FROM "TeacherAbsences" WHERE "id" IN .*ORDER BY "id" FOR KEY SHARE$/s);
    // The absences named and every active one over the lessons' time.
    expect(users!.sql).toContain(`a."status" = 'ACTIVE'`);
    expect(users!.values).toEqual([['absence-1'], ['lesson-1']]);
    expect(absences!.values).toEqual([['absence-1'], ['lesson-1']]);
  });

  it('sends nothing more when nobody is away', async () => {
    expect(await run(0)).toHaveLength(1);
  });
});
