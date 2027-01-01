import type { PrismaClient } from '@prisma/client';
import { listFiles, readLists } from './lists';

/**
 * lärare.csv takes an administrator who teaches (teachesLike), which reads `teaches` off the person: the select that
 * feeds it must name the column, or the row is read as an administrator who does not teach and leaves the file with no
 * error. Nothing else holds that select (the unit specs of csv-files.ts hand it the rows).
 */
describe('readLists feeds lärare.csv the mark', () => {
  it('asks Users for teaches, and writes a teaching administrator into lärare.csv', async () => {
    let asked: { select?: Record<string, unknown> } | undefined;
    const rows = [
      { id: 'u1', role: 'SCHOOL_ADMIN', teaches: true, firstName: 'Rut', lastName: 'Rektor', email: 'rut@example.invalid', phone: null, studentGroupId: null, isActive: true },
    ];
    const none = { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null) };
    const tx = new Proxy(
      {},
      {
        get: (_target, model: string) =>
          model === 'user'
            ? {
                findMany: jest.fn((args: { select?: Record<string, unknown> }) => {
                  asked = args;
                  return Promise.resolve(args.select && 'teaches' in args.select ? rows : rows.map(({ teaches: _teaches, ...rest }) => rest));
                }),
              }
            : none,
      },
    ) as unknown as PrismaClient;
    const lists = await readLists(tx, 's1');
    expect(asked?.select).toMatchObject({ teaches: true });
    const csv = listFiles(lists, new Set(), []).find((file) => file.path.endsWith('larare.csv'))?.content ?? '';
    expect(csv).toContain('rut@example.invalid');
  });
});

describe('students.csv names no class of a later läsår', () => {
  it('writes this year\'s class and leaves next year\'s intake without one: the file is read back into the active year', async () => {
    const pupil = (id: string, email: string, studentGroupId: string) => ({ id, role: 'STUDENT', teaches: false, firstName: 'E', lastName: id, email, phone: null, studentGroupId, isActive: true });
    const rows: Record<string, unknown[]> = {
      user: [pupil('u1', 'now@example.invalid', 'this-7a'), pupil('u2', 'next@example.invalid', 'next-7a')],
      studentGroup: [
        { id: 'this-7a', academicYearId: 'y1', name: '7A', kind: 'CLASS', gradeLevel: 7, halfOfId: null, replacesSubjectId: null },
        { id: 'next-7a', academicYearId: 'y2', name: '7A', kind: 'CLASS', gradeLevel: 7, halfOfId: null, replacesSubjectId: null },
      ],
      academicYear: [
        { id: 'y1', startDate: new Date('2026-08-17'), isActive: true, predecessorId: null },
        { id: 'y2', startDate: new Date('2027-08-16'), isActive: false, predecessorId: 'y1' },
      ],
    };
    const tx = new Proxy(
      {},
      {
        get: (_target, model: string) => ({
          findMany: jest.fn().mockResolvedValue(rows[model] ?? []),
          findFirst: jest.fn().mockResolvedValue(model === 'academicYear' ? { id: 'y1' } : null),
        }),
      },
    ) as unknown as PrismaClient;
    const lists = await readLists(tx, 's1');
    const csv = listFiles(lists, new Set(), []).find((file) => file.path.endsWith('elever.csv'))!.content.split(/\r?\n/);
    expect(csv.find((line) => line.includes('now@example.invalid'))).toContain('7A');
    expect(csv.find((line) => line.includes('next@example.invalid'))).not.toContain('7A');
  });
});
