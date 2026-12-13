import request from 'supertest';
import { Role } from '../src/auth/enums/role.enum';
import { PER_LOGIN } from '../src/users/per-login-throttler.guard';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

/**
 * K2b: koderna genom det riktiga problem-JSON-filtret (g726). problem-codes.e2e-spec.ts har K2:s rader; här 429 med väntan, 401 och 403 från vakterna, 404 och 400 med platta params.
 * Gatewayens enhetsprov läser `getResponse()` och filtret släpper hela `params` om ett värde är ett objekt, så bara en rad genom filtret ser det en sida läser.
 */
describe('K2b: koderna genom filtret', () => {
  describe('429: den inloggades gräns', () => {
    let harness: TestHarness;
    const http = () => harness.app.getHttpServer();
    beforeAll(async () => {
      harness = await createTestApp({ throttle: true });
    });
    afterAll(async () => {
      await harness.close();
    });

    it('TOO_MANY_REQUESTS: väntan ligger platt i params.seconds, är samma tal som Retry-After, och är det enda i params', async () => {
      const anna = asUser({ authId: '99999999-9999-4999-8999-999999999991', userId: '99999999-9999-4999-8999-999999999992' });
      for (let i = 0; i < PER_LOGIN.limit; i++) await request(http()).get('/api/v1/me/schools').set('x-test-user', anna).expect(200);
      const refused = await request(http()).get('/api/v1/me/schools').set('x-test-user', anna).expect(429);
      expect(refused.body).toMatchObject({ status: 429, code: 'TOO_MANY_REQUESTS', detail: 'Too many requests. Try again shortly.' });
      expect(Object.keys(refused.body.params)).toEqual(['seconds']);
      expect(refused.body.params.seconds).toBeGreaterThanOrEqual(1);
      expect(refused.body.params.seconds).toBe(Number(refused.headers['retry-after']));
    });
  });

  describe('vakterna, 404 och 400', () => {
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

    it('API_KEY_MISSING och API_KEY_INVALID: 401 med koden och utan params', async () => {
      const none = await request(http()).get('/ss12000/v1/organisation').expect(401);
      expect(none.body).toMatchObject({ status: 401, code: 'API_KEY_MISSING' });
      expect(none.body).not.toHaveProperty('params');
      harness.tx['integrationApiKey']!['findFirst']!.mockResolvedValue(null);
      const wrong = await request(http()).get('/ss12000/v1/organisation').set('x-api-key', `sp_${'a'.repeat(48)}`).expect(401);
      expect(wrong.body).toMatchObject({ status: 401, code: 'API_KEY_INVALID' });
      expect(wrong.body).not.toHaveProperty('params');
    });

    it('ACTION_NOT_PERMITTED: en lärare på en administratörsväg är 403 med koden, och meningen ligger kvar i detail', async () => {
      const refused = await request(http()).post('/api/v1/rooms').set('x-test-user', asUser({ role: Role.TEACHER })).send({ name: 'x' }).expect(403);
      expect(refused.body).toMatchObject({ status: 403, code: 'ACTION_NOT_PERMITTED', detail: 'You do not have permission to perform this action.' });
      expect(refused.body).not.toHaveProperty('params');
    });

    it('NO_SCHOOL_ON_ACCOUNT: en inloggning utan skola är 403 med koden', async () => {
      const refused = await request(http()).get('/api/v1/utilisation?from=2027-02-01&to=2027-02-07').set('x-test-user', asUser({ schoolId: undefined })).expect(403);
      expect(refused.body).toMatchObject({ status: 403, code: 'NO_SCHOOL_ON_ACCOUNT' });
      expect(refused.body).not.toHaveProperty('params');
    });

    it('REQUEST_NOT_VALID: skälet ligger platt och är det enda i params, och detail är kvar', async () => {
      const refused = await request(http()).get('/api/v1/utilisation?from=2027-02-07&to=2027-02-01').set('x-test-user', admin()).expect(400);
      expect(refused.body).toMatchObject({ status: 400, code: 'REQUEST_NOT_VALID', params: { reason: 'TO_MUST_NOT_BE_BEFORE' }, detail: 'to must not be before from.' });
      expect(Object.keys(refused.body.params)).toEqual(['reason']);
    });

    it('ACADEMIC_YEAR_NOT_FOUND: 404 med koden och utan params', async () => {
      harness.tx['academicYear']!['findUnique']!.mockResolvedValue(null);
      const year = await request(http())
        .get('/api/v1/timplan-coverage/planned/pupils?academicYearId=44444444-4444-4444-8444-444444444444&studentGroupId=c9c9c9c9-c9c9-4c9c-8c9c-c9c9c9c9c9c9')
        .set('x-test-user', admin())
        .expect(404);
      expect(year.body).toMatchObject({ status: 404, code: 'ACADEMIC_YEAR_NOT_FOUND', detail: 'Läsåret finns inte.' });
      expect(year.body).not.toHaveProperty('params');
    });
  });
});
