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

  // The policy answers for every child of the caller, so the split between a guardian's two children is this query's.
  it('asks for the tasks of this child’s groups alone, not a sibling’s', async () => {
    await ids();
    expect(tx.comingTask.findMany.mock.calls[0]![0]).toMatchObject({ where: { studentGroupId: { in: [CLASS] } } });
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

  // One child's view must not carry what another of the caller's children may read: the database answers for all of them.
  const examRow = (examId: string, studentGroupId: string, subjectId: string) => ({
    examId,
    studentGroupId,
    subjectId,
    name: examId,
    date: '2026-10-28',
    start: '08:00',
    end: '09:00',
  });
  const answerExams = (rows: ReturnType<typeof examRow>[]) => {
    const base = tx.$queryRaw as jest.Mock;
    const answer = base.getMockImplementation()!;
    base.mockImplementation((statement: unknown) => {
      const sql = sqlOf(statement);
      return sql.includes('app.coming_exams') ? Promise.resolve(rows) : answer(statement);
    });
  };

  it('lists only the exams of this child’s groups, not a sibling’s', async () => {
    tx.comingTask.findMany.mockResolvedValue([]);
    answerExams([examRow('e-own', CLASS, MATHS), examRow('e-sibling', 'abababab-abab-4bab-8bab-abababababab', MATHS)]);
    await expect(ids()).resolves.toEqual(['e-own']);
  });

  it('does not show a replaced pupil the class’s laid exam in that subject', async () => {
    tx.comingTask.findMany.mockResolvedValue([]);
    tx.studentGroupMember.findMany.mockResolvedValue([{ studentGroupId: SVA }]);
    tx.studentGroup.findMany.mockResolvedValue([
      { id: CLASS, replacesSubjectId: null, academicYearId: YEAR, kind: 'CLASS', halfOfId: null },
      { id: SVA, replacesSubjectId: SWEDISH, academicYearId: YEAR, kind: 'TEACHING_GROUP', halfOfId: null },
    ]);
    answerExams([examRow('e-sv', CLASS, SWEDISH), examRow('e-ma', CLASS, MATHS)]);
    await expect(ids()).resolves.toEqual(['e-ma']);
  });

  it('lists homework only of a lesson that is this child’s', async () => {
    tx.comingTask.findMany.mockResolvedValue([]);
    const log = (calendarLessonId: string) => ({
      calendarLessonId,
      homework: calendarLessonId,
      homeworkDueDate: new Date('2026-10-28T00:00:00.000Z'),
      calendarLesson: { date: new Date('2026-10-22T00:00:00.000Z') },
    });
    tx.lessonLog.findMany.mockResolvedValue([log('l-own'), log('l-other')]);
    tx.studentEnrollment.findMany.mockResolvedValue([{ validFrom: new Date('2026-08-17T00:00:00.000Z'), validTo: null }]);
    tx.calendarLesson.findMany.mockResolvedValue([
      {
        id: 'l-own',
        date: new Date('2026-10-22T00:00:00.000Z'),
        startsAt: new Date('2026-10-22T06:00:00.000Z'),
        endsAt: new Date('2026-10-22T07:00:00.000Z'),
        status: 'SCHEDULED',
        subjectId: MATHS,
        studentGroupId: CLASS,
        subject: { name: 'Matematik', color: null },
        room: null,
        extraGroups: [],
        participants: [],
      },
    ]);
    await expect(ids()).resolves.toEqual(['l-own']);
  });
});
