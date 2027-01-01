import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

/**
 * GET /api/v1/attendance/mine and .../mine/year over HTTP: who may ask, and that nothing in the
 * request says whose marks are read. That the database answers a pupil their
 * own marks alone is the RLS suite's and the adapter probe's, against Postgres.
 */

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const PUPIL = '55555555-5555-4555-8555-555555555555';
const OTHER = '66666666-6666-4666-8666-666666666666';

describe('the pupil’s own attendance (e2e)', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();
  const get = (who: string, query = '') => request(http()).get(`/api/v1/attendance/mine${query}`).set('x-test-user', who);
  /** The calls of the function that answers the marks: a tagged template, so its text is its pieces. */
  const markCalls = () => harness.tx.$queryRaw.mock.calls.filter((call) => String(call[0]).includes('pupil_own_attendance'));

  beforeAll(async () => {
    harness = await createTestApp();
  });
  afterAll(async () => {
    await harness.close();
  });

  beforeEach(() => {
    const { tx } = harness;
    tx.$queryRaw.mockReset();
    tx.$queryRaw.mockResolvedValue([]);
    harness.prisma.withRls.mockClear();
  });

  it('answers a pupil, about themselves whatever the request says', async () => {
    const student = asUser({ role: 'STUDENT' as never, userId: PUPIL, schoolId: SCHOOL });
    const response = await get(student, `?studentId=${OTHER}`).expect(200);
    expect(response.body).toEqual({ purgedBefore: null, records: [] });
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(harness.prisma.withRls).toHaveBeenCalledTimes(1);
    // The database's function takes no id, and nothing of the request is bound into the call.
    expect(markCalls()).toHaveLength(1);
    expect(markCalls()[0]).toHaveLength(1);
  });

  it('answers a läsår of the pupil’s own, and refuses a request that names a person or something that is no läsår', async () => {
    const student = asUser({ role: 'STUDENT' as never, userId: PUPIL, schoolId: SCHOOL });
    const year = (query = '') => request(http()).get(`/api/v1/attendance/mine/year${query}`).set('x-test-user', student);
    harness.tx.$queryRaw.mockImplementation((text: TemplateStringsArray) => Promise.resolve(String(text).includes('school_today') ? [{ today: '2026-11-03' }] : []));
    harness.tx.academicYear.findMany.mockResolvedValue([]);
    harness.tx.academicYear.findFirst.mockResolvedValue(null);
    const response = await year().expect(200);
    expect(response.body).toEqual({ year: null, years: [], purgedBefore: null, marked: 0, attended: 0, months: [] });
    expect(response.headers['cache-control']).toBe('private, no-store');
    await year(`?yearId=${OTHER}`).expect(404);
    harness.prisma.withRls.mockClear();
    await year(`?studentId=${OTHER}`).expect(400);
    await year('?yearId=2026').expect(400);
    expect(harness.prisma.withRls).not.toHaveBeenCalled();
  });

  it.each(['GUARDIAN', 'TEACHER', 'SCHOOL_ADMIN'])('refuses a %s with 403 before reading anything', async (role) => {
    await get(asUser({ role: role as never, schoolId: SCHOOL })).expect(403);
    await request(http()).get('/api/v1/attendance/mine/year').set('x-test-user', asUser({ role: role as never, schoolId: SCHOOL })).expect(403);
    // No transaction at all: the one door to the database, whatever the read would have been called.
    expect(harness.prisma.withRls).not.toHaveBeenCalled();
  });
});
