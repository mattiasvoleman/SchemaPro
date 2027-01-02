import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';
import { NotificationDeliveryService } from '../src/notifications/notification-delivery.service';

const LESSON_ID = '44444444-4444-4444-8444-444444444444';
const STUDENT_A = '55555555-5555-4555-8555-555555555555';
const STUDENT_B = '66666666-6666-4666-8666-666666666666';
const TEACHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';
const PRIMARY_GROUP = '11111111-1111-4111-8111-aaaaaaaaaaaa';

/**
 * A lesson as the service selects it. `startsAt`/`endsAt` are instants for a
 * 09:00–09:45 Stockholm wall clock, which is what CalendarService writes.
 */
const LESSON = {
  id: LESSON_ID,
  schoolId: SCHOOL_ID,
  studentGroupId: PRIMARY_GROUP,
  date: new Date('2026-09-02T00:00:00.000Z'),
  startsAt: new Date('2026-09-02T07:00:00.000Z'),
  endsAt: new Date('2026-09-02T07:45:00.000Z'),
  subject: { name: 'Matematik' },
  school: { timezone: 'Europe/Stockholm' },
  extraGroups: [],
};

describe('POST /api/v1/attendance/report (e2e)', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestApp();
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  /** Puts `studentIds` on the lesson roster via the home-class membership. */
  const arrangeRoster = (studentIds: string[]) => {
    harness.tx['user']!['findMany']!.mockResolvedValue(
      studentIds.map((id) => ({ id, studentGroupId: PRIMARY_GROUP })),
    );
  };

  it('rejects unauthenticated requests', async () => {
    await request(harness.app.getHttpServer())
      .post('/api/v1/attendance/report')
      .send({ calendarLessonId: LESSON_ID, records: [] })
      .expect(401);
  });

  it('rejects students (RBAC)', async () => {
    await request(harness.app.getHttpServer())
      .post('/api/v1/attendance/report')
      .set('x-test-user', asUser({ role: 'STUDENT' as never }))
      .send({
        calendarLessonId: LESSON_ID,
        records: [{ studentId: STUDENT_A, status: 'PRESENT' }],
      })
      .expect(403);
  });

  it('rejects malformed payloads (validation pipe)', async () => {
    await request(harness.app.getHttpServer())
      .post('/api/v1/attendance/report')
      .set('x-test-user', asUser({ role: 'TEACHER' as never }))
      .send({ calendarLessonId: 'not-a-uuid', records: [] })
      .expect(400);
  });

  it('accepts a batch from an assigned teacher and writes records', async () => {
    harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(LESSON);
    harness.tx['calendarLessonTeacher']!['findUnique']!.mockResolvedValue({
      id: '77777777-7777-4777-8777-777777777777',
    });
    arrangeRoster([STUDENT_A, STUDENT_B]);
    // A is new, B is in the register already: an insert, and an update over an older mark.
    harness.tx['attendanceRecord']!['findMany']!.mockResolvedValue([{ studentId: STUDENT_B, status: 'PRESENT' }]);
    harness.tx['attendanceRecord']!['createMany']!.mockResolvedValue({ count: 1 });
    harness.tx['attendanceRecord']!['updateMany']!.mockResolvedValue({ count: 1 });

    const response = await request(harness.app.getHttpServer())
      .post('/api/v1/attendance/report')
      .set('x-test-user', asUser({ role: 'TEACHER' as never, userId: TEACHER_USER_ID }))
      .send({
        calendarLessonId: LESSON_ID,
        records: [
          { studentId: STUDENT_A, status: 'PRESENT' },
          { studentId: STUDENT_B, status: 'LATE', note: 'Bus delay' },
        ],
      })
      .expect(200);

    expect(response.body).toEqual({ created: 1, updated: 1 });
    expect(harness.tx['attendanceRecord']!['createMany']).toHaveBeenCalledTimes(1);
    expect(harness.tx['attendanceRecord']!['updateMany']).toHaveBeenCalledTimes(1);
  });

  it('a teacher’s submit that marks a pupil absent answers 200, writes the guardian’s notice without reading it back, and mails once after the response', async () => {
    const realFetch = globalThis.fetch;
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    process.env.RESEND_API_KEY = 'resend-key';
    try {
      harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(LESSON);
      harness.tx['calendarLessonTeacher']!['findUnique']!.mockResolvedValue({ id: '77777777-7777-4777-8777-777777777777' });
      // The roster, the pupil's name and the guardian's address, as each read asks.
      harness.tx['user']!['findMany']!.mockResolvedValue([
        { id: STUDENT_A, studentGroupId: PRIMARY_GROUP, firstName: 'Ella', lastName: 'Ek', email: 'vh@example.invalid' },
      ]);
      harness.tx['attendanceRecord']!['findMany']!.mockResolvedValue([]);
      harness.tx['attendanceRecord']!['createMany']!.mockResolvedValue({ count: 1 });
      // Nobody reported: app.reported_absences answers no row. app.absence_notice_guardians names the pupil's guardian.
      harness.tx['$queryRaw']!.mockImplementation((query: unknown) =>
        Promise.resolve(
          (Array.isArray(query) ? query.join('?') : String((query as { sql?: string }).sql)).includes('app.absence_notice_guardians(')
            ? [{ studentId: STUDENT_A, guardianId: '88888888-8888-4888-8888-888888888888' }]
            : [],
        ),
      );
      // The guardian's address, as the database says it when the delivery plans the mail.
      harness.outbound.directory.set('88888888-8888-4888-8888-888888888888', 'vh@example.invalid');

      await request(harness.app.getHttpServer())
        .post('/api/v1/attendance/report')
        .set('x-test-user', asUser({ role: 'TEACHER' as never, userId: TEACHER_USER_ID }))
        .send({ calendarLessonId: LESSON_ID, records: [{ studentId: STUDENT_A, status: 'ABSENT' }] })
        .expect(200);

      const { data } = harness.tx['notification']!['createMany']!.mock.calls[0]![0] as { data: Array<{ id: string; type: string }> };
      expect(data).toEqual([expect.objectContaining({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), type: 'ABSENCE_UNREPORTED' })]);
      expect(harness.tx['notification']!['createManyAndReturn']).not.toHaveBeenCalled();

      await new Promise((resolve) => setImmediate(resolve));
      await harness.app.get(NotificationDeliveryService).idle();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]![0]).toBe('https://api.resend.com/emails');
      expect(JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body).bcc).toEqual(['vh@example.invalid']);
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.RESEND_API_KEY;
    }
  });

  it('returns 403 when the teacher is not assigned to the lesson', async () => {
    harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(LESSON);
    harness.tx['calendarLessonTeacher']!['findUnique']!.mockResolvedValue(null);

    await request(harness.app.getHttpServer())
      .post('/api/v1/attendance/report')
      .set('x-test-user', asUser({ role: 'TEACHER' as never, userId: TEACHER_USER_ID }))
      .send({
        calendarLessonId: LESSON_ID,
        records: [{ studentId: STUDENT_A, status: 'PRESENT' }],
      })
      .expect(403);
  });

  it('returns 403 for a student who is not on the lesson roster', async () => {
    harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(LESSON);
    harness.tx['calendarLessonTeacher']!['findUnique']!.mockResolvedValue({
      id: '77777777-7777-4777-8777-777777777777',
    });
    // Nobody is a member of anything — the payload names a stranger.
    arrangeRoster([]);

    const response = await request(harness.app.getHttpServer())
      .post('/api/v1/attendance/report')
      .set('x-test-user', asUser({ role: 'TEACHER' as never, userId: TEACHER_USER_ID }))
      .send({
        calendarLessonId: LESSON_ID,
        records: [{ studentId: STUDENT_B, status: 'ABSENT' }],
      })
      .expect(403);

    expect(response.body.detail).toContain(STUDENT_B);
    expect(harness.tx['attendanceRecord']!['createMany']).not.toHaveBeenCalled();
    expect(harness.tx['attendanceRecord']!['updateMany']).not.toHaveBeenCalled();
  });

  it('applies the roster check to admins as well as teachers', async () => {
    harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(LESSON);
    arrangeRoster([]);

    await request(harness.app.getHttpServer())
      .post('/api/v1/attendance/report')
      .set('x-test-user', asUser({ role: 'SCHOOL_ADMIN' as never }))
      .send({
        calendarLessonId: LESSON_ID,
        records: [{ studentId: STUDENT_B, status: 'PRESENT' }],
      })
      .expect(403);

    expect(harness.tx['attendanceRecord']!['createMany']).not.toHaveBeenCalled();
    expect(harness.tx['attendanceRecord']!['updateMany']).not.toHaveBeenCalled();
  });

  it('returns 404 for a lesson outside the caller school (RLS semantics)', async () => {
    harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(null);

    await request(harness.app.getHttpServer())
      .post('/api/v1/attendance/report')
      .set('x-test-user', asUser({ role: 'SCHOOL_ADMIN' as never }))
      .send({
        calendarLessonId: LESSON_ID,
        records: [{ studentId: STUDENT_A, status: 'PRESENT' }],
      })
      .expect(404);
  });
});

describe('GET /api/v1/attendance/lessons/:lessonId/reported-absences (e2e)', () => {
  let harness: TestHarness;
  const path = `/api/v1/attendance/lessons/${LESSON_ID}/reported-absences`;

  beforeAll(async () => {
    harness = await createTestApp();
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(LESSON);
    // The pupil away all day is on the roster; the one away 06:00–08:00 is
    // too, but that ends an hour before the 09:00 lesson.
    harness.tx['$queryRaw']!.mockResolvedValue([
      { studentId: STUDENT_A, startTime: null, endTime: null },
      {
        studentId: STUDENT_B,
        startTime: new Date('1970-01-01T06:00:00.000Z'),
        endTime: new Date('1970-01-01T08:00:00.000Z'),
      },
    ]);
    harness.tx['user']!['findMany']!.mockResolvedValue([{ id: STUDENT_A, studentGroupId: PRIMARY_GROUP }]);
  });

  /** The day was asked of the function, never of the table a teacher may not read. */
  const expectAskedOfTheFunction = () => {
    const [query] = harness.tx['$queryRaw']!.mock.calls[0] as [{ sql: string; values: unknown[] }];
    expect(query.sql).toContain('FROM app.reported_absences(?::date)');
    expect(query.values).toEqual(['2026-09-02']);
    expect(harness.tx['absenceReport']!['findMany']).not.toHaveBeenCalled();
  };

  it('rejects unauthenticated requests', async () => {
    await request(harness.app.getHttpServer()).get(path).expect(401);
  });

  it.each(['STUDENT', 'GUARDIAN'])('rejects a %s (RBAC)', async (role) => {
    await request(harness.app.getHttpServer())
      .get(path)
      .set('x-test-user', asUser({ role: role as never }))
      .expect(403);
  });

  it('rejects a lesson id that is not a uuid', async () => {
    await request(harness.app.getHttpServer())
      .get('/api/v1/attendance/lessons/not-a-uuid/reported-absences')
      .set('x-test-user', asUser({ role: 'TEACHER' as never, userId: TEACHER_USER_ID }))
      .expect(400);
  });

  it('answers an admin with the ids of the lesson’s pupils reported away during it, and nothing else', async () => {
    const response = await request(harness.app.getHttpServer())
      .get(path)
      .set('x-test-user', asUser({ role: 'SCHOOL_ADMIN' as never }))
      .expect(200);

    expect(response.body).toEqual({ studentIds: [STUDENT_A] });
    expect(harness.tx['calendarLessonTeacher']!['findUnique']).not.toHaveBeenCalled();
    expectAskedOfTheFunction();
  });

  it('answers a teacher assigned to the lesson', async () => {
    harness.tx['calendarLessonTeacher']!['findUnique']!.mockResolvedValue({
      id: '77777777-7777-4777-8777-777777777777',
    });

    const response = await request(harness.app.getHttpServer())
      .get(path)
      .set('x-test-user', asUser({ role: 'TEACHER' as never, userId: TEACHER_USER_ID }))
      .expect(200);

    expect(response.body).toEqual({ studentIds: [STUDENT_A] });
    expectAskedOfTheFunction();
  });

  it('returns 403 to a teacher who is not assigned to the lesson, before any absence is read', async () => {
    harness.tx['calendarLessonTeacher']!['findUnique']!.mockResolvedValue(null);

    await request(harness.app.getHttpServer())
      .get(path)
      .set('x-test-user', asUser({ role: 'TEACHER' as never, userId: TEACHER_USER_ID }))
      .expect(403);

    expect(harness.tx['$queryRaw']).not.toHaveBeenCalled();
  });

  it('returns 404 for a lesson outside the caller school (RLS semantics)', async () => {
    harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(null);

    await request(harness.app.getHttpServer())
      .get(path)
      .set('x-test-user', asUser({ role: 'SCHOOL_ADMIN' as never }))
      .expect(404);
  });
});

describe('GET /api/v1/attendance/lessons/:lessonId/roster (e2e)', () => {
  let harness: TestHarness;
  const path = `/api/v1/attendance/lessons/${LESSON_ID}/roster`;

  beforeAll(async () => {
    harness = await createTestApp();
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(LESSON);
    // The home class holds Student A; the names are asked of the ids it answered.
    harness.tx['user']!['findMany']!.mockImplementation((query: { where: Record<string, unknown> }) =>
      Promise.resolve(
        'studentGroupId' in query.where
          ? [{ id: STUDENT_A, studentGroupId: PRIMARY_GROUP }]
          : [{ id: STUDENT_A, firstName: 'Ada', lastName: 'Ek' }],
      ),
    );
  });

  it('rejects unauthenticated requests', async () => {
    await request(harness.app.getHttpServer()).get(path).expect(401);
  });

  it.each(['STUDENT', 'GUARDIAN'])('rejects a %s (RBAC)', async (role) => {
    await request(harness.app.getHttpServer())
      .get(path)
      .set('x-test-user', asUser({ role: role as never }))
      .expect(403);
  });

  it('rejects a lesson id that is not a uuid', async () => {
    await request(harness.app.getHttpServer())
      .get('/api/v1/attendance/lessons/not-a-uuid/roster')
      .set('x-test-user', asUser({ role: 'TEACHER' as never, userId: TEACHER_USER_ID }))
      .expect(400);
  });

  it('answers an admin with the lesson’s active pupils by name, as the roster reader answers it', async () => {
    const response = await request(harness.app.getHttpServer())
      .get(path)
      .set('x-test-user', asUser({ role: 'SCHOOL_ADMIN' as never }))
      .expect(200);

    expect(response.body).toEqual({ students: [{ id: STUDENT_A, firstName: 'Ada', lastName: 'Ek' }] });
    expect(harness.tx['user']!['findMany']).toHaveBeenCalledWith({
      where: { studentGroupId: { in: [PRIMARY_GROUP] }, role: 'STUDENT', isActive: true },
      select: { id: true, studentGroupId: true },
    });
    expect(harness.tx['calendarLessonTeacher']!['findUnique']).not.toHaveBeenCalled();
  });

  it('answers a teacher assigned to the lesson', async () => {
    harness.tx['calendarLessonTeacher']!['findUnique']!.mockResolvedValue({
      id: '77777777-7777-4777-8777-777777777777',
    });

    const response = await request(harness.app.getHttpServer())
      .get(path)
      .set('x-test-user', asUser({ role: 'TEACHER' as never, userId: TEACHER_USER_ID }))
      .expect(200);

    expect(response.body).toEqual({ students: [{ id: STUDENT_A, firstName: 'Ada', lastName: 'Ek' }] });
  });

  it('returns 403 to a teacher who is not assigned to the lesson, before any pupil is read', async () => {
    harness.tx['calendarLessonTeacher']!['findUnique']!.mockResolvedValue(null);

    await request(harness.app.getHttpServer())
      .get(path)
      .set('x-test-user', asUser({ role: 'TEACHER' as never, userId: TEACHER_USER_ID }))
      .expect(403);

    expect(harness.tx['user']!['findMany']).not.toHaveBeenCalled();
  });

  it('returns 404 for a lesson outside the caller school (RLS semantics)', async () => {
    harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(null);

    await request(harness.app.getHttpServer())
      .get(path)
      .set('x-test-user', asUser({ role: 'SCHOOL_ADMIN' as never }))
      .expect(404);
  });
});

describe('GET /api/v1/attendance/missing (e2e)', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestApp();
  });

  afterAll(async () => {
    await harness.close();
  });

  // The class of the controller lists TEACHER: only the handler's own @Roles keeps a teacher out.
  it.each(['TEACHER', 'STUDENT', 'GUARDIAN'])('returns 403 to %s', async (role) => {
    await request(harness.app.getHttpServer())
      .get('/api/v1/attendance/missing?date=2026-10-16')
      .set('x-test-user', asUser({ role: role as never }))
      .expect(403);
  });

  it.each(['', '?date=2026-02-30', '?date=2026-13-01', '?date=16%20oktober'])('refuses %s', async (query) => {
    await request(harness.app.getHttpServer())
      .get(`/api/v1/attendance/missing${query}`)
      .set('x-test-user', asUser({ role: 'SCHOOL_ADMIN' as never }))
      .expect(400);
  });
});

describe('GET /api/v1/attendance/pupils/:studentId (e2e)', () => {
  let harness: TestHarness;
  const path = `/api/v1/attendance/pupils/${STUDENT_A}`;

  beforeAll(async () => {
    harness = await createTestApp();
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    harness.tx['user']!['findFirst']!.mockResolvedValue({ id: STUDENT_A, studentGroupId: PRIMARY_GROUP });
    harness.tx['studentEnrollment']!['findMany']!.mockResolvedValue([{ validFrom: new Date('2026-08-01T00:00:00.000Z'), validTo: null }]);
    harness.tx['calendarLesson']!['findMany']!.mockResolvedValue([
      { ...LESSON, status: 'SCHEDULED', subjectId: 'subject', participants: [] },
    ]);
    harness.tx['attendanceRecord']!['findMany']!.mockResolvedValue([{ calendarLessonId: LESSON_ID, status: 'LATE', note: null }]);
    harness.tx['school']!['findUnique']!.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    // The lesson's class list, as the register's write reads it.
    harness.tx['user']!['findMany']!.mockResolvedValue([{ id: STUDENT_A, studentGroupId: LESSON.studentGroupId }]);
  });

  // The class of the controller lists TEACHER: only the handler's own @Roles keeps a teacher out.
  it.each(['TEACHER', 'STUDENT', 'GUARDIAN'])('returns 403 to %s', async (role) => {
    await request(harness.app.getHttpServer())
      .get(`${path}?date=2026-09-02`)
      .set('x-test-user', asUser({ role: role as never }))
      .expect(403);
  });

  it.each(['', '?date=2026-02-30', '?date=i%20dag', '?date=2026-09-02&from=2026-09-01'])('refuses %s', async (query) => {
    await request(harness.app.getHttpServer())
      .get(`${path}${query}`)
      .set('x-test-user', asUser({ role: 'SCHOOL_ADMIN' as never }))
      .expect(400);
  });

  it('refuses an id that is none', async () => {
    await request(harness.app.getHttpServer())
      .get('/api/v1/attendance/pupils/someone?date=2026-09-02')
      .set('x-test-user', asUser({ role: 'SCHOOL_ADMIN' as never }))
      .expect(400);
  });

  it('answers an admin with the day’s lessons and what the register holds', async () => {
    const response = await request(harness.app.getHttpServer())
      .get(`${path}?date=2026-09-02`)
      .set('x-test-user', asUser({ role: 'SCHOOL_ADMIN' as never }))
      .expect(200);

    expect(response.body).toEqual({
      lessons: [
        {
          lessonId: LESSON_ID,
          subject: 'Matematik',
          startsAt: '2026-09-02T07:00:00.000Z',
          endsAt: '2026-09-02T07:45:00.000Z',
          cancelled: false,
          status: 'LATE',
          note: null,
          covered: false,
          registerMissing: false,
          ended: true,
          onRoster: true,
        },
      ],
      classSince: null,
    });
  });

  it('returns 404 where the id is no pupil of the school', async () => {
    harness.tx['user']!['findFirst']!.mockResolvedValue(null);

    await request(harness.app.getHttpServer())
      .get(`${path}?date=2026-09-02`)
      .set('x-test-user', asUser({ role: 'SCHOOL_ADMIN' as never }))
      .expect(404);
  });
});
