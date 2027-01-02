import request from 'supertest';
import { Role } from '../src/auth/enums/role.enum';
import { recordedReads } from './utils/recorded-reads';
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
    jest.clearAllMocks();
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

  it("answers the huvudman's reader, and hands the hits to the läslogg as their other reads are (the database names the reader)", async () => {
    const pupil = { id: '88888888-8888-4888-8888-888888888888', role: 'STUDENT', firstName: 'Alma', lastName: 'Ek', isActive: true, teaches: false, studentGroupId: null, studentGroup: null };
    harness.tx['user']!['findMany']!.mockResolvedValueOnce([pupil]);
    const reader = asUser({
      userId: undefined,
      adminProfile: 'LASARE',
      hrRead: false,
      channel: 'WEB',
      huvudman: { id: '55555555-5555-4555-8555-555555555555', name: 'Exempelby kommun', memberId: '66666666-6666-4666-8666-666666666666', role: 'PLANERARE', firstName: 'Pia', lastName: 'P' },
    } as never);

    const response = await request(http()).post(path).set('x-test-user', reader).send({ text: 'alma' }).expect(200);

    expect(response.body.people.map((found: { id: string }) => found.id)).toEqual([pupil.id]);
    expect(recordedReads(harness.tx)).toEqual([{ kind: 'PEOPLE', channel: 'WEB', ids: [pupil.id] }]);
  });

  it('takes two to a hundred characters in the body, and nothing else', async () => {
    const admin = asUser({ adminProfile: 'FULL' } as never);
    for (const body of [{}, { text: 'a' }, { text: '  a  ' }, { text: 'a'.repeat(101) }, { text: 7 }, { text: 'alma', note: 'x' }]) {
      await request(http()).post(path).set('x-test-user', admin).send(body).expect(400);
    }
    await request(http()).post(path).set('x-test-user', admin).send({ text: 'a'.repeat(100) }).expect(200);
  });

  it('takes only: PUPILS, and then asks for active pupils and for no class or room', async () => {
    const admin = asUser({ adminProfile: 'FULL' } as never);
    await request(http()).post(path).set('x-test-user', admin).send({ text: 'alma', only: 'GUARDIANS' }).expect(400);
    harness.tx['room']!['findMany']!.mockClear();
    harness.tx['user']!['findMany']!.mockClear();

    await request(http()).post(path).set('x-test-user', admin).send({ text: 'alma', only: 'PUPILS' }).expect(200);

    expect(harness.tx['room']!['findMany']).not.toHaveBeenCalled();
    expect(harness.tx['user']!['findMany']!.mock.calls[0]![0].where).toMatchObject({ role: 'STUDENT', isActive: true });
  });

  it('asks for a composed "å" whichever way it was written', async () => {
    harness.tx['room']!['findMany']!.mockClear();

    await request(http()).post(path).set('x-test-user', asUser({ adminProfile: 'FULL' } as never)).send({ text: 'Åsa'.normalize('NFD') }).expect(200);

    expect(harness.tx['room']!['findMany']!.mock.calls[0]![0].where.AND).toEqual([{ name: { contains: 'Åsa'.normalize('NFC'), mode: 'insensitive' } }]);
  });
});
