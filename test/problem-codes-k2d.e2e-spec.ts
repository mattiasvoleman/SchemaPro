import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

/**
 * K2d (g735): en avbokning som räknas som undervisningstid och har ett namn på 81 till 120 tecken nekas med 400 och CREDIT_NAME_INVALID genom det riktiga filtret, innan något skrivs.
 * Avbokningen rymmer 120 tecken, tillgodoräkningen 80 (TimplanCredits_name_is_sane), och databasens nekan översätts inte i den transaktionen: den svarade 500.
 */
describe('K2d: en avbokning med långt namn och tillgodoräkning (e2e)', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();
  const body = (name: string, credit: boolean) => ({
    academicYearId: '44444444-4444-4444-8444-444444444444',
    name,
    cause: 'MANUAL',
    fromDate: '2027-02-08',
    toDate: '2027-02-08',
    scope: 'SCHOOL',
    ...(credit ? { credit: { minutes: 60 } } : {}),
  });
  beforeAll(async () => {
    harness = await createTestApp();
  });
  afterAll(async () => {
    await harness.close();
  });
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('81 tecken med tillgodoräkning: 400 med koden och meningen, och ingenting skrivs', async () => {
    const refused = await request(http())
      .post('/api/v1/cancellation-batches')
      .set('x-test-user', asUser({}))
      .send(body('å'.repeat(81), true))
      .expect(400);
    expect(refused.body).toMatchObject({
      status: 400,
      code: 'CREDIT_NAME_INVALID',
      detail: 'name: en avbokning som räknas som undervisningstid kan ha ett namn på högst 80 tecken.',
    });
    expect(refused.body).not.toHaveProperty('params');
    expect(harness.tx['cancellationBatch']!['create']).not.toHaveBeenCalled();
  });

  it('120 tecken utan tillgodoräkning, och 80 med: inte den nekan', async () => {
    for (const [name, credit] of [['å'.repeat(120), false], ['å'.repeat(80), true]] as const) {
      const answer = await request(http()).post('/api/v1/cancellation-batches').set('x-test-user', asUser({})).send(body(name, credit));
      expect(answer.body?.code).not.toBe('CREDIT_NAME_INVALID');
    }
  });
});
