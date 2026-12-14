import request from 'supertest';
import { Role } from '../src/auth/enums/role.enum';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

/*
 * P4, g433 L-3: A NUL CHARACTER (U+0000) IN ANY TEXT OF A REQUEST IS A 400, ON THE ROUTES THAT HAVE NO SENTENCE OF THEIR OWN FOR IT, THROUGH THE REAL FILTER.
 *
 * The database cannot store it (22021 for text, 22P05 for jsonb), and a request that reached it was a 500. The unit spec (src/common/nul-free-text.interceptor.spec.ts)
 * holds the walk; here the route is a real one with a real guard in front of it, and the answer is the one a page words (the code, no params).
 */

const NUL = '\u0000';

describe('A NUL character in a text of a request (e2e)', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();
  const admin = () => asUser({});

  beforeAll(async () => {
    harness = await createTestApp();
  });
  afterAll(async () => {
    await harness.close();
  });
  beforeEach(() => jest.clearAllMocks());

  it('is a 400 TEXT_HAS_NUL_CHARACTER in a field of the body of a route with no sentence of its own, and nothing is written', async () => {
    const response = await request(http()).post('/api/v1/rooms').set('x-test-user', admin()).send({ name: `Sal${NUL}1` }).expect(400);

    expect(response.body).toMatchObject({ status: 400, code: 'TEXT_HAS_NUL_CHARACTER' });
    expect(response.body.params).toBeUndefined();
    expect(harness.tx['room']!['create']!).not.toHaveBeenCalled();
    // Nothing of the text is in the answer: not the value, not the field.
    expect(JSON.stringify(response.body)).not.toContain('Sal');
  });

  it('is a 400 TEXT_HAS_NUL_CHARACTER in the path too (%00), before the id is judged to be no uuid', async () => {
    const response = await request(http()).delete('/api/v1/rooms/Sal%00').set('x-test-user', admin()).expect(400);

    expect(response.body).toMatchObject({ status: 400, code: 'TEXT_HAS_NUL_CHARACTER' });
    expect(harness.tx['room']!['delete']!).not.toHaveBeenCalled();
  });

  it('is not a thing for a text that merely spells it: the six characters \\u0000 as the user typed them go on to the route', async () => {
    const response = await request(http()).post('/api/v1/rooms').set('x-test-user', admin()).send({ name: 'Sal \\u0000 1' });

    expect(response.body.code).not.toBe('TEXT_HAS_NUL_CHARACTER');
  });

  it('is told after the guards: a teacher who sends one to a route that is not hers hears 403, as with any body', async () => {
    const response = await request(http()).post('/api/v1/rooms').set('x-test-user', asUser({ role: Role.TEACHER })).send({ name: `Sal${NUL}` }).expect(403);

    expect(response.body.code).not.toBe('TEXT_HAS_NUL_CHARACTER');
  });

  describe('an import, which has its own door for its lists', () => {
    const teacher = (over: Record<string, unknown> = {}) => ({ firstName: 'Karin', lastName: 'Ek', email: 'karin.ek@example.com', ...over });
    const importing = (path: string) => request(http()).post(`/api/v1/import/${path}`).set('x-test-user', admin());

    it('keeps the door’s answer for a NUL in a row: the rows by the file’s own numbers (IMPORT_NUL_CHARACTER), not this one', async () => {
      const response = await importing('teachers').send({ rows: [teacher(), teacher({ lastName: `E${NUL}k`, email: 'x@example.com' })] }).expect(400);

      expect(response.body).toMatchObject({ code: 'IMPORT_NUL_CHARACTER', params: { rows: '2', last: '', count: 1, more: 0, source: 'FILE' } });
    });
  });
});
