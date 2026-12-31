import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

/**
 * GET /api/v1/attendance/mine over HTTP: who may ask, and that nothing in the
 * request says whose marks are read. That the arms confine the pupil to their
 * own rows is the RLS suite's and the adapter probe's, against Postgres.
 */

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const PUPIL = '55555555-5555-4555-8555-555555555555';
const OTHER = '66666666-6666-4666-8666-666666666666';

describe('the pupil’s own attendance (e2e)', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();
  const get = (who: string, query = '') => request(http()).get(`/api/v1/attendance/mine${query}`).set('x-test-user', who);

  beforeAll(async () => {
    harness = await createTestApp();
  });
  afterAll(async () => {
    await harness.close();
  });

  beforeEach(() => {
    const { tx } = harness;
    tx.attendanceRecord.findMany.mockReset();
    tx.attendanceRecord.findMany.mockResolvedValue([]);
    tx.$queryRaw.mockReset();
    tx.$queryRaw.mockResolvedValue([]);
  });

  it('answers a pupil, about themselves whatever the request says', async () => {
    const student = asUser({ role: 'STUDENT' as never, userId: PUPIL, schoolId: SCHOOL });
    const response = await get(student, `?studentId=${OTHER}`).expect(200);
    expect(response.body).toEqual({ purgedBefore: null, records: [] });
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(harness.tx.attendanceRecord.findMany.mock.calls[0][0].where).toEqual({ schoolId: SCHOOL, studentId: PUPIL });
  });

  it.each(['GUARDIAN', 'TEACHER', 'SCHOOL_ADMIN'])('refuses a %s with 403 before reading anything', async (role) => {
    await get(asUser({ role: role as never, schoolId: SCHOOL })).expect(403);
    expect(harness.tx.attendanceRecord.findMany).not.toHaveBeenCalled();
  });
});
