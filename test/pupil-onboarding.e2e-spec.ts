import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

const PUPIL = 'd0000000-0000-4000-8000-000000000001';
const GROUP = 'c0000000-0000-4000-8000-000000000001';
/** Who writes Planering, and with it which pupils a group holds. */
const PLANNERS = ['FULL', 'REKTOR', 'SCHEMALAGGARE'];
const PROFILES = ['FULL', 'REKTOR', 'SCHEMALAGGARE', 'EXPEDITION', 'LASARE'];

/**
 * Ny elev's routes: who may reach them and what a request must be. The mocks stand in for the database; the rules are
 * src/users/pupil-onboarding.spec.ts's and src/resources/student-groups.service.spec.ts's.
 */
describe('Ny elev (e2e)', () => {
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
    harness.tx['user']!['findFirst']!.mockResolvedValue({
      id: PUPIL,
      firstName: 'Elsa',
      lastName: 'Ek',
      email: null,
      phone: null,
      isActive: true,
      invitedAt: null,
      adultDate: null,
      studentGroup: null,
    });
    harness.tx['academicYear']!['findFirst']!.mockResolvedValue(null);
    harness.tx['guardianStudent']!['findMany']!.mockResolvedValue([]);
    harness.tx['studentGroup']!['findUnique']!.mockResolvedValue({ halfOfId: null, halfOf: null });
    harness.tx['user']!['findMany']!.mockResolvedValue([{ id: PUPIL }]);
    harness.tx.$queryRaw.mockResolvedValue([]);
  });

  describe('GET /api/v1/pupil-onboarding/:studentId', () => {
    const path = `/api/v1/pupil-onboarding/${PUPIL}`;

    it('is read by every administrator profile, the läsare included', async () => {
      for (const adminProfile of PROFILES) {
        const response = await http().get(path).set('x-test-user', asUser({ adminProfile: adminProfile as never })).expect(200);
        expect(response.body.remaining.map((row: { code: string }) => row.code)).toEqual(['NO_CLASS', 'NO_GUARDIAN']);
      }
    });

    it.each(['TEACHER', 'STUDENT', 'GUARDIAN'])('refuses %s', async (role) => {
      await http().get(path).set('x-test-user', asUser({ role: role as never })).expect(403);
      expect(harness.tx['user']!['findFirst']).not.toHaveBeenCalled();
    });

    it('refuses no token, and an id that is none', async () => {
      await http().get(path).expect(401);
      await http().get('/api/v1/pupil-onboarding/elsa').set('x-test-user', asUser({})).expect(400);
    });
  });

  describe.each(['put', 'delete'] as const)('%s /api/v1/student-groups/:id/members/:studentId', (verb) => {
    const path = `/api/v1/student-groups/${GROUP}/members/${PUPIL}`;

    it.each(PROFILES)('is Planering’s: %s', async (adminProfile) => {
      const status = PLANNERS.includes(adminProfile) ? 200 : 403;
      await http()[verb](path).set('x-test-user', asUser({ adminProfile: adminProfile as never })).expect(status);
      expect(harness.tx['studentGroup']!['findUnique']!.mock.calls.length > 0).toBe(status === 200);
    });

    it('refuses an id that is none', async () => {
      await http()[verb](`/api/v1/student-groups/${GROUP}/members/elsa`).set('x-test-user', asUser({})).expect(400);
    });
  });
});
