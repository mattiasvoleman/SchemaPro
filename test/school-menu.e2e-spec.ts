import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

const BASE = '/api/v1/menu';
const RANGE = '?from=2027-01-11&to=2027-01-15';
const admin = asUser({});
const lasare = asUser({ adminProfile: 'LASARE' as never });
const expedition = asUser({ adminProfile: 'EXPEDITION' as never });
const teacher = asUser({ role: 'TEACHER' as never });
const pupil = asUser({ role: 'STUDENT' as never });
const guardian = asUser({ role: 'GUARDIAN' as never });
// A save takes no day older than the school keeps, so the day written is today's.
const TODAY = new Date().toISOString().slice(0, 10);
const BODY = { days: [{ date: TODAY, text: 'Soppa', previous: null }] };

/**
 * Matsedelns routes: who may reach them and what a request must be. The mocks stand in for the database, so these hold the role
 * and area gates, the validation and the shape of the answers; section 780 of rls-owner-checks.sql says who reads and writes which
 * row.
 */
describe('/api/v1/menu (e2e)', () => {
  let harness: TestHarness;
  const http = () => request(harness.app.getHttpServer());
  const get = (query = RANGE, as = admin) => http().get(`${BASE}${query}`).set('x-test-user', as);
  const put = (body: unknown, as = admin) => http().put(BASE).set('x-test-user', as).send(body as object);
  const menu = () => harness.tx['schoolMenuDay']!;

  beforeAll(async () => {
    harness = await createTestApp();
  });
  afterAll(async () => {
    await harness.close();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    menu()['findMany']!.mockResolvedValue([{ date: new Date('2027-01-11T00:00:00Z'), text: 'Fisk' }]);
    for (const method of ['deleteMany', 'createMany', 'update']) menu()[method]!.mockResolvedValue({ count: 0 });
    harness.tx.$executeRaw.mockResolvedValue(0);
  });

  it.each([
    ['an administrator', admin],
    ['a läsare', lasare],
    ['a teacher', teacher],
    ['a pupil', pupil],
    ['a guardian', guardian],
  ])('is read by %s', async (_who, as) => {
    const response = await get(RANGE, as).expect(200);
    expect(response.body).toEqual({ days: [{ date: '2027-01-11', text: 'Fisk' }] });
  });

  it('is read by nobody without a sign-in', async () => {
    await http().get(`${BASE}${RANGE}`).expect(401);
    await http().put(BASE).send(BODY).expect(401);
  });

  it.each([
    ['an administrator', admin],
    ['the expedition', expedition],
  ])('is written by %s, and the answer names the days changed since they were read', async (_who, as) => {
    menu()['findMany']!.mockResolvedValue([{ date: new Date(`${TODAY}T00:00:00Z`), text: 'Fisk' }]);
    const response = await put(BODY, as).expect(200);
    expect(response.body).toEqual({ changed: [TODAY] });
    expect(menu()['update']).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a läsare', lasare],
    ['a teacher', teacher],
    ['a pupil', pupil],
    ['a guardian', guardian],
  ])('is not written by %s', async (_who, as) => {
    await put(BODY, as).expect(403);
    expect(menu()['update']).not.toHaveBeenCalled();
    expect(menu()['createMany']).not.toHaveBeenCalled();
  });

  it.each([
    ['', 'both dates missing'],
    ['?from=2027-01-11', 'one date missing'],
    ['?from=2027-02-30&to=2027-03-01', 'a date that does not exist'],
    ['?from=2027-01-15&to=2027-01-11', 'the dates in the wrong order'],
    ['?from=2027-01-11&to=2027-03-01', 'more days than one read gives'],
  ])('refuses the read %p: %s', async (query) => {
    await get(query).expect(400);
    expect(menu()['findMany']).not.toHaveBeenCalled();
  });

  it('refuses a day older than the school keeps', async () => {
    const response = await put({ days: [{ date: '2020-01-07', text: 'Soppa' }] }).expect(400);
    expect(response.body).toMatchObject({ code: 'RANGE_TOO_LONG', params: { max: 400 } });
    expect(menu()['createMany']).not.toHaveBeenCalled();
  });

  it.each([
    ['no days', { days: [] }],
    ['a day without a text', { days: [{ date: '2027-01-11' }] }],
    ['a field it does not know', { days: [{ date: '2027-01-11', text: 'Soppa', portions: 3 }] }],
    ['a field beside the days', { days: BODY.days, week: 2 }],
    ['days that are no list', { days: 'Soppa' }],
  ])('refuses a save with %s', async (_what, body) => {
    await put(body).expect(400);
    expect(menu()['findMany']).not.toHaveBeenCalled();
  });
});
