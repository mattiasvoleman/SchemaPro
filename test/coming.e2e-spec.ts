import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

/**
 * Kommande prov och inlämningar over HTTP (20270419090000): the doors take what the pages send and refuse what they must not. Who writes which task and who reads which row is the
 * database's (RLS section 630 and the adapter probe); here, which roles reach which route, what the DTOs refuse before a service runs, that an administrator's write of a task is DRIFT's
 * and the school's limit is for those who decide, and that each route reaches its service.
 */

const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';
const GROUP_ID = '55555555-5555-4555-8555-555555555555';
const SUBJECT_ID = '66666666-6666-4666-8666-666666666666';
const TASK_ID = '77777777-7777-4777-8777-777777777777';
const CHILD_ID = '88888888-8888-4888-8888-888888888888';
const TODAY = '2026-10-20';
const MADE = new Date('2026-10-20T07:00:00.000Z');

/** The SQL of a $queryRaw call, tagged template or Prisma.sql alike. */
const sqlOf = (args: unknown[]): string => {
  const [first] = args as [unknown];
  if (Array.isArray(first)) return (first as string[]).join('?');
  return ((first as { strings?: string[] }).strings ?? []).join('?');
};

const task = {
  id: TASK_ID,
  academicYearId: '99999999-9999-4999-8999-999999999999',
  studentGroupId: GROUP_ID,
  subjectId: SUBJECT_ID,
  kind: 'EXAM',
  title: 'Algebra',
  details: null,
  dueDate: new Date('2026-10-27T00:00:00.000Z'),
  cancelledAt: null,
  createdAt: MADE,
  updatedAt: MADE,
  updatedBy: null,
};

const body = { groupId: GROUP_ID, subjectId: SUBJECT_ID, kind: 'EXAM', title: 'Algebra', dueDate: '2026-10-27' };

describe('Kommande (e2e)', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();
  const as = (role: string, extra: Record<string, unknown> = {}) => asUser({ role: role as never, schoolId: SCHOOL_ID, ...extra });
  const admin = (adminProfile: string) => as('SCHOOL_ADMIN', { adminProfile, hrRead: false });
  let may: boolean;

  beforeAll(async () => {
    harness = await createTestApp();
  });
  afterAll(async () => {
    await harness.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    may = true;
    harness.tx.$queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = sqlOf(args);
      if (sql.includes('app.school_today()')) return [{ today: TODAY }];
      if (sql.includes('app.coming_pairs_written(')) return may ? [{ groupId: GROUP_ID, subjectId: SUBJECT_ID }] : [];
      return [];
    });
    harness.tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    harness.tx.studentGroup.findFirst.mockResolvedValue({ academicYearId: task.academicYearId, halfOfId: null });
    harness.tx.subject.findFirst.mockResolvedValue({ id: SUBJECT_ID });
    harness.tx.academicYear.findFirst.mockResolvedValue({ startDate: new Date('2026-08-17T00:00:00.000Z'), endDate: new Date('2027-06-11T00:00:00.000Z') });
    harness.tx.comingTask.findFirst.mockResolvedValue(task);
    harness.tx.comingTask.create.mockResolvedValue(task);
    harness.tx.comingTask.update.mockResolvedValue({ ...task, title: 'Geometri' });
    harness.tx.comingTaskSettings.findUnique.mockResolvedValue(null);
  });

  it('lists for staff, and never for a pupil or a guardian', async () => {
    for (const who of [as('TEACHER'), admin('LASARE')]) {
      const answer = await request(http()).get('/api/v1/coming').set('x-test-user', who).expect(200);
      // No row for the school: the limit a school starts with.
      expect(answer.body).toMatchObject({ today: TODAY, from: TODAY, weeklyLimit: 3, items: [] });
    }
    for (const who of ['STUDENT', 'GUARDIAN']) {
      await request(http()).get('/api/v1/coming').set('x-test-user', as(who)).expect(403);
      await request(http()).get(`/api/v1/coming/warning?groupId=${GROUP_ID}&subjectId=${SUBJECT_ID}&date=2026-10-27`).set('x-test-user', as(who)).expect(403);
      await request(http()).post('/api/v1/coming/tasks').set('x-test-user', as(who)).send(body).expect(403);
      await request(http()).put(`/api/v1/coming/tasks/${TASK_ID}`).set('x-test-user', as(who)).send({ title: 'x' }).expect(403);
      await request(http()).delete(`/api/v1/coming/tasks/${TASK_ID}`).set('x-test-user', as(who)).expect(403);
      await request(http()).get('/api/v1/coming/settings').set('x-test-user', as(who)).expect(403);
    }
    expect(harness.tx.comingTask.create).not.toHaveBeenCalled();
    expect(harness.tx.comingTask.delete).not.toHaveBeenCalled();
  });

  it('writes, changes and removes a task for a teacher the database says writes it', async () => {
    const made = await request(http()).post('/api/v1/coming/tasks').set('x-test-user', as('TEACHER')).send(body).expect(201);
    expect(made.body).toMatchObject({ task: { id: TASK_ID, dueDate: '2026-10-27', cancelled: false }, warning: null, noLesson: false });
    const changed = await request(http()).put(`/api/v1/coming/tasks/${TASK_ID}`).set('x-test-user', as('TEACHER')).send({ title: 'Geometri' }).expect(200);
    expect(changed.body).toMatchObject({ task: { title: 'Geometri' } });
    harness.tx.comingTask.findFirst.mockResolvedValue({ ...task, createdAt: MADE });
    await request(http()).delete(`/api/v1/coming/tasks/${TASK_ID}`).set('x-test-user', as('TEACHER')).expect(204);
    expect(harness.tx.comingTask.delete).toHaveBeenCalledWith({ where: { id: TASK_ID } });
  });

  it('refuses a teacher the database says does not write it, with the code that says who does', async () => {
    may = false;
    for (const call of [
      () => request(http()).post('/api/v1/coming/tasks').set('x-test-user', as('TEACHER')).send(body),
      () => request(http()).put(`/api/v1/coming/tasks/${TASK_ID}`).set('x-test-user', as('TEACHER')).send({ title: 'x' }),
      () => request(http()).delete(`/api/v1/coming/tasks/${TASK_ID}`).set('x-test-user', as('TEACHER')),
    ]) {
      const refused = await call().expect(403);
      expect(refused.body).toMatchObject({ code: 'COMING_TASK_NOT_YOURS' });
    }
    expect(harness.tx.comingTask.create).not.toHaveBeenCalled();
    expect(harness.tx.comingTask.update).not.toHaveBeenCalled();
    expect(harness.tx.comingTask.delete).not.toHaveBeenCalled();
  });

  it('holds an administrator’s writes of a task to DRIFT', async () => {
    const refused = await request(http()).post('/api/v1/coming/tasks').set('x-test-user', admin('LASARE')).send(body).expect(403);
    expect(refused.body).toMatchObject({ code: 'AREA_NOT_YOURS' });
    await request(http()).put(`/api/v1/coming/tasks/${TASK_ID}`).set('x-test-user', admin('LASARE')).send({ title: 'x' }).expect(403);
    await request(http()).delete(`/api/v1/coming/tasks/${TASK_ID}`).set('x-test-user', admin('LASARE')).expect(403);
    await request(http()).post('/api/v1/coming/tasks').set('x-test-user', admin('EXPEDITION')).send(body).expect(201);
  });

  /** The school's row of settings as the database keeps it: an upsert changes only what it is given. */
  function keepSettings(): void {
    let row: { weeklyLimit: number | null; dailyDigest: boolean } | null = null;
    harness.tx.comingTaskSettings.upsert.mockImplementation(async ({ create, update }: { create: object; update: object }) => {
      row = row ? { ...row, ...update } : { weeklyLimit: 3, dailyDigest: false, ...create };
      return row;
    });
    harness.tx.comingTaskSettings.findUnique.mockImplementation(async () => row);
  }

  it('saves the summary alone and keeps a limit another has changed since it was read', async () => {
    keepSettings();
    const put = (who: string, body: object) => request(http()).put('/api/v1/coming/settings').set('x-test-user', who).send(body).expect(200);
    const read = await request(http()).get('/api/v1/coming/settings').set('x-test-user', admin('REKTOR')).expect(200);
    expect(read.body).toEqual({ weeklyLimit: 3, dailyDigest: false });
    await put(admin('FULL'), { weeklyLimit: 5 });
    expect((await put(admin('REKTOR'), { dailyDigest: true })).body).toEqual({ weeklyLimit: 5, dailyDigest: true });
    expect(harness.tx.comingTaskSettings.upsert).toHaveBeenLastCalledWith(expect.objectContaining({ update: { dailyDigest: true } }));
    expect((await put(admin('FULL'), { weeklyLimit: null })).body).toEqual({ weeklyLimit: null, dailyDigest: true });
  });

  it('lets those who decide set the school’s weekly limit, and no one else', async () => {
    keepSettings();
    for (const who of [admin('FULL'), admin('REKTOR')]) {
      const saved = await request(http()).put('/api/v1/coming/settings').set('x-test-user', who).send({ weeklyLimit: 3 }).expect(200);
      expect(saved.body).toEqual({ weeklyLimit: 3, dailyDigest: false });
    }
    await request(http()).put('/api/v1/coming/settings').set('x-test-user', admin('FULL')).send({ weeklyLimit: null }).expect(200);
    expect(harness.tx.comingTaskSettings.upsert).toHaveBeenCalledTimes(3);
    // The daily summary left out is left alone: the weekly limit's card must not turn it off (and drop its picture).
    for (const [call] of harness.tx.comingTaskSettings.upsert.mock.calls as Array<[{ update: object }]>) expect(call.update).not.toHaveProperty('dailyDigest');
    for (const who of [as('TEACHER'), admin('SCHEMALAGGARE'), admin('EXPEDITION'), admin('LASARE')]) {
      await request(http()).put('/api/v1/coming/settings').set('x-test-user', who).send({ weeklyLimit: 3 }).expect(403);
    }
    expect(harness.tx.comingTaskSettings.upsert).toHaveBeenCalledTimes(3);
    const read = await request(http()).get('/api/v1/coming/settings').set('x-test-user', as('TEACHER')).expect(200);
    // The last that was saved.
    expect(read.body).toEqual({ weeklyLimit: null, dailyDigest: false });
  });

  it('refuses before the service what the DTOs do not take', async () => {
    for (const wrong of [
      { ...body, groupId: 'nope' },
      { ...body, subjectId: undefined },
      { ...body, kind: 'HOMEWORK' },
      { ...body, title: 'x'.repeat(121) },
      { ...body, details: 'x'.repeat(1001) },
      { ...body, dueDate: 'fredag' },
    ]) {
      await request(http()).post('/api/v1/coming/tasks').set('x-test-user', as('TEACHER')).send(wrong).expect(400);
    }
    for (const wrong of [{ cancelled: 'ja' }, { basis: 'igår' }, { dueDate: 20261027 }, { kind: null }]) {
      await request(http()).put(`/api/v1/coming/tasks/${TASK_ID}`).set('x-test-user', as('TEACHER')).send(wrong).expect(400);
    }
    for (const wrong of [{}, { weeklyLimit: 0 }, { weeklyLimit: 21 }, { weeklyLimit: 1.5 }, { weeklyLimit: 3, dailyDigest: 'ja' }, { weeklyLimit: 3, dailyDigest: null }]) {
      await request(http()).put('/api/v1/coming/settings').set('x-test-user', admin('FULL')).send(wrong).expect(400);
    }
    await request(http()).put('/api/v1/coming/tasks/not-a-uuid').set('x-test-user', as('TEACHER')).send({ title: 'x' }).expect(400);
    expect(harness.tx.comingTask.create).not.toHaveBeenCalled();
    expect(harness.tx.comingTask.update).not.toHaveBeenCalled();
    expect(harness.tx.comingTaskSettings.upsert).not.toHaveBeenCalled();
  });

  it('refuses a day that does not exist and a day before today, each with its code', async () => {
    const unreal = await request(http()).post('/api/v1/coming/tasks').set('x-test-user', as('TEACHER')).send({ ...body, dueDate: '2026-02-30' }).expect(400);
    expect(unreal.body).toMatchObject({ code: 'COMING_DATE_INVALID' });
    const past = await request(http()).post('/api/v1/coming/tasks').set('x-test-user', as('TEACHER')).send({ ...body, dueDate: '2026-10-19' }).expect(400);
    expect(past.body).toMatchObject({ code: 'COMING_DATE_PAST' });
    const outside = await request(http()).post('/api/v1/coming/tasks').set('x-test-user', as('TEACHER')).send({ ...body, dueDate: '2027-08-20' }).expect(400);
    expect(outside.body).toMatchObject({ code: 'COMING_DATE_OUTSIDE_YEAR' });
    expect(harness.tx.comingTask.create).not.toHaveBeenCalled();
  });

  it('answers a family at its own door: a pupil about themselves, a guardian about a child, never a teacher', async () => {
    harness.tx.user.findFirst.mockResolvedValue({ id: CHILD_ID, firstName: 'Ella', studentGroupId: null });
    for (const who of [as('STUDENT', { userId: CHILD_ID }), as('GUARDIAN'), admin('FULL')]) {
      const answer = await request(http()).get(`/api/v1/family/coming?studentId=${CHILD_ID}`).set('x-test-user', who).expect(200);
      expect(answer.body).toMatchObject({ student: { id: CHILD_ID, firstName: 'Ella' }, today: TODAY, from: TODAY, ofAge: false, items: [] });
    }
    await request(http()).get(`/api/v1/family/coming?studentId=${CHILD_ID}`).set('x-test-user', as('TEACHER')).expect(403);
    // A pupil asking about somebody else is answered as for a stranger.
    await request(http()).get(`/api/v1/family/coming?studentId=${CHILD_ID}`).set('x-test-user', as('STUDENT')).expect(404);
    await request(http()).get('/api/v1/family/coming?studentId=nope').set('x-test-user', as('GUARDIAN')).expect(400);
    harness.tx.user.findFirst.mockResolvedValue(null);
    await request(http()).get(`/api/v1/family/coming?studentId=${CHILD_ID}`).set('x-test-user', as('GUARDIAN')).expect(404);
  });
});
