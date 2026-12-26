import 'reflect-metadata';
import request from 'supertest';
import { Role } from '../src/auth/enums/role.enum';
import { PER_LOGIN_RUN_READS } from '../src/first-schedule/first-schedule-throttler.guard';
import { FirstScheduleService } from '../src/first-schedule/first-schedule.service';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

/**
 * Lägg ett första schema (F1b) over HTTP: the routes resolve with their pipes and guards, and Generera is refused while a run writes the year. What the service does is
 * held by its unit specs and by scripts/test/probe-forsta-schemat.ts; here is what makes a route a route.
 */

const YEAR_ID = '44444444-4444-4444-8444-444444444444';
const RUN_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

describe('Lägg ett första schema (e2e)', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();
  const as = { 'x-test-user': asUser({}) };
  const start = (body: unknown) => request(http()).post('/api/v1/first-schedule').send(body as object);
  const latest = (query: Record<string, string>) => request(http()).get('/api/v1/first-schedule').query(query);
  const stop = (id: string) => request(http()).post(`/api/v1/first-schedule/${id}/stop`);
  const continueRun = (id: string) => request(http()).post(`/api/v1/first-schedule/${id}/continue`);
  const undo = (id: string, body: unknown = {}) => request(http()).post(`/api/v1/first-schedule/${id}/undo`).send(body as object);

  beforeAll(async () => {
    harness = await createTestApp();
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('is nobody’s without a login, and the schedule writers’ alone', async () => {
    await start({ academicYearId: YEAR_ID }).expect(401);
    await latest({ academicYearId: YEAR_ID }).expect(401);
    await stop(RUN_ID).expect(401);
    await continueRun(RUN_ID).expect(401);
    await undo(RUN_ID).expect(401);
    for (const user of [asUser({ role: Role.TEACHER }), asUser({ role: Role.STUDENT }), asUser({ role: Role.GUARDIAN }), asUser({ adminProfile: 'LASARE' as never }), asUser({ adminProfile: 'EXPEDITION' as never })]) {
      await start({ academicYearId: YEAR_ID }).set('x-test-user', user).expect(403);
      await stop(RUN_ID).set('x-test-user', user).expect(403);
      await continueRun(RUN_ID).set('x-test-user', user).expect(403);
      await undo(RUN_ID).set('x-test-user', user).expect(403);
    }
    expect(harness.tx['firstScheduleRun']!['create']).not.toHaveBeenCalled();
  });

  it('refuses a request that names what it asks of badly, before anything is read', async () => {
    await start({}).set(as).expect(400);
    await start({ academicYearId: 'x' }).set(as).expect(400);
    await start({ academicYearId: YEAR_ID, mayMoveStanding: 'yes' }).set(as).expect(400);
    await start({ academicYearId: YEAR_ID, other: 1 }).set(as).expect(400);
    await latest({}).set(as).expect(400);
    await latest({ academicYearId: 'x' }).set(as).expect(400);
    await stop('x').set(as).expect(400);
    await continueRun('x').set(as).expect(400);
    await undo('x').set(as).expect(400);
    await undo(RUN_ID, { confirmHandChanged: -1 }).set(as).expect(400);
    expect(harness.tx['firstScheduleRun']!['findFirst']).not.toHaveBeenCalled();
  });

  it('answers a year with no run, and says by code why a run is not started, stopped, continued or undone', async () => {
    harness.tx['firstScheduleRun']!['findFirst']!.mockResolvedValue(null);
    await latest({ academicYearId: YEAR_ID }).set(as).expect(200, { run: null });

    harness.tx['academicYear']!['findUnique']!.mockResolvedValue(null);
    const missing = await start({ academicYearId: YEAR_ID }).set(as).expect(404);
    expect(missing.body.code).toBe('ACADEMIC_YEAR_NOT_FOUND');

    harness.tx['firstScheduleRun']!['updateMany']!.mockResolvedValue({ count: 0 });
    harness.tx['firstScheduleRun']!['findUnique']!.mockResolvedValue(null);
    for (const answer of [await stop(RUN_ID).set(as).expect(404), await continueRun(RUN_ID).set(as).expect(404), await undo(RUN_ID).set(as).expect(404)]) {
      expect(answer.body.code).toBe('FIRST_SCHEDULE_NOT_FOUND');
    }

    harness.tx['firstScheduleRun']!['findUnique']!.mockResolvedValue({ status: 'SUCCEEDED' });
    const ended = await stop(RUN_ID).set(as).expect(409);
    expect(ended.body.code).toBe('FIRST_SCHEDULE_NOT_ACTIVE');
    harness.tx['firstScheduleRun']!['updateMany']!.mockResolvedValue({ count: 1 });
    await stop(RUN_ID).set(as).expect(204);
  });

  it('answers 202 with the run’s id to a start and to a continue', async () => {
    const service = harness.app.get(FirstScheduleService);
    const started = jest.spyOn(service, 'start').mockResolvedValue({ runId: RUN_ID });
    const continued = jest.spyOn(service, 'continueRun').mockResolvedValue({ runId: RUN_ID });
    const undone = jest.spyOn(service, 'undo').mockResolvedValue({ restoredLessons: 0, safetyVersionId: RUN_ID });
    await start({ academicYearId: YEAR_ID, mayMoveStanding: true }).set(as).expect(202, { runId: RUN_ID });
    await continueRun(RUN_ID).set(as).expect(202, { runId: RUN_ID });
    await undo(RUN_ID, { confirmHandChanged: 2 }).set(as).expect(200);
    expect(undone.mock.calls[0]![1]).toEqual({ confirmHandChanged: 2 });
    started.mockRestore();
    continued.mockRestore();
    undone.mockRestore();
  });

  it('refuses Generera while a run of the year holds its lease, and says so', async () => {
    harness.tx['academicYear']!['findUnique']!.mockResolvedValue({ id: YEAR_ID, startDate: new Date('2026-08-15'), endDate: new Date('2027-06-11'), isActive: true, gradeNumbering: 'NIOARIG' });
    harness.tx['academicYear']!['findMany']!.mockResolvedValue([{ id: YEAR_ID, startDate: new Date('2026-08-15'), endDate: new Date('2027-06-11'), isActive: true, gradeNumbering: 'NIOARIG' }]);
    harness.tx['firstScheduleRun']!['count']!.mockResolvedValue(1);
    const answer = await request(http()).post('/api/v1/optimization/jobs').set(as).send({ academicYearId: YEAR_ID });
    expect(answer.status).toBe(409);
    expect(answer.body.code).toBe('FIRST_SCHEDULE_RUNNING');
    expect(harness.tx['optimizationJob']!['create']).not.toHaveBeenCalled();
    expect(harness.tx['firstScheduleRun']!['count']!.mock.calls[0]![0].where).toMatchObject({ academicYearId: YEAR_ID, leaseUntil: { gt: expect.any(Date) } });
  });
});

describe('Lägg ett första schema, the reads of a run (e2e, the throttler on)', () => {
  let harness: TestHarness;
  const read = (user: string) => request(harness.app.getHttpServer()).get('/api/v1/first-schedule').query({ academicYearId: YEAR_ID }).set('x-test-user', user);

  beforeAll(async () => {
    harness = await createTestApp({ throttle: true });
    harness.tx['firstScheduleRun']!['findFirst']!.mockResolvedValue(null);
  });

  afterAll(async () => {
    await harness.close();
  });

  it('answers past the hundred and twenty a minute of one address, and stops one login past its own limit and only that one', async () => {
    const one = asUser({});
    const another = asUser({ authId: '99999999-9999-4999-8999-999999999999', userId: '88888888-8888-4888-8888-888888888888' });
    for (let n = 0; n < PER_LOGIN_RUN_READS.limit; n += 1) await read(one).expect(200);
    const refused = await read(one).expect(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    await read(another).expect(200);
  }, 120_000);
});
