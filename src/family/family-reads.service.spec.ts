import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import { Role } from '../auth/enums/role.enum';
import type { PrismaService } from '../database/prisma.service';
import { ABSENCE_REPORTS_DAY_LIMIT, FAMILY_READ_LIMIT, FamilyReadsService } from './family-reads.service';

const GUARDIAN_ID = '44444444-4444-4444-8444-444444444444';
const CHILD_A = '55555555-5555-4555-8555-555555555555';
const CHILD_B = '56565656-5656-4565-8565-565656565656';
const OTHER_GUARDIAN = '57575757-5757-4575-8575-575757575757';
const SCHOOL_ID = '99999999-9999-4999-8999-999999999999';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
/** 10:00 in Stockholm: UTC and the school agree on the day. */
const NOW = new Date('2026-10-14T08:00:00.000Z');

describe('FamilyReadsService', () => {
  let tx: TxMock;
  let prisma: PrismaMock;
  let service: FamilyReadsService;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    service = new FamilyReadsService(prisma as unknown as PrismaService);
    arrangeSchool();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const guardian = () => testUser({ role: Role.GUARDIAN, userId: GUARDIAN_ID, channel: 'APP' });

  /** The school, found by its id, in the given zone; any other id is a row RLS does not show. */
  const arrangeSchool = (timezone = 'Europe/Stockholm') =>
    tx.school.findUnique.mockImplementation(({ where }: { where?: { id?: string } }) =>
      Promise.resolve(where?.id === SCHOOL_ID ? { timezone } : null),
    );

  describe('children', () => {
    it('lists the guardian\'s own links, names only, and records them as PEOPLE in the read\'s transaction', async () => {
      tx.guardianStudent.findMany.mockResolvedValue([
        { id: 'l1', schoolId: SCHOOL_ID, student: { id: CHILD_A, firstName: 'Alva', lastName: 'Ek', isActive: true, studentGroupId: 'g1', studentGroup: { name: '7B', kind: 'CLASS' } } },
        { id: 'l2', schoolId: SCHOOL_ID, student: { id: CHILD_B, firstName: 'Bo', lastName: 'Ek', isActive: false, studentGroupId: null, studentGroup: null } },
      ]);
      // Which of them are of age is the database's answer (20270402090000), asked once.
      tx.$queryRaw.mockResolvedValue([{ ids: [CHILD_B] }]);
      await expect(service.children(guardian())).resolves.toEqual([
        { linkId: 'l1', id: CHILD_A, firstName: 'Alva', lastName: 'Ek', isActive: true, studentGroupId: 'g1', className: '7B', schoolToday: '2026-10-14', ofAge: false },
        { linkId: 'l2', id: CHILD_B, firstName: 'Bo', lastName: 'Ek', isActive: false, studentGroupId: null, className: null, schoolToday: '2026-10-14', ofAge: true },
      ]);
      // One school, one read of its zone, however many children it has.
      expect(tx.school.findUnique).toHaveBeenCalledTimes(1);
      expect(tx.school.findUnique).toHaveBeenCalledWith({ where: { id: SCHOOL_ID }, select: { timezone: true } });
      const [query] = tx.guardianStudent.findMany.mock.calls[0] as [{ where: unknown; select: { student: { select: object } } }];
      expect(query.where).toEqual({ guardianId: GUARDIAN_ID });
      // No contact details leave for a child.
      expect(Object.keys(query.select.student.select).sort()).toEqual(['firstName', 'id', 'isActive', 'lastName', 'studentGroup', 'studentGroupId']);
      // Of the group, its name, whether it is a class, and the year that says whether it is next year's.
      expect(query.select.student.select).toMatchObject({
        studentGroup: { select: { name: true, kind: true, academicYear: { select: { name: true, isActive: true, startDate: true } } } },
      });
      expect(recordedReads(tx)).toEqual([{ kind: 'PEOPLE', channel: 'APP', ids: [CHILD_A, CHILD_B] }]);
      expect(prisma.withRls).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['with the year, before the first day of a year that is not the active one', false, '2026-10-15', '7B (2027/28)'],
      ['alone, on the first day itself', false, '2026-10-14', '7B'],
      ['alone, in the active year', true, '2026-10-15', '7B'],
    ])('names the class of a child placed ahead %s', async (_case, isActive, startDate, className) => {
      // The school's today is 2026-10-14.
      tx.guardianStudent.findMany.mockResolvedValue([
        {
          id: 'l1',
          schoolId: SCHOOL_ID,
          student: {
            id: CHILD_A, firstName: 'Alva', lastName: 'Ek', isActive: true, studentGroupId: 'g1',
            studentGroup: { name: '7B', kind: 'CLASS', academicYear: { name: '2027/28', isActive, startDate: new Date(`${startDate}T00:00:00.000Z`) } },
          },
        },
      ]);
      const [child] = await service.children(guardian());
      expect(child).toMatchObject({ className, schoolToday: '2026-10-14' });
    });

    it('names no class for a child who has left, also where the class is read because a sibling is in it', async () => {
      tx.guardianStudent.findMany.mockResolvedValue([
        { id: 'l1', schoolId: SCHOOL_ID, student: { id: CHILD_A, firstName: 'Alva', lastName: 'Ek', isActive: false, studentGroupId: 'g1', studentGroup: { name: '7B', kind: 'CLASS' } } },
      ]);
      const [child] = await service.children(guardian());
      expect(child!.className).toBeNull();
    });

    it('names no class where the group a pupil stands in is a teaching group', async () => {
      tx.guardianStudent.findMany.mockResolvedValue([
        { id: 'l1', schoolId: SCHOOL_ID, student: { id: CHILD_A, firstName: 'Alva', lastName: 'Ek', isActive: true, studentGroupId: 'g2', studentGroup: { name: 'Ma 7', kind: 'TEACHING_GROUP' } } },
      ]);
      const [child] = await service.children(guardian());
      expect(child!.className).toBeNull();
      expect(child).not.toHaveProperty('studentGroup');
    });

    it('records nothing for a guardian with no linked child', async () => {
      await expect(service.children(guardian())).resolves.toEqual([]);
      expect(recordedReads(tx)).toEqual([]);
    });
  });

  describe('absenceReports', () => {
    it('answers PostgREST\'s shape (a bare date, wall clocks to the second) and records ABSENCE_REPORTS', async () => {
      tx.absenceReport.findMany.mockResolvedValue([
        {
          id: 'r1', schoolId: SCHOOL_ID, studentId: CHILD_A, reportedById: GUARDIAN_ID, date: new Date('2026-10-14T00:00:00.000Z'),
          startTime: new Date('1970-01-01T08:30:00.000Z'), endTime: new Date('1970-01-01T11:00:05.000Z'),
          type: 'APPOINTMENT', note: 'Tandläkare', createdAt: new Date('2026-10-13T06:00:00.000Z'),
        },
        {
          id: 'r2', schoolId: SCHOOL_ID, studentId: CHILD_B, reportedById: OTHER_GUARDIAN, date: new Date('2026-10-13T00:00:00.000Z'),
          startTime: null, endTime: null, type: 'SICK', note: null, createdAt: new Date('2026-10-13T05:00:00.000Z'),
        },
      ]);
      // The school id is read for the school's day and not handed out.
      await expect(service.absenceReports({}, guardian())).resolves.toEqual([
        {
          id: 'r1', studentId: CHILD_A, reportedById: GUARDIAN_ID, date: '2026-10-14', startTime: '08:30:00', endTime: '11:00:05',
          type: 'APPOINTMENT', note: 'Tandläkare', createdAt: '2026-10-13T06:00:00.000Z', removable: true,
        },
        {
          id: 'r2', studentId: CHILD_B, reportedById: OTHER_GUARDIAN, date: '2026-10-13', startTime: null, endTime: null,
          type: 'SICK', note: null, createdAt: '2026-10-13T05:00:00.000Z', removable: false, byOther: true,
        },
      ]);
      const [query] = tx.absenceReport.findMany.mock.calls[0] as [{ where: unknown; take: number; orderBy: unknown }];
      expect(query.where).toEqual({});
      expect(query.take).toBe(FAMILY_READ_LIMIT);
      expect(query.orderBy).toEqual([{ date: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }]);
      expect(recordedReads(tx)).toEqual([{ kind: 'ABSENCE_REPORTS', channel: 'APP', ids: [CHILD_A, CHILD_B] }]);
    });

    it('narrows to one day and one pupil when asked', async () => {
      await service.absenceReports({ date: '2026-10-14', studentId: CHILD_A }, guardian());
      const [query] = tx.absenceReport.findMany.mock.calls[0] as [{ where: unknown }];
      expect(query.where).toEqual({ date: new Date('2026-10-14T00:00:00.000Z'), studentId: CHILD_A });
      expect(recordedReads(tx)).toEqual([]);
    });
  });

  describe('absenceReports, the school’s list of a day', () => {
    const MENTOR = '58585858-5858-4585-8585-585858585858';
    const admin = () => testUser({ schoolId: SCHOOL_ID, channel: 'WEB' });
    const report = (id: string, studentId: string, reportedById: string | null, grantedLeave = false) => ({
      id, schoolId: SCHOOL_ID, studentId, reportedById, date: new Date('2026-10-14T00:00:00.000Z'),
      startTime: null, endTime: null, type: 'SICK', note: null, createdAt: new Date('2026-10-14T05:00:00.000Z'), grantedLeave,
    });
    const person = (id: string, role: string, firstName: string, studentGroup: object | null = null) => ({ id, role, firstName, lastName: 'Ek', studentGroup });

    beforeEach(() => {
      tx.user.findMany.mockResolvedValue([
        person(CHILD_A, 'STUDENT', 'Alva', { name: '7B', academicYear: null }),
        person(CHILD_B, 'STUDENT', 'Bo'),
        person(GUARDIAN_ID, 'GUARDIAN', 'Gun'),
        person(ADMIN_ID, 'SCHOOL_ADMIN', 'Eva'),
        person(MENTOR, 'TEACHER', 'Mo'),
      ]);
      tx.personProtection.findMany.mockResolvedValue([{ userId: CHILD_B }]);
    });

    it('takes a day’s list whole, and any other read as before', async () => {
      await service.absenceReports({ date: '2026-10-14' }, admin());
      await service.absenceReports({}, admin());
      await service.absenceReports({ date: '2026-10-14' }, guardian());
      expect(tx.absenceReport.findMany.mock.calls.map(([query]) => (query as { take: number }).take)).toEqual([ABSENCE_REPORTS_DAY_LIMIT, FAMILY_READ_LIMIT, FAMILY_READ_LIMIT]);
    });

    it('says whom each report is about and who made it, a name of the school’s own staff alone', async () => {
      tx.absenceReport.findMany.mockResolvedValue([
        report('guardian', CHILD_A, GUARDIAN_ID),
        report('office', CHILD_B, ADMIN_ID),
        report('mentor', CHILD_A, MENTOR),
        report('own', CHILD_A, CHILD_A),
        report('leave', CHILD_A, ADMIN_ID, true),
        report('nobody', CHILD_A, null),
      ]);
      const rows = await service.absenceReports({ date: '2026-10-14' }, admin());
      expect(rows.map((row) => [row.id, row.reporter])).toEqual([
        ['guardian', { kind: 'GUARDIAN', name: null }],
        ['office', { kind: 'SCHOOL', name: 'Eva Ek' }],
        ['mentor', { kind: 'SCHOOL', name: 'Mo Ek' }],
        ['own', { kind: 'PUPIL', name: null }],
        ['leave', { kind: 'LEAVE', name: null }],
        ['nobody', { kind: 'UNKNOWN', name: null }],
      ]);
      expect(rows[0]!.pupil).toEqual({ firstName: 'Alva', lastName: 'Ek', className: '7B', protectedIdentity: false });
      expect(rows[1]!.pupil).toEqual({ firstName: 'Bo', lastName: 'Ek', className: null, protectedIdentity: true });
      expect(rows.some((row) => 'byOther' in row)).toBe(false);
    });

    it('reads the people once and logs the list in one statement, however long it is', async () => {
      tx.absenceReport.findMany.mockResolvedValue(Array.from({ length: 300 }, (_, index) => report(`r${index}`, index % 2 === 0 ? CHILD_A : CHILD_B, GUARDIAN_ID)));
      await service.absenceReports({ date: '2026-10-14' }, admin());
      expect(tx.user.findMany).toHaveBeenCalledTimes(1);
      expect((tx.user.findMany.mock.calls[0]![0] as { where: unknown }).where).toEqual({ id: { in: [CHILD_A, GUARDIAN_ID, CHILD_B] } });
      expect(tx.personProtection.findMany).toHaveBeenCalledTimes(1);
      expect(recordedReads(tx).map((read) => read.kind)).toEqual(['ABSENCE_REPORTS']);
    });

    it('says nothing of pupils or reporters to a family', async () => {
      tx.absenceReport.findMany.mockResolvedValue([report('guardian', CHILD_A, GUARDIAN_ID), report('leave', CHILD_A, ADMIN_ID, true), report('office', CHILD_A, ADMIN_ID)]);
      const rows = await service.absenceReports({}, guardian());
      expect(rows.map((row) => [row.id, row.byOther, row.pupil, row.reporter])).toEqual([
        ['guardian', undefined, undefined, undefined],
        // A granted leave says so by itself.
        ['leave', undefined, undefined, undefined],
        ['office', true, undefined, undefined],
      ]);
      expect(tx.user.findMany).not.toHaveBeenCalled();
      expect(tx.personProtection.findMany).not.toHaveBeenCalled();
    });

    it('says nothing of pupils or reporters to a pupil, takes their day as before, and says of a report with no reporter that it is not their own', async () => {
      tx.$queryRaw.mockResolvedValue([{ ofAge: false }]);
      tx.absenceReport.findMany.mockResolvedValue([report('office', CHILD_A, ADMIN_ID), report('nobody', CHILD_A, null), report('own', CHILD_A, CHILD_A)]);
      const rows = await service.absenceReports({ date: '2026-10-14' }, testUser({ schoolId: SCHOOL_ID, role: Role.STUDENT, userId: CHILD_A }));
      expect(rows.map((row) => [row.id, row.byOther, row.pupil, row.reporter])).toEqual([
        ['office', true, undefined, undefined],
        ['nobody', true, undefined, undefined],
        ['own', undefined, undefined, undefined],
      ]);
      expect((tx.absenceReport.findMany.mock.calls[0]![0] as { take: number }).take).toBe(FAMILY_READ_LIMIT);
      expect(tx.user.findMany).not.toHaveBeenCalled();
    });
  });

  /*
   * "Today" for a report or a leave request is the school's day, whatever
   * the reader's device says. At 00:30 in Stockholm UTC is still on
   * yesterday (22:30Z in summer time, 23:30Z in winter time); at 23:30 the
   * two agree. The withdrawal refuses by the same rule the read answers.
   */
  describe.each([
    { at: '00:30 in summer time', now: '2026-08-06T22:30:00.000Z', today: '2026-08-07', yesterday: '2026-08-06' },
    { at: '00:30 in winter time', now: '2026-12-07T23:30:00.000Z', today: '2026-12-08', yesterday: '2026-12-07' },
    { at: '23:30 in summer time', now: '2026-08-07T21:30:00.000Z', today: '2026-08-07', yesterday: '2026-08-06' },
    { at: '23:30 in winter time', now: '2026-12-08T22:30:00.000Z', today: '2026-12-08', yesterday: '2026-12-07' },
  ])('the school\'s day at $at in Stockholm', ({ now, today, yesterday }) => {
    beforeEach(() => {
      jest.setSystemTime(new Date(now));
    });

    const report = (id: string, date: string, reportedById: string) => ({
      id, schoolId: SCHOOL_ID, studentId: CHILD_A, reportedById, date: new Date(`${date}T00:00:00.000Z`),
      startTime: null, endTime: null, type: 'SICK', note: null, createdAt: new Date('2026-08-01T06:00:00.000Z'),
    });

    it('answers a child\'s schoolToday as the school\'s day', async () => {
      tx.guardianStudent.findMany.mockResolvedValue([
        { id: 'l1', schoolId: SCHOOL_ID, student: { id: CHILD_A, firstName: 'Alva', lastName: 'Ek', isActive: true, studentGroupId: null } },
      ]);
      const [child] = await service.children(guardian());
      expect(child!.schoolToday).toBe(today);
    });

    it('marks the reporter\'s report removable from the school\'s today on, never another guardian\'s', async () => {
      tx.absenceReport.findMany.mockResolvedValue([
        report('today', today, GUARDIAN_ID),
        report('yesterday', yesterday, GUARDIAN_ID),
        report('theirs', today, OTHER_GUARDIAN),
      ]);
      const rows = await service.absenceReports({}, guardian());
      expect(rows.map((row) => [row.id, row.removable])).toEqual([
        ['today', true],
        ['yesterday', false],
        ['theirs', false],
      ]);
    });

    it('marks for a pupil of age their own and a guardian\'s current reports, not the school\'s and no granted leave', async () => {
      tx.$queryRaw.mockImplementation((strings: TemplateStringsArray) =>
        Promise.resolve(strings.join('?').includes('current_pupil_guardian_reporter_ids') ? [{ ids: [GUARDIAN_ID] }] : [{ ofAge: true }]),
      );
      tx.absenceReport.findMany.mockResolvedValue([
        report('own', today, CHILD_A),
        report('guardians', today, GUARDIAN_ID),
        { ...report('leave', today, GUARDIAN_ID), grantedLeave: true },
        report('schools', today, ADMIN_ID),
        report('past', yesterday, GUARDIAN_ID),
      ]);
      const rows = await service.absenceReports({}, testUser({ role: Role.STUDENT, userId: CHILD_A }));
      expect(rows.map((row) => [row.id, row.removable])).toEqual([
        ['own', true],
        ['guardians', true],
        ['leave', false],
        ['schools', false],
        ['past', false],
      ]);
      // Asked once for the page, and the leave mark is not handed out.
      expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
      expect(rows.some((row) => 'grantedLeave' in row)).toBe(false);
    });

    it('marks any of the school\'s current reports removable for the administrator, and no past one', async () => {
      tx.absenceReport.findMany.mockResolvedValue([report('theirs', today, OTHER_GUARDIAN), report('past', yesterday, OTHER_GUARDIAN)]);
      const rows = await service.absenceReports({}, testUser({ role: Role.SCHOOL_ADMIN, userId: ADMIN_ID }));
      expect(rows.map((row) => [row.id, row.removable])).toEqual([
        ['theirs', true],
        ['past', false],
      ]);
    });
  });

  it('takes each report\'s day from its own school, and a school RLS hides is Stockholm\'s', async () => {
    // 00:30 in Stockholm is 22:30 the day before in Reykjavík.
    jest.setSystemTime(new Date('2026-08-06T22:30:00.000Z'));
    arrangeSchool('Atlantic/Reykjavik');
    const HIDDEN_SCHOOL = '98989898-9898-4989-8989-989898989898';
    tx.absenceReport.findMany.mockResolvedValue([
      { id: 'here', schoolId: SCHOOL_ID, studentId: CHILD_A, reportedById: GUARDIAN_ID, date: new Date('2026-08-06T00:00:00.000Z'),
        startTime: null, endTime: null, type: 'SICK', note: null, createdAt: new Date('2026-08-01T06:00:00.000Z') },
      { id: 'hidden', schoolId: HIDDEN_SCHOOL, studentId: CHILD_B, reportedById: GUARDIAN_ID, date: new Date('2026-08-06T00:00:00.000Z'),
        startTime: null, endTime: null, type: 'SICK', note: null, createdAt: new Date('2026-08-01T06:00:00.000Z') },
    ]);
    const rows = await service.absenceReports({}, guardian());
    expect(rows.map((row) => [row.id, row.removable])).toEqual([
      ['here', true],
      ['hidden', false],
    ]);
  });

  describe('guardianLinks', () => {
    it('records the pupil and their guardians as GUARDIANS', async () => {
      tx.guardianStudent.findMany.mockResolvedValue([
        { id: 'l1', guardianId: GUARDIAN_ID, guardian: { id: GUARDIAN_ID, firstName: 'Gun', lastName: 'Ek', email: 'gun@example.test' } },
        { id: 'l2', guardianId: OTHER_GUARDIAN, guardian: { id: OTHER_GUARDIAN, firstName: 'Gert', lastName: 'Ek', email: 'gert@example.test' } },
      ]);
      const admin = testUser({ channel: 'WEB' });
      await expect(service.guardianLinks({ studentId: CHILD_A }, admin)).resolves.toHaveLength(2);
      const [query] = tx.guardianStudent.findMany.mock.calls[0] as [{ where: unknown }];
      expect(query.where).toEqual({ studentId: CHILD_A });
      expect(recordedReads(tx)).toEqual([{ kind: 'GUARDIANS', channel: 'WEB', ids: [CHILD_A, GUARDIAN_ID, OTHER_GUARDIAN] }]);
    });

    it('records nothing when the pupil has no guardian: the read named nobody but the pupil\'s id, which the caller sent', async () => {
      await expect(service.guardianLinks({ studentId: CHILD_A }, testUser())).resolves.toEqual([]);
      expect(recordedReads(tx)).toEqual([]);
    });
  });

  describe('siblings', () => {
    const admin = () => testUser({ role: Role.SCHOOL_ADMIN, userId: ADMIN_ID, schoolId: SCHOOL_ID, channel: 'WEB' });
    const pupil = (id: string, firstName: string, over: Record<string, unknown> = {}) => ({
      id, firstName, lastName: 'Ek', adultDate: null, studentGroup: { name: '3B', kind: 'CLASS' }, ...over,
    });
    const link = (student: ReturnType<typeof pupil>, guardianId = GUARDIAN_ID) => ({ guardianId, student });
    const arrange = (own: string[], shared: ReturnType<typeof link>[], marked: string[] = [], adultFrom: string | null = null) => {
      tx.user.findFirst.mockResolvedValue({ adultDate: adultFrom ? { adultFrom: new Date(`${adultFrom}T00:00:00.000Z`) } : null });
      const names: Record<string, { firstName: string; lastName: string }> = { [GUARDIAN_ID]: { firstName: 'Petra', lastName: 'Ek' }, [OTHER_GUARDIAN]: { firstName: 'Anna', lastName: 'Ek' } };
      tx.guardianStudent.findMany.mockResolvedValueOnce(own.map((guardianId) => ({ guardianId, guardian: names[guardianId] }))).mockResolvedValueOnce(shared);
      tx.personProtection.findMany.mockResolvedValue(marked.map((userId) => ({ userId })));
    };

    it('names the other active pupils of the pupil’s active guardians, once each, by first name, with the guardians each shares, and records the read as guardians', async () => {
      const bo = pupil(CHILD_B, 'Bo');
      arrange([GUARDIAN_ID, OTHER_GUARDIAN], [link(pupil('s-2', 'Örjan', { studentGroup: null })), link(bo), link(bo, OTHER_GUARDIAN)]);
      await expect(service.siblings({ studentId: CHILD_A }, admin())).resolves.toEqual({
        siblings: [
          { id: CHILD_B, firstName: 'Bo', lastName: 'Ek', className: '3B', guardians: ['Anna Ek', 'Petra Ek'] },
          { id: 's-2', firstName: 'Örjan', lastName: 'Ek', className: null, guardians: ['Petra Ek'] },
        ],
      });
      expect(tx.user.findFirst).toHaveBeenCalledWith({ where: { id: CHILD_A, schoolId: SCHOOL_ID, role: 'STUDENT', isActive: true }, select: { adultDate: { select: { adultFrom: true } } } });
      const [own, shared] = tx.guardianStudent.findMany.mock.calls.map((call) => (call[0] as { where: unknown }).where);
      expect(own).toEqual({ schoolId: SCHOOL_ID, studentId: CHILD_A, guardian: { isActive: true } });
      expect(shared).toEqual({ schoolId: SCHOOL_ID, guardianId: { in: [GUARDIAN_ID, OTHER_GUARDIAN] }, studentId: { not: CHILD_A }, student: { isActive: true, role: 'STUDENT' } });
      expect(recordedReads(tx)).toEqual([{ kind: 'GUARDIANS', channel: 'WEB', ids: [CHILD_A, CHILD_B, 's-2', GUARDIAN_ID, OTHER_GUARDIAN] }]);
    });

    it('never names a pupil with a protected identity, nor records one', async () => {
      arrange([GUARDIAN_ID], [link(pupil(CHILD_B, 'Bo'))], [CHILD_B]);
      await expect(service.siblings({ studentId: CHILD_A }, admin())).resolves.toEqual({ siblings: [] });
      expect(tx.personProtection.findMany).toHaveBeenCalledWith({ where: { schoolId: SCHOOL_ID }, select: { userId: true } });
      expect(recordedReads(tx)).toEqual([]);
    });

    it('leaves out a sibling of age, from the day itself', async () => {
      arrange([GUARDIAN_ID], [link(pupil('of-age', 'Ada', { adultDate: { adultFrom: new Date('2026-10-14T00:00:00.000Z') } })), link(pupil('tomorrow', 'Ida', { adultDate: { adultFrom: new Date('2026-10-15T00:00:00.000Z') } }))]);
      const view = await service.siblings({ studentId: CHILD_A }, admin());
      expect(view.siblings.map((sibling) => sibling.id)).toEqual(['tomorrow']);
    });

    it('suggests nobody for a pupil of age', async () => {
      arrange([GUARDIAN_ID], [link(pupil(CHILD_B, 'Bo'))], [], '2026-10-14');
      await expect(service.siblings({ studentId: CHILD_A }, admin())).resolves.toEqual({ siblings: [] });
      expect(tx.guardianStudent.findMany).not.toHaveBeenCalled();
      expect(recordedReads(tx)).toEqual([]);
    });

    it('asks nothing further of a pupil with no active guardian', async () => {
      arrange([], []);
      await expect(service.siblings({ studentId: CHILD_A }, admin())).resolves.toEqual({ siblings: [] });
      expect(tx.guardianStudent.findMany).toHaveBeenCalledTimes(1);
      expect(recordedReads(tx)).toEqual([]);
    });

    it('suggests nobody through a guardian with a protected identity alone', async () => {
      arrange([GUARDIAN_ID], [link(pupil(CHILD_B, 'Bo'))], [GUARDIAN_ID]);
      await expect(service.siblings({ studentId: CHILD_A }, admin())).resolves.toEqual({ siblings: [] });
      expect(recordedReads(tx)).toEqual([]);
    });

    it('names for a sibling only the shared guardian who has no protected identity', async () => {
      const bo = pupil(CHILD_B, 'Bo');
      arrange([GUARDIAN_ID, OTHER_GUARDIAN], [link(bo), link(bo, OTHER_GUARDIAN)], [GUARDIAN_ID]);
      const view = await service.siblings({ studentId: CHILD_A }, admin());
      expect(view.siblings.map((sibling) => sibling.guardians)).toEqual([['Anna Ek']]);
    });

    it('records no guardian through whom nobody is named', async () => {
      arrange([GUARDIAN_ID, OTHER_GUARDIAN], [link(pupil(CHILD_B, 'Bo')), link(pupil('hidden', 'Hed'), OTHER_GUARDIAN)], ['hidden']);
      await service.siblings({ studentId: CHILD_A }, admin());
      expect(recordedReads(tx)).toEqual([{ kind: 'GUARDIANS', channel: 'WEB', ids: [CHILD_A, CHILD_B, GUARDIAN_ID] }]);
    });

    it('sorts two of one first name by last name, Å Ä Ö last, and names no group that is no class', async () => {
      arrange([GUARDIAN_ID], [
        link(pupil('s-3', 'Älva')),
        link(pupil('s-2', 'Bo', { lastName: 'Öberg' })),
        link(pupil('s-1', 'Bo', { lastName: 'Åberg', studentGroup: { name: 'Blå', kind: 'TEACHING_GROUP' } })),
        link(pupil('s-4', 'Åsa')),
      ]);
      const view = await service.siblings({ studentId: CHILD_A }, admin());
      expect(view.siblings.map((sibling) => sibling.id)).toEqual(['s-1', 's-2', 's-4', 's-3']);
      expect(view.siblings[0]!.className).toBeNull();
    });

    it('counts the day of age as Sweden\u2019s, also before midnight in UTC', async () => {
      jest.setSystemTime(new Date('2026-10-13T22:30:00.000Z'));
      arrange([GUARDIAN_ID], [link(pupil(CHILD_B, 'Bo'))], [], '2026-10-14');
      await expect(service.siblings({ studentId: CHILD_A }, admin())).resolves.toEqual({ siblings: [] });
      expect(tx.guardianStudent.findMany).not.toHaveBeenCalled();
    });

    it('answers 404 for someone who is no active pupil of the school', async () => {
      tx.user.findFirst.mockResolvedValue(null);
      await expect(service.siblings({ studentId: CHILD_A }, admin())).rejects.toMatchObject({ status: 404, response: { code: 'STUDENT_NOT_FOUND' } });
      expect(tx.guardianStudent.findMany).not.toHaveBeenCalled();
    });
  });

  describe('guardianExport', () => {
    const link = (guardianId: string, studentId: string, guardianEmail: string, studentEmail: string, phone: string | null = null) => ({
      guardianId,
      studentId,
      guardian: { firstName: 'Gun', lastName: 'Ek', email: guardianEmail, phone },
      student: { email: studentEmail },
    });

    it('answers the file’s columns, one row per link, and nothing else of a pupil than the address', async () => {
      tx.guardianStudent.findMany.mockResolvedValue([
        link(GUARDIAN_ID, CHILD_A, 'gun@example.test', 'alva@example.test', '070-123 45 67'),
        link(GUARDIAN_ID, CHILD_B, 'gun@example.test', 'bo@example.test'),
      ]);

      // The links the school has, then the ones with nobody to name them by (none).
      tx.guardianStudent.count.mockResolvedValueOnce(2).mockResolvedValueOnce(0);
      await expect(service.guardianExport(testUser({ channel: 'WEB' }))).resolves.toEqual({
        rows: [
          { firstName: 'Gun', lastName: 'Ek', email: 'gun@example.test', phone: '070-123 45 67', studentEmail: 'alva@example.test' },
          { firstName: 'Gun', lastName: 'Ek', email: 'gun@example.test', phone: null, studentEmail: 'bo@example.test' },
        ],
        heldOut: 0,
        withoutAddress: 0,
      });
      const [query] = tx.guardianStudent.findMany.mock.calls[0] as [{ select: { student: { select: object } } }];
      expect(query.select.student.select).toEqual({ email: true });
    });

    it('takes only active people of the roles the import takes back, and puts them in a fixed order', async () => {
      await service.guardianExport(testUser());

      expect(tx.guardianStudent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          // A link is in the file only if both have an address to name them by (Personer utan e-postadress).
          where: {
            guardian: { role: 'GUARDIAN', isActive: true, protections: { none: {} }, email: { not: null } },
            student: { role: 'STUDENT', isActive: true, protections: { none: {} }, email: { not: null } },
          },
          orderBy: [
            { guardian: { lastName: 'asc' } },
            { guardian: { firstName: 'asc' } },
            { guardianId: 'asc' },
            { student: { email: 'asc' } },
            { studentId: 'asc' },
          ],
        }),
      );
    });

    it('records everyone in it as PEOPLE and as GUARDIANS, in the read’s transaction', async () => {
      tx.guardianStudent.findMany.mockResolvedValue([
        link(GUARDIAN_ID, CHILD_A, 'gun@example.test', 'alva@example.test'),
        link(OTHER_GUARDIAN, CHILD_A, 'gert@example.test', 'alva@example.test'),
      ]);

      await service.guardianExport(testUser({ channel: 'WEB' }));

      expect(recordedReads(tx)).toEqual([
        { kind: 'PEOPLE', channel: 'WEB', ids: [GUARDIAN_ID, CHILD_A, OTHER_GUARDIAN] },
        { kind: 'GUARDIANS', channel: 'WEB', ids: [GUARDIAN_ID, CHILD_A, OTHER_GUARDIAN] },
      ]);
      expect(prisma.withRls).toHaveBeenCalledTimes(1);
    });

    it('records nothing for a school with no links: the read named nobody', async () => {
      tx.guardianStudent.count.mockResolvedValue(0);
      await expect(service.guardianExport(testUser())).resolves.toEqual({ rows: [], heldOut: 0, withoutAddress: 0 });
      expect(recordedReads(tx)).toEqual([]);
    });

    it('leaves out a link where the pupil or the guardian has no address, and counts it apart from the protected', async () => {
      // Four links; one is held out for a mark, one has a pupil with no address; two are in the file.
      tx.guardianStudent.count.mockResolvedValueOnce(4).mockResolvedValueOnce(1);
      tx.guardianStudent.findMany.mockResolvedValue([
        link(GUARDIAN_ID, CHILD_A, 'gun@example.test', 'alva@example.test'),
        link(GUARDIAN_ID, CHILD_B, 'gun@example.test', 'bo@example.test'),
      ]);

      const answer = await service.guardianExport(testUser());

      expect(answer.rows).toHaveLength(2);
      expect(answer.withoutAddress).toBe(1);
      expect(answer.heldOut).toBe(1);
      // The count of those without an address is asked of the unmarked, so a protected link is counted once, as protected.
      const [{ where }] = tx.guardianStudent.count.mock.calls[1] as [{ where: { AND: unknown[] } }];
      expect(where.AND).toEqual([
        {
          guardian: { role: 'GUARDIAN', isActive: true, protections: { none: {} } },
          student: { role: 'STUDENT', isActive: true, protections: { none: {} } },
        },
        { OR: [{ guardian: { email: null } }, { student: { email: null } }] },
      ]);
    });

    it('holds out a link where the pupil or the guardian has a protected identity, counts it, and names nobody it held out', async () => {
      // Three links the school has; the read that leaves the marked out answers one.
      tx.guardianStudent.count.mockResolvedValueOnce(3).mockResolvedValueOnce(0);
      tx.guardianStudent.findMany.mockResolvedValue([link(GUARDIAN_ID, CHILD_A, 'gun@example.test', 'alva@example.test')]);

      const answer = await service.guardianExport(testUser({ channel: 'WEB' }));

      expect(answer.heldOut).toBe(2);
      expect(answer.withoutAddress).toBe(0);
      expect(answer.rows).toHaveLength(1);
      // The count asks the same people without the marks: both ends of a link, each.
      expect(tx.guardianStudent.count).toHaveBeenCalledWith({
        where: { guardian: { role: 'GUARDIAN', isActive: true }, student: { role: 'STUDENT', isActive: true } },
      });
      expect(recordedReads(tx).map((read) => read.ids)).toEqual([
        [GUARDIAN_ID, CHILD_A],
        [GUARDIAN_ID, CHILD_A],
      ]);
    });
  });
});
