import type { PrismaClient } from '@prisma/client';
import { publishedTemplates } from '../publication/published-templates';
import { publishModeOf } from '../publication/publish-mode';
import { rowsAwaitingPublication } from './teacher-handover.published';

jest.mock('../publication/publish-mode', () => ({ publishModeOf: jest.fn() }));
jest.mock('../publication/published-templates', () => ({ publishedTemplates: jest.fn() }));

const school = { schoolId: 'school', academicYearId: 'year' };
const tx = {} as PrismaClient;
const row = (id: string, role: 'LEAD' | 'ASSISTANT' = 'LEAD') => ({ id, date: new Date('2027-01-12T00:00:00.000Z'), masterLessonId: `of-${id}`, teachers: [{ teacherId: 'from', role }] });

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(publishModeOf).mockResolvedValue('DRAFT' as never);
});

describe('the rows the next publication moves the leaving teacher off', () => {
  it('are those whose published lesson, on the row’s own date, gives them the place they hold', async () => {
    jest.mocked(publishedTemplates).mockResolvedValue(
      new Map([
        ['led', { teacherId: 'from', coTeacherId: null }],
        ['beside', { teacherId: 'x', coTeacherId: 'from' }],
        ['anothers', { teacherId: 'x', coTeacherId: null }],
        ['unpublished', null],
      ]) as never,
    );
    const rows = [row('led'), row('beside', 'ASSISTANT'), row('anothers'), row('unpublished')];
    expect([...(await rowsAwaitingPublication(tx, school, 'from', rows))]).toEqual(['led', 'beside']);
    expect(publishedTemplates).toHaveBeenCalledWith(tx, 'school', 'year', rows);
  });

  it('are none in Direkt, where the grundschema is what is published, and nothing is read for no rows', async () => {
    jest.mocked(publishModeOf).mockResolvedValue('DIRECT' as never);
    expect((await rowsAwaitingPublication(tx, school, 'from', [row('led')])).size).toBe(0);
    jest.mocked(publishModeOf).mockClear();
    expect((await rowsAwaitingPublication(tx, school, 'from', [])).size).toBe(0);
    expect(publishModeOf).not.toHaveBeenCalled();
    expect(publishedTemplates).not.toHaveBeenCalled();
  });
});
