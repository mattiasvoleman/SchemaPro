import type { PrismaClient } from '@prisma/client';
import { rowsToBeAdopted } from '../publication/draft-publish';
import { publishedTemplates } from '../publication/published-templates';
import { publishModeOf } from '../publication/publish-mode';
import { rowsAwaitingPublication } from './teacher-handover.published';

jest.mock('../publication/draft-publish', () => ({ rowsToBeAdopted: jest.fn() }));
jest.mock('../publication/publish-mode', () => ({ publishModeOf: jest.fn() }));
jest.mock('../publication/published-templates', () => ({ publishedTemplates: jest.fn() }));

const school = { schoolId: 'school', academicYearId: 'year' };
const findMany = jest.fn();
const tx = { masterLesson: { findMany } } as unknown as PrismaClient;
const row = (id: string, role: 'LEAD' | 'ASSISTANT' = 'LEAD', status = 'SCHEDULED', date = '2027-01-12') => ({ id, status, subjectId: 's', studentGroupId: 'g', date: new Date(`${date}T00:00:00.000Z`), masterLessonId: `of-${id}` as string | null, teachers: [{ teacherId: 'from', role }] });

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(publishModeOf).mockResolvedValue('DRAFT' as never);
  jest.mocked(rowsToBeAdopted).mockResolvedValue(new Set());
  // The draft gives the lessons to somebody else.
  findMany.mockResolvedValue(['of-led', 'of-beside'].map((id) => ({ id, subjectId: 's', studentGroupId: 'g', teacherId: 'y', coTeacherId: null })));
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
    const rows = [row('led'), row('beside', 'ASSISTANT', 'SCHEDULED', '2027-03-02'), row('anothers'), row('unpublished')];
    expect([...(await rowsAwaitingPublication(tx, school, 'from', rows))]).toEqual(['led', 'beside']);
    expect(publishedTemplates).toHaveBeenCalledWith(tx, 'school', 'year', rows);
  });

  it('are not a cancelled pass of a removed lesson that the publication would not adopt, nor a held day whose co-teacher the lesson drops and keeps its lead', async () => {
    jest.mocked(publishedTemplates).mockResolvedValue(
      new Map([
        ['open', { teacherId: 'from', coTeacherId: null }],
        ['called-off', { teacherId: 'from', coTeacherId: null }],
        ['adopted', { teacherId: 'from', coTeacherId: null }],
        ['held', { teacherId: 'y', coTeacherId: 'from' }],
      ]) as never,
    );
    jest.mocked(rowsToBeAdopted).mockResolvedValue(new Set(['adopted']));
    findMany.mockResolvedValue([{ id: 'of-held', teacherId: 'y', coTeacherId: null }]);
    const gone = (id: string, status: string) => ({ ...row(id, 'LEAD', status), masterLessonId: null });
    const rows = [gone('open', 'SCHEDULED'), gone('called-off', 'CANCELLED'), gone('adopted', 'CANCELLED'), row('held', 'ASSISTANT')];
    expect([...(await rowsAwaitingPublication(tx, school, 'from', rows))]).toEqual(['open', 'adopted']);
    // The publication is asked of the cancelled passes of removed lessons only.
    expect(rowsToBeAdopted).toHaveBeenCalledWith(tx, school, ['called-off', 'adopted']);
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
