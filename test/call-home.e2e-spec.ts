import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

const PUPIL = '44444444-4444-4444-8444-444444444444';

/**
 * Ring hem's routes: who may reach them, what a request must be, and that no
 * answer is kept by a cache. The mocks stand in for the database; who reaches
 * which pupil, and which numbers, are the service spec's, the RLS section 810's
 * and the adapter probe's (rh1-rh7).
 */
describe('/api/v1/call-home (e2e)', () => {
  let harness: TestHarness;
  const http = () => request(harness.app.getHttpServer());

  beforeAll(async () => {
    harness = await createTestApp();
  });
  afterAll(async () => {
    await harness.close();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    // The mentor question, then the numbers.
    harness.tx.$queryRaw = jest.fn(async (statement: { sql: string }) => {
      if (statement.sql.includes('call_home_contacts')) return [];
      return statement.sql.includes('AS "ok"') ? [{ ok: true }] : [{ ids: [] }];
    });
  });

  it.each(['STUDENT', 'GUARDIAN', 'SCHOOL_ADMIN'])('refuses %s both routes, and asks the database nothing', async (role) => {
    const as = asUser({ role: role as never });
    await http().get('/api/v1/call-home/mentees').set('x-test-user', as).expect(403);
    await http().get(`/api/v1/call-home/students/${PUPIL}`).set('x-test-user', as).expect(403);
    expect(harness.tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('refuses nobody-in-particular without a token', async () => {
    await http().get('/api/v1/call-home/mentees').expect(401);
    await http().get(`/api/v1/call-home/students/${PUPIL}`).expect(401);
  });

  it('answers a teacher, and an administrator who teaches, with an answer no cache keeps', async () => {
    for (const as of [asUser({ role: 'TEACHER' as never }), asUser({ teaches: true })]) {
      const list = await http().get('/api/v1/call-home/mentees').set('x-test-user', as).expect(200);
      expect(list.body).toEqual({ pupils: [] });
      expect(list.headers['cache-control']).toBe('no-store');
      const one = await http().get(`/api/v1/call-home/students/${PUPIL}`).set('x-test-user', as).expect(200);
      expect(one.body).toEqual({ ofAge: false, pupilPhone: null, guardians: [] });
      expect(one.headers['cache-control']).toBe('no-store');
    }
  });

  it('refuses an id that is none', async () => {
    await http().get('/api/v1/call-home/students/elsa').set('x-test-user', asUser({ role: 'TEACHER' as never })).expect(400);
  });
});
