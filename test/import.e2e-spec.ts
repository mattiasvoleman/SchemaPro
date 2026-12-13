import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';
import { writeRowsOneByOne } from './utils/requirement-write-calls';
import { forgetStaffingWorld, givenStaffingWorld } from './utils/staffing-world';

/**
 * CSV import over HTTP.
 *
 * The bodies here are the ones web/lib/csv.ts actually posts after parsing a
 * school's file. That is the point of the suite: the service specs prove the
 * row semantics, and these prove the payload survives routing, the global
 * whitelist validation and RBAC on the way in.
 */

const YEAR_ID = '44444444-4444-4444-8444-444444444444';
const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';
const GROUP_ID = '55555555-5555-4555-8555-555555555555';

const post = (harness: TestHarness, path: string) =>
  request(harness.app.getHttpServer())
    .post(`/api/v1/import/${path}`)
    .set('x-test-user', asUser({}));

describe('CSV import (e2e)', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestApp();
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    // The requirements import writes set statements; the assertions below read the rows it decided, as the model's create and update.
    writeRowsOneByOne(harness.tx as never);
    // The people of a file are written with one statement for each 500 (UsersService.createUninvitedMany): a database that writes every row it is given and answers with their ids.
    harness.tx['user']!['createManyAndReturn']!.mockImplementation(async ({ data }: { data: Array<{ id: string; email: string | null }> }) => data.map(({ id, email }) => ({ id, email })));
  });

  describe('routes accept what the browser sends', () => {
    it('imports teachers without emailing a single one of them', async () => {
      // Uploading a staff list is roster preparation, often weeks before term
      // starts. Inviting is a separate, deliberate act — see the invitation
      // routes in portal.e2e-spec.ts.
      harness.tx['user']!['findFirst']!.mockResolvedValue(null);
      harness.tx['user']!['create']!.mockResolvedValue({ id: 'u-1' });

      const response = await post(harness, 'teachers')
        .send({
          rows: [
            { firstName: 'Karin', lastName: 'Ek', email: 'karin.ek@example.com' },
          ],
        })
        .expect(201);

      expect(response.body).toEqual({ created: 1, skipped: 0, errors: [] });
      expect(harness.supabase.inviteUser).not.toHaveBeenCalled();

      const { data } = harness.tx['user']!['createManyAndReturn']!.mock.calls[0]?.[0] as {
        data: Array<{ invitedAt: Date | null }>;
      };
      expect(data).toHaveLength(1);
      expect(data[0]!.invitedAt).toBeNull();
    });

    it('imports a teacher together with their post for the active year', async () => {
      // The post half reads the person back after the people half created them.
      harness.tx['user']!['findFirst']!.mockResolvedValue({ id: 'u-karin' });
      harness.tx['user']!['create']!.mockResolvedValue({ id: 'u-karin' });
      harness.tx['user']!['findMany']!.mockResolvedValue([]);
      harness.tx['academicYear']!['findFirst']!.mockResolvedValue({ id: YEAR_ID, name: '2026/2027' });
      harness.tx['teacherEmployment']!['findMany']!.mockResolvedValue([]);
      harness.tx['teacherEmployment']!['findUnique']!.mockResolvedValue(null);
      harness.tx['teacherEmployment']!['create']!.mockResolvedValue({ id: 'emp-1' });

      const response = await post(harness, 'teachers')
        .send({
          rows: [
            {
              firstName: 'Karin',
              lastName: 'Ek',
              email: 'karin.ek@example.com',
              employmentPercent: 80,
              reductionPercent: 20,
              contractKind: 'FERIE',
              signature: 'KE',
            },
          ],
        })
        .expect(201);

      expect(response.body).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] });
      const { data } = harness.tx['teacherEmployment']!['create']!.mock.calls[0]?.[0] as {
        data: Record<string, unknown>;
      };
      expect(data).toMatchObject({
        schoolId: SCHOOL_ID,
        userId: 'u-karin',
        academicYearId: YEAR_ID,
        employmentPercent: 80,
        reductionPercent: 20,
        signature: 'KE',
      });
    });

    it('imports uppdrag for the dialog’s year, resolving teacher by email, group by name and subject by code', async () => {
      harness.tx['user']!['findMany']!.mockResolvedValue([{ id: 'u-karin', email: 'karin.ek@example.com' }]);
      // The teachers' lock, and the leave notices the MENTORSKAP owes
      // (Mentorns ledighetsbeslut): none here.
      const TELL = 'app.leave_requests_tell_new_mentors()';
      const queryRaw = jest.fn((strings: readonly string[]) =>
        Promise.resolve(strings.join('?').includes(TELL) ? [] : [{ id: 'u-karin', role: 'TEACHER' }]),
      );
      Object.assign(harness.tx, { $queryRaw: queryRaw });
      harness.tx['subject']!['findMany']!.mockResolvedValue([{ id: 'sub-ma', name: 'Matematik', code: 'MA' }]);
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: GROUP_ID, name: '7B' }]);
      harness.tx['teacherDuty']!['findMany']!.mockResolvedValue([]);
      harness.tx['teacherDuty']!['create']!.mockResolvedValue({ id: 'd-1' });

      try {
        const response = await post(harness, 'teacher-duties')
          .send({
            academicYearId: YEAR_ID,
            columns: ['teacherEmail', 'kind', 'label', 'minutesPerWeek', 'countsAsTeaching', 'subject', 'groupName', 'note'],
            rows: [
              {
                teacherEmail: 'karin.ek@example.com',
                kind: 'MENTORSKAP',
                label: 'Mentor 7B',
                minutesPerWeek: 60,
                countsAsTeaching: false,
                subject: null,
                groupName: '7B',
                note: null,
              },
            ],
          })
          .expect(201);

        expect(response.body).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] });
        const { data } = harness.tx['teacherDuty']!['create']!.mock.calls[0]?.[0] as { data: Record<string, unknown> };
        expect(data).toEqual({
          schoolId: SCHOOL_ID,
          userId: 'u-karin',
          academicYearId: YEAR_ID,
          kind: 'MENTORSKAP',
          label: 'Mentor 7B',
          minutesPerWeek: 60,
          countsAsTeaching: false,
          subjectId: null,
          studentGroupId: GROUP_ID,
          validFrom: null,
          validTo: null,
          note: null,
        });
        // Nest hands the import its NotificationsService, so the MENTORSKAP
        // asks once which mentors it gives a pending request.
        expect(queryRaw.mock.calls.filter(([strings]) => strings.join('?').includes(TELL))).toHaveLength(1);

        // A slot is not something a file can say.
        await post(harness, 'teacher-duties')
          .send({
            academicYearId: YEAR_ID,
            rows: [{ teacherEmail: 'karin.ek@example.com', kind: 'RASTVAKT', label: 'R', minutesPerWeek: 20, blockedSlot: { dayOfWeek: 2, startTime: '10:00', endTime: '10:20' } }],
          })
          .expect(400);
      } finally {
        delete (harness.tx as Record<string, unknown>)['$queryRaw'];
      }
    });

    it('imports a timplan’s two load-percent columns', async () => {
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: GROUP_ID, name: '7A' }]);
      harness.tx['subject']!['findMany']!.mockResolvedValue([{ id: 'sub-ma', name: 'Matematik', code: 'MA' }]);
      harness.tx['user']!['findMany']!.mockResolvedValue([]);
      harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([]);
      harness.tx['teachingRequirement']!['create']!.mockResolvedValue({ id: 'r-1' });

      const response = await post(harness, 'requirements')
        .send({
          academicYearId: YEAR_ID,
          columns: ['groupName', 'subject', 'lessonsPerWeek', 'minutesPerLesson', 'teacherLoadPercent', 'coTeacherLoadPercent', 'recurrence'],
          rows: [
            { groupName: '7A', subject: 'MA', lessonsPerWeek: 3, minutesPerLesson: 60, teacherLoadPercent: 150, coTeacherLoadPercent: null, recurrence: 'ALL_WEEKS' },
          ],
        })
        .expect(201);

      expect(response.body).toMatchObject({ created: 1, errors: [] });
      const { data } = harness.tx['teachingRequirement']!['create']!.mock.calls[0]?.[0] as { data: Record<string, unknown> };
      expect(data).toMatchObject({ teacherLoadPercent: 150, coTeacherLoadPercent: 100 });
    });

    /*
     * Lektionslängder over the file: the column absent (every file before it),
     * present with an empty cell, and filled; and a cell that contradicts the
     * row's figures, which is that row's error and nothing else's.
     */
    it('imports a lektionslangder column: absent, empty and filled, and refuses a row that contradicts its cell', async () => {
      const GROUP_7B = '2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b';
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([
        { id: GROUP_ID, name: '7A' },
        { id: GROUP_7B, name: '7B' },
      ]);
      harness.tx['subject']!['findMany']!.mockResolvedValue([
        { id: 'sub-ma', name: 'Matematik', code: 'MA' },
        { id: 'sub-idh', name: 'Idrott och hälsa', code: 'IDH' },
      ]);
      harness.tx['user']!['findMany']!.mockResolvedValue([]);
      // 7A's Idrott is stored split; everything else is new.
      harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([
        {
          id: 'r-idh', studentGroupId: GROUP_ID, subjectId: 'sub-idh', teacherId: null, coTeacherId: null,
          teacherLoadPercent: 100, coTeacherLoadPercent: 100, lessonsPerWeek: 2, minutesPerLesson: 80,
          lessonLengths: [80, 40], minutesBefore: 0, minutesAfter: 0, recurrence: 'ALL_WEEKS', startDate: null, endDate: null,
        },
      ]);
      harness.tx['teachingRequirement']!['create']!.mockResolvedValue({ id: 'r-new' });
      harness.tx['teachingRequirement']!['update']!.mockResolvedValue({ id: 'r-idh' });
      const base = ['groupName', 'subject', 'lessonsPerWeek', 'minutesPerLesson', 'recurrence'];
      const lessons = (body: Record<string, unknown>) => ({ recurrence: 'ALL_WEEKS', ...body });

      // An old file: no column. Repeating the split row's figures keeps it.
      const old = await post(harness, 'requirements')
        .send({
          academicYearId: YEAR_ID,
          columns: base,
          rows: [lessons({ groupName: '7A', subject: 'IDH', lessonsPerWeek: 2, minutesPerLesson: 80 })],
        })
        .expect(201);
      expect(old.body).toMatchObject({ created: 0, updated: 0, skipped: 1, errors: [] });

      // A new file: 7A's cell empty (uniform as the row says), 7B's filled, and
      // a 7B Matematik row whose figures contradict its cell.
      const fresh = await post(harness, 'requirements')
        .send({
          academicYearId: YEAR_ID,
          columns: [...base, 'lessonLengths'],
          rows: [
            lessons({ groupName: '7A', subject: 'IDH', lessonsPerWeek: 2, minutesPerLesson: 60, lessonLengths: [] }),
            lessons({ groupName: '7B', subject: 'IDH', lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [40, 80] }),
            lessons({ groupName: '7B', subject: 'MA', lessonsPerWeek: 3, minutesPerLesson: 60, lessonLengths: [80, 40] }),
          ],
        })
        .expect(201);

      expect(fresh.body).toMatchObject({ created: 1, updated: 1, skipped: 0 });
      expect(fresh.body.errors).toEqual([
        { row: 3, message: expect.stringContaining('lektionslangder är 2 lektioner med längsta 80 minuter, men raden säger 3 × 60') },
      ]);
      const update = harness.tx['teachingRequirement']!['update']!.mock.calls[0]?.[0] as { data: Record<string, unknown> };
      expect(update.data).toMatchObject({ lessonsPerWeek: 2, minutesPerLesson: 60, lessonLengths: [] });
      const create = harness.tx['teachingRequirement']!['create']!.mock.calls[0]?.[0] as { data: Record<string, unknown> };
      expect(create.data).toMatchObject({ studentGroupId: GROUP_7B, lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [80, 40] });
    });

    it('400s a lektionslangder cell posted as null, and writes nothing', async () => {
      // Null is not "leave the lengths alone": the service would read it as []
      // and flatten a stored 1 × 80 + 1 × 40. The timplanspost DTOs refuse it too.
      harness.tx['teachingRequirement']!['update']!.mockClear();
      harness.tx['teachingRequirement']!['create']!.mockClear();
      const response = await post(harness, 'requirements')
        .send({
          academicYearId: YEAR_ID,
          columns: ['groupName', 'subject', 'lessonsPerWeek', 'minutesPerLesson', 'recurrence', 'lessonLengths'],
          rows: [{ groupName: '7A', subject: 'IDH', lessonsPerWeek: 2, minutesPerLesson: 80, recurrence: 'ALL_WEEKS', lessonLengths: null }],
        })
        .expect(400);
      expect(JSON.stringify(response.body)).toContain('lessonLengths: anges som en lista');
      expect(harness.tx['teachingRequirement']!['update']).not.toHaveBeenCalled();
      expect(harness.tx['teachingRequirement']!['create']).not.toHaveBeenCalled();
    });

    it('reports a REFUSE row as an error and a WARN row as a warning, and writes the rest', async () => {
      // qualificationMode REFUSE, overAllocationMode WARN. Bo holds no
      // behörighet: his row is an error. Karin is behörig but goes past her
      // limit: her row is saved with a warning. The third row is written as is.
      const KARIN = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
      const BO = '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c';
      const GROUP_7B = '1d1d1d1d-1d1d-4d1d-8d1d-1d1d1d1d1d1d';
      const GROUP_7C = '1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f';
      givenStaffingWorld(harness.tx, {
        year: { id: YEAR_ID, startDate: new Date('2026-08-17'), endDate: new Date('2027-06-11') },
        policy: { qualificationMode: 'REFUSE', overAllocationMode: 'WARN' },
        groups: [
          { id: GROUP_ID, name: '7A', gradeLevel: 7 },
          { id: GROUP_7B, name: '7B', gradeLevel: 7 },
          { id: GROUP_7C, name: '7C', gradeLevel: 7 },
        ],
        subjects: [{ id: 'sub-ma', name: 'Matematik', code: 'MA' }],
        employments: [{ id: '1e1e1e1e-1e1e-4e1e-8e1e-1e1e1e1e1e1e', userId: KARIN, teachingTargetMinutesPerWeek: 100 }],
        qualifications: [{ userId: KARIN, subjectId: 'sub-ma', minGradeLevel: 7, maxGradeLevel: 9 }],
      });
      harness.tx['subject']!['findMany']!.mockResolvedValue([{ id: 'sub-ma', name: 'Matematik', code: 'MA' }]);
      harness.tx['user']!['findMany']!.mockResolvedValue([
        { id: KARIN, email: 'karin.ek@example.com' },
        { id: BO, email: 'bo.ek@example.com' },
      ]);
      harness.tx['teachingRequirement']!['create']!.mockResolvedValue({ id: 'r-1' });

      try {
        const response = await post(harness, 'requirements')
          .send({
            academicYearId: YEAR_ID,
            columns: ['groupName', 'subject', 'lessonsPerWeek', 'minutesPerLesson', 'teacherEmail'],
            rows: [
              { groupName: '7A', subject: 'MA', lessonsPerWeek: 3, minutesPerLesson: 60, teacherEmail: 'bo.ek@example.com', recurrence: 'ALL_WEEKS' },
              { groupName: '7B', subject: 'MA', lessonsPerWeek: 3, minutesPerLesson: 60, teacherEmail: 'karin.ek@example.com', recurrence: 'ALL_WEEKS' },
              { groupName: '7C', subject: 'Matematik', lessonsPerWeek: 2, minutesPerLesson: 60, teacherEmail: null, recurrence: 'ALL_WEEKS' },
            ],
          })
          .expect(201);

        expect(response.body.errors).toEqual([
          { row: 1, message: 'Läraren saknar behörighet i Matematik för åk 7.' },
        ]);
        expect(response.body.warnings).toEqual([
          {
            row: 2,
            code: 'STAFF_TEACHER_OVER_TARGET',
            params: { role: 'TEACHER', minutes: 180, target: 100, limit: 110, tolerance: 10 },
            message: expect.stringContaining('180 min/v'),
          },
        ]);
        // Bo's row is not written; Karin's and the unstaffed one are.
        const written = harness.tx['teachingRequirement']!['create']!.mock.calls.map(
          (call) => (call[0] as { data: { studentGroupId: string; teacherId: string | null } }).data,
        );
        expect(written).toEqual([
          expect.objectContaining({ studentGroupId: GROUP_7B, teacherId: KARIN }),
          expect.objectContaining({ studentGroupId: GROUP_7C, teacherId: null }),
        ]);
      } finally {
        forgetStaffingWorld(harness.tx);
      }
    });

    it('imports behörigheter, resolving teacher by email and subject by code', async () => {
      harness.tx['user']!['findMany']!.mockResolvedValue([
        { id: 'u-karin', email: 'karin.ek@example.com' },
      ]);
      harness.tx['subject']!['findMany']!.mockResolvedValue([
        { id: 'sub-ma', name: 'Matematik', code: 'MA' },
      ]);
      harness.tx['teacherSubjectQualification']!['findMany']!.mockResolvedValue([]);
      harness.tx['teacherSubjectQualification']!['create']!.mockResolvedValue({ id: 'q-1' });

      const response = await post(harness, 'teacher-qualifications')
        .send({
          rows: [
            {
              teacherEmail: 'karin.ek@example.com',
              subject: 'MA',
              minGrade: 7,
              maxGrade: 9,
              kind: 'LEGITIMATION',
            },
          ],
        })
        .expect(201);

      expect(response.body).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] });
      const { data } = harness.tx['teacherSubjectQualification']!['create']!.mock
        .calls[0]?.[0] as { data: Record<string, unknown> };
      expect(data).toEqual({
        schoolId: SCHOOL_ID,
        userId: 'u-karin',
        subjectId: 'sub-ma',
        minGradeLevel: 7,
        maxGradeLevel: 9,
        kind: 'LEGITIMATION',
      });
    });

    it('imports students, resolving the class by name for the posted year', async () => {
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([
        { id: GROUP_ID, name: '7A', kind: 'CLASS' },
      ]);
      harness.tx['user']!['findFirst']!.mockResolvedValue(null);
      // The pupils the school has with no address, read with the classes (Personer utan e-postadress): none.
      harness.tx['user']!['findMany']!.mockResolvedValue([]);
      harness.tx['user']!['create']!.mockResolvedValue({ id: 'u-2' });

      const response = await post(harness, 'students')
        .send({
          academicYearId: YEAR_ID,
          rows: [
            {
              firstName: 'Alma',
              lastName: 'Berg',
              email: 'alma@example.com',
              className: '7A',
            },
          ],
        })
        .expect(201);

      expect(response.body).toMatchObject({ created: 1, errors: [] });
      const findArgs = harness.tx['studentGroup']!['findMany']!.mock
        .calls[0]?.[0] as { where: { academicYearId: string } };
      expect(findArgs.where.academicYearId).toBe(YEAR_ID);
    });

    it('imports classes', async () => {
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([]);
      harness.tx['studentGroup']!['create']!.mockResolvedValue({ id: GROUP_ID });

      await post(harness, 'groups')
        .send({
          academicYearId: YEAR_ID,
          rows: [{ name: '7A', gradeLevel: 7 }],
        })
        .expect(201);
    });

    it('imports the läsår’s groups with typ, halvklass_av and ersatter_amne through the pipe', async () => {
      // The body web/lib/csv.ts posts for an exported klasser.csv: a class, a
      // half of it, a teaching group with no pupils yet and one replacing a subject.
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([]);
      harness.tx['subject']!['findMany']!.mockResolvedValue([{ id: 'sub-sv', name: 'Svenska', code: 'SV' }]);
      harness.tx['studentGroup']!['create']!.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: `id-${String(data.name)}`, name: data.name, kind: data.kind, gradeLevel: data.gradeLevel }),
      );

      const response = await post(harness, 'groups')
        .send({
          academicYearId: YEAR_ID,
          rows: [
            { name: '7B', gradeLevel: 7, kind: 'CLASS' },
            { name: '7B:1', gradeLevel: 7, kind: 'TEACHING_GROUP', halfOf: '7B' },
            { name: '7B:2', gradeLevel: 7, kind: 'TEACHING_GROUP', halfOf: '7B' },
            { name: 'Sv-stöd 7', gradeLevel: 7, kind: 'TEACHING_GROUP' },
            { name: 'SvA 7', kind: 'TEACHING_GROUP', replacesSubject: 'SV' },
          ],
          // The rows' lines in the file, the header being line 1 and line 4 empty.
          rowNumbers: [2, 3, 5, 6, 7],
        })
        .expect(201);

      expect(response.body).toEqual({ created: 5, skipped: 0, errors: [] });
      const writes = harness.tx['studentGroup']!['create']!.mock.calls.map(
        (call) => (call[0] as { data: Record<string, unknown> }).data,
      );
      expect(writes).toEqual([
        expect.objectContaining({ name: '7B', kind: 'CLASS' }),
        expect.objectContaining({ name: 'Sv-stöd 7', kind: 'TEACHING_GROUP', gradeLevel: 7 }),
        expect.objectContaining({ name: 'SvA 7', replacesSubjectId: 'sub-sv' }),
        expect.objectContaining({ name: '7B:1', halfOfId: 'id-7B' }),
        expect.objectContaining({ name: '7B:2', halfOfId: 'id-7B' }),
      ]);
    });

    // Personer utan e-postadress: the body web/lib/csv.ts posts for a file with no epost cell (email null) reaches the service through the
    // real ValidationPipe, as does the empty string an older client posts for it.
    it.each([[null], [''], [undefined]])('imports a pupil with no address through the pipe, posted as %j', async (address) => {
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: GROUP_ID, name: '7A', kind: 'CLASS' }]);
      harness.tx['user']!['findMany']!.mockResolvedValue([]);

      const response = await post(harness, 'students')
        .send({ academicYearId: YEAR_ID, rows: [{ firstName: 'Alva', lastName: 'Utan', ...(address === undefined ? {} : { email: address }), className: '7A' }] })
        .expect(201);

      expect(response.body).toMatchObject({ created: 1, errors: [] });
      expect(response.body.warnings).toEqual([expect.objectContaining({ code: 'IMPORT_STUDENT_WITHOUT_ADDRESS', row: 1 })]);
      expect(harness.tx['user']!['createManyAndReturn']).toHaveBeenCalledWith(expect.objectContaining({ data: [expect.objectContaining({ email: null, role: 'STUDENT', invitedAt: null })] }));
    });

    it('still refuses an address that is filled in and is not one, naming the field', async () => {
      const response = await post(harness, 'students')
        .send({ academicYearId: YEAR_ID, rows: [{ firstName: 'Alva', lastName: 'Utan', email: 'alva@', className: '7A' }] })
        .expect(400);
      expect(JSON.stringify(response.body)).toContain('email');
    });

    it('imports a pupil without a class, as the people page exports one', async () => {
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([]);
      harness.tx['user']!['findFirst']!.mockResolvedValue(null);
      harness.tx['user']!['findMany']!.mockResolvedValue([]);
      harness.tx['user']!['create']!.mockResolvedValue({ id: 'u-3' });

      const response = await post(harness, 'students')
        .send({
          academicYearId: YEAR_ID,
          rows: [{ firstName: 'Östen', lastName: 'Åberg', email: 'osten@example.com', phone: '070-123 45 67', className: null }],
          rowNumbers: [5],
        })
        .expect(201);

      // Counted in the report as created without a class, on the row the file has.
      expect(response.body).toEqual({
        created: 1,
        skipped: 0,
        errors: [],
        warnings: [
          {
            row: 5,
            code: 'IMPORT_STUDENT_WITHOUT_CLASS',
            params: {},
            message: 'Eleven skapades utan klass. Ge eleven en klass under Personer.',
          },
        ],
      });
      expect(harness.tx['user']!['createManyAndReturn']!).toHaveBeenCalledWith(
        expect.objectContaining({ data: [expect.objectContaining({ phone: '070-123 45 67' })] }),
      );
    });

    it('imports guardians with their links, as vardnadshavare.csv posts them, uninvited and on the file’s own rows', async () => {
      const ALMA = 'aaaaaaa1-0000-4000-8000-000000000001';
      const GUN = 'bbbbbbb1-0000-4000-8000-000000000003';
      harness.tx['user']!['findMany']!.mockImplementation((args: { where: { id?: unknown } }) =>
        Promise.resolve(
          args.where.id === undefined
            ? [{ id: ALMA, email: 'alma@example.com', role: 'STUDENT', isActive: true }]
            : [{ id: ALMA }],
        ),
      );
      harness.tx['user']!['createManyAndReturn']!.mockResolvedValue([{ id: GUN, email: 'gun@example.com' }]);
      harness.tx['guardianStudent']!['createMany']!.mockResolvedValue({ count: 1 });

      const response = await post(harness, 'guardians')
        .send({
          rows: [
            { firstName: 'Gun', lastName: 'Ek', email: 'gun@example.com', phone: '070-123 45 67', studentEmail: 'alma@example.com' },
            { firstName: 'Åke', lastName: 'Ek', email: 'ake@example.com', phone: null, studentEmail: 'ghost@example.com' },
          ],
          rowNumbers: [2, 3],
        })
        .expect(201);

      expect(response.body).toEqual({
        created: 1,
        skipped: 0,
        linked: 1,
        errors: [
          {
            row: 3,
            message:
              'Kolumnen "elev_epost": ingen elev har e-postadressen "ghost@example.com". Eleven måste finnas i skolan och vara aktiv. Importera eleverna först, eller rätta adressen.',
          },
        ],
      });
      expect(harness.supabase.inviteUser).not.toHaveBeenCalled();
      const { data } = harness.tx['user']!['createManyAndReturn']!.mock.calls[0]?.[0] as {
        data: { schoolId: string; role: string; invitedAt: Date | null; phone: string | null }[];
      };
      expect(data).toEqual([expect.objectContaining({ schoolId: SCHOOL_ID, role: 'GUARDIAN', invitedAt: null, phone: '070-123 45 67' })]);
      expect(harness.tx['guardianStudent']!['createMany']!).toHaveBeenCalledWith({
        data: [{ schoolId: SCHOOL_ID, guardianId: GUN, studentId: ALMA, origin: 'MANUAL' }],
        skipDuplicates: true,
      });
    });

    it('imports teaching-group memberships', async () => {
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([
        { id: GROUP_ID, name: 'Ma71' },
      ]);
      harness.tx['user']!['findMany']!.mockResolvedValue([
        { id: 'u-3', email: 'alma@example.com' },
      ]);
      harness.tx['studentGroupMember']!['findMany']!.mockResolvedValue([]);
      harness.tx['studentGroupMember']!['createMany']!.mockResolvedValue({
        count: 1,
      });

      await post(harness, 'group-members')
        .send({
          academicYearId: YEAR_ID,
          rows: [{ groupName: 'Ma71', email: 'alma@example.com' }],
        })
        .expect(201);
    });

    it('imports a timplan, creating the new row and updating the changed one', async () => {
      // The timplan is the one kind that overwrites: a school edits the file
      // and uploads it again, so row 1 below has to land as an UPDATE of the
      // requirement already stored, not as a skip.
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([
        { id: GROUP_ID, name: '7A' },
      ]);
      harness.tx['subject']!['findMany']!.mockResolvedValue([
        { id: 'sub-ma', name: 'Matematik', code: 'MA' },
        { id: 'sub-sv', name: 'Svenska', code: 'SV' },
      ]);
      harness.tx['user']!['findMany']!.mockResolvedValue([
        { id: 'u-karin', email: 'karin.ek@example.com' },
      ]);
      // Row 2 states a period, so the import reads the year's bounds FOR SHARE,
      // as a raw query. The shared mock would hand back a model proxy for
      // `$queryRaw`, which is not callable.
      Object.assign(harness.tx, {
        $queryRaw: jest.fn().mockResolvedValue([
          {
            startDate: new Date('2026-08-17T00:00:00.000Z'),
            endDate: new Date('2027-06-11T00:00:00.000Z'),
          },
        ]),
      });
      harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([
        {
          id: 'req-1',
          studentGroupId: GROUP_ID,
          subjectId: 'sub-ma',
          teacherId: null,
          coTeacherId: null,
          lessonsPerWeek: 3,
          minutesPerLesson: 60,
          recurrence: 'ALL_WEEKS',
          startDate: null,
          endDate: null,
        },
      ]);
      harness.tx['teachingRequirement']!['create']!.mockResolvedValue({ id: 'req-2' });
      harness.tx['teachingRequirement']!['update']!.mockResolvedValue({ id: 'req-1' });

      const response = await post(harness, 'requirements')
        .send({
          academicYearId: YEAR_ID,
          rows: [
            {
              groupName: '7A',
              subject: 'MA', // by code
              lessonsPerWeek: 4, // was 3
              minutesPerLesson: 60,
              teacherEmail: 'karin.ek@example.com',
              coTeacherEmail: null,
              recurrence: 'ALL_WEEKS',
              startDate: null,
              endDate: null,
            },
            {
              groupName: '7A',
              subject: 'Svenska', // by name
              lessonsPerWeek: 3,
              minutesPerLesson: 45,
              teacherEmail: null,
              coTeacherEmail: null,
              recurrence: 'ODD_WEEKS',
              startDate: '2026-09-01',
              endDate: '2026-12-20',
            },
          ],
        })
        .expect(201);

      expect(response.body).toEqual({
        created: 1,
        updated: 1,
        skipped: 0,
        errors: [],
        // The staffing policy had nothing to say: no behörighet recorded, no post.
        warnings: [],
      });
      const created = harness.tx['teachingRequirement']!['create']!.mock
        .calls[0]?.[0] as { data: { schoolId: string; subjectId: string } };
      expect(created.data.schoolId).toBe(SCHOOL_ID);
      expect(created.data.subjectId).toBe('sub-sv');
    });

    it('imports a lokal timplan into a draft, reading årskurs F and updating a changed cell', async () => {
      const PLAN_ID = 'abababab-abab-4bab-8bab-abababababab';
      harness.tx['localTimplan']!['findUnique']!.mockResolvedValueOnce({
        id: PLAN_ID,
        name: 'Grundskolan 2024',
        status: 'DRAFT',
      });
      harness.tx['localTimplan']!['update']!.mockResolvedValueOnce({});
      harness.tx['subject']!['findMany']!.mockResolvedValue([
        { id: 'sub-ma', name: 'Matematik', code: 'MA' },
        { id: 'sub-sv', name: 'Svenska', code: 'SV' },
      ]);
      harness.tx['localTimplanEntry']!['findMany']!.mockResolvedValueOnce([
        { id: 'e-1', subjectId: 'sub-ma', gradeLevel: 4, minutesPerWeek: 180, note: null },
      ]);
      harness.tx['localTimplanEntry']!['create']!.mockResolvedValueOnce({});
      harness.tx['localTimplanEntry']!['update']!.mockResolvedValueOnce({});

      const response = await post(harness, 'timplan')
        .send({
          localTimplanId: PLAN_ID,
          columns: ['subject', 'gradeLevel', 'minutesPerWeek', 'note'],
          rows: [
            { subject: 'MA', gradeLevel: '4', minutesPerWeek: 200, note: '' },
            { subject: 'Svenska', gradeLevel: 'F', minutesPerWeek: 120, note: 'läsning' },
            { subject: 'Fysik', gradeLevel: '7', minutesPerWeek: 60 },
          ],
        })
        .expect(201);

      expect(response.body).toEqual({
        created: 1,
        updated: 1,
        skipped: 0,
        errors: [{ row: 3, message: expect.stringContaining('Ämnet "Fysik" finns inte') }],
      });
      expect(harness.tx['localTimplanEntry']!['create']).toHaveBeenCalledWith({
        data: {
          schoolId: SCHOOL_ID,
          localTimplanId: PLAN_ID,
          subjectId: 'sub-sv',
          gradeLevel: 0,
          minutesPerWeek: 120,
          note: 'läsning',
        },
      });
    });

    it('409s a lokal timplan import into a decided plan, naming it, and writes nothing', async () => {
      harness.tx['localTimplan']!['findUnique']!.mockResolvedValueOnce({
        id: 'abababab-abab-4bab-8bab-abababababab',
        name: 'Grundskolan 2024',
        status: 'DECIDED',
      });

      const response = await post(harness, 'timplan')
        .send({
          localTimplanId: 'abababab-abab-4bab-8bab-abababababab',
          rows: [{ subject: 'MA', gradeLevel: 4, minutesPerWeek: 180 }],
        })
        .expect(409);

      expect(response.body).toMatchObject({ code: 'TIMPLAN_IS_DECIDED' });
      expect(response.body.detail).toContain('"Grundskolan 2024" är beslutad');
      expect(harness.tx['localTimplanEntry']!['create']).not.toHaveBeenCalled();
      expect(harness.tx['localTimplan']!['update']).not.toHaveBeenCalled();
    });

    it('404s a lokal timplan import into a plan RLS hides', async () => {
      harness.tx['localTimplan']!['findUnique']!.mockResolvedValueOnce(null);

      await post(harness, 'timplan')
        .send({
          localTimplanId: 'abababab-abab-4bab-8bab-abababababab',
          rows: [{ subject: 'MA', gradeLevel: 4, minutesPerWeek: 180 }],
        })
        .expect(404);
    });

    it('400s a lokal timplan row with an årskurs outside F..11, before the handler', async () => {
      const response = await post(harness, 'timplan')
        .send({
          localTimplanId: 'abababab-abab-4bab-8bab-abababababab',
          rows: [{ subject: 'MA', gradeLevel: '12', minutesPerWeek: 180 }],
        })
        .expect(400);

      expect(JSON.stringify(response.body)).toContain('årskurs: anges som F (förskoleklass) eller ett heltal 0–11.');
      expect(harness.tx['localTimplan']!['findUnique']).not.toHaveBeenCalled();
    });

    it('400s a lokal timplan file whose rows are a list of lists, before the handler', async () => {
      // ValidateNested descends into an inner list, so [[row]] passed the pipe
      // and the service met a row with no subject (a TypeError, a 500).
      const response = await post(harness, 'timplan')
        .send({
          localTimplanId: 'abababab-abab-4bab-8bab-abababababab',
          rows: [[{ subject: 'MA', gradeLevel: 4, minutesPerWeek: 180 }]],
        })
        .expect(400);

      expect(JSON.stringify(response.body)).toContain('rows: varje rad anges som ett objekt.');
      expect(harness.tx['localTimplan']!['findUnique']).not.toHaveBeenCalled();
    });

    it('reports an unknown group as a row error and imports the rest of the file', async () => {
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([
        { id: GROUP_ID, name: '7A' },
      ]);
      harness.tx['subject']!['findMany']!.mockResolvedValue([
        { id: 'sub-ma', name: 'Matematik', code: 'MA' },
      ]);
      harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([]);
      harness.tx['teachingRequirement']!['create']!.mockResolvedValue({ id: 'req-1' });

      const requirement = (groupName: string) => ({
        groupName,
        subject: 'MA',
        lessonsPerWeek: 3,
        minutesPerLesson: 60,
        teacherEmail: null,
        coTeacherEmail: null,
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
      });

      const response = await post(harness, 'requirements')
        .send({
          academicYearId: YEAR_ID,
          rows: [requirement('9Z'), requirement('7A')],
        })
        .expect(201);

      expect(response.body).toMatchObject({ created: 1, updated: 0 });
      expect(response.body.errors).toEqual([
        { row: 1, message: expect.stringContaining('"9Z"') },
      ]);
      // A timplan points at groups; it does not declare them, so a typo must
      // not leave the school with an empty phantom group.
      expect(harness.tx['studentGroup']!['create']).not.toHaveBeenCalled();
    });

    it('imports subjects, resolving the room type by name', async () => {
      harness.tx['subject']!['findMany']!.mockResolvedValue([]);
      harness.tx['roomType']!['findMany']!.mockResolvedValue([
        { id: 'rt-tx', name: 'Textilslöjd' },
      ]);
      harness.tx['subject']!['create']!.mockResolvedValue({ id: 'sub-1' });

      const response = await post(harness, 'subjects')
        .send({
          rows: [
            { name: 'Textilslöjd', code: 'SLTX', color: '#db2777', roomType: 'Textilslöjd' },
            { name: 'Matematik', code: 'MA', color: '#4f46e5', roomType: '' },
          ],
        })
        .expect(201);

      expect(response.body).toMatchObject({ created: 2, errors: [] });
      const first = harness.tx['subject']!['create']!.mock.calls[0]?.[0] as {
        data: { requiredRoomTypeId: string | null; schoolId: string };
      };
      expect(first.data.requiredRoomTypeId).toBe('rt-tx');
      expect(first.data.schoolId).toBe(SCHOOL_ID);
    });

    it('imports a subject with its national code and its flag, through the pipe', async () => {
      // The two timplan columns cross the whitelist here and nowhere else: a
      // DTO spec validates the class, not the pipe that forbids unknown keys.
      // The code is read against NationalSubjects once per file and folded to
      // the table's case, so a hand-typed " ma " lands as MA.
      harness.tx['subject']!['findMany']!.mockResolvedValue([]);
      harness.tx['roomType']!['findMany']!.mockResolvedValue([]);
      harness.tx['nationalSubject']!['findMany']!.mockResolvedValue([{ code: 'MA' }]);
      harness.tx['subject']!['create']!.mockResolvedValue({ id: 'sub-1' });

      const response = await post(harness, 'subjects')
        .send({
          rows: [
            { name: 'Resurs matematik', nationalCode: ' ma ', countsTowardTimplan: false },
            { name: 'Bild', nationalCode: null, countsTowardTimplan: null },
          ],
        })
        .expect(201);

      expect(response.body).toMatchObject({ created: 2, errors: [] });
      const written = harness.tx['subject']!['create']!.mock.calls.map(
        (call) =>
          (call[0] as { data: { nationalCode: string | null; countsTowardTimplan: boolean } })
            .data,
      );
      expect(written).toEqual([
        expect.objectContaining({ nationalCode: 'MA', countsTowardTimplan: false }),
        // An empty cell is the column default, written explicitly.
        expect.objectContaining({ nationalCode: null, countsTowardTimplan: true }),
      ]);
      expect(harness.tx['nationalSubject']!['findMany']).toHaveBeenCalledTimes(1);
    });

    it('fails the row of an unknown national code in Swedish, and creates nothing', async () => {
      harness.tx['subject']!['findMany']!.mockResolvedValue([]);
      harness.tx['roomType']!['findMany']!.mockResolvedValue([]);
      harness.tx['nationalSubject']!['findMany']!.mockResolvedValue([{ code: 'MA' }]);

      const response = await post(harness, 'subjects')
        .send({ rows: [{ name: 'Matte', nationalCode: 'MATTE' }] })
        .expect(201);

      expect(response.body).toMatchObject({ created: 0 });
      expect(response.body.errors).toEqual([
        { row: 1, message: expect.stringMatching(/nationalCode.*"MATTE"/) },
      ]);
      // A subject created without the mapping it was given is one every
      // timplan sum would silently miss.
      expect(harness.tx['subject']!['create']).not.toHaveBeenCalled();
    });

    it('400s a flag that is not a boolean, before the handler', async () => {
      // The browser mapper turns ja/nej into booleans; a client that sends the
      // word must be stopped at the pipe, or "nej" would land as truthy.
      const response = await post(harness, 'subjects')
        .send({ rows: [{ name: 'Resurs', countsTowardTimplan: 'nej' }] })
        .expect(400);

      expect(JSON.stringify(response.body)).toContain('countsTowardTimplan');
      expect(harness.tx['subject']!['create']).not.toHaveBeenCalled();
    });

    it('rejects a colour that is not a hex colour', async () => {
      const response = await post(harness, 'subjects')
        .send({ rows: [{ name: 'Bild', color: 'rosa' }] })
        .expect(400);

      expect(JSON.stringify(response.body)).toContain('color');
    });

    it('400s if a client sends a year to the subject route', async () => {
      await post(harness, 'subjects')
        .send({ academicYearId: YEAR_ID, rows: [{ name: 'Bild' }] })
        .expect(400);
    });

    it('imports salar with every column the file has, the room type by name', async () => {
      harness.tx['room']!['findMany']!.mockResolvedValue([]);
      harness.tx['roomType']!['findMany']!.mockResolvedValue([{ id: 'rt-1', name: 'Klassrum' }]);
      harness.tx['room']!['create']!.mockResolvedValue({ id: 'room-1' });

      const response = await post(harness, 'rooms')
        .send({
          rows: [
            {
              name: 'Sal A1',
              code: 'A1',
              roomType: 'Klassrum',
              capacity: 30,
              minGradeLevel: 7,
              maxGradeLevel: 9,
              building: 'Hus A',
              floor: 1,
            },
          ],
          rowNumbers: [2],
        })
        .expect(201);

      expect(response.body).toEqual({ created: 1, skipped: 0, errors: [] });
      expect(harness.tx['room']!['create']!).toHaveBeenCalledWith({
        data: expect.objectContaining({ name: 'Sal A1', roomTypeId: 'rt-1', capacity: 30, floor: 1 }),
      });
    });

    it('400s a sal whose capacity the rooms column does not hold, and a year in the body', async () => {
      await post(harness, 'rooms').send({ rows: [{ name: 'Sal', capacity: 0 }] }).expect(400);
      await post(harness, 'rooms').send({ academicYearId: YEAR_ID, rows: [{ name: 'Sal' }] }).expect(400);
    });

    it('imports room types with no year in the body at all', async () => {
      // The web dialog omits academicYearId for this kind. With
      // forbidNonWhitelisted validation, sending one anyway would be a 400 —
      // so this route and the client must agree, and here they are checked
      // against each other rather than by inspection.
      harness.tx['roomType']!['findMany']!.mockResolvedValue([]);
      harness.tx['roomType']!['create']!.mockResolvedValue({ id: 'rt-1' });

      const response = await post(harness, 'room-types')
        .send({ rows: [{ name: 'Textilslöjd' }, { name: 'Hemkunskapssal' }] })
        .expect(201);

      expect(response.body).toMatchObject({ created: 2, errors: [] });
      const createArgs = harness.tx['roomType']!['create']!.mock.calls[0]?.[0] as {
        data: { schoolId: string };
      };
      expect(createArgs.data.schoolId).toBe(SCHOOL_ID);
    });

    it('400s if a client does send a year to the room-type route', async () => {
      await post(harness, 'room-types')
        .send({ academicYearId: YEAR_ID, rows: [{ name: 'Bildsal' }] })
        .expect(400);
    });
  });

  describe('validation', () => {
    it('rejects an empty row list rather than reporting a no-op success', async () => {
      await post(harness, 'teachers').send({ rows: [] }).expect(400);
    });

    it('rejects a row list over the cap', async () => {
      const rows = Array.from({ length: 501 }, (_, i) => ({
        firstName: 'A',
        lastName: 'B',
        email: `person${i}@example.com`,
      }));

      await post(harness, 'teachers').send({ rows }).expect(400);
    });

    // g383-O-1 and g433-L-3: the door on the VALUES of every import. The gateway had one on the keys (a field called personalNumber is a 400 from the
    // whitelist) and none on the values, so a client that posted rows of its own stored what it held.
    describe('the door on the values (no personnummer, no NUL)', () => {
      const teacher = (over: Record<string, unknown> = {}) => ({ firstName: 'Karin', lastName: 'Ek', email: 'karin.ek@example.com', ...over });

      // One body that the route takes, with `bad` in the one field, and a clean row before it.
      const bodies: Record<string, (bad: string) => Record<string, unknown>> = {
        teachers: (bad) => ({ rows: [teacher(), teacher({ firstName: bad })], rowNumbers: [2, 3] }),
        students: (bad) => ({
          academicYearId: YEAR_ID,
          rows: [
            { firstName: 'Alma', lastName: 'Berg', email: 'alma@example.com', className: '7A' },
            { firstName: 'Alma', lastName: 'Berg', email: 'alma2@example.com', className: '7A', phone: bad },
          ],
          rowNumbers: [2, 3],
        }),
        groups: (bad) => ({ academicYearId: YEAR_ID, rows: [{ name: '7A', gradeLevel: 7 }, { name: bad, gradeLevel: 7 }], rowNumbers: [2, 3] }),
        subjects: (bad) => ({ rows: [{ name: 'Matematik', code: 'MA' }, { name: bad, code: 'XX' }], rowNumbers: [2, 3] }),
        rooms: (bad) => ({ rows: [{ name: 'Sal A1', capacity: 30 }, { name: bad, capacity: 30 }], rowNumbers: [2, 3] }),
      };

      it.each(Object.keys(bodies))('400s a personnummer, a samordningsnummer and a TF number in a value of %s, by row and never by value, and writes nothing', async (path) => {
        for (const value of ['19900101-1234', '900101 1234', '19900161-1234', '19900103TF01']) {
          const response = await post(harness, path).send(bodies[path]!(value)).expect(400);
          const text = JSON.stringify(response.body);
          expect(response.body.detail).toMatch(/^Rad 3 har något som ser ut som ett personnummer eller ett TF-nummer\./);
          // Through the filter: the code and the flat params the page words the sentence from.
          expect(response.body).toMatchObject({ code: 'IMPORT_PERSONAL_NUMBER', params: { rows: '3', last: '', count: 1, more: 0, source: 'FILE' } });
          expect(text).not.toContain(value);
          // The sentence has the row's number and no digit of the value (the trace id beside it is not the sentence).
          expect(response.body.detail).not.toMatch(/\d{2,}/);
        }
        expect(harness.tx['user']!['createManyAndReturn']!).not.toHaveBeenCalled();
        expect(harness.tx['user']!['create']!).not.toHaveBeenCalled();
        expect(harness.tx['studentGroup']!['create']!).not.toHaveBeenCalled();
        expect(harness.tx['subject']!['create']!).not.toHaveBeenCalled();
        expect(harness.tx['room']!['create']!).not.toHaveBeenCalled();
      });

      it('400s a NUL in a field that has no sentence of its own for it, by row, instead of a 500 from the table', async () => {
        const response = await post(harness, 'teachers').send({ rows: [teacher({ lastName: 'E\u0000k' })] }).expect(400);
        expect(JSON.stringify(response.body)).toContain('Rad 1 har ett nolltecken (U+0000)');
        expect(response.body).toMatchObject({ code: 'IMPORT_NUL_CHARACTER', params: { rows: '1', last: '', count: 1, more: 0, source: 'FILE' } });
      });

      it('lets the field that has a sentence of its own answer with it: the ValidationPipe is first', async () => {
        const response = await post(harness, 'teachers').send({ rows: [teacher({ signature: 'A\u0000B' })] }).expect(400);
        expect(JSON.stringify(response.body)).toContain('Signaturen kan inte innehålla nolltecken');
      });

      it('lets a file through whose values only look like numbers: dates, a period, a time, a phone number with hyphens', async () => {
        harness.tx['user']!['findFirst']!.mockResolvedValue(null);
        harness.tx['user']!['create']!.mockResolvedValue({ id: 'u-1' });
        await post(harness, 'teachers')
          .send({ rows: [teacher({ phone: '070-123 45 67' })] })
          .expect(201);
        // A bare telephone number is what the browser lets through in the telephone column, and what a school's file holds (isBareTelephone).
        await post(harness, 'teachers')
          .send({ rows: [teacher({ phone: '0701234567' }), teacher({ email: 'ek2@example.com', phone: '070 123 45 67' })] })
          .expect(201);
      });
    });

    it('rejects a guardian row without a pupil address, or with one that is no address, naming the field, before the handler', async () => {
      const guardian = { firstName: 'Gun', lastName: 'Ek', email: 'gun@example.com' };
      const missing = await post(harness, 'guardians').send({ rows: [guardian] }).expect(400);
      expect(JSON.stringify(missing.body)).toContain('studentEmail');
      const malformed = await post(harness, 'guardians')
        .send({ rows: [{ ...guardian, studentEmail: 'not-an-email' }] })
        .expect(400);
      expect(JSON.stringify(malformed.body)).toContain('studentEmail');
      await post(harness, 'guardians').send({ rows: [] }).expect(400);
      // A name of only blanks is no name; the service used to trim it to ''.
      const blank = await post(harness, 'guardians')
        .send({ rows: [{ ...guardian, firstName: '   ', studentEmail: 'alma@example.com' }] })
        .expect(400);
      expect(JSON.stringify(blank.body)).toContain('firstName');
      await post(harness, 'guardians')
        .send({ rows: [{ ...guardian, studentEmail: 'alma@example.com', phone: '0'.repeat(41) }] })
        .expect(400);
      await post(harness, 'guardians')
        .send({ schoolId: 'some-other-school', rows: [{ ...guardian, studentEmail: 'alma@example.com' }] })
        .expect(400);
      expect(harness.tx['guardianStudent']!['createMany']!).not.toHaveBeenCalled();
    });

    it('rejects a malformed email, naming the field', async () => {
      const response = await post(harness, 'teachers')
        .send({ rows: [{ firstName: 'A', lastName: 'B', email: 'not-an-email' }] })
        .expect(400);

      expect(JSON.stringify(response.body)).toContain('email');
    });

    it('rejects a post over 100 % and a behörighet with no kind, naming the field', async () => {
      const post100 = await post(harness, 'teachers')
        .send({
          rows: [{ firstName: 'A', lastName: 'B', email: 'a@example.com', employmentPercent: 110 }],
        })
        .expect(400);
      expect(JSON.stringify(post100.body)).toContain('över 100 %');

      const noKind = await post(harness, 'teacher-qualifications')
        .send({ rows: [{ teacherEmail: 'a@example.com', subject: 'MA', minGrade: 7, maxGrade: 9 }] })
        .expect(400);
      // The message is the DTO's own sentence, prefixed with the row it is about.
      expect(JSON.stringify(noKind.body)).toContain('rows.0.Behörigheten är LEGITIMATION');
    });

    it('rejects a class name longer than the column, and a group typ the enum does not have', async () => {
      await post(harness, 'students')
        .send({
          academicYearId: YEAR_ID,
          rows: [{ firstName: 'A', lastName: 'B', email: 'a@example.com', className: 'x'.repeat(61) }],
        })
        .expect(400);

      const kind = await post(harness, 'groups')
        .send({ academicYearId: YEAR_ID, rows: [{ name: '7A', kind: 'undervisningsgrupp' }] })
        .expect(400);
      // The browser folds the Swedish word into the enum; the body never carries it.
      expect(JSON.stringify(kind.body)).toContain('kind: CLASS eller TEACHING_GROUP');
    });

    it('rejects a year that is not a uuid', async () => {
      await post(harness, 'students')
        .send({ academicYearId: '2026/2027', rows: [] })
        .expect(400);
    });

    it('rejects a recurrence that is not one of the three the enum has', async () => {
      const response = await post(harness, 'requirements')
        .send({
          academicYearId: YEAR_ID,
          rows: [
            {
              groupName: '7A',
              subject: 'MA',
              lessonsPerWeek: 3,
              minutesPerLesson: 60,
              recurrence: 'udda', // the Swedish the FILE carries; csv.ts folds it
            },
          ],
        })
        .expect(400);

      expect(JSON.stringify(response.body)).toContain('recurrence');
    });

    it('rejects a period date that is shaped right but does not exist', async () => {
      // 2026-02-30 passes /^\d{4}-\d{2}-\d{2}$/ and rolls over to 2026-03-02
      // in every JavaScript parser downstream — see is-calendar-date.ts.
      const response = await post(harness, 'requirements')
        .send({
          academicYearId: YEAR_ID,
          rows: [
            {
              groupName: '7A',
              subject: 'MA',
              lessonsPerWeek: 3,
              minutesPerLesson: 60,
              recurrence: 'ALL_WEEKS',
              startDate: '2026-02-30',
            },
          ],
        })
        .expect(400);

      expect(JSON.stringify(response.body)).toContain('startDate');
    });

    /*
     * The wire contract for the column set, both directions.
     *
     * The client reports the WHOLE header, because that is what "which columns
     * the file had" means. Narrowing the DTO to the five columns the server
     * actually consults was tried, and it turned an honest four-column upload
     * into a 400 — caught by a client test asserting the request body, which is
     * the only place the two halves meet. This pins it where they meet for
     * real.
     */
    it('accepts every column name the client can report', async () => {
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([]);
      harness.tx['subject']!['findMany']!.mockResolvedValue([]);
      harness.tx['user']!['findMany']!.mockResolvedValue([]);
      harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([]);
      Object.assign(harness.tx, { $queryRaw: jest.fn().mockResolvedValue([]) });

      await post(harness, 'requirements')
        .send({
          academicYearId: YEAR_ID,
          columns: [
            'groupName',
            'subject',
            'lessonsPerWeek',
            'minutesPerLesson',
            'teacherEmail',
            'coTeacherEmail',
            'recurrence',
            'startDate',
            'endDate',
          ],
          rows: [
            {
              groupName: '7A',
              subject: 'MA',
              lessonsPerWeek: 3,
              minutesPerLesson: 60,
              recurrence: 'ALL_WEEKS',
            },
          ],
        })
        .expect(201);
    });

    it('refuses a column name that is not a column', async () => {
      const response = await post(harness, 'requirements')
        .send({
          academicYearId: YEAR_ID,
          columns: ['groupName', 'teacherName'],
          rows: [
            {
              groupName: '7A',
              subject: 'MA',
              lessonsPerWeek: 3,
              minutesPerLesson: 60,
              recurrence: 'ALL_WEEKS',
            },
          ],
        })
        .expect(400);

      expect(JSON.stringify(response.body)).toContain('columns');
    });

    it('never lets a body carry the tenant id', async () => {
      await post(harness, 'teachers')
        .send({
          schoolId: 'some-other-school',
          rows: [{ firstName: 'A', lastName: 'B', email: 'a@example.com' }],
        })
        .expect(400);
    });
  });

  describe('RBAC', () => {
    it.each(['TEACHER', 'STUDENT', 'GUARDIAN'])(
      'denies %s on every import route',
      async (role) => {
        for (const path of [
          'subjects',
          'teachers',
          'students',
          'guardians',
          'groups',
          'room-types',
          'rooms',
          'group-members',
          'requirements',
          'teacher-qualifications',
          'teacher-duties',
          'timplan',
        ]) {
          await request(harness.app.getHttpServer())
            .post(`/api/v1/import/${path}`)
            .set('x-test-user', asUser({ role: role as never }))
            .send({ rows: [{ name: 'x' }] })
            .expect(403);
        }
      },
    );

    it('refuses the expedition salar, which are PLANERING like the Salar page, and writes nothing', async () => {
      const response = await request(harness.app.getHttpServer())
        .post('/api/v1/import/rooms')
        .set('x-test-user', asUser({ adminProfile: 'EXPEDITION' } as never))
        .send({ rows: [{ name: 'Sal A1' }] })
        .expect(403);

      expect(response.body).toMatchObject({ code: 'AREA_NOT_YOURS' });
      expect(harness.tx['room']!['create']!).not.toHaveBeenCalled();
    });

    it('refuses the planner the guardian import, which is PERSONAL like the people imports and the link on the people page, and writes nothing', async () => {
      const response = await request(harness.app.getHttpServer())
        .post('/api/v1/import/guardians')
        .set('x-test-user', asUser({ adminProfile: 'SCHEMALAGGARE' } as never))
        .send({ rows: [{ firstName: 'Gun', lastName: 'Ek', email: 'gun@example.com', studentEmail: 'alma@example.com' }] })
        .expect(403);

      expect(response.body).toMatchObject({ code: 'AREA_NOT_YOURS' });
      expect(harness.tx['user']!['createManyAndReturn']!).not.toHaveBeenCalled();
      expect(harness.tx['guardianStudent']!['createMany']!).not.toHaveBeenCalled();
    });

    it('lets the expedition, who writes the roster, import guardians', async () => {
      harness.tx['user']!['findMany']!.mockResolvedValue([]);

      // Past the guard to the handler: the pupil is not there, so the row is an error, not a 403.
      const response = await request(harness.app.getHttpServer())
        .post('/api/v1/import/guardians')
        .set('x-test-user', asUser({ adminProfile: 'EXPEDITION' } as never))
        .send({ rows: [{ firstName: 'Gun', lastName: 'Ek', email: 'gun@example.com', studentEmail: 'alma@example.com' }] })
        .expect(201);

      expect(response.body).toMatchObject({ created: 0, linked: 0, errors: [{ row: 1 }] });
    });

    it('403s a school admin with no school on the principal', async () => {
      await request(harness.app.getHttpServer())
        .post('/api/v1/import/room-types')
        .set('x-test-user', asUser({ schoolId: undefined }))
        .send({ rows: [{ name: 'Aula' }] })
        .expect(403);
    });
  });
});

describe('CSV import rate limit (e2e)', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    // Its own app: the limiter counts per process, so a shared one would leak
    // into — and be leaked into by — every other spec in this file.
    process.env['THROTTLE_LIMIT'] = '1000';
    harness = await createTestApp({ throttle: true });
  });

  afterAll(async () => {
    await harness.close();
  });

  it('cuts a runaway client off at the 10 imports/minute the controller declares', async () => {
    harness.tx['roomType']!['findMany']!.mockResolvedValue([]);
    harness.tx['roomType']!['create']!.mockResolvedValue({ id: 'rt-1' });

    const send = () =>
      request(harness.app.getHttpServer())
        .post('/api/v1/import/room-types')
        .set('x-test-user', asUser({}))
        .send({ rows: [{ name: 'Aula' }] });

    // The route limit (10) must bind before the global default (1000 in the
    // test environment), or the decorator is not doing anything.
    for (let i = 0; i < 10; i++) {
      await send().expect(201);
    }
    await send().expect(429);
  });
});
