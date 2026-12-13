import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

/**
 * K2b (g726b): the two refusals that are "already cancelled" have a code each, through the real filter. The series says "Serien är redan avbokad." and the day says "Dagen är redan
 * avbokad."; with one code for both, the web's sentence for it said "the series" to a person who had cancelled a day.
 */
describe('Externa bokningar: redan avbokad (e2e)', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();
  const SERIES = '55555555-5555-4555-8555-555555555555';
  const DAY = '66666666-6666-4666-8666-666666666666';
  beforeAll(async () => {
    harness = await createTestApp();
  });
  afterAll(async () => {
    await harness.close();
  });
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('en serie som redan är avbokad: 400 med EXTERNAL_BOOKING_ALREADY_CANCELLED och meningen om serien', async () => {
    harness.tx['externalBooking']!['findUnique']!.mockResolvedValue({ cancelledAt: new Date('2027-01-19T00:00:00.000Z') });
    const refused = await request(http()).patch(`/api/v1/external-bookings/${SERIES}/cancel`).set('x-test-user', asUser({})).expect(400);
    expect(refused.body).toMatchObject({ status: 400, code: 'EXTERNAL_BOOKING_ALREADY_CANCELLED', detail: 'Serien är redan avbokad.' });
    expect(refused.body).not.toHaveProperty('params');
  });

  it('en dag som redan är avbokad: 400 med EXTERNAL_BOOKING_DAY_ALREADY_CANCELLED och meningen om dagen', async () => {
    harness.tx['school']!['findFirst']!.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    harness.tx['externalBooking']!['findUnique']!.mockResolvedValue({ roomId: '77777777-7777-4777-8777-777777777777' });
    harness.tx['roomBooking']!['findFirst']!.mockResolvedValue({ id: DAY, startsAt: new Date('2027-02-02T17:00:00.000Z'), endsAt: new Date('2027-02-02T19:00:00.000Z'), status: 'CANCELLED' });
    const refused = await request(http()).patch(`/api/v1/external-bookings/${SERIES}/days/${DAY}/cancel`).set('x-test-user', asUser({})).expect(400);
    expect(refused.body).toMatchObject({ status: 400, code: 'EXTERNAL_BOOKING_DAY_ALREADY_CANCELLED', detail: 'Dagen är redan avbokad.' });
    expect(refused.body).not.toHaveProperty('params');
  });
});
