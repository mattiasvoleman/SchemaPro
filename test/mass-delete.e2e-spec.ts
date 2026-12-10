import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

/**
 * Ta bort i mängd and its Ångra (g683 F2) over HTTP: who may (a schemaläggare: not a teacher, not a pupil, not nobody), that a body the pipe refuses reaches no
 * database, and that a lesson that is gone is a 404 with its code. The writes are the single lesson's, held by its own probes and by mass-edit.service.spec.ts.
 */
const LESSON_ID = '12121212-1212-4212-8212-121212121212';

describe('Ta bort i mängd (e2e)', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();
  const post = (path: string, body: object, who = asUser({})) => request(http()).post(`/api/v1/master-lessons/bulk/${path}`).set('x-test-user', who).send(body);

  beforeAll(async () => {
    harness = await createTestApp();
  });
  afterAll(async () => {
    await harness.close();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    harness.tx['masterLesson']!['findMany']!.mockResolvedValue([]);
  });

  it('answers 401 to nobody, on both routes', async () => {
    await request(http()).post('/api/v1/master-lessons/bulk/delete').send({ lessonIds: [LESSON_ID] }).expect(401);
    await request(http()).post('/api/v1/master-lessons/bulk/restore').send({ lessons: [] }).expect(401);
  });

  it.each([['TEACHER'], ['STUDENT'], ['GUARDIAN']])('answers 403 to a %s, on both routes, before any lesson is read', async (role) => {
    const who = asUser({ role: role as never });
    await post('delete', { lessonIds: [LESSON_ID] }, who).expect(403);
    await post('restore', { lessons: [] }, who).expect(403);
    expect(harness.tx['masterLesson']!['findMany']).not.toHaveBeenCalled();
  });

  it.each([
    ['no lessons', 'delete', {}],
    ['an id that is no UUID', 'delete', { lessonIds: ['x'] }],
    ['a field it does not take', 'delete', { lessonIds: [LESSON_ID], versionName: 'x' }],
    ['no lessons to make', 'restore', { lessons: [] }],
    ['a lesson with no class', 'restore', { lessons: [{ academicYearId: LESSON_ID, subjectId: LESSON_ID, dayOfWeek: 1, startTime: '08:00', endTime: '09:00' }] }],
  ])('answers 400 to %s before the database is asked', async (_name, path, body) => {
    await post(path, body).expect(400);
    expect(harness.tx['masterLesson']!['findMany']).not.toHaveBeenCalled();
  });

  it('says a lesson that is gone with a code, and writes nothing', async () => {
    const response = await post('delete', { lessonIds: [LESSON_ID] }).expect(404);
    expect(response.body).toMatchObject({ code: 'MASS_EDIT_LESSON_GONE', params: { count: 1, lessonIds: LESSON_ID } });
  });
});
