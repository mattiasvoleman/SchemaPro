import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import {
  COMING_DATE_OUTSIDE_YEAR,
  COMING_DATE_PAST,
  COMING_DELETE_TOO_LATE,
  COMING_RANGE_INVALID,
  COMING_TASK_NOT_YOURS,
  COMING_TASK_STALE,
} from '../common/problems';
import type { PrismaService } from '../database/prisma.service';
import { ComingService } from './coming.service';

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const TASK = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GROUP = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SUBJECT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const YEAR = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const TODAY = '2026-10-21';

const admin = testUser({ channel: 'WEB' });
const teacher = testUser({ role: 'TEACHER' as never, channel: 'WEB' });

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

const row = (over: Record<string, unknown> = {}) => ({
  id: TASK,
  academicYearId: YEAR,
  studentGroupId: GROUP,
  subjectId: SUBJECT,
  kind: 'EXAM',
  title: 'Bråk',
  details: null,
  dueDate: day('2026-10-28'),
  cancelledAt: null,
  createdAt: new Date('2026-10-21T07:00:00.000Z'),
  updatedAt: new Date('2026-10-21T07:00:00.000Z'),
  updatedBy: null,
  ...over,
});

/** The SQL of a raw statement: a tagged template's strings, or a Prisma.sql's. */
const sqlOf = (statement: unknown) =>
  (Array.isArray(statement) ? (statement as string[]) : ((statement as { strings?: string[] }).strings ?? [])).join('?');

describe('ComingService', () => {
  let tx: TxMock;
  let service: ComingService;
  let teaches: boolean;

  beforeEach(() => {
    tx = createTxMock();
    service = new ComingService(createPrismaMock(tx) as unknown as PrismaService);
    teaches = true;
    tx.$queryRaw = jest.fn((statement: unknown) => {
      const sql = sqlOf(statement);
      if (sql.includes('app.school_today()')) return Promise.resolve([{ today: TODAY }]);
      if (sql.includes('app.coming_pairs_written(')) {
        // The groups first and the subjects beside them, as the function takes them.
        const [groups, subjects] = (statement as { values: string[][] }).values;
        return Promise.resolve(teaches && groups!.includes(GROUP) && subjects!.includes(SUBJECT) ? [{ groupId: GROUP, subjectId: SUBJECT }] : []);
      }
      return Promise.resolve([]);
    });
    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    tx.studentGroup.findFirst.mockResolvedValue({ academicYearId: YEAR });
    tx.subject.findFirst.mockResolvedValue({ id: SUBJECT });
    tx.academicYear.findFirst.mockResolvedValue({ startDate: day('2026-08-17'), endDate: day('2027-06-11') });
    tx.comingTask.findFirst.mockResolvedValue(row());
    tx.comingTask.create.mockResolvedValue(row());
    tx.comingTask.update.mockResolvedValue(row());
  });

  const create = (dueDate: string, user = admin) =>
    service.create({ groupId: GROUP, subjectId: SUBJECT, kind: 'EXAM', title: 'Bråk', dueDate } as never, user);

  describe('the date of a task', () => {
    it('lies within the group’s läsår', async () => {
      await expect(create('2027-06-12')).rejects.toMatchObject({
        response: { code: COMING_DATE_OUTSIDE_YEAR, params: { start: '2026-08-17', end: '2027-06-11' } },
      });
      expect(tx.comingTask.create).not.toHaveBeenCalled();
    });

    it('is not before today', async () => {
      await expect(create('2026-10-20')).rejects.toMatchObject({ response: { code: COMING_DATE_PAST, params: { today: TODAY } } });
      expect(tx.comingTask.create).not.toHaveBeenCalled();
    });

    it('may be today', async () => {
      await create(TODAY);
      expect(tx.comingTask.create).toHaveBeenCalled();
    });

    it('is asked about when the task is moved, and not when a past task only gets a new title', async () => {
      tx.comingTask.findFirst.mockResolvedValue(row({ dueDate: day('2026-10-14') }));
      await service.update(TASK, { title: 'Bråk och procent', dueDate: '2026-10-14' } as never, admin);
      expect(tx.comingTask.update).toHaveBeenCalledTimes(1);
      await expect(service.update(TASK, { dueDate: '2026-10-15' } as never, admin)).rejects.toMatchObject({
        response: { code: COMING_DATE_PAST },
      });
      expect(tx.comingTask.update).toHaveBeenCalledTimes(1);
    });
  });

  describe('removing', () => {
    it.each([
      ['the same school day', '2026-10-20T22:30:00.000Z', true],
      ['the day before, on the school’s clock', '2026-10-20T21:30:00.000Z', false],
    ])('a task made %s', async (_label, made, removed) => {
      tx.comingTask.findFirst.mockResolvedValue(row({ createdAt: new Date(made) }));
      const answer = service.remove(TASK, admin);
      if (removed) await expect(answer).resolves.toBeUndefined();
      else await expect(answer).rejects.toMatchObject({ response: { code: COMING_DELETE_TOO_LATE } });
      expect(tx.comingTask.delete).toHaveBeenCalledTimes(removed ? 1 : 0);
    });
  });

  it('names the exams already laid for the group or its class in the subject that day, and no other', async () => {
    const CLASS = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const exam = (examId: string, studentGroupId: string, subjectId: string, name: string) =>
      ({ examId, studentGroupId, subjectId, name, date: '2026-10-28', start: '08:00', end: '09:00' });
    const answer = tx.$queryRaw as jest.Mock;
    const before = answer.getMockImplementation()!;
    answer.mockImplementation((statement: unknown) =>
      sqlOf(statement).includes('app.coming_exams')
        ? Promise.resolve([
            exam('e1', CLASS, SUBJECT, 'Prov för klassen'),
            exam('e2', CLASS, 'ffffffff-ffff-4fff-8fff-ffffffffffff', 'Annat ämne'),
            exam('e3', '99999999-9999-4999-8999-999999999999', SUBJECT, 'Annan grupp'),
          ])
        : before(statement),
    );
    // The group is a half of CLASS.
    tx.studentGroup.findFirst.mockResolvedValue({ academicYearId: YEAR, halfOfId: CLASS });
    tx.studentGroup.findMany.mockResolvedValue([{ id: GROUP }, { id: CLASS }]);
    await expect(service.advise({ groupId: GROUP, subjectId: SUBJECT, date: '2026-10-28' } as never, admin)).resolves.toMatchObject({
      plannedExams: [{ name: 'Prov för klassen', start: '08:00', end: '09:00' }],
    });
  });

  describe('whose lessons and exams a group’s pupils sit', () => {
    const CLASS = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const HALF = '11111111-1111-4111-8111-111111111111';
    const SISTER = '22222222-2222-4222-8222-222222222222';
    const groups = [
      { id: CLASS, halfOfId: null },
      { id: HALF, halfOfId: CLASS },
      { id: SISTER, halfOfId: CLASS },
    ];

    beforeEach(() => {
      const answer = tx.$queryRaw as jest.Mock;
      const before = answer.getMockImplementation()!;
      answer.mockImplementation((statement: unknown) =>
        sqlOf(statement).includes('app.coming_exams')
          ? Promise.resolve(
              groups.map((group, index) => ({ examId: `e${index}`, studentGroupId: group.id, subjectId: SUBJECT, name: ['Klassen', 'Halvan', 'Systern'][index], date: '2026-10-28', start: '08:00', end: '09:00' })),
            )
          : before(statement),
      );
      // The groups table, answering the query as asked: what the service leaves out of its OR is not found.
      tx.studentGroup.findFirst.mockImplementation(({ where }: { where: { id: string } }) => {
        const group = groups.find((one) => one.id === where.id);
        return Promise.resolve(group ? { academicYearId: YEAR, ...group } : null);
      });
      tx.studentGroup.findMany.mockImplementation(({ where }: { where: { OR?: { id?: string; halfOfId?: string }[]; id?: { in: string[] } } }) =>
        Promise.resolve(
          groups.filter((group) =>
            where.OR ? where.OR.some((term) => (term.id !== undefined ? group.id === term.id : group.halfOfId === term.halfOfId)) : (where.id?.in.includes(group.id) ?? false),
          ),
        ),
      );
    });

    const exams = async (groupId: string) => (await service.advise({ groupId, subjectId: SUBJECT, date: '2026-10-28' } as never, admin)).plannedExams.map((exam) => exam.name).sort();

    it('is a class’s own and its halves’', async () => {
      await expect(exams(CLASS)).resolves.toEqual(['Halvan', 'Klassen', 'Systern']);
    });

    it('is a half’s own and its class’s, and not the other half’s', async () => {
      await expect(exams(HALF)).resolves.toEqual(['Halvan', 'Klassen']);
    });
  });

  it('says before anything is saved whether the caller may write the group and subject', async () => {
    const ask = { groupId: GROUP, subjectId: SUBJECT, date: '2026-10-28' } as never;
    tx.studentGroup.findFirst.mockResolvedValue({ academicYearId: YEAR, halfOfId: null });
    tx.studentGroup.findMany.mockResolvedValue([{ id: GROUP }]);
    await expect(service.advise(ask, teacher)).resolves.toMatchObject({ mayWrite: true });
    teaches = false;
    await expect(service.advise(ask, teacher)).resolves.toMatchObject({ mayWrite: false });
  });

  it('refuses a change to a task someone else changed since the form read it', async () => {
    await expect(service.update(TASK, { title: 'Ny', basis: '2026-10-21T06:00:00.000Z' } as never, admin)).rejects.toMatchObject({
      response: { code: COMING_TASK_STALE },
    });
    expect(tx.comingTask.update).not.toHaveBeenCalled();
    await service.update(TASK, { title: 'Ny', basis: '2026-10-21T07:00:00.000Z' } as never, admin);
    expect(tx.comingTask.update).toHaveBeenCalledTimes(1);
  });

  it('marks a task editable for an administrator who writes DRIFT, and not for a läsare, whom the database is asked about', async () => {
    teaches = false;
    tx.comingTask.findMany.mockResolvedValue([{ ...row(), subject: { name: 'Matematik', color: null }, studentGroup: { name: '7A' } }]);
    const reader = testUser({ adminProfile: 'LASARE' as never, channel: 'WEB' });
    await expect(service.list({} as never, reader)).resolves.toMatchObject({ items: [{ id: TASK, mayEdit: false }] });
    await expect(service.list({} as never, admin)).resolves.toMatchObject({ items: [{ id: TASK, mayEdit: true }] });
  });

  it('refuses a teacher the database does not give the group and subject to', async () => {
    teaches = false;
    await expect(create('2026-10-28', teacher)).rejects.toMatchObject({ response: { code: COMING_TASK_NOT_YOURS } });
    expect(tx.comingTask.create).not.toHaveBeenCalled();
  });

  it('says in the list which tasks may still be removed: the caller’s own to change, made today', async () => {
    const listed = (createdAt: string) => ({ ...row({ createdAt: new Date(createdAt) }), subject: { name: 'Matematik', color: null }, studentGroup: { name: '7A' } });
    tx.comingTask.findMany.mockResolvedValue([listed('2026-10-20T22:30:00.000Z'), { ...listed('2026-10-20T21:30:00.000Z'), id: 'older' }]);
    const may = async (user: typeof admin) => (await service.list({} as never, user)).items.map((item) => [item.id, item.mayEdit, item.mayRemove]);
    await expect(may(admin)).resolves.toEqual([
      [TASK, true, true],
      ['older', true, false],
    ]);
    teaches = false;
    await expect(may(teacher)).resolves.toEqual([
      [TASK, false, false],
      ['older', false, false],
    ]);
  });

  it('reads for the huvudman’s reader, who has no user id, and writes nothing for them', async () => {
    const reader = testUser({ userId: undefined, adminProfile: 'LASARE' as never, channel: 'WEB' });
    teaches = false;
    tx.comingTask.findMany.mockResolvedValue([]);
    tx.studentGroup.findMany.mockResolvedValue([]);
    await expect(service.list({} as never, reader)).resolves.toMatchObject({ today: TODAY, items: [] });
    await expect(service.advise({ groupId: GROUP, subjectId: SUBJECT, date: TODAY } as never, reader)).resolves.toMatchObject({ noLesson: false });
    await expect(create(TODAY, reader)).rejects.toMatchObject({ status: 403 });
    expect(tx.comingTask.create).not.toHaveBeenCalled();
  });

  it('answers at most 366 days at a time', async () => {
    await expect(service.list({ from: '2026-08-17', to: '2027-08-18' } as never, admin)).rejects.toMatchObject({
      response: { code: COMING_RANGE_INVALID },
    });
    expect(tx.comingTask.findMany).not.toHaveBeenCalled();
    expect(SCHOOL).toBe(admin.schoolId);
  });
});
