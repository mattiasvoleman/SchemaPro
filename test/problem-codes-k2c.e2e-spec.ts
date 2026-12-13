import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

/**
 * K2c: koderna vars mening har ett värde, genom det riktiga problem-JSON-filtret. Gatewayens enhetsprov läser `getResponse()`, och filtret släpper hela `params` om ett värde
 * inte är ett tal eller en kort sträng, så bara en rad genom filtret ser det en sida läser. Importens dörr på värdena har sina rader i import.e2e-spec.ts.
 */
describe('K2c: koder med värden genom filtret', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();
  const admin = () => asUser({});

  beforeAll(async () => {
    harness = await createTestApp();
  });
  afterAll(async () => {
    await harness.close();
  });
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('RANGE_TOO_LONG: taket ligger platt i params.max och meningen är kvar i detail', async () => {
    const refused = await request(http()).get('/api/v1/school-day?from=2027-03-01&to=2027-03-29').set('x-test-user', admin()).expect(400);
    expect(refused.body).toMatchObject({ status: 400, code: 'RANGE_TOO_LONG', params: { max: 7 }, detail: 'to: högst 7 dagar från from.' });
    expect(Object.keys(refused.body.params)).toEqual(['max']);
  });

  it('LOAD_HORIZON_UNKNOWN: värdet som frågades efter ligger i params.value', async () => {
    const refused = await request(http())
      .get('/api/v1/staffing/load?academicYearId=44444444-4444-4444-8444-444444444444&horizon=yearly')
      .set('x-test-user', admin())
      .expect(400);
    expect(refused.body).toMatchObject({ status: 400, code: 'LOAD_HORIZON_UNKNOWN', params: { value: 'yearly' } });
  });

  it('en rad i lovkalendern utanför läsåret: den inre koden, dess params och lovets namn, platt genom filtret', async () => {
    harness.tx['$queryRaw']!.mockResolvedValue([{ startDate: new Date('2026-08-17T00:00:00.000Z'), endDate: new Date('2027-06-11T00:00:00.000Z') }] as never);
    const refused = await request(http())
      .post('/api/v1/school-breaks/calendar')
      .set('x-test-user', admin())
      .send({ academicYearId: '44444444-4444-4444-8444-444444444444', breaks: [{ name: 'Sommarlov', startDate: '2027-06-07', endDate: '2027-06-18' }] })
      .expect(400);
    expect(refused.body).toMatchObject({
      status: 400,
      code: 'DATE_OUTSIDE_ACADEMIC_YEAR',
      params: { field: 'endDate', start: '2026-08-17', end: '2027-06-11', breakName: 'Sommarlov' },
      detail: 'breaks[0]: endDate must fall inside the academic year (2026-08-17 to 2027-06-11).',
    });
  });
});
