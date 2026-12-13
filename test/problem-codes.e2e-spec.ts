import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

/**
 * K2: koderna genom det riktiga problem-JSON-filtret (board-fill.e2e-spec.ts har de två första raderna). Varje rad pinnar status, kod och att `params` är platta (eller saknas), alltså det en sida läser;
 * filtret släpper hela `params` om ett värde är ett objekt, så ett nästlat värde ger sidan en mening utan sitt tal och inget annat prov märker det.
 */
const A = '55555555-5555-4555-8555-555555555555';
const B = '66666666-6666-4666-8666-666666666666';
const LESSON_ID = '12121212-1212-4212-8212-121212121212';

describe('K2: koderna genom filtret', () => {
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

  it('MASS_EDIT_TOO_MANY: borttag av för många säger taket platt i params.max, och detail är kvar', async () => {
    const lessonIds = Array.from({ length: 15 }, (_, index) => `12121212-1212-4212-8212-1212121212${String(index).padStart(2, '0')}`);
    const removing = await request(http()).post('/api/v1/master-lessons/bulk/delete').set('x-test-user', admin()).send({ lessonIds }).expect(400);
    expect(removing.body).toMatchObject({ status: 400, code: 'MASS_EDIT_TOO_MANY', params: { max: 14 } });
    expect(removing.body.detail).toContain('Högst 14');
    const restoring = await request(http()).post('/api/v1/master-lessons/bulk/restore').set('x-test-user', admin()).send({ versionId: LESSON_ID, lessonIds }).expect(400);
    expect(restoring.body).toMatchObject({ status: 400, code: 'MASS_EDIT_TOO_MANY', params: { max: 14 } });
  });

  it('REQUEST_NOT_VALID: ett byte av samma lektion med sig själv säger skälet platt', async () => {
    const response = await request(http()).post('/api/v1/swaps/pair').set('x-test-user', admin()).send({ lessonId: A, otherLessonId: A }).expect(400);
    expect(response.body).toMatchObject({ status: 400, code: 'REQUEST_NOT_VALID', params: { reason: 'TWO_LESSONS_NEEDED' } });
    expect(Object.keys(response.body.params)).toEqual(['reason']);
  });

  it('LESSON_NOT_FOUND: en lektion som inte finns är 404 med koden och utan params', async () => {
    harness.tx['masterLesson']!['findUnique']!.mockResolvedValue(null);
    const suggest = await request(http()).post('/api/v1/swaps/suggest').set('x-test-user', admin()).send({ lessonId: A }).expect(404);
    expect(suggest.body).toMatchObject({ status: 404, code: 'LESSON_NOT_FOUND' });
    expect(suggest.body).not.toHaveProperty('params');
    harness.tx['masterLesson']!['findMany']!.mockResolvedValue([]);
    const pair = await request(http()).post('/api/v1/swaps/pair').set('x-test-user', admin()).send({ lessonId: A, otherLessonId: B }).expect(404);
    expect(pair.body).toMatchObject({ status: 404, code: 'LESSON_NOT_FOUND' });
    expect(pair.body).not.toHaveProperty('params');
  });

  it('MASS_EDIT_TOO_MANY: för många lektioner att flytta säger det tak som gäller flytten (12), inte låsets (22)', async () => {
    const items = Array.from({ length: 23 }, (_, index) => ({ lessonId: `12121212-1212-4212-8212-1212121212${String(index).padStart(2, '0')}`, patch: { dayOfWeek: 2 } }));
    const response = await request(http()).post('/api/v1/master-lessons/bulk').set('x-test-user', admin()).send({ items }).expect(400);
    expect(response.body).toMatchObject({ status: 400, code: 'MASS_EDIT_TOO_MANY', params: { max: 12 } });
  });

  it('MASS_EDIT_TOO_MANY: 13 flyttar är också för många, och koden kommer med (taket per slag, som PR:en lämnade utan kod)', async () => {
    const items = Array.from({ length: 13 }, (_, index) => ({ lessonId: `12121212-1212-4212-8212-1212121212${String(index).padStart(2, '0')}`, patch: { dayOfWeek: 2 } }));
    const response = await request(http()).post('/api/v1/master-lessons/bulk').set('x-test-user', admin()).send({ items }).expect(400);
    expect(response.body).toMatchObject({ status: 400, code: 'MASS_EDIT_TOO_MANY', params: { max: 12 } });
  });

  // K2b: de kodlösa felen i resten av src. Raden visar ett 404 utan params genom det riktiga filtret; 429 med väntan platt i params.seconds ligger i calendar-feed.e2e-spec.ts, där den riktiga vakten stoppar flödet.
  it('ACTION_NOT_FOUND: en åtgärd som inte är paus eller återupptag är 404 med koden', async () => {
    const unknown = await request(http()).post(`/api/v1/integration-keys/${A}/subscriptions/${B}/restart`).set('x-test-user', admin()).expect(404);
    expect(unknown.body).toMatchObject({ status: 404, code: 'ACTION_NOT_FOUND' });
    expect(unknown.body).not.toHaveProperty('params');
  });
});
