import { Prisma } from '@prisma/client';
import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

const REQ = '44444444-4444-4444-8444-444444444444';
const PUPIL = '55555555-5555-4555-8555-555555555555';
const BODY = { title: 'Utflykt', body: 'Vi åker kl. 8.', rule: 'ANY', studentIds: [PUPIL] };

/**
 * Kvittens' routes: who may reach them and what a request must be. The mocks
 * stand in for the database, so these hold the role and area gates and the
 * validation and say nothing of row security; RLS sections 370-374 and the
 * adapter probe (probe-kvittens.ts) say who reads which row.
 */
describe('/api/v1/acknowledgements (e2e)', () => {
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
    harness.tx['ackSetting']!['findUnique']!.mockResolvedValue({ enabled: true, remindAfterDays: 2 });
    harness.tx['ackRequest']!['findMany']!.mockResolvedValue([]);
    harness.tx.$queryRaw.mockResolvedValue([{ enabled: true, ids: [PUPIL], days: 2 }]);
  });

  describe('the staff', () => {
    it.each(['STUDENT', 'GUARDIAN'])('refuses %s every staff route', async (role) => {
      const as = asUser({ role: role as never });
      await http().get('/api/v1/acknowledgements').set('x-test-user', as).expect(403);
      await http().get('/api/v1/acknowledgements/settings').set('x-test-user', as).expect(403);
      await http().get('/api/v1/acknowledgements/pupils').set('x-test-user', as).expect(403);
      await http().get(`/api/v1/acknowledgements/${REQ}`).set('x-test-user', as).expect(403);
      await http().put('/api/v1/acknowledgements/settings').set('x-test-user', as).send({ enabled: true }).expect(403);
      await http().post('/api/v1/acknowledgements').set('x-test-user', as).send(BODY).expect(403);
      expect(harness.tx['ackRequest']!['createMany']).not.toHaveBeenCalled();
    });

    it('refuses nobody-in-particular without a token', async () => {
      await http().get('/api/v1/acknowledgements').expect(401);
      await http().get('/api/v1/acknowledgements/mine').expect(401);
      await http().post(`/api/v1/acknowledgements/${REQ}/confirm`).expect(401);
    });

    it('lets a teacher read and ask, and not turn kvittens on', async () => {
      const teacher = asUser({ role: 'TEACHER' as never });
      const settings = await http().get('/api/v1/acknowledgements/settings').set('x-test-user', teacher).expect(200);
      expect(settings.body).toEqual({ enabled: true, remindAfterDays: 2 });
      await http().get('/api/v1/acknowledgements').set('x-test-user', teacher).expect(200);
      await http().put('/api/v1/acknowledgements/settings').set('x-test-user', teacher).send({ enabled: true }).expect(403);
      expect(harness.tx['ackSetting']!['upsert']).not.toHaveBeenCalled();
    });

    it('lets every profile read, the Drift profiles write, and the läsare not', async () => {
      for (const adminProfile of ['FULL', 'REKTOR', 'SCHEMALAGGARE', 'EXPEDITION', 'LASARE']) {
        const as = asUser({ adminProfile: adminProfile as never });
        await http().get('/api/v1/acknowledgements').set('x-test-user', as).expect(200);
        await http().get('/api/v1/acknowledgements/settings').set('x-test-user', as).expect(200);
      }
      for (const adminProfile of ['FULL', 'REKTOR', 'SCHEMALAGGARE', 'EXPEDITION']) {
        await http().put('/api/v1/acknowledgements/settings').set('x-test-user', asUser({ adminProfile: adminProfile as never })).send({ enabled: true }).expect(200);
      }
      const lasare = asUser({ adminProfile: 'LASARE' as never });
      const refused = await http().put('/api/v1/acknowledgements/settings').set('x-test-user', lasare).send({ enabled: true }).expect(403);
      expect(refused.body.code).toBe('AREA_NOT_YOURS');
      expect(refused.body.detail).toContain('Drift');
      await http().post('/api/v1/acknowledgements').set('x-test-user', lasare).send(BODY).expect(403);
    });

    it('answers 404 for a request the caller may not read', async () => {
      harness.tx['ackRequest']!['findUnique']!.mockResolvedValue(null);
      const res = await http().get(`/api/v1/acknowledgements/${REQ}`).set('x-test-user', asUser({ role: 'TEACHER' as never })).expect(404);
      expect(res.body.code).toBe('ACK_NOT_FOUND');
    });

    it('refuses an id that is not a uuid, and takes "mine" for the guardian\'s list and not for an id', async () => {
      await http().get('/api/v1/acknowledgements/not-an-id').set('x-test-user', asUser({})).expect(400);
      await http().get('/api/v1/acknowledgements/mine').set('x-test-user', asUser({})).expect(403);
    });

    it('answers a page: the items and where the next one starts', async () => {
      const res = await http().get(`/api/v1/acknowledgements?limit=2&after=${REQ}`).set('x-test-user', asUser({})).expect(200);
      expect(res.body).toEqual({ items: [], next: null });
      expect(harness.tx['ackRequest']!['findMany']).toHaveBeenCalledWith(expect.objectContaining({ take: 3, cursor: { id: REQ }, skip: 1 }));
    });

    it.each(['limit=0', 'limit=101', 'limit=ten', 'limit=1.5', 'after=not-an-id'])('refuses a page asked for with %s', async (query) => {
      await http().get(`/api/v1/acknowledgements?${query}`).set('x-test-user', asUser({})).expect(400);
      await http().get(`/api/v1/acknowledgements/mine?${query}`).set('x-test-user', asUser({ role: 'GUARDIAN' as never })).expect(400);
    });
  });

  describe('stopping a reminder', () => {
    const stop = (as: string) => http().post(`/api/v1/acknowledgements/${REQ}/stop-reminder`).set('x-test-user', as);

    it('is for signed-in staff: not for a guardian, a pupil or a visitor, nor an administrator who only reads', async () => {
      await http().post(`/api/v1/acknowledgements/${REQ}/stop-reminder`).expect(401);
      for (const role of ['STUDENT', 'GUARDIAN']) await stop(asUser({ role: role as never })).expect(403);
      const refused = await stop(asUser({ adminProfile: 'LASARE' as never })).expect(403);
      expect(refused.body.code).toBe('AREA_NOT_YOURS');
      await http().post('/api/v1/acknowledgements/not-an-id/stop-reminder').set('x-test-user', asUser({})).expect(400);
      expect(harness.tx.$queryRaw).not.toHaveBeenCalled();
    });

    it('answers where the reminder stands, for a teacher and an administrator', async () => {
      harness.tx.$queryRaw.mockResolvedValue([{ outcome: 'STOPPED' }]);
      for (const as of [asUser({ role: 'TEACHER' as never }), asUser({})]) {
        const res = await stop(as).expect(200);
        expect(res.body).toEqual({ reminder: 'STOPPED' });
      }
    });

    it.each([
      ['KV403', 403, 'ACK_NOT_STAFF'],
      ['KV404', 404, 'ACK_NOT_FOUND'],
    ])('answers the database’s %s as %i with its code', async (state, status, code) => {
      harness.tx.$queryRaw.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Raw query failed', { code: 'P2010', clientVersion: 'test', meta: { driverAdapterError: { cause: { originalCode: state } } } }),
      );
      const res = await stop(asUser({ role: 'TEACHER' as never })).expect(status);
      expect(res.body.code).toBe(code);
    });
  });

  describe('validation', () => {
    const admin = asUser({});
    it.each([
      ['no title', { ...BODY, title: '' }],
      ['a blank title', { ...BODY, title: '   ' }],
      ['a title of 121 characters', { ...BODY, title: 't'.repeat(121) }],
      ['no text', { ...BODY, body: '' }],
      ['a text of 2001 characters', { ...BODY, body: 'b'.repeat(2001) }],
      ['a rule it does not know', { ...BODY, rule: 'MOST' }],
      ['no rule', { title: 'T', body: 'B', studentIds: [PUPIL] }],
      ['no pupils', { ...BODY, studentIds: [] }],
      ['a pupil that is not an id', { ...BODY, studentIds: ['nobody'] }],
      ['2001 pupils', { ...BODY, studentIds: Array.from({ length: 2001 }, () => PUPIL) }],
      ['a field it does not know', { ...BODY, remindAt: '2026-01-01' }],
    ])('refuses %s with a 400 before the database', async (_label, body) => {
      await http().post('/api/v1/acknowledgements').set('x-test-user', admin).send(body).expect(400);
      expect(harness.tx['ackRequest']!['createMany']).not.toHaveBeenCalled();
    });

    it('refuses a reminder of 0 or 31 days, and a switch that is not a boolean, and takes null for none', async () => {
      await http().put('/api/v1/acknowledgements/settings').set('x-test-user', admin).send({ remindAfterDays: 0 }).expect(400);
      await http().put('/api/v1/acknowledgements/settings').set('x-test-user', admin).send({ remindAfterDays: 31 }).expect(400);
      await http().put('/api/v1/acknowledgements/settings').set('x-test-user', admin).send({ enabled: 'yes' }).expect(400);
      await http().put('/api/v1/acknowledgements/settings').set('x-test-user', admin).send({ remindAfterDays: null }).expect(200);
      expect(harness.tx['ackSetting']!['upsert']).toHaveBeenCalledWith(expect.objectContaining({ update: { remindAfterDays: null } }));
    });

    it('trims the title and the text, and writes the request', async () => {
      harness.tx['user']!['findMany']!.mockResolvedValue([{ id: PUPIL }]);
      harness.tx['guardianStudent']!['findMany']!.mockResolvedValue([{ studentId: PUPIL, guardianId: '66666666-6666-4666-8666-666666666666' }]);
      const res = await http().post('/api/v1/acknowledgements').set('x-test-user', admin).send({ ...BODY, title: '  Utflykt  ', body: ' Vi åker kl. 8. ' }).expect(201);
      expect(res.body).toMatchObject({ pupils: 1, guardians: 1, withoutGuardian: [] });
      expect(harness.tx['ackRequest']!['createMany']!.mock.calls[0]![0].data[0]).toMatchObject({ title: 'Utflykt', body: 'Vi åker kl. 8.', rule: 'ANY' });
    });

    it.each([
      ['KV429', 'ACK_TOO_MANY_REQUESTS'],
      ['KV427', 'ACK_SENDER_DAY_LIMIT'],
      ['KV428', 'ACK_TOO_MANY_RECIPIENTS'],
    ])('answers the database’s limit %s as a 429 with its code', async (state, code) => {
      harness.tx['user']!['findMany']!.mockResolvedValue([{ id: PUPIL }]);
      harness.tx['guardianStudent']!['findMany']!.mockResolvedValue([{ studentId: PUPIL, guardianId: '66666666-6666-4666-8666-666666666666' }]);
      harness.tx['ackRequest']!['createMany']!.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Raw query failed', { code: 'P2010', clientVersion: 'test', meta: { driverAdapterError: { cause: { originalCode: state } } } }),
      );
      const res = await http().post('/api/v1/acknowledgements').set('x-test-user', admin).send(BODY).expect(429);
      expect(res.body.code).toBe(code);
      harness.tx['ackRequest']!['createMany']!.mockReset();
    });
  });

  describe('usage', () => {
    it('answers an administrator the school, their own share and the largest senders; a teacher only their own share; nobody else anything', async () => {
      harness.tx.$queryRaw.mockResolvedValue([
        { scope: 'SCHOOL', author_id: null, author_name: null, used: 6, cap: 20000 },
        { scope: 'ME', author_id: 'admin-person', author_name: null, used: 0, cap: 8000 },
        { scope: 'SENDER', author_id: 'anna-person', author_name: 'Anna Rektor', used: 6, cap: 8000 },
      ]);
      const res = await http().get('/api/v1/acknowledgements/usage').set('x-test-user', asUser({})).expect(200);
      expect(res.body).toEqual({ school: { used: 6, limit: 20000 }, mine: { used: 0, limit: 8000 }, senders: [{ name: 'Anna Rektor', used: 6, limit: 8000 }] });

      harness.tx.$queryRaw.mockResolvedValue([{ scope: 'ME', author_id: 'teacher-person', author_name: null, used: 66, cap: 2000 }]);
      const teacher = await http().get('/api/v1/acknowledgements/usage').set('x-test-user', asUser({ role: 'TEACHER' as never })).expect(200);
      expect(teacher.body).toEqual({ school: null, mine: { used: 66, limit: 2000 }, senders: null });

      for (const role of ['GUARDIAN', 'STUDENT']) {
        await http().get('/api/v1/acknowledgements/usage').set('x-test-user', asUser({ role: role as never })).expect(403);
      }
    });

    // The huvudman's reader and the school's läsare read the page and cannot send; the database's own-share row for them has
    // no person id, and the answer has no share of its own (mine: null) rather than "0 of 8 000".
    it('answers a login with no person the school and the senders, and no share of its own', async () => {
      harness.tx.$queryRaw.mockResolvedValue([
        { scope: 'SCHOOL', author_id: null, author_name: null, used: 6, cap: 20000 },
        { scope: 'ME', author_id: null, author_name: null, used: 0, cap: 8000 },
        { scope: 'SENDER', author_id: 'anna-person', author_name: 'Anna Rektor', used: 6, cap: 8000 },
      ]);
      const res = await http().get('/api/v1/acknowledgements/usage').set('x-test-user', asUser({})).expect(200);
      expect(res.body).toEqual({ school: { used: 6, limit: 20000 }, mine: null, senders: [{ name: 'Anna Rektor', used: 6, limit: 8000 }] });
    });
  });

  describe('the guardian', () => {
    const guardian = asUser({ role: 'GUARDIAN' as never });

    it('reads only the guardian’s own list and confirms; every other role is refused both', async () => {
      harness.tx['ackRequest']!['findMany']!.mockResolvedValue([]);
      const res = await http().get('/api/v1/acknowledgements/mine').set('x-test-user', guardian).expect(200);
      expect(res.body).toEqual({ items: [], next: null });
      for (const role of ['TEACHER', 'STUDENT', 'SCHOOL_ADMIN']) {
        await http().post(`/api/v1/acknowledgements/${REQ}/confirm`).set('x-test-user', asUser({ role: role as never })).expect(403);
      }
    });

    /** The question whether the message is about a consent finds none; the answer is the time. */
    const ordinary = (strings: unknown) => Promise.resolve((strings as string[]).join('?').includes('ack_consent_asks') ? [] : [{ at: new Date('2026-11-03T10:00:00Z') }]);

    it('confirms, and answers the time', async () => {
      harness.tx.$queryRaw.mockImplementation(ordinary);
      const res = await http().post(`/api/v1/acknowledgements/${REQ}/confirm`).set('x-test-user', guardian).expect(200);
      expect(res.body).toEqual({ ackedAt: '2026-11-03T10:00:00.000Z' });
    });

    it.each([
      ['KV404', 404, 'ACK_NOT_FOUND'],
      ['KV410', 409, 'ACK_CUSTODY_ENDED'],
      ['KV403', 403, 'ACK_NOT_A_GUARDIAN'],
      ['KV409', 409, 'ACK_CONSENT_LIST_CLOSED'],
      ['KV412', 409, 'ACK_ANSWER_CHANGE_NEEDED'],
    ])('answers the database’s %s as %i with its code', async (state, status, code) => {
      harness.tx.$queryRaw.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Raw query failed', { code: 'P2010', clientVersion: 'test', meta: { driverAdapterError: { cause: { originalCode: state } } } }),
      );
      const res = await http().post(`/api/v1/acknowledgements/${REQ}/confirm`).set('x-test-user', guardian).send({ consent: true }).expect(status);
      expect(res.body.code).toBe(code);
    });

    it('takes a no on its own route, from a guardian alone', async () => {
      harness.tx.$queryRaw.mockResolvedValue([{ at: new Date('2026-11-03T10:00:00Z') }]);
      for (const role of ['TEACHER', 'STUDENT', 'SCHOOL_ADMIN']) {
        await http().post(`/api/v1/acknowledgements/${REQ}/decline`).set('x-test-user', asUser({ role: role as never })).expect(403);
      }
      await http().post(`/api/v1/acknowledgements/${REQ}/decline`).expect(401);
      expect(harness.tx.$queryRaw).not.toHaveBeenCalled();
      const res = await http().post(`/api/v1/acknowledgements/${REQ}/decline`).set('x-test-user', guardian).expect(200);
      expect(res.body).toEqual({ declinedAt: '2026-11-03T10:00:00.000Z' });
      await http().post('/api/v1/acknowledgements/nobody/decline').set('x-test-user', guardian).expect(400);
    });

    it('answers a question that asks for no consent with a 422 to a no', async () => {
      harness.tx.$queryRaw.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Raw query failed', { code: 'P2010', clientVersion: 'test', meta: { driverAdapterError: { cause: { originalCode: 'KV422' } } } }),
      );
      const res = await http().post(`/api/v1/acknowledgements/${REQ}/decline`).set('x-test-user', guardian).expect(422);
      expect(res.body.code).toBe('ACK_NOT_A_CONSENT_ASK');
    });

    it('takes no yes to a consent question that does not say it is one: 400 with its own code, and nothing is written', async () => {
      const sent: string[] = [];
      harness.tx.$queryRaw.mockImplementation((strings: unknown) => {
        const sql = (strings as string[]).join('?');
        sent.push(sql.includes('ack_consent_asks') ? 'asks' : 'writes');
        return Promise.resolve(sql.includes('ack_consent_asks') ? [{}] : [{ at: new Date('2026-11-03T10:00:00Z') }]);
      });
      const yes = () => http().post(`/api/v1/acknowledgements/${REQ}/confirm`).set('x-test-user', guardian);
      for (const body of [undefined, {}, { change: true }, { consent: false }]) {
        const res = await yes().send(body).expect(400);
        expect(res.body.code).toBe('CONSENT_ANSWER_REQUIRED');
      }
      expect(sent).toEqual(['asks', 'asks', 'asks', 'asks']);
      await yes().send({ consent: true }).expect(200);
      expect(sent.slice(4)).toEqual(['writes']);
    });

    // A confirmation of a message that asks for no consent needs no body; a change says so in one.
    it('takes a yes with no body or an empty one as no change, `change: true` as one, and refuses anything else', async () => {
      const asked: unknown[][] = [];
      harness.tx.$queryRaw.mockImplementation((strings: unknown, ...values: unknown[]) => {
        if ((strings as string[]).join('?').includes('app.ack_confirm')) asked.push(values);
        return ordinary(strings);
      });
      const yes = () => http().post(`/api/v1/acknowledgements/${REQ}/confirm`).set('x-test-user', guardian);
      await yes().expect(200);
      await yes().send({}).expect(200);
      await yes().send({ change: true }).expect(200);
      await yes().send({ change: 'yes' }).expect(400);
      await yes().send({ consent: 'yes' }).expect(400);
      await yes().send({ answer: 'no' }).expect(400);
      expect(asked).toEqual([
        [REQ, false],
        [REQ, false],
        [REQ, true],
      ]);
    });
  });
});
