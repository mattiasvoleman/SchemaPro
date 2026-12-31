import request from 'supertest';
import { Role } from '../src/auth/enums/role.enum';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

/** POST /api/v1/search (Sök): every administrator reads; the text is in the body. */
describe('search (e2e)', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();
  const path = '/api/v1/search';

  beforeAll(async () => {
    harness = await createTestApp();
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(() => {
    harness.tx['academicYear']!['findFirst']!.mockResolvedValue({ id: 'year' });
    for (const model of ['studentGroup', 'room', 'user']) harness.tx[model]!['findMany']!.mockResolvedValue([]);
  });

  it('answers every administrator, the läsare too, and no other role', async () => {
    for (const profile of ['FULL', 'REKTOR', 'SCHEMALAGGARE', 'EXPEDITION', 'LASARE']) {
      const response = await request(http()).post(path).set('x-test-user', asUser({ adminProfile: profile } as never)).send({ text: 'alma' }).expect(200);
      expect(response.body).toEqual({ groups: [], rooms: [], people: [], more: false });
    }
    for (const role of [Role.TEACHER, Role.STUDENT, Role.GUARDIAN]) {
      await request(http()).post(path).set('x-test-user', asUser({ role })).send({ text: 'alma' }).expect(403);
    }
  });

  it('takes two to a hundred characters in the body, and nothing else', async () => {
    const admin = asUser({ adminProfile: 'FULL' } as never);
    for (const body of [{}, { text: 'a' }, { text: '  a  ' }, { text: 'a'.repeat(101) }, { text: 7 }, { text: 'alma', note: 'x' }]) {
      await request(http()).post(path).set('x-test-user', admin).send(body).expect(400);
    }
    await request(http()).post(path).set('x-test-user', admin).send({ text: 'a'.repeat(100) }).expect(200);
  });
});
