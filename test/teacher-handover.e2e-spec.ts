import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

const YEAR = 'b1111111-1111-4111-8111-111111111111';
const FROM = 'b2222222-2222-4222-8222-222222222222';
const TO = 'b3333333-3333-4333-8333-333333333333';
const URL = '/api/v1/teacher-handovers/preview';

const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
const body = { academicYearId: YEAR, fromTeacherId: FROM, toTeacherId: TO, fromDate: '2027-01-11' };

/**
 * Pröva en överlämning's route (V2a): who reaches it, what a request must be, and a school with two teachers and nothing to hand over going the whole way through the controller to the
 * service and back. The mocks stand in for the database; what the service answers about lessons, clashes and rows is held by its unit specs and by scripts/test/probe-overlamning.ts.
 */
describe('pröva en överlämning (e2e)', () => {
  let harness: TestHarness;
  const http = () => request(harness.app.getHttpServer());
  const admin = (adminProfile = 'FULL') => asUser({ adminProfile: adminProfile as never });

  beforeAll(async () => {
    harness = await createTestApp();
  });
  afterAll(async () => {
    await harness.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    const tx = harness.tx;
    tx['academicYear']!['findUnique']!.mockResolvedValue({ id: YEAR, startDate: day('2026-08-17'), endDate: day('2027-06-11'), gradeNumbering: 'NIOARIG' });
    tx['user']!['findMany']!.mockResolvedValue([
      { id: FROM, role: 'TEACHER', teaches: false, isActive: true, deactivatedAt: null, firstName: 'Fia', lastName: 'Före' },
      { id: TO, role: 'TEACHER', teaches: false, isActive: true, deactivatedAt: null, firstName: 'Teo', lastName: 'Ting' },
    ]);
    tx['school']!['findUnique']!.mockResolvedValue({ timezone: 'Europe/Stockholm' });
  });

  it('lists the posts that change teacher ahead to every administrator, and refuses a year that is no id', async () => {
    const list = '/api/v1/teacher-handovers/upcoming';
    harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([]);
    await http().get(`${list}?academicYearId=${YEAR}`).expect(401);
    await http().get(`${list}?academicYearId=${YEAR}`).set('x-test-user', asUser({ role: 'TEACHER' as never })).expect(403);
    for (const profile of ['FULL', 'SCHEMALAGGARE', 'EXPEDITION', 'LASARE']) {
      const answer = await http().get(`${list}?academicYearId=${YEAR}`).set('x-test-user', admin(profile)).expect(200);
      expect(answer.body).toEqual({ posts: [] });
    }
    await http().get(`${list}?academicYearId=next`).set('x-test-user', admin()).expect(400);
  });

  it('refuses a request with no token and everybody who is no administrator', async () => {
    await http().post(URL).send(body).expect(401);
    for (const role of ['TEACHER', 'STUDENT', 'GUARDIAN']) {
      await http().post(URL).set('x-test-user', asUser({ role: role as never })).send(body).expect(403);
    }
    expect(harness.tx['user']!['findMany']).not.toHaveBeenCalled();
  });

  it('asks both areas: rektor, schemaläggare and full administrators pass, expedition and läsare do not', async () => {
    for (const profile of ['EXPEDITION', 'LASARE']) {
      const refused = await http().post(URL).set('x-test-user', admin(profile)).send(body).expect(403);
      expect(refused.body.code).toBe('AREA_NOT_YOURS');
    }
    for (const profile of ['FULL', 'REKTOR', 'SCHEMALAGGARE']) {
      const answer = await http().post(URL).set('x-test-user', admin(profile)).send(body).expect(200);
      expect(answer.body).toMatchObject({
        academicYearId: YEAR,
        fromDate: '2027-01-11',
        canRun: true,
        fromTeacher: { firstName: 'Fia' },
        toTeacher: { firstName: 'Teo' },
        posts: [],
        lessons: [],
        duties: [],
        shifts: [],
        classes: [],
        exams: [],
        summary: { posts: 0, lessons: 0, lessonsClashing: 0, duties: 0, shifts: 0, classes: 0, exams: 0 },
        calendar: { takenOver: 0, becomesOrdinary: 0, otherSubstitute: 0, passed: 0, passedWithAttendance: 0, manual: 0, leavingSubstitutes: 0, cancelled: 0, clashing: 0, staying: 0 },
      });
    }
  });

  it('refuses a request that is not one', async () => {
    for (const wrong of [
      { ...body, academicYearId: 'no' },
      { ...body, fromDate: undefined },
      { ...body, requirementIds: 'r1' },
      { ...body, lessonIds: ['l1'] },
      { ...body, extra: true },
      // A list is left out or given: null is neither.
      ...['requirementIds', 'lessonIds', 'dutyIds', 'supervisionShiftIds', 'classGroupIds', 'examIds'].map((list) => ({ ...body, [list]: null })),
    ]) {
      await http().post(URL).set('x-test-user', admin()).send(wrong).expect(400);
    }
    expect(harness.tx['user']!['findMany']).not.toHaveBeenCalled();
  });

  it('says why a handover cannot be asked, and 404 for a year that is not there', async () => {
    const same = await http().post(URL).set('x-test-user', admin()).send({ ...body, toTeacherId: FROM }).expect(400);
    expect(same.body.code).toBe('TEACHER_HANDOVER_SAME_TEACHER');
    harness.tx['academicYear']!['findUnique']!.mockResolvedValue(null);
    const gone = await http().post(URL).set('x-test-user', admin()).send(body).expect(404);
    expect(gone.body.code).toBe('ACADEMIC_YEAR_NOT_FOUND');
  });
});
