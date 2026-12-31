import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { COMING_RANGE_INVALID, STUDENT_NOT_FOUND } from '../common/problems';
import type { PrismaService } from '../database/prisma.service';
import { FamilyComingService } from './family-coming.service';

const CHILD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SIBLING = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CLASS = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SVA = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const SWEDISH = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const MATHS = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const YEAR = '99999999-9999-4999-8999-999999999999';
const TODAY = '2026-10-21';

const guardian = testUser({ role: 'GUARDIAN' as never, channel: 'WEB' });
const pupil = testUser({ role: 'STUDENT' as never, userId: CHILD, channel: 'APP' });

const task = (id: string, subjectId: string, subject: string) => ({
  id,
  kind: 'EXAM',
  title: `Prov i ${subject}`,
  details: null,
  dueDate: new Date('2026-10-28T00:00:00.000Z'),
  cancelledAt: null,
  subjectId,
  studentGroupId: CLASS,
  academicYearId: YEAR,
  subject: { name: subject, color: null },
});

const sqlOf = (statement: unknown) =>
  (Array.isArray(statement) ? (statement as string[]) : ((statement as { strings?: string[] }).strings ?? [])).join('?');

describe('FamilyComingService', () => {
  let tx: TxMock;
  let service: FamilyComingService;
  let adults: string[];

  beforeEach(() => {
    tx = createTxMock();
    service = new FamilyComingService(createPrismaMock(tx) as unknown as PrismaService);
    adults = [];
    tx.$queryRaw = jest.fn((statement: unknown) => {
      const sql = sqlOf(statement);
      if (sql.includes('app.school_today()')) return Promise.resolve([{ today: TODAY }]);
      if (sql.includes('app.current_guardian_adult_child_ids()')) return Promise.resolve([{ ids: adults }]);
      return Promise.resolve([]);
    });
    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    tx.user.findFirst.mockResolvedValue({ id: CHILD, firstName: 'Kim', studentGroupId: CLASS });
    tx.comingTask.findMany.mockResolvedValue([task('t-sv', SWEDISH, 'Svenska'), task('t-ma', MATHS, 'Matematik')]);
  });

  const ids = async (user = guardian) => (await service.coming({ studentId: CHILD }, user)).items.map((item) => item.id);

  it('lists a child’s tasks, reaches eight weeks and records the read', async () => {
    const answer = await service.coming({ studentId: CHILD }, guardian);
    expect(answer).toMatchObject({ student: { id: CHILD, firstName: 'Kim' }, today: TODAY, from: TODAY, to: '2026-12-15', ofAge: false });
    expect(answer.items.map((item) => item.id)).toEqual(['t-ma', 't-sv']);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('answers a guardian of a pupil of age nothing but that, and reads and records nothing', async () => {
    adults = [CHILD];
    await expect(service.coming({ studentId: CHILD }, guardian)).resolves.toMatchObject({ ofAge: true, items: [] });
    expect(tx.comingTask.findMany).not.toHaveBeenCalled();
    expect(tx.lessonLog.findMany).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('lists the minor’s when the sibling of age is in the same class', async () => {
    adults = [SIBLING];
    await expect(ids()).resolves.toEqual(['t-ma', 't-sv']);
  });

  it('does not show a replaced pupil the class’s work in that subject', async () => {
    tx.studentGroupMember.findMany.mockResolvedValue([{ studentGroupId: SVA }]);
    tx.studentGroup.findMany.mockResolvedValue([
      { id: CLASS, replacesSubjectId: null, academicYearId: YEAR, kind: 'CLASS', halfOfId: null },
      { id: SVA, replacesSubjectId: SWEDISH, academicYearId: YEAR, kind: 'TEACHING_GROUP', halfOfId: null },
    ]);
    await expect(ids()).resolves.toEqual(['t-ma']);
  });

  it('refuses a pupil who asks about another before anything is read', async () => {
    await expect(service.coming({ studentId: SIBLING }, pupil)).rejects.toMatchObject({ response: { code: STUDENT_NOT_FOUND } });
    expect(tx.user.findFirst).not.toHaveBeenCalled();
  });

  it('looks forward only, and at most 366 days', async () => {
    await expect(service.coming({ studentId: CHILD, from: '2020-01-01' }, pupil)).resolves.toMatchObject({ from: TODAY });
    await expect(service.coming({ studentId: CHILD, to: '2027-10-22' }, pupil)).rejects.toMatchObject({
      response: { code: COMING_RANGE_INVALID },
    });
  });
});
