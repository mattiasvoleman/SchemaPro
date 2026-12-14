import type { PrismaClient } from '@prisma/client';
import { lockAbsent } from './cover-decisions';

/*
 * The locks a removal meets first (U14): the per-person locks of the absent and of those the write puts in or back, then the absent people's rows and their absences, FOR KEY SHARE and in
 * id order, before a write of decisions touches anything else. What they do against a real database (no 40P01 against users.remove or a withdrawal) is
 * scripts/test/probe-fordela-dagen.ts (fd-f) and (fd-g).
 */
describe('lockAbsent', () => {
  const run = async (people: number, alongside: string[] = []) => {
    const executeRaw = jest.fn().mockResolvedValue(people);
    await lockAbsent({ $executeRaw: executeRaw } as unknown as PrismaClient, ['lesson-1', 'lesson-1'], ['absence-1', 'absence-1'], alongside);
    return executeRaw.mock.calls.map(([statement]) => statement as { sql: string; values: unknown[] });
  };

  it('takes the per-person locks of the absent and of those named alongside first, in one statement in uuid order', async () => {
    const [locks] = await run(2, ['person-2', 'person-1', 'person-2']);
    expect(locks!.sql).toMatch(/^SELECT pg_advisory_xact_lock\(hashtextextended\('cover-teacher:' \|\| u\."id"::text, 0\)\)/);
    expect(locks!.sql).toMatch(/UNION SELECT v FROM unnest\(\?::uuid\[\]\) AS v ORDER BY 1\) AS u$/);
    expect(locks!.values).toEqual([['absence-1'], ['lesson-1'], ['person-2', 'person-1']]);
  });

  it('then locks the absent people and their absences, both FOR KEY SHARE in id order, with each lesson and absence named once', async () => {
    const [, users, absences, ...rest] = await run(2);
    expect(rest).toEqual([]);
    expect(users!.sql).toMatch(/FROM "Users" .*ORDER BY "id" FOR KEY SHARE$/s);
    expect(absences!.sql).toMatch(/FROM "TeacherAbsences" WHERE "id" IN .*ORDER BY "id" FOR KEY SHARE$/s);
    // The absences named and every active one over the lessons' time.
    expect(users!.sql).toContain(`a."status" = 'ACTIVE'`);
    expect(users!.values).toEqual([['absence-1'], ['lesson-1']]);
    expect(absences!.values).toEqual([['absence-1'], ['lesson-1']]);
  });

  it('sends nothing more when there is nobody to lock', async () => {
    expect(await run(0)).toHaveLength(1);
  });

  it('stops after the people locks when someone is named alongside but nobody is away', async () => {
    const executeRaw = jest.fn().mockResolvedValueOnce(1).mockResolvedValue(0);
    await lockAbsent({ $executeRaw: executeRaw } as unknown as PrismaClient, ['lesson-1'], [], ['person-1']);
    expect(executeRaw).toHaveBeenCalledTimes(2);
  });
});
