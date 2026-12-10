import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

/**
 * Dela en lektion från en vecka (E6-2) over HTTP, through the real routes, guards, pipe and exception filter: who may (a schemaläggare: not a teacher, not a pupil,
 * not nobody), that a date that is no YYYY-MM-DD is a 400 before the service is asked, that the refusals of the cut reach the client as a problem with its code
 * (the filter forwards a code and flat params, and drops every other field), and that the merge's candidates are a GET that writes nothing. The windows and the
 * rows are the database probe (probe-dela-lektion.ts).
 */
const LESSON_ID = '12121212-1212-4212-8212-121212121212';
const OTHER_ID = '13131313-1313-4313-8313-131313131313';

describe('Dela en lektion från en vecka (e2e)', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();
  const admin = () => asUser({});
  const split = (body: object, who = admin(), id = LESSON_ID) => request(http()).post(`/api/v1/master-lessons/${id}/split`).set('x-test-user', who).send(body);

  beforeAll(async () => {
    harness = await createTestApp();
  });
  afterAll(async () => {
    await harness.close();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    harness.tx['masterLesson']!['findUnique']!.mockResolvedValue(null);
  });

  describe('who may', () => {
    it('answers 401 to nobody, on all three routes', async () => {
      await request(http()).post(`/api/v1/master-lessons/${LESSON_ID}/split`).send({ from: '2026-11-02' }).expect(401);
      await request(http()).post('/api/v1/master-lessons/merge').send({ firstId: LESSON_ID, secondId: OTHER_ID }).expect(401);
      await request(http()).get(`/api/v1/master-lessons/${LESSON_ID}/merge-candidates`).expect(401);
    });

    it.each([['TEACHER'], ['STUDENT'], ['GUARDIAN']])('answers 403 to a %s, on all three routes, before any lesson is read', async (role) => {
      const who = asUser({ role: role as never });
      await split({ from: '2026-11-02' }, who).expect(403);
      await request(http()).post('/api/v1/master-lessons/merge').set('x-test-user', who).send({ firstId: LESSON_ID, secondId: OTHER_ID }).expect(403);
      await request(http()).get(`/api/v1/master-lessons/${LESSON_ID}/merge-candidates`).set('x-test-user', who).expect(403);
      expect(harness.tx['masterLesson']!['findUnique']).not.toHaveBeenCalled();
    });
  });

  describe('what is asked', () => {
    it.each([
      ['a timestamp', { from: '2026-11-02T00:00:00Z' }],
      ['no from', {}],
      ['a to that is a timestamp', { from: '2026-11-02', to: '2026-11-13T23:59:59Z' }],
    ])('answers 400 to %s before the lesson is read', async (_name, body) => {
      const response = await split(body).expect(400);
      expect(JSON.stringify(response.body)).toMatch(/ÅÅÅÅ-MM-DD|must be a string|from|to/);
      expect(harness.tx['masterLesson']!['findUnique']).not.toHaveBeenCalled();
    });

    it('answers 400 to an id that is no UUID, and 404 to a lesson that is not there', async () => {
      await split({ from: '2026-11-02' }, admin(), 'not-a-uuid').expect(400);
      await split({ from: '2026-11-02' }).expect(404);
      await request(http()).get(`/api/v1/master-lessons/${LESSON_ID}/merge-candidates`).set('x-test-user', admin()).expect(404);
      await request(http()).post('/api/v1/master-lessons/merge').set('x-test-user', admin()).send({ firstId: LESSON_ID, secondId: LESSON_ID }).expect(400);
    });
  });

  describe('the change a cut may carry (E6-3)', () => {
    it.each([
      ['null', null],
      ['a list', []],
      ['a field that is none of a lesson', { from: 1 }],
      ['a time that is no time', { startTime: 'tio' }],
      ['a day outside the week', { dayOfWeek: 8 }],
    ])('answers 400 to a change that is %s, before the lesson is read', async (_name, change) => {
      await split({ from: '2026-11-02', change }).expect(400);
      expect(harness.tx['masterLesson']!['findUnique']).not.toHaveBeenCalled();
    });

    it.each([['recurrence', 'ODD_WEEKS'], ['startDate', '2026-11-09'], ['endDate', null]])('answers 400 SPLIT_CHANGE_WINDOW to a change of %s: the weeks are what the cut sets', async (field, value) => {
      const response = await split({ from: '2026-11-02', change: { [field]: value } }).expect(400);
      expect(response.body).toMatchObject({ code: 'SPLIT_CHANGE_WINDOW' });
      expect(harness.tx['masterLesson']!['findUnique']).not.toHaveBeenCalled();
    });

    it('takes a change a PATCH would take, and answers 404 for a lesson that is not there', async () => {
      await split({ from: '2026-11-02', change: { dayOfWeek: 2, startTime: '10:00', endTime: '11:00', teacherId: null, expected: { dayOfWeek: 1 } } }).expect(404);
    });
  });

  describe('what a refusal says', () => {
    const lesson = (over: object = {}) => ({
      id: LESSON_ID,
      schoolId: '33333333-3333-4333-8333-333333333333',
      academicYearId: '44444444-4444-4444-8444-444444444444',
      subjectId: '99999999-9999-4999-8999-999999999999',
      studentGroupId: '88888888-8888-4888-8888-888888888888',
      teacherId: null,
      coTeacherId: null,
      roomId: null,
      dayOfWeek: 3,
      startTime: new Date('1970-01-01T10:00:00.000Z'),
      endTime: new Date('1970-01-01T11:00:00.000Z'),
      isLocked: false,
      isParked: false,
      isGenerated: false,
      fromPlacement: false,
      exemptFrom: [],
      recurrence: 'ALL_WEEKS',
      startDate: null,
      endDate: null,
      extraGroups: [],
      participants: [],
      academicYear: { startDate: new Date('2026-08-17T00:00:00.000Z'), endDate: new Date('2027-06-11T00:00:00.000Z') },
      studentGroup: { gradeLevel: 7 },
      ...over,
    });

    beforeEach(() => {
      harness.tx['masterLesson']!['findUnique']!.mockResolvedValue(lesson());
      harness.tx.$queryRaw.mockImplementation(async (query: unknown) => {
        const text = Array.isArray(query) ? (query as string[]).join('?') : (((query as { strings?: string[] }).strings ?? []) as string[]).join('?');
        return /FOR NO KEY UPDATE/.test(text) ? [{ id: LESSON_ID }] : [];
      });
      harness.tx['schoolBreak']!['findMany']!.mockResolvedValue([]);
    });

    it('is a 400 with the code of the refusal and a sentence, for a day that is no Monday', async () => {
      const response = await split({ from: '2026-11-03' }).expect(400);
      expect(response.body).toMatchObject({ code: 'SPLIT_FROM_NOT_A_MONDAY' });
      expect(JSON.stringify(response.body)).toContain('måndag');
    });

    it('is a 409 with MERGE_NOT_THE_SAME and the fields that differ as a flat param (the filter drops every other field of the body)', async () => {
      harness.tx.$queryRaw.mockImplementation(async (query: unknown) => {
        const text = Array.isArray(query) ? (query as string[]).join('?') : (((query as { strings?: string[] }).strings ?? []) as string[]).join('?');
        return /FOR NO KEY UPDATE/.test(text) ? [{ id: LESSON_ID }, { id: OTHER_ID }] : [];
      });
      harness.tx['masterLesson']!['findUnique']!.mockImplementation(async ({ where }: { where: { id: string } }) =>
        where.id === LESSON_ID ? lesson({ endDate: new Date('2026-11-01T00:00:00.000Z') }) : lesson({ id: OTHER_ID, teacherId: '55555555-5555-4555-8555-555555555555', roomId: '66666666-6666-4666-8666-666666666666', startDate: new Date('2026-11-02T00:00:00.000Z') }),
      );
      const response = await request(http()).post('/api/v1/master-lessons/merge').set('x-test-user', admin()).send({ firstId: LESSON_ID, secondId: OTHER_ID }).expect(409);
      expect(response.body).toMatchObject({ code: 'MERGE_NOT_THE_SAME', params: { fields: 'lärare, sal' } });
      expect(response.body.detail).toContain('lärare');
    });

    it('is a 409 with LESSON_IS_PLACED for a lesson Generera wrote from a förläggning', async () => {
      harness.tx['masterLesson']!['findUnique']!.mockResolvedValue(lesson({ fromPlacement: true }));
      const response = await split({ from: '2026-11-02' }).expect(409);
      expect(response.body).toMatchObject({ code: 'LESSON_IS_PLACED' });
    });
  });
});
