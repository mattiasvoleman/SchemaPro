import request from 'supertest';
import { Prisma } from '@prisma/client';
import { Role } from '../src/auth/enums/role.enum';
import { AxiosError } from 'axios';
import { throwError } from 'rxjs';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';
import { DayMoveService } from '../src/calendar/day-move.service';
import { forgetStaffingWorld, givenStaffingWorld } from './utils/staffing-world';
import { recordedReads } from './utils/recorded-reads';

/**
 * Generation and day-to-day schedule editing over HTTP: optimization jobs,
 * master lessons, single-lesson actions and version snapshots.
 *
 * The solver call itself is stubbed (HttpService); what is under test is the
 * boundary in front of it — that a query parameter the UI sends is parsed,
 * that a lesson action reaches the right handler, and that only an admin can
 * regenerate or restore a school's timetable.
 */

const YEAR_ID = '44444444-4444-4444-8444-444444444444';
const LESSON_ID = '55555555-5555-4555-8555-555555555555';
const VERSION_ID = '66666666-6666-4666-8666-666666666666';
const TEACHER_ID = '77777777-7777-4777-8777-777777777777';
const SUBJECT_ID = '99999999-9999-4999-8999-999999999999';
const GROUP_ID = '88888888-8888-4888-8888-888888888888';

/** A calendar lesson shaped as the services select it. */
const lessonRow = (overrides: Record<string, unknown> = {}) => ({
  id: LESSON_ID,
  schoolId: '33333333-3333-4333-8333-333333333333',
  status: 'SCHEDULED',
  note: null,
  date: new Date('2026-08-17T00:00:00.000Z'),
  startsAt: new Date('2026-08-17T06:20:00.000Z'),
  endsAt: new Date('2026-08-17T07:20:00.000Z'),
  roomId: null,
  subjectId: SUBJECT_ID,
  studentGroupId: GROUP_ID,
  subject: { name: 'Matematik' },
  teachers: [{ teacherId: TEACHER_ID }],
  ...overrides,
});

describe('Scheduling surface (e2e)', () => {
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

  describe('optimization jobs', () => {
    it('accepts a run with 202 and hands back a job id to poll', async () => {
      harness.tx['optimizationJob']!['create']!.mockResolvedValue({
        id: VERSION_ID,
      });

      const response = await request(http())
        .post('/api/v1/optimization/jobs')
        .set('x-test-user', admin())
        .send({
          academicYearId: YEAR_ID,
          weights: { spread: 10, teacherGap: 5 },
          rules: { lunchStartTime: '11:00:00' },
        })
        .expect(202);

      expect(response.body).toHaveProperty('jobId');
    });

    /*
     * Ett schema som start (omgång 15, M9), as an administrator meets it over HTTP: the request's `startFrom`, what a click
     * refuses with its code through the real exception filter, and what a stored run says of its start on the wire.
     */
    describe('a run that starts from a schedule', () => {
      const startedFrom = {
        source: 'CURRENT',
        versionName: null,
        engine: 'USED',
        offered: 120,
        used: 118,
        held: 104,
        moved: 12,
        laid: 2,
        dropped: { NO_POST: 2 },
      };

      afterEach(() => {
        harness.tx['optimizationJob']!['create']!.mockReset();
        harness.tx['optimizationJob']!['findUnique']!.mockReset();
        harness.tx['scheduleVersion']!['findFirst']!.mockReset();
        harness.tx['academicYear']!['findUnique']!.mockReset();
      });

      it('accepts startFrom CURRENT with 202, and queues one run', async () => {
        harness.tx['optimizationJob']!['create']!.mockResolvedValue({ id: VERSION_ID });

        await request(http())
          .post('/api/v1/optimization/jobs')
          .set('x-test-user', admin())
          .send({ academicYearId: YEAR_ID, startFrom: { source: 'CURRENT' } })
          .expect(202);

        expect(harness.tx['optimizationJob']!['create']).toHaveBeenCalledTimes(1);
      });

      it('accepts startFrom HOLD_REST with 202 and queues one run: Håll resten is chosen where the others are, and is not a schedule to read (the review of #669, LÅG-7)', async () => {
        harness.tx['optimizationJob']!['create']!.mockResolvedValue({ id: VERSION_ID });

        await request(http())
          .post('/api/v1/optimization/jobs')
          .set('x-test-user', admin())
          .send({ academicYearId: YEAR_ID, startFrom: { source: 'HOLD_REST' } })
          .expect(202);

        expect(harness.tx['optimizationJob']!['create']).toHaveBeenCalledTimes(1);
        // No saved version was looked for: the choice names none, and is not refused for the lack of a last year either (START_NO_PREVIOUS_YEAR is for PREVIOUS_YEAR).
        expect(harness.tx['scheduleVersion']!['findFirst']).not.toHaveBeenCalled();
      });

      it('carries what Håll resten let go of on the wire, with the two reasons only it gives, and drops a reason the gateway does not know', async () => {
        const held = {
          source: 'HOLD_REST',
          versionName: null,
          engine: 'USED',
          offered: 120,
          used: 112,
          held: 112,
          moved: 0,
          laid: 10,
          dropped: { OTHER_WEEKS: 3, TEACHER_CHANGED: 4, BLOCK_OPEN: 1 },
        };
        harness.tx['optimizationJob']!['findUnique']!.mockResolvedValue({
          id: VERSION_ID,
          academicYearId: YEAR_ID,
          status: 'SUCCEEDED',
          solverStatus: 'OPTIMAL',
          lessonsGenerated: 10,
          conflictSummary: null,
          conflicts: [],
          error: null,
          createdAt: new Date('2026-08-07T10:00:00.000Z'),
          finishedAt: new Date('2026-08-07T10:00:42.000Z'),
          startedFrom: { ...held, dropped: { ...held.dropped, A_NEW_REASON: 9 } },
        });

        const response = await request(http()).get(`/api/v1/optimization/jobs/${VERSION_ID}`).set('x-test-user', admin()).expect(200);

        expect(response.body.startedFrom).toEqual(held);
      });

      it('refuses a version that is not the year’s with 404 and its code, and queues no run', async () => {
        harness.tx['scheduleVersion']!['findFirst']!.mockResolvedValue(null);

        const response = await request(http())
          .post('/api/v1/optimization/jobs')
          .set('x-test-user', admin())
          .send({ academicYearId: YEAR_ID, startFrom: { source: 'VERSION', versionId: VERSION_ID } })
          .expect(404);

        expect(response.body).toMatchObject({ code: 'START_VERSION_NOT_FOUND' });
        expect(harness.tx['optimizationJob']!['create']).not.toHaveBeenCalled();
        expect(harness.http.post).not.toHaveBeenCalled();
      });

      it('refuses last year’s schedule for a year that was not rolled over from another with 409 and its code', async () => {
        harness.tx['academicYear']!['findUnique']!.mockResolvedValue({ predecessorId: null });

        const response = await request(http())
          .post('/api/v1/optimization/jobs')
          .set('x-test-user', admin())
          .send({ academicYearId: YEAR_ID, startFrom: { source: 'PREVIOUS_YEAR' } })
          .expect(409);

        expect(response.body).toMatchObject({ code: 'START_NO_PREVIOUS_YEAR' });
        expect(harness.tx['optimizationJob']!['create']).not.toHaveBeenCalled();
      });

      it.each([
        ['a source the gateway does not know', { source: 'FILE' }],
        ['VERSION with no version', { source: 'VERSION' }],
        ['a version that is not a UUID', { source: 'VERSION', versionId: 'v-1' }],
        ['a start that is not an object', 'CURRENT'],
      ])('refuses %s with 400, before anything is read', async (_what, startFrom) => {
        await request(http())
          .post('/api/v1/optimization/jobs')
          .set('x-test-user', admin())
          .send({ academicYearId: YEAR_ID, startFrom })
          .expect(400);

        expect(harness.tx['optimizationJob']!['create']).not.toHaveBeenCalled();
      });

      it('refuses the synchronous trigger’s startFrom the same way', async () => {
        await request(http())
          .post('/api/v1/optimization/trigger')
          .set('x-test-user', admin())
          .send({ academicYearId: YEAR_ID, startFrom: { source: 'FILE' } })
          .expect(400);
      });

      it('carries what a stored run did with its start on the wire, whitelisted, and null for a run that started from nothing', async () => {
        const row = (over: Record<string, unknown>) => ({
          id: VERSION_ID,
          academicYearId: YEAR_ID,
          status: 'SUCCEEDED',
          solverStatus: 'OPTIMAL',
          lessonsGenerated: 118,
          conflictSummary: null,
          conflicts: [],
          error: null,
          createdAt: new Date('2026-08-07T10:00:00.000Z'),
          finishedAt: new Date('2026-08-07T10:00:42.000Z'),
          ...over,
        });
        harness.tx['optimizationJob']!['findUnique']!.mockResolvedValue(row({ startedFrom: { ...startedFrom, leaked: 'x' } }));

        const started = await request(http()).get(`/api/v1/optimization/jobs/${VERSION_ID}`).set('x-test-user', admin()).expect(200);
        expect(started.body.startedFrom).toEqual(startedFrom);

        harness.tx['optimizationJob']!['findUnique']!.mockResolvedValue(row({}));
        const plain = await request(http()).get(`/api/v1/optimization/jobs/${VERSION_ID}`).set('x-test-user', admin()).expect(200);
        expect(plain.body.startedFrom).toBeNull();
      });
    });

    /*
     * The queue entry (omgång 12, M4), as an administrator meets it over HTTP:
     * the first start, the second start of the same year, and a run whose
     * process is gone. The database half (the partial unique index, the lease,
     * the sweep) is the RLS suite's and the adapter probe's; here, what the
     * gateway makes of it.
     */
    describe('a run as a queue entry', () => {
      const uniqueViolation = () =>
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2010',
          clientVersion: 'test',
          meta: { driverAdapterError: { cause: { originalCode: '23505', originalMessage: 'duplicate key' } } },
        });
      const runningRow = (overrides: Record<string, unknown> = {}) => ({
        id: VERSION_ID,
        academicYearId: YEAR_ID,
        status: 'RUNNING',
        solverStatus: null,
        lessonsGenerated: 0,
        conflictSummary: null,
        conflicts: null,
        error: null,
        createdAt: new Date(Date.now() - 6 * 60 * 1000),
        finishedAt: null,
        leaseUntil: new Date(Date.now() + 2 * 60 * 1000),
        ...overrides,
      });

      afterEach(() => {
        harness.tx['optimizationJob']!['create']!.mockReset();
        harness.tx['optimizationJob']!['findUnique']!.mockReset();
        harness.tx['optimizationJob']!['findMany']!.mockReset().mockResolvedValue([]);
      });

      it('refuses a second start of the year 409 GENERATE_ALREADY_RUNNING, with the code the page translates, and starts no run', async () => {
        harness.tx['optimizationJob']!['create']!.mockRejectedValue(uniqueViolation());

        const response = await request(http())
          .post('/api/v1/optimization/jobs')
          .set('x-test-user', admin())
          .send({ academicYearId: YEAR_ID })
          .expect(409);

        expect(response.body).toMatchObject({ code: 'GENERATE_ALREADY_RUNNING' });
        // Problem+json: the sentence is the detail, the name beside it is what the page translates.
        expect(response.body.detail).toBe('Generera kör redan för läsåret. Vänta tills körningen är klar.');
        expect(harness.http.post).not.toHaveBeenCalled();
      });

      it('sweeps before it starts, in a transaction of its own that carries no login', async () => {
        harness.tx['optimizationJob']!['create']!.mockResolvedValue({ id: VERSION_ID });
        // The sweep's answer for every statement but the question's read, which finds no publication of the year (g502 L-7).
        harness.tx.$queryRaw = jest.fn(async (sql?: { strings?: string[] }) => ((sql?.strings ?? []).join('?').includes('direct_reach_facts') ? [] : [{ changed: 0 }]));
        try {
          await request(http())
            .post('/api/v1/optimization/jobs')
            .set('x-test-user', admin())
            .send({ academicYearId: YEAR_ID })
            .expect(202);
          const statements = (harness.tx.$queryRaw as jest.Mock).mock.calls.map(
            ([call]) => ((call as { strings?: string[] }).strings ?? []).join('?'),
          );
          expect(statements.some((text) => text.includes('app.optimization_jobs_sweep()'))).toBe(true);
        } finally {
          delete (harness.tx as unknown as Record<string, unknown>)['$queryRaw'];
        }
      });

      it('shows a run whose lease has run out as the sentence the page says, FAILED ENGINE_RUN_ABANDONED, and one whose lease holds as running', async () => {
        const dead = runningRow({ id: 'dead', leaseUntil: new Date(Date.now() - 90 * 1000) });
        harness.tx['optimizationJob']!['findUnique']!.mockResolvedValue(dead);
        harness.tx['optimizationJob']!['findMany']!.mockResolvedValue([runningRow({ id: 'alive' }), dead]);

        const one = await request(http())
          .get(`/api/v1/optimization/jobs/${VERSION_ID}`)
          .set('x-test-user', admin())
          .expect(200);
        expect(one.body).toMatchObject({
          status: 'FAILED',
          errorCode: 'ENGINE_RUN_ABANDONED',
          error: 'The run stopped before it finished: the service that ran it was restarted or lost.',
        });
        expect(Date.parse(one.body.finishedAt)).toBe(dead.leaseUntil.getTime());

        const history = await request(http())
          .get(`/api/v1/optimization/jobs?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .expect(200);
        expect(history.body.map((run: { id: string; status: string }) => [run.id, run.status])).toEqual([
          ['alive', 'RUNNING'],
          ['dead', 'FAILED'],
        ]);
      });

      it('carries where a TIMEOUT’s time went on the wire, as it was whitelisted, and null for a run that did not run out of time (omgång 13, M2)', async () => {
        const stored = {
          totalSeconds: 109,
          budgetSeconds: 100,
          configuredBudgetSeconds: 100,
          callerWaitSeconds: null,
          stages: [
            { stage: 'BUILD', seconds: 4 },
            { stage: 'SEARCH_CLEAN', seconds: 60 },
          ],
          search: { solutions: 0, phases: [{ phase: 'CLEAN', seconds: 60, conflicts: 118344, branches: null }] },
          weekLoadCut: false,
        };
        harness.tx['optimizationJob']!['findMany']!.mockResolvedValue([
          runningRow({ id: 'timed-out', status: 'SUCCEEDED', solverStatus: 'TIMEOUT', finishedAt: new Date(), report: { ...stored, injected: 'x'.repeat(300) } }),
          runningRow({ id: 'plain', status: 'SUCCEEDED', solverStatus: 'OPTIMAL', finishedAt: new Date(), report: null }),
          runningRow({ id: 'broken', status: 'SUCCEEDED', solverStatus: 'TIMEOUT', finishedAt: new Date(), report: { totalSeconds: 'soon' } }),
        ]);

        const history = await request(http())
          .get(`/api/v1/optimization/jobs?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .expect(200);

        expect(history.body.map((run: { id: string; report: unknown }) => [run.id, run.report])).toEqual([
          ['timed-out', stored],
          ['plain', null],
          ['broken', null],
        ]);
        expect(JSON.stringify(history.body)).not.toContain('injected');
      });

      it('says how long an abandoned run had gone on by its last heartbeat, a figure and nothing else of the lease (omgång 13, M2)', async () => {
        const createdAt = new Date(Date.now() - 6 * 60 * 1000);
        harness.tx['optimizationJob']!['findUnique']!.mockResolvedValue(
          runningRow({
            createdAt,
            leaseUntil: new Date(Date.now() - 90 * 1000),
            heartbeatAt: new Date(createdAt.getTime() + 150 * 1000),
            claimedBy: 'host:1:abcd',
          }),
        );

        const response = await request(http())
          .get(`/api/v1/optimization/jobs/${VERSION_ID}`)
          .set('x-test-user', admin())
          .expect(200);

        expect(response.body).toMatchObject({
          status: 'FAILED',
          errorCode: 'ENGINE_RUN_ABANDONED',
          errorParams: { lastSeenSeconds: 150 },
        });
        expect(JSON.stringify(response.body)).not.toContain('host:1:abcd');
        expect(Object.keys(response.body)).not.toEqual(expect.arrayContaining(['heartbeatAt']));
      });

      it('never puts the claimant or the lease on the wire', async () => {
        harness.tx['optimizationJob']!['findUnique']!.mockResolvedValue(
          runningRow({ claimedBy: 'host:1:abcd', heartbeatAt: new Date() }),
        );
        const response = await request(http())
          .get(`/api/v1/optimization/jobs/${VERSION_ID}`)
          .set('x-test-user', admin())
          .expect(200);
        expect(JSON.stringify(response.body)).not.toContain('host:1:abcd');
        expect(Object.keys(response.body)).not.toEqual(expect.arrayContaining(['claimedBy']));
        expect(Object.keys(response.body)).not.toEqual(expect.arrayContaining(['leaseUntil']));
        expect(Object.keys(response.body)).not.toEqual(expect.arrayContaining(['heartbeatAt']));
      });

      it('lets only an administrator start a run', async () => {
        await request(http())
          .post('/api/v1/optimization/jobs')
          .set('x-test-user', asUser({ role: Role.TEACHER }))
          .send({ academicYearId: YEAR_ID })
          .expect(403);
        expect(harness.tx['optimizationJob']!['create']).not.toHaveBeenCalled();
      });
    });

    it('rejects an objective weight outside the accepted range', async () => {
      await request(http())
        .post('/api/v1/optimization/jobs')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, weights: { spread: 5000 } })
        .expect(400);
    });

    it('rejects an unknown key inside a nested weights object', async () => {
      // Nested whitelisting is easy to lose: @ValidateNested without the
      // global whitelist reaching into it would let this through silently.
      await request(http())
        .post('/api/v1/optimization/jobs')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, weights: { chaos: 10 } })
        .expect(400);
    });

    it('400s when the year query parameter is missing from the history list', async () => {
      await request(http())
        .get('/api/v1/optimization/jobs')
        .set('x-test-user', admin())
        .expect(400);
    });

    it('lists the run history for a year', async () => {
      harness.tx['optimizationJob']!['findMany']!.mockResolvedValue([]);

      await request(http())
        .get(`/api/v1/optimization/jobs?academicYearId=${YEAR_ID}`)
        .set('x-test-user', admin())
        .expect(200);
    });

    it('404s a job id that is not visible to the caller', async () => {
      harness.tx['optimizationJob']!['findUnique']!.mockResolvedValue(null);

      await request(http())
        .get(`/api/v1/optimization/jobs/${VERSION_ID}`)
        .set('x-test-user', admin())
        .expect(404);
    });

    /*
     * The staffing pre-flight: with the policy's unstaffedGeneration REFUSE
     * and a timplanspost without a teacher, a run is refused before the engine
     * is woken, and the refusal is stored like an engine refusal — summary code
     * STAFF_UNSTAFFED_REQUIREMENTS, the rows named by subject and group.
     */
    describe('the staffing pre-flight', () => {
      const MA_7A = '12121212-1212-4212-8212-121212121212';

      const givenRefusingSchool = () => {
        harness.tx['staffingPolicy']!['findUnique']!.mockResolvedValue({ unstaffedGeneration: 'REFUSE' });
        harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([
          { id: MA_7A, subject: { name: 'Matematik' }, studentGroup: { name: '7A' } },
        ]);
      };

      afterEach(() => {
        forgetStaffingWorld(harness.tx);
        harness.tx['optimizationJob']!['create']!.mockReset();
        harness.tx['optimizationJob']!['update']!.mockReset();
        // The mock's own default (zero rows updated) comes back on the next touch.
        delete (harness.tx as unknown as Record<string, unknown>)['$executeRaw'];
      });

      it('refuses the synchronous trigger without calling the engine', async () => {
        givenRefusingSchool();

        const response = await request(http())
          .post('/api/v1/optimization/trigger')
          .set('x-test-user', admin())
          .send({ academicYearId: YEAR_ID })
          .expect(202);

        expect(response.body).toEqual({ status: 'INFEASIBLE', lessonsGenerated: 0 });
        expect(harness.http.post).not.toHaveBeenCalled();
        expect(harness.tx['masterLesson']!['deleteMany']).not.toHaveBeenCalled();
      });

      it('stores the refusal on the job the way an engine refusal is stored', async () => {
        givenRefusingSchool();
        harness.tx['optimizationJob']!['create']!.mockResolvedValue({ id: VERSION_ID });
        harness.tx['optimizationJob']!['update']!.mockResolvedValue({ id: VERSION_ID });
        // The run's first heartbeat (RUNNING, the claim and the lease) is one compare-and-set: a row updated.
        harness.tx.$executeRaw = jest.fn(async () => 1);

        await request(http())
          .post('/api/v1/optimization/jobs')
          .set('x-test-user', admin())
          .send({ academicYearId: YEAR_ID })
          .expect(202);

        // The run is fire-and-forget: wait for it to write its outcome.
        const update = harness.tx['optimizationJob']!['update']!;
        for (let tries = 0; tries < 50 && update.mock.calls.length < 1; tries++) {
          await new Promise((resolve) => setImmediate(resolve));
        }
        expect(update).toHaveBeenLastCalledWith({
          where: { id: VERSION_ID },
          data: expect.objectContaining({
            status: 'SUCCEEDED',
            solverStatus: 'INFEASIBLE',
            lessonsGenerated: 0,
            conflictSummaryCode: 'STAFF_UNSTAFFED_REQUIREMENTS',
            conflictSummaryParams: { count: 1 },
            conflicts: [
              expect.objectContaining({
                code: 'STAFF_UNSTAFFED_REQUIREMENTS',
                params: { count: 1 },
                resourceNames: ['Matematik för 7A'],
              }),
            ],
          }),
        });
        expect(harness.http.post).not.toHaveBeenCalled();
      });
    });

    /*
     * Lärarens dag: a refusal about a post's days carries HR data (Roller i
     * skolan), and a run is read by every administrator. Stored without the
     * figure; worded per reader when read (src/optimization/work-days.ts):
     * rektor reads the days and the teacher, a schemaläggare without HR-läs
     * neither — not in the sentence, not in a param, not anywhere in the body.
     */
    describe('a refusal about a post’s days', () => {
      const EVA = '12121212-eeee-4eee-8eee-121212121212';
      const POST = '13131313-eeee-4eee-8eee-131313131313';
      const HIDDEN_ENGLISH =
        "A teacher's limit on how many days a week they teach is one of the reasons the timetable could not be made. " +
        'The limit is shown to the principal, a full administrator and anyone with HR read access.';
      const rektor = () => asUser({ adminProfile: 'REKTOR' } as never);
      const planner = () => asUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false } as never);
      const evasPost = {
        id: POST,
        academicYearId: YEAR_ID,
        userId: EVA,
        maxTeachingDaysPerWeek: 3,
        user: { firstName: 'Eva', lastName: 'Ek' },
      };
      const failedRun = {
        id: VERSION_ID,
        academicYearId: YEAR_ID,
        status: 'FAILED',
        solverStatus: null,
        lessonsGenerated: 0,
        conflictSummary: null,
        conflictSummaryCode: null,
        conflictSummaryParams: null,
        conflicts: null,
        notes: null,
        // As run() stores the engine's pre-flight: no figure, the hidden
        // English, Eva's Users id kept beside the params for the server.
        error: HIDDEN_ENGLISH,
        errorCode: 'TEACHER_WORK_DAYS_TOO_FEW_FOR_WEEK',
        errorParams: { limit: POST, weekMinutes: 1500, subjectIds: [EVA] },
        createdAt: new Date('2026-11-23T10:00:00.000Z'),
        finishedAt: new Date('2026-11-23T10:00:02.000Z'),
      };
      const infeasibleRun = {
        ...failedRun,
        status: 'SUCCEEDED',
        solverStatus: 'INFEASIBLE',
        conflictSummary: '1 cause',
        conflictSummaryCode: 'CONFLICT_CORE_SUMMARY',
        conflictSummaryParams: { count: 1 },
        conflicts: [
          {
            category: 'TEACHER_OVERLAP',
            code: 'TEACHER_WORK_DAYS_CANNOT_BE_KEPT',
            params: { limit: POST },
            message: HIDDEN_ENGLISH,
            resourceNames: [],
            subjectIds: [EVA],
          },
        ],
        error: null,
        errorCode: null,
        errorParams: null,
      };

      afterEach(() => {
        harness.tx['optimizationJob']!['findUnique']!.mockReset();
        harness.tx['optimizationJob']!['findMany']!.mockReset().mockResolvedValue([]);
        harness.tx['teacherEmployment']!['findMany']!.mockReset().mockResolvedValue([]);
        harness.tx['teachingRequirement']!['findMany']!.mockReset().mockResolvedValue([]);
      });

      it('shows rektor the failed run with the days read back from the post, and logs the read', async () => {
        harness.tx['optimizationJob']!['findUnique']!.mockResolvedValue(failedRun);
        harness.tx['teacherEmployment']!['findMany']!.mockResolvedValue([evasPost]);

        const response = await request(http())
          .get(`/api/v1/optimization/jobs/${VERSION_ID}`)
          .set('x-test-user', rektor())
          .expect(200);

        expect(response.body).toMatchObject({
          status: 'FAILED',
          errorCode: 'TEACHER_WORK_DAYS_TOO_FEW_FOR_WEEK',
          errorParams: { limit: POST, weekMinutes: 1500, days: 3 },
          // `limit` is a post's id, which no screen resolves: whose post it
          // is stands beside the sentence, as a conflict's resourceNames.
          errorNames: ['Eva Ek'],
          conflictSummaryNames: [],
          notes: [],
        });
        expect(JSON.stringify(response.body)).not.toContain(EVA);
        expect(recordedReads(harness.tx)).toEqual([expect.objectContaining({ kind: 'EMPLOYMENT', ids: [EVA] })]);
      });

      it('shows rektor a refused week’s days sentence with the teacher named', async () => {
        harness.tx['optimizationJob']!['findMany']!.mockResolvedValue([infeasibleRun]);
        harness.tx['teacherEmployment']!['findMany']!.mockResolvedValue([evasPost]);

        const response = await request(http())
          .get(`/api/v1/optimization/jobs?academicYearId=${YEAR_ID}`)
          .set('x-test-user', rektor())
          .expect(200);

        expect(response.body[0].conflicts).toEqual([
          {
            category: 'TEACHER_OVERLAP',
            code: 'TEACHER_WORK_DAYS_CANNOT_BE_KEPT',
            params: { limit: POST, days: 3 },
            message: HIDDEN_ENGLISH,
            resourceNames: ['Eva Ek'],
          },
        ]);
        // Named once, on the sentence about her: the summary counts causes.
        expect(response.body[0]).toMatchObject({ conflictSummaryNames: [], errorNames: [] });
      });

      it.each([
        ['the run', () => request(http()).get(`/api/v1/optimization/jobs/${VERSION_ID}`), failedRun],
        ['the history', () => request(http()).get(`/api/v1/optimization/jobs?academicYearId=${YEAR_ID}`), infeasibleRun],
      ])('shows a schemaläggare without HR-läs %s with no days, no post and no teacher anywhere', async (_what, ask, run) => {
        harness.tx['optimizationJob']!['findUnique']!.mockResolvedValue(run);
        harness.tx['optimizationJob']!['findMany']!.mockResolvedValue([run]);
        // Were the posts read, they would say all of it.
        harness.tx['teacherEmployment']!['findMany']!.mockResolvedValue([evasPost]);

        const response = await ask().set('x-test-user', planner()).expect(200);

        // Both lists there, and nobody in them.
        const view = Array.isArray(response.body) ? response.body[0] : response.body;
        expect(view).toMatchObject({ errorNames: [], conflictSummaryNames: [] });
        const body = JSON.stringify(response.body);
        expect(body).toContain('TEACHER_WORK_DAYS_HIDDEN');
        expect(body).not.toMatch(/TEACHER_WORK_DAYS_(TOO_FEW|CANNOT)|"days"|Eva|subjectIds/);
        expect(body).not.toContain(EVA);
        expect(body).not.toContain(POST);
        expect(body).not.toContain('1500');
        expect(harness.tx['teacherEmployment']!['findMany']).not.toHaveBeenCalled();
        expect(recordedReads(harness.tx)).toEqual([]);
      });

      /*
       * Sammanhängande undervisning (20261218090000): the limit on teaching in a
       * row is the post's, HR data beside the days, and a run's note about a
       * teacher it left over their limit is read by the same rule
       * (work-days.ts): stored with the weekday and the length and the teacher
       * server-side, shown with the limit and the teacher's name to a reader
       * with HR-läs, and as the one hidden note to everybody else.
       */
      describe('a note about a limit on teaching in a row', () => {
        const stretchRun = {
          ...failedRun,
          status: 'SUCCEEDED',
          solverStatus: 'OPTIMAL',
          lessonsGenerated: 12,
          error: null,
          errorCode: null,
          errorParams: null,
          notes: [
            {
              category: 'AVAILABILITY',
              code: 'TEACHER_CONSECUTIVE_TEACHING_NOT_KEPT',
              params: { day: 2, minutes: 250 },
              message: 'A teacher with a limit on teaching in a row has 250 minutes in a row on Tuesdays …',
              resourceNames: [],
              subjectIds: [EVA],
            },
          ],
        };
        const evasLimit = {
          ...evasPost,
          maxTeachingDaysPerWeek: null,
          maxConsecutiveTeachingMinutes: 180,
          consecutiveBreakMinutes: 30,
        };

        it('shows rektor the limit and the pause read back from the post and the teacher named, and records the read', async () => {
          harness.tx['optimizationJob']!['findUnique']!.mockResolvedValue(stretchRun);
          harness.tx['teacherEmployment']!['findMany']!.mockResolvedValue([evasLimit]);

          const response = await request(http())
            .get(`/api/v1/optimization/jobs/${VERSION_ID}`)
            .set('x-test-user', rektor())
            .expect(200);

          expect(response.body.notes).toEqual([
            expect.objectContaining({
              code: 'TEACHER_CONSECUTIVE_TEACHING_NOT_KEPT',
              params: { day: 2, minutes: 250, max: 180, breakMinutes: 30 },
              resourceNames: ['Eva Ek'],
            }),
          ]);
          expect(JSON.stringify(response.body)).not.toContain(EVA);
          expect(recordedReads(harness.tx)).toEqual([expect.objectContaining({ kind: 'EMPLOYMENT', ids: [EVA] })]);
        });

        it.each([
          ['the run', () => request(http()).get(`/api/v1/optimization/jobs/${VERSION_ID}`)],
          ['the history', () => request(http()).get(`/api/v1/optimization/jobs?academicYearId=${YEAR_ID}`)],
        ])('shows a schemaläggare without HR-läs %s the one hidden note: no limit, no teacher, no weekday, no length', async (_what, ask) => {
          harness.tx['optimizationJob']!['findUnique']!.mockResolvedValue(stretchRun);
          harness.tx['optimizationJob']!['findMany']!.mockResolvedValue([stretchRun]);
          harness.tx['teacherEmployment']!['findMany']!.mockResolvedValue([evasLimit]);

          const response = await ask().set('x-test-user', planner()).expect(200);

          const view = Array.isArray(response.body) ? response.body[0] : response.body;
          expect(view.notes).toEqual([
            expect.objectContaining({ code: 'TEACHER_CONSECUTIVE_TEACHING_HIDDEN', params: {}, resourceNames: [] }),
          ]);
          const body = JSON.stringify(response.body);
          expect(body).not.toMatch(/TEACHER_CONSECUTIVE_TEACHING_NOT_KEPT|Eva|subjectIds|250|180|Tuesdays/);
          expect(body).not.toContain(EVA);
          // Were the posts read, they would say all of it.
          expect(harness.tx['teacherEmployment']!['findMany']).not.toHaveBeenCalled();
          expect(recordedReads(harness.tx)).toEqual([]);
        });
      });

      describe('from the synchronous trigger', () => {
        const refuseOverEvasDays = () => {
          harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([
            {
              id: '14141414-eeee-4eee-8eee-141414141414',
              subjectId: SUBJECT_ID,
              studentGroupId: GROUP_ID,
              teacherId: EVA,
              coTeacherId: null,
              lessonsPerWeek: 3,
              minutesPerLesson: 60,
              lessonLengths: [],
              minutesBefore: 0,
              minutesAfter: 0,
              recurrence: 'ALL_WEEKS',
              startDate: null,
              endDate: null,
              subject: { requiredRoomTypeId: null, name: 'Matematik' },
            },
          ]);
          harness.tx['teacherEmployment']!['findMany']!.mockResolvedValue([evasPost]);
          harness.http.post.mockImplementationOnce((_url: string, payload: { teacherDayLimits: { id: string }[] }) => {
            const refused = new AxiosError('boom');
            refused.response = {
              status: 400,
              data: {
                code: 'INVALID_SCHEDULE_INPUT',
                message: `The teacher's post ${payload.teacherDayLimits[0]!.id} allows teaching on at most 3 days a week …`,
                details: {
                  code: 'TEACHER_WORK_DAYS_TOO_FEW_FOR_WEEK',
                  params: { limit: payload.teacherDayLimits[0]!.id, days: 3, weekMinutes: 180 },
                },
              },
            } as never;
            return throwError(() => refused);
          });
        };

        it('answers a schemaläggare without HR-läs with the hidden sentence', async () => {
          refuseOverEvasDays();

          const response = await request(http())
            .post('/api/v1/optimization/trigger')
            .set('x-test-user', planner())
            .send({ academicYearId: YEAR_ID })
            .expect(400);

          expect(response.body).toMatchObject({ code: 'TEACHER_WORK_DAYS_HIDDEN', detail: HIDDEN_ENGLISH });
          const body = JSON.stringify(response.body);
          expect(body).not.toMatch(/"days"|3 days|TOO_FEW/);
          expect(body).not.toContain(EVA);
          expect(body).not.toContain(POST);
        });

        it('answers rektor with the days read back from the post', async () => {
          refuseOverEvasDays();

          const response = await request(http())
            .post('/api/v1/optimization/trigger')
            .set('x-test-user', rektor())
            .send({ academicYearId: YEAR_ID })
            .expect(400);

          expect(response.body).toMatchObject({
            code: 'TEACHER_WORK_DAYS_TOO_FEW_FOR_WEEK',
            params: { limit: POST, weekMinutes: 180, days: 3 },
          });
          expect(JSON.stringify(response.body)).not.toContain(EVA);
        });
      });
    });

    /*
     * Lärarens dag: a free-day wish the run did not keep is the work rule's,
     * which every member of staff reads, so its note names the teacher for
     * every reader — read back by the Users id stored beside it, which no
     * body carries, and never written to the Läslogg.
     */
    describe('a note about a free-day wish', () => {
      const EVA = '12121212-ffff-4fff-8fff-121212121212';
      const wishRun = {
        id: VERSION_ID,
        academicYearId: YEAR_ID,
        status: 'SUCCEEDED',
        solverStatus: 'OPTIMAL',
        lessonsGenerated: 24,
        conflictSummary: null,
        conflictSummaryCode: null,
        conflictSummaryParams: null,
        conflicts: [],
        // As run() stores it: the day, Eva beside it, nobody named.
        notes: [
          {
            category: 'AVAILABILITY',
            code: 'TEACHER_FREE_DAY_WISH_NOT_KEPT',
            params: { day: 5 },
            message: 'A teacher wishes Fridays free, and the new timetable gives them lessons that day. …',
            resourceNames: [],
            subjectIds: [EVA],
          },
        ],
        error: null,
        errorCode: null,
        errorParams: null,
        createdAt: new Date('2026-11-23T10:00:00.000Z'),
        finishedAt: new Date('2026-11-23T10:00:30.000Z'),
      };

      afterEach(() => {
        harness.tx['optimizationJob']!['findUnique']!.mockReset();
        harness.tx['optimizationJob']!['findMany']!.mockReset().mockResolvedValue([]);
        harness.tx['user']!['findMany']!.mockReset().mockResolvedValue([]);
      });

      it.each([
        ['a schemaläggare without HR-läs', () => asUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false } as never)],
        ['rektor', () => asUser({ adminProfile: 'REKTOR' } as never)],
      ])('names the teacher whose wish it was to %s, with the day and no id', async (_who, reader) => {
        harness.tx['optimizationJob']!['findUnique']!.mockResolvedValue(wishRun);
        harness.tx['user']!['findMany']!.mockResolvedValue([{ id: EVA, firstName: 'Eva', lastName: 'Ek' }]);

        const response = await request(http())
          .get(`/api/v1/optimization/jobs/${VERSION_ID}`)
          .set('x-test-user', reader())
          .expect(200);

        expect(response.body.notes).toEqual([
          {
            category: 'AVAILABILITY',
            code: 'TEACHER_FREE_DAY_WISH_NOT_KEPT',
            params: { day: 5 },
            message: wishRun.notes[0]!.message,
            resourceNames: ['Eva Ek'],
          },
        ]);
        expect(JSON.stringify(response.body)).not.toMatch(/subjectIds|"rule"/);
        expect(JSON.stringify(response.body)).not.toContain(EVA);
        expect(harness.tx['user']!['findMany']).toHaveBeenCalledWith(
          expect.objectContaining({ where: { id: { in: [EVA] } } }),
        );
        expect(recordedReads(harness.tx)).toEqual([]);
      });

      it('names her in the run history too', async () => {
        harness.tx['optimizationJob']!['findMany']!.mockResolvedValue([wishRun]);
        harness.tx['user']!['findMany']!.mockResolvedValue([{ id: EVA, firstName: 'Eva', lastName: 'Ek' }]);

        const response = await request(http())
          .get(`/api/v1/optimization/jobs?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .expect(200);

        expect(response.body[0].notes.map((note: { resourceNames: string[] }) => note.resourceNames)).toEqual([['Eva Ek']]);
      });
    });

    it('denies a teacher starting a run', async () => {
      await request(http())
        .post('/api/v1/optimization/jobs')
        .set('x-test-user', asUser({ role: 'TEACHER' as never }))
        .send({ academicYearId: YEAR_ID })
        .expect(403);
    });
  });

  /*
   * Åtgärdsförslag vid vägran (G6), as an administrator meets it over HTTP: the button on a run that ended without a timetable. The
   * engine is reached by none of these rows (the 202 row's background run ends in a failure, for nothing answers it); what is under test
   * is the boundary in front of it, through the real filter: that a refusal leaves with its code FLAT, where the page reads it, and that nothing but an
   * administrator can ask. The database half (the claim, the write over the analysis a call started, RLS) is the adapter probe's
   * (ag-a to ag-e) and RLS section 565.
   */
  describe('the analysis of a run that ended without a timetable', () => {
    const REFUSED = {
      id: VERSION_ID,
      academicYearId: YEAR_ID,
      status: 'SUCCEEDED',
      solverStatus: 'INFEASIBLE',
      errorCode: null,
      suggestions: null,
    };

    beforeEach(() => {
      harness.tx['optimizationJob']!['findUnique']!.mockReset().mockResolvedValue(REFUSED);
      harness.tx['optimizationJob']!['findFirst']!.mockReset().mockResolvedValue({ id: VERSION_ID });
      harness.tx['optimizationJob']!['count']!.mockReset().mockResolvedValue(0);
      harness.tx.$queryRaw.mockReset().mockResolvedValue([{ active: 0 }]);
      harness.tx.$executeRaw.mockReset().mockResolvedValue(1);
    });

    afterEach(() => {
      harness.tx['optimizationJob']!['findUnique']!.mockReset();
      harness.tx['optimizationJob']!['findFirst']!.mockReset();
      harness.tx['optimizationJob']!['count']!.mockReset();
      // Back to what createTxMock gives a raw read, for the rows after this describe: a raw read that answers a row where none is
      // asked for is read as the other schools' holds by a hand edit (lesson-judge.ts).
      harness.tx.$queryRaw.mockReset().mockResolvedValue([]);
      harness.tx.$executeRaw.mockReset().mockResolvedValue(0);
    });

    it.each([
      ['a run that has a timetable', { solverStatus: 'OPTIMAL' }, 'SUGGESTIONS_NOT_FOR_THIS_RUN'],
      ['a run the engine never answered', { solverStatus: null, status: 'FAILED', errorCode: 'ENGINE_NOT_REACHED' }, 'SUGGESTIONS_NOT_FOR_THIS_RUN'],
    ])('refuses %s with 409 and its code FLAT, where the page reads it', async (_what, over, code) => {
      harness.tx['optimizationJob']!['findUnique']!.mockResolvedValue({ ...REFUSED, ...over });

      const response = await request(http())
        .post(`/api/v1/optimization/jobs/${VERSION_ID}/suggestions`)
        .set('x-test-user', admin())
        .expect(409);

      expect(response.body.code).toBe(code);
      expect(harness.tx.$executeRaw).not.toHaveBeenCalled();
    });

    it('refuses a run that is not the year\'s newest with 409 SUGGESTIONS_RUN_IS_OLD, which is what a Generera going in the year gives: it is the newest run', async () => {
      harness.tx['optimizationJob']!['findFirst']!.mockResolvedValue({ id: 'another-run' });

      const response = await request(http())
        .post(`/api/v1/optimization/jobs/${VERSION_ID}/suggestions`)
        .set('x-test-user', admin())
        .expect(409);

      expect(response.body.code).toBe('SUGGESTIONS_RUN_IS_OLD');
    });

    it('refuses a year with a schemaförslag run going with 409 SUGGESTIONS_YEAR_BUSY', async () => {
      // The one thing that holds the year off while this run is still its newest: a live schemaförslag run (ScheduleCandidateRuns). A
      // Generera going is a newer run than any that was refused, so it is RUN_IS_OLD above; the `count` of running jobs is 0 here, as it
      // is in every state a person can reach (the review of #385, L-6).
      harness.tx.$queryRaw.mockResolvedValue([{ active: 1 }]);

      const response = await request(http())
        .post(`/api/v1/optimization/jobs/${VERSION_ID}/suggestions`)
        .set('x-test-user', admin())
        .expect(409);

      expect(response.body.code).toBe('SUGGESTIONS_YEAR_BUSY');
      expect(harness.tx['optimizationJob']!['count']).toHaveBeenCalled();
      // The year's start lock is taken before the year is judged; the claim of the column (the UPDATE) is not made.
      const statements = harness.tx.$executeRaw.mock.calls.map(([statement]) => String((statement as { sql?: string })?.sql ?? statement));
      expect(statements.some((statement) => statement.includes('UPDATE "OptimizationJobs"'))).toBe(false);
    });

    it('404s a run that is not visible to the caller, and 400s an id that is not one', async () => {
      harness.tx['optimizationJob']!['findUnique']!.mockResolvedValue(null);
      await request(http()).post(`/api/v1/optimization/jobs/${VERSION_ID}/suggestions`).set('x-test-user', admin()).expect(404);
      await request(http()).post('/api/v1/optimization/jobs/not-an-id/suggestions').set('x-test-user', admin()).expect(400);
    });

    it('lets only an administrator ask', async () => {
      await request(http())
        .post(`/api/v1/optimization/jobs/${VERSION_ID}/suggestions`)
        .set('x-test-user', asUser({ role: Role.TEACHER }))
        .expect(403);
      expect(harness.tx['optimizationJob']!['findUnique']).not.toHaveBeenCalled();
      expect(harness.tx.$executeRaw).not.toHaveBeenCalled();
    });

    it('answers 202 at once with the analysis RUNNING, the whole of what the page reads and nothing it must not', async () => {
      const response = await request(http())
        .post(`/api/v1/optimization/jobs/${VERSION_ID}/suggestions`)
        .set('x-test-user', admin())
        .expect(202);

      expect(response.body).toMatchObject({ version: 1, state: 'RUNNING', verdict: null, verified: false, total: 0, changes: [], failure: null, finishedAt: null });
      expect(Object.keys(response.body).sort()).toEqual([
        'changes', 'failure', 'finishedAt', 'report', 'searchSeconds', 'startedAt', 'state', 'total', 'verdict', 'verified', 'verifySeconds', 'version',
      ]);
      // The claim was one statement.
      expect(harness.tx.$executeRaw).toHaveBeenCalled();
      // Let the background run end, so that it writes its failure (nothing here answers it) before the next row resets the mocks.
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
  });


  describe('master lessons', () => {
    it('creates a manually placed lesson', async () => {
      harness.tx['academicYear']!['findUnique']!.mockResolvedValue({
        id: YEAR_ID,
        schoolId: '33333333-3333-4333-8333-333333333333',
      });
      harness.tx['masterLesson']!['findMany']!.mockResolvedValue([]);
      harness.tx['studentGroupMember']!['findMany']!.mockResolvedValue([]);
      harness.tx['masterLesson']!['create']!.mockResolvedValue({
        id: LESSON_ID,
        academicYearId: YEAR_ID,
        subjectId: SUBJECT_ID,
        studentGroupId: GROUP_ID,
        teacherId: TEACHER_ID,
        coTeacherId: null,
        roomId: null,
        dayOfWeek: 2,
        startTime: new Date('1970-01-01T08:20:00.000Z'),
        endTime: new Date('1970-01-01T09:20:00.000Z'),
        isLocked: true,
        extraGroups: [],
        participants: [],
      });

      await request(http())
        .post('/api/v1/master-lessons')
        .set('x-test-user', admin())
        .send({
          academicYearId: YEAR_ID,
          subjectId: SUBJECT_ID,
          studentGroupId: GROUP_ID,
          teacherId: TEACHER_ID,
          dayOfWeek: 2,
          startTime: '08:20',
          endTime: '09:20',
          isLocked: true,
        })
        .expect(201);
    });

    /*
     * Block i schemat: a parallel block's card and its lock, through the
     * handlers. Declared before PATCH :id, whose UUID pipe would answer the
     * word with a 400, so a request that reaches the service here proves the
     * order; the rest is the service's (master-lessons.service.spec.ts).
     */
    describe('a parallel block’s card (Block i schemat)', () => {
      const FR_LESSON = '5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a';
      const FR_GROUP = '8b8b8b8b-8b8b-4b8b-8b8b-8b8b8b8b8b8b';
      const BLOCK = '4c4c4c4c-4c4c-4c4c-8c4c-4c4c4c4c4c4c';
      const member = (id: string, studentGroupId: string, name: string) => ({
        id,
        academicYearId: YEAR_ID,
        subjectId: SUBJECT_ID,
        studentGroupId,
        teacherId: null,
        coTeacherId: null,
        roomId: null,
        dayOfWeek: 1,
        startTime: new Date('1970-01-01T10:00:00.000Z'),
        endTime: new Date('1970-01-01T11:00:00.000Z'),
        isLocked: false,
        isParked: false,
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
        extraGroups: [],
        participants: [],
        subject: { name: 'Tyska' },
        studentGroup: { name },
        school: { id: '33333333-3333-4333-8333-333333333333', timezone: 'Europe/Stockholm', _count: { academicYears: 1 } },
      });

      it('moves the card in one statement and answers every member', async () => {
        harness.tx['masterLesson']!['findMany']!
          .mockResolvedValueOnce([member(LESSON_ID, GROUP_ID, 'Ty7'), member(FR_LESSON, FR_GROUP, 'Fr7')])
          .mockResolvedValue([]);
        harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([
          { studentGroupId: GROUP_ID, subjectId: SUBJECT_ID, blockId: BLOCK },
          { studentGroupId: FR_GROUP, subjectId: SUBJECT_ID, blockId: BLOCK },
        ]);
        harness.tx['masterLesson']!['updateMany']!.mockResolvedValue({ count: 2 });
        // The block a moved card ends by locking whole (låset vid en flytt): found, with no members, so nothing is left to lock.
        harness.tx['teachingBlock']!['findUnique']!.mockResolvedValue({
          id: BLOCK,
          schoolId: '33333333-3333-4333-8333-333333333333',
          academicYearId: YEAR_ID,
          requirements: [],
          sameTimesAs: null,
          sameTimes: [],
          sameTimesAsBlockId: null,
        });

        const response = await request(http())
          .patch('/api/v1/master-lessons/block-card')
          .set('x-test-user', admin())
          .send({ lessonIds: [LESSON_ID, FR_LESSON], dayOfWeek: 2, startTime: '09:00', endTime: '10:00' })
          .expect(200);

        expect(response.body.lessons.map((lesson: { id: string; dayOfWeek: number }) => [lesson.id, lesson.dayOfWeek])).toEqual([
          [LESSON_ID, 2],
          [FR_LESSON, 2],
        ]);
        expect(response.body.lockedLessonIds).toEqual([]);
        expect(harness.tx['masterLesson']!['updateMany']).toHaveBeenCalledTimes(1);
      });

      it('answers a card of no lessons, or of lessons not named once each, with 400 before the service', async () => {
        for (const lessonIds of [[], ['not-a-uuid', LESSON_ID], [LESSON_ID, LESSON_ID]]) {
          await request(http())
            .patch('/api/v1/master-lessons/block-card')
            .set('x-test-user', admin())
            .send({ lessonIds, dayOfWeek: 2, startTime: '09:00', endTime: '10:00' })
            .expect(400);
        }
        // An undo's `follow` names lessons by id, each once.
        for (const follow of [['not-a-uuid'], [FR_LESSON, FR_LESSON], 'all']) {
          await request(http())
            .patch('/api/v1/master-lessons/block-card')
            .set('x-test-user', admin())
            .send({ lessonIds: [LESSON_ID, FR_LESSON], dayOfWeek: 2, startTime: '09:00', endTime: '10:00', follow })
            .expect(400);
        }
        expect(harness.tx['masterLesson']!['updateMany']).not.toHaveBeenCalled();
      });

      it('lets a card of one lesson through to the service, which holds it to a post alone in a block on another’s times', async () => {
        // Dela i halvklass with one subject: each half's post alone in its block.
        harness.tx['masterLesson']!['findMany']!
          .mockResolvedValueOnce([member(LESSON_ID, GROUP_ID, 'Ty7')])
          .mockResolvedValue([]);
        harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([
          { studentGroupId: GROUP_ID, subjectId: SUBJECT_ID, blockId: BLOCK },
        ]);
        // On nobody's times: one lesson is no card.
        harness.tx['teachingBlock']!['findUnique']!.mockResolvedValue({ sameTimesAsBlockId: null, sameTimes: [] });

        const response = await request(http())
          .patch('/api/v1/master-lessons/block-card')
          .set('x-test-user', admin())
          .send({ lessonIds: [LESSON_ID], dayOfWeek: 2, startTime: '09:00', endTime: '10:00' })
          .expect(400);

        expect(response.body).toMatchObject({ code: 'NOT_A_BLOCK_CARD' });
        expect(harness.tx['masterLesson']!['updateMany']).not.toHaveBeenCalled();
      });

      it('locks the block, and is the administrator’s alone', async () => {
        harness.tx['teachingBlock']!['findUnique']!.mockResolvedValue({
          id: BLOCK,
          schoolId: '33333333-3333-4333-8333-333333333333',
          academicYearId: YEAR_ID,
          requirements: [{ studentGroupId: GROUP_ID, subjectId: SUBJECT_ID }],
          // On no other block's times, and none on its.
          sameTimesAs: null,
          sameTimes: [],
        });
        harness.tx['masterLesson']!['findMany']!.mockResolvedValue([member(LESSON_ID, GROUP_ID, 'Ty7')]);
        harness.tx['masterLesson']!['updateMany']!.mockResolvedValue({ count: 1 });

        const response = await request(http())
          .patch('/api/v1/master-lessons/block-lock')
          .set('x-test-user', admin())
          .send({ blockId: BLOCK, isLocked: true })
          .expect(200);
        expect(response.body).toEqual({ blockId: BLOCK, isLocked: true, lessonIds: [LESSON_ID], parked: 0 });

        for (const path of ['block-lock', 'block-card']) {
          await request(http())
            .patch(`/api/v1/master-lessons/${path}`)
            .set('x-test-user', asUser({ role: 'TEACHER' as never }))
            .send({ blockId: BLOCK, isLocked: true })
            .expect(403);
        }
      });
    });

    /*
     * Re-teachering a lesson under the staffing policy, through the handler:
     * WARN is a 200 whose body still carries `warnings` after serialisation,
     * REFUSE a 409 problem with the code and the params the web renders its
     * sentence from, and the lesson untouched.
     */
    describe('re-teachered under the staffing policy', () => {
      const NEW_TEACHER = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a';
      const stored = {
        id: LESSON_ID,
        academicYearId: YEAR_ID,
        subjectId: SUBJECT_ID,
        studentGroupId: GROUP_ID,
        teacherId: TEACHER_ID,
        coTeacherId: null,
        roomId: null,
        dayOfWeek: 2,
        startTime: new Date('1970-01-01T08:20:00.000Z'),
        endTime: new Date('1970-01-01T09:20:00.000Z'),
        isLocked: true,
        isParked: false,
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
        extraGroups: [],
        participants: [],
        // The school read also counts the lesson's year when R1 or R2 settles it.
        school: { id: '33333333-3333-4333-8333-333333333333', timezone: 'Europe/Stockholm', _count: { academicYears: 1 } },
      };
      const arrange = (qualificationMode: 'WARN' | 'REFUSE') => {
        givenStaffingWorld(harness.tx, {
          year: { id: YEAR_ID, startDate: new Date('2026-08-17'), endDate: new Date('2027-06-11') },
          policy: { qualificationMode },
          groups: [{ id: GROUP_ID, name: '8A', gradeLevel: 8 }],
          subjects: [{ id: SUBJECT_ID, name: 'Matematik' }],
          // Somebody holds a behörighet, so the question is asked; not the new teacher.
          qualifications: [{ userId: TEACHER_ID, subjectId: SUBJECT_ID, minGradeLevel: 7, maxGradeLevel: 9 }],
        });
        harness.tx['masterLesson']!['findUnique']!.mockResolvedValue(stored);
        harness.tx['masterLesson']!['findMany']!.mockResolvedValue([]);
        harness.tx['masterLesson']!['update']!.mockResolvedValue({ ...stored, teacherId: NEW_TEACHER });
      };
      const patch = () =>
        request(http())
          .patch(`/api/v1/master-lessons/${LESSON_ID}`)
          .set('x-test-user', admin())
          .send({ teacherId: NEW_TEACHER });

      afterEach(() => {
        forgetStaffingWorld(harness.tx);
        harness.tx['masterLesson']!['findUnique']!.mockReset();
      });

      it('WARN: 200, the lesson re-teachered, and the finding in `warnings`', async () => {
        arrange('WARN');

        const response = await patch().expect(200);

        expect(response.body.warnings).toEqual([
          { code: 'STAFF_TEACHER_NOT_QUALIFIED', params: { role: 'TEACHER', subject: 'Matematik', grades: '8' } },
        ]);
        expect(harness.tx['masterLesson']!['update']).toHaveBeenCalledTimes(1);
      });

      it('REFUSE: 409 with the code, the params and the Swedish — and the lesson untouched', async () => {
        arrange('REFUSE');

        const response = await patch().expect(409);

        expect(response.body).toMatchObject({
          status: 409,
          code: 'STAFF_TEACHER_NOT_QUALIFIED',
          params: { role: 'TEACHER', subject: 'Matematik', grades: '8' },
          detail: 'Läraren saknar behörighet i Matematik för åk 8.',
        });
        expect(harness.tx['masterLesson']!['update']).not.toHaveBeenCalled();
      });
    });

    /*
     * EN DOMARE MED ORD (E1). A hand edit that may not stand is a 409 with a CODE and FLAT params, through the real
     * exception filter (a nested value on the body never reaches the client, and a unit spec reads the body before the
     * filter does): the reason, the other lesson's class, subject, day and time, and a Swedish `detail` for the clients
     * (the mobile app, an older web) that read nothing else. The question that asks it without writing is the scheduler's.
     */
    describe('a lesson that may not stand (En domare med ord)', () => {
      const OTHER_LESSON = '55555555-5555-4555-8555-555555555556';
      const OTHER_GROUP = '88888888-8888-4888-8888-888888888889';
      const hhmm = (value: string) => new Date(`1970-01-01T${value}:00.000Z`);
      const stored = {
        id: LESSON_ID,
        academicYearId: YEAR_ID,
        subjectId: SUBJECT_ID,
        studentGroupId: GROUP_ID,
        teacherId: TEACHER_ID,
        coTeacherId: null,
        roomId: null,
        dayOfWeek: 2,
        startTime: hhmm('08:20'),
        endTime: hhmm('09:20'),
        isLocked: false,
        isParked: false,
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
        extraGroups: [],
        participants: [],
        fromPlacement: false,
        school: { id: '33333333-3333-4333-8333-333333333333', timezone: 'Europe/Stockholm', _count: { academicYears: 1 } },
      };
      const other = {
        id: OTHER_LESSON,
        academicYearId: YEAR_ID,
        subjectId: '99999999-9999-4999-8999-999999999990',
        studentGroupId: OTHER_GROUP,
        teacherId: TEACHER_ID,
        coTeacherId: null,
        roomId: null,
        dayOfWeek: 2,
        startTime: hhmm('13:10'),
        endTime: hhmm('14:10'),
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
        subject: { name: 'Kemi' },
        studentGroup: { name: '8B' },
        extraGroups: [],
        participants: [],
      };
      const arrange = () => {
        harness.tx['masterLesson']!['findUnique']!.mockResolvedValue(stored);
        harness.tx['masterLesson']!['findMany']!.mockImplementation(async (query: { where?: Record<string, any> }) => {
          const where = query.where ?? {};
          const rows = [stored, other];
          if (where['id']?.in) return rows.filter((row) => where['id'].in.includes(row.id));
          return rows.filter((row) => row.dayOfWeek === where['dayOfWeek'] && row.id !== where['id']?.not);
        });
        harness.tx['masterLesson']!['update']!.mockResolvedValue(stored);
      };
      afterEach(() => {
        harness.tx['masterLesson']!['findUnique']!.mockReset();
        harness.tx['masterLesson']!['findMany']!.mockReset().mockResolvedValue([]);
        harness.tx['masterLesson']!['update']!.mockReset();
      });

      it('PATCH answers 409 MASTER_LESSON_REFUSED with the reason and the other lesson by class, subject, day and time, and writes nothing', async () => {
        arrange();

        const response = await request(http())
          .patch(`/api/v1/master-lessons/${LESSON_ID}`)
          .set('x-test-user', admin())
          .send({ startTime: '13:10', endTime: '14:10' })
          .expect(409);

        expect(response.body).toMatchObject({
          status: 409,
          code: 'MASTER_LESSON_REFUSED',
          params: { reason: 'TEACHER', reasons: 'TEACHER', otherKind: 'LESSON', className: '8B', subjectName: 'Kemi', day: 2, start: '13:10', end: '14:10' },
        });
        // `detail` is a sentence of its own, for the clients that read nothing else.
        expect(response.body.detail).toBe('Läraren har redan Kemi 8B tisdag 13:10–14:10.');
        // No person, no id of a lesson or a teacher, reaches the answer.
        expect(JSON.stringify(response.body)).not.toContain(TEACHER_ID);
        expect(JSON.stringify(response.body)).not.toContain(OTHER_LESSON);
        expect(harness.tx['masterLesson']!['update']).not.toHaveBeenCalled();
      });

      it('the question answers the same reason for the same drag, writes nothing, and is the scheduler’s', async () => {
        arrange();
        const ask = (body: object) => request(http()).post('/api/v1/master-lessons/judge').set('x-test-user', admin()).send(body);

        const answer = await ask({ moves: [{ lessonId: LESSON_ID, startTime: '13:10', endTime: '14:10' }] }).expect(200);
        expect(answer.body).toMatchObject({
          ok: false,
          moves: [{ lessonId: LESSON_ID, ok: false, refusals: [{ reason: 'TEACHER', params: { className: '8B', subjectName: 'Kemi', day: 2, start: '13:10', end: '14:10' }, text: 'Läraren har redan Kemi 8B tisdag 13:10–14:10.' }] }],
        });
        await ask({ moves: [{ lessonId: LESSON_ID, startTime: '15:00', endTime: '16:00' }] }).expect(200).expect((res) => expect(res.body.ok).toBe(true));
        expect(harness.tx['masterLesson']!['update']).not.toHaveBeenCalled();

        await request(http()).post('/api/v1/master-lessons/judge').send({ moves: [{ lessonId: LESSON_ID }] }).expect(401);
        await request(http())
          .post('/api/v1/master-lessons/judge')
          .set('x-test-user', asUser({ role: 'TEACHER' as never }))
          .send({ moves: [{ lessonId: LESSON_ID }] })
          .expect(403);
        for (const body of [{}, { moves: [] }, { moves: [{}] }, { moves: [{ lessonId: 'nope' }] }, { moves: [{ lessonId: LESSON_ID, startTime: '34:00' }] }, { moves: [{ lessonId: LESSON_ID, dayOfWeek: 8 }] }, { moves: [{ lessonId: LESSON_ID, extra: 1 }] }]) {
          await ask(body).expect(400);
        }
      });
    });

    describe('possible times (E3): where can this lesson stand', () => {
      const ask = (body: object, user: string = admin()) => request(http()).post('/api/v1/master-lessons/possible-times').set('x-test-user', user).send(body);
      const BRICK = { academicYearId: YEAR_ID, studentGroupId: GROUP_ID, subjectId: SUBJECT_ID, minutes: 60 };

      it('is the scheduler’s door, as the judge is: no caller is 401, a teacher is 403', async () => {
        await request(http()).post('/api/v1/master-lessons/possible-times').send({ lessonId: LESSON_ID }).expect(401);
        await ask({ lessonId: LESSON_ID }, asUser({ role: 'TEACHER' as never })).expect(403);
      });

      it('asks for a lesson or a brick, and for nothing it does not know', async () => {
        for (const body of [
          { lessonId: 'nope' },
          { brick: {} },
          { brick: { ...BRICK, minutes: 2 } },
          { brick: { ...BRICK, minutes: 1000 } },
          { brick: { ...BRICK, studentGroupId: 'x' } },
          { lessonId: LESSON_ID, days: [] },
          { lessonId: LESSON_ID, days: [6] },
          { lessonId: LESSON_ID, days: [1, 2, 3, 4, 5, 1] },
          { lessonId: LESSON_ID, from: '34:00' },
          { lessonId: LESSON_ID, to: '8.20' },
          { lessonId: LESSON_ID, stepMinutes: 0 },
          { lessonId: LESSON_ID, stepMinutes: 61 },
          { lessonId: LESSON_ID, limit: 0 },
          { lessonId: LESSON_ID, limit: 41 },
          { lessonId: LESSON_ID, extra: 1 },
        ]) {
          await ask(body).expect(400);
        }
      });

      it('names the one it is asked about: both, or neither, is a 400', async () => {
        await ask({}).expect(400);
        await ask({ lessonId: LESSON_ID, brick: BRICK }).expect(400);
      });
    });

    describe('what can lie here, and the room chooser (E3)', () => {
      const post = (route: string, body: object, user: string = admin()) => request(http()).post(`/api/v1/master-lessons/${route}`).set('x-test-user', user).send(body);
      const BRICK = { academicYearId: YEAR_ID, studentGroupId: GROUP_ID, subjectId: SUBJECT_ID, minutes: 60 };

      it.each(['what-fits-here', 'room-choices'])('%s is the scheduler’s door, as the judge is: no caller is 401, a teacher is 403', async (route) => {
        await request(http()).post(`/api/v1/master-lessons/${route}`).send({}).expect(401);
        await post(route, {}, asUser({ role: 'TEACHER' as never })).expect(403);
      });

      it('asks what fits with candidates that are lessons or bricks, at a school day and a clock', async () => {
        const ok = { academicYearId: YEAR_ID, dayOfWeek: 2, startTime: '09:00' };
        for (const body of [
          {},
          { ...ok },
          { ...ok, candidates: [] },
          { ...ok, candidates: [{ lessonId: 'nope' }] },
          { ...ok, candidates: [{ brick: { ...BRICK, minutes: 2 } }] },
          { ...ok, candidates: Array.from({ length: 201 }, () => ({ lessonId: LESSON_ID })) },
          { ...ok, dayOfWeek: 6, candidates: [{ lessonId: LESSON_ID }] },
          { ...ok, startTime: '34:00', candidates: [{ lessonId: LESSON_ID }] },
          { ...ok, candidates: [{ lessonId: LESSON_ID, extra: 1 }] },
        ]) {
          await post('what-fits-here', body).expect(400);
        }
        // Both or neither of lessonId and brick is the service's 400, before it reads anything.
        await post('what-fits-here', { ...ok, candidates: [{}] }).expect(400);
        await post('what-fits-here', { ...ok, candidates: [{ lessonId: LESSON_ID, brick: BRICK }] }).expect(400);
      });

      it('asks for the rooms of one lesson or brick at a school day and a clock', async () => {
        const ok = { dayOfWeek: 2, startTime: '09:00' };
        for (const body of [{}, { ...ok, lessonId: 'nope' }, { ...ok, lessonId: LESSON_ID, dayOfWeek: 0 }, { ...ok, lessonId: LESSON_ID, startTime: '9.00' }, { ...ok, lessonId: LESSON_ID, extra: 1 }, { ...ok, brick: {} }]) {
          await post('room-choices', body).expect(400);
        }
        await post('room-choices', { ...ok }).expect(400);
        await post('room-choices', { ...ok, lessonId: LESSON_ID, brick: BRICK }).expect(400);
      });
    });

    it('rejects a time that is not HH:MM, naming the field', async () => {
      const response = await request(http())
        .post('/api/v1/master-lessons')
        .set('x-test-user', admin())
        .send({
          academicYearId: YEAR_ID,
          subjectId: SUBJECT_ID,
          studentGroupId: GROUP_ID,
          dayOfWeek: 2,
          startTime: '8.20',
          endTime: '09:20',
        })
        .expect(400);

      expect(JSON.stringify(response.body)).toContain('startTime');
    });

    it('rejects a weekend day the school week has no room for', async () => {
      await request(http())
        .post('/api/v1/master-lessons')
        .set('x-test-user', admin())
        .send({
          academicYearId: YEAR_ID,
          subjectId: SUBJECT_ID,
          studentGroupId: GROUP_ID,
          dayOfWeek: 8,
          startTime: '08:20',
          endTime: '09:20',
        })
        .expect(400);
    });
  });

  describe('single-lesson actions', () => {
    it('cancels a lesson with a reason', async () => {
      harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(lessonRow());
      harness.tx['calendarLesson']!['update']!.mockResolvedValue({
        id: LESSON_ID,
        status: 'CANCELLED',
        note: 'Läraren är sjuk',
      });
      harness.tx['studentGroupMember']!['findMany']!.mockResolvedValue([]);
      harness.tx['guardianStudent']!['findMany']!.mockResolvedValue([]);
      harness.tx['notification']!['createMany']!.mockResolvedValue({ count: 0 });

      await request(http())
        .patch(`/api/v1/calendar-lessons/${LESSON_ID}/cancel`)
        .set('x-test-user', admin())
        .send({ reason: 'Läraren är sjuk' })
        .expect(200);
    });

    it('stores the cause the absence page sends, and MANUAL when a cancel sends none', async () => {
      const arrange = () => {
        harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(lessonRow());
        harness.tx['calendarLesson']!['update']!.mockResolvedValue({ id: LESSON_ID, status: 'CANCELLED', note: null });
        harness.tx['studentGroupMember']!['findMany']!.mockResolvedValue([]);
        harness.tx['guardianStudent']!['findMany']!.mockResolvedValue([]);
        harness.tx['notification']!['createMany']!.mockResolvedValue({ count: 0 });
      };
      const written = () =>
        (harness.tx['calendarLesson']!['update']!.mock.calls.at(-1)![0] as { data: { cancelCause?: string } }).data
          .cancelCause;

      arrange();
      await request(http())
        .patch(`/api/v1/calendar-lessons/${LESSON_ID}/cancel`)
        .set('x-test-user', admin())
        .send({ cause: 'TEACHER_UNAVAILABLE' })
        .expect(200);
      expect(written()).toBe('TEACHER_UNAVAILABLE');

      arrange();
      await request(http())
        .patch(`/api/v1/calendar-lessons/${LESSON_ID}/cancel`)
        .set('x-test-user', admin())
        .send({})
        .expect(200);
      expect(written()).toBe('MANUAL');
    });

    it('400s a cause the column does not have, naming the field', async () => {
      harness.tx['calendarLesson']!['update']!.mockClear();
      const response = await request(http())
        .patch(`/api/v1/calendar-lessons/${LESSON_ID}/cancel`)
        .set('x-test-user', admin())
        .send({ cause: 'SICK' })
        .expect(400);
      expect(JSON.stringify(response.body)).toContain("cause: 'TEACHER_UNAVAILABLE'");
      expect(harness.tx['calendarLesson']!['update']).not.toHaveBeenCalled();
    });

    it('clears a room with an explicit null', async () => {
      // `null` is meaningful here — it removes the room rather than leaving
      // it untouched — so the DTO must accept it where a uuid would go.
      harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(
        lessonRow({ roomId: '11111111-1111-4111-8111-111111111111' }),
      );
      harness.tx['calendarLesson']!['findMany']!.mockResolvedValue([]);
      harness.tx['calendarLesson']!['update']!.mockResolvedValue({
        id: LESSON_ID,
        roomId: null,
      });
      harness.tx['studentGroupMember']!['findMany']!.mockResolvedValue([]);
      harness.tx['guardianStudent']!['findMany']!.mockResolvedValue([]);
      harness.tx['notification']!['createMany']!.mockResolvedValue({ count: 0 });

      await request(http())
        .patch(`/api/v1/calendar-lessons/${LESSON_ID}/room-change`)
        .set('x-test-user', admin())
        .send({ roomId: null })
        .expect(200);
    });

    it('assigns an obehörig vikarie under REFUSE and says so: the policy refuses the plan, never today’s cover', async () => {
      const SUB_ID = '13131313-1313-4313-8313-131313131313';
      harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(lessonRow());
      harness.tx['user']!['findUnique']!.mockResolvedValue({ id: SUB_ID, role: 'TEACHER', isActive: true });
      harness.tx['calendarLesson']!['findFirst']!.mockResolvedValue(null);
      harness.tx['calendarLesson']!['update']!.mockResolvedValue({ id: LESSON_ID, status: 'SCHEDULED', note: null });
      harness.tx['staffingPolicy']!['findUnique']!.mockResolvedValue({
        qualificationMode: 'REFUSE',
        overAllocationMode: 'REFUSE',
        overAllocationTolerancePercent: 10,
        fullTimeTeachingMinutesPerWeek: 1000,
        unstaffedGeneration: 'ALLOW',
      });
      harness.tx['teacherSubjectQualification']!['findMany']!.mockResolvedValue([
        { userId: TEACHER_ID, subjectId: SUBJECT_ID, minGradeLevel: 7, maxGradeLevel: 9, kind: 'LEGITIMATION', validFrom: null, validTo: null },
      ]);
      harness.tx['subject']!['findUnique']!.mockResolvedValue({ name: 'Matematik' });
      // The lesson's year, asked with its class as a relation filter.
      harness.tx['academicYear']!['findFirst']!.mockResolvedValue({ id: YEAR_ID, isActive: true, predecessorId: null });
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: GROUP_ID, gradeLevel: 8 }]);
      harness.tx['studentGroupMember']!['findMany']!.mockResolvedValue([]);
      harness.tx['guardianStudent']!['findMany']!.mockResolvedValue([]);
      harness.tx['notification']!['createMany']!.mockResolvedValue({ count: 0 });

      try {
        const response = await request(http())
          .patch(`/api/v1/calendar-lessons/${LESSON_ID}/substitute`)
          .set('x-test-user', admin())
          .send({ teacherId: SUB_ID })
          .expect(200);

        expect(response.body).toMatchObject({
          id: LESSON_ID,
          warnings: [
            {
              code: 'STAFF_TEACHER_NOT_QUALIFIED',
              params: { role: 'SUBSTITUTE', subject: 'Matematik', grades: '8' },
            },
          ],
        });
        expect(harness.tx['calendarLessonTeacher']!['create']).toHaveBeenCalledWith({
          data: expect.objectContaining({ teacherId: SUB_ID, role: 'SUBSTITUTE' }),
        });
      } finally {
        forgetStaffingWorld(harness.tx);
        harness.tx['user']!['findUnique']!.mockReset();
        harness.tx['calendarLesson']!['findFirst']!.mockReset();
      }
    });

    it('rejects a substitute that is not a teacher id', async () => {
      await request(http())
        .patch(`/api/v1/calendar-lessons/${LESSON_ID}/substitute`)
        .set('x-test-user', admin())
        .send({ teacherId: 'karin.ek@example.com' })
        .expect(400);
    });

    it('offers substitute suggestions', async () => {
      harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(lessonRow());
      harness.tx['calendarLesson']!['findMany']!.mockResolvedValue([]);
      harness.tx['user']!['findMany']!.mockResolvedValue([]);
      harness.tx['availabilityConstraint']!['findMany']!.mockResolvedValue([]);

      await request(http())
        .get(`/api/v1/calendar-lessons/${LESSON_ID}/substitute-suggestions`)
        .set('x-test-user', admin())
        .expect(200);
    });
  });

  describe('an extra lesson on one date (G6)', () => {
    const path = '/api/v1/calendar-lessons';
    // Thursday 26 March 2099, 14:00 to 15:00 on the school's clock.
    const wanted = { subjectId: YEAR_ID, studentGroupId: YEAR_ID, teacherId: TEACHER_ID, roomId: null, date: '2099-03-26', startTime: '14:00', endTime: '15:00' };

    it('is for the administrator: a teacher is refused all three routes', async () => {
      harness.tx['calendarLesson']!['create']!.mockClear();
      harness.tx['calendarLesson']!['delete']!.mockClear();
      const teacher = asUser({ role: Role.TEACHER });
      await request(http()).post(`${path}/preview`).set('x-test-user', teacher).send(wanted).expect(403);
      await request(http()).post(path).set('x-test-user', teacher).send(wanted).expect(403);
      await request(http()).delete(`${path}/${LESSON_ID}`).set('x-test-user', teacher).expect(403);
      expect(harness.tx['calendarLesson']!['create']).not.toHaveBeenCalled();
      expect(harness.tx['calendarLesson']!['delete']).not.toHaveBeenCalled();
    });

    it('is Drift’s: an administrator who only reads is refused all three routes', async () => {
      const reader = asUser({ adminProfile: 'LASARE' } as never);
      for (const asked of [
        request(http()).post(`${path}/preview`).set('x-test-user', reader).send(wanted),
        request(http()).post(path).set('x-test-user', reader).send(wanted),
        request(http()).delete(`${path}/${LESSON_ID}`).set('x-test-user', reader),
      ]) {
        expect((await asked.expect(403)).body).toMatchObject({ code: 'AREA_NOT_YOURS' });
      }
    });

    it.each([
      ['no teacher', { teacherId: undefined }],
      ['a day that is not one', { date: '2099-02-30' }],
      ['a time that is not one', { endTime: '25:00' }],
      ['a room that is not an id', { roomId: 'sal 1' }],
      ['a room that is not said', { roomId: undefined }],
      ['a field the routes do not take', { note: 'x' }],
    ])('400s %s', async (_what, wrong) => {
      await request(http()).post(`${path}/preview`).set('x-test-user', admin()).send({ ...wanted, ...wrong }).expect(400);
      await request(http()).post(path).set('x-test-user', admin()).send({ ...wanted, ...wrong }).expect(400);
    });

    it('400s a reason that is too long and a rule that does not exist', async () => {
      await request(http()).post(path).set('x-test-user', admin()).send({ ...wanted, reason: 'x'.repeat(501) }).expect(400);
      await request(http()).post(path).set('x-test-user', admin()).send({ ...wanted, accept: ['TEACHER'] }).expect(400);
    });

    it.each([
      ['a Saturday', { date: '2099-03-28' }, 'EXTRA_LESSON_NOT_A_SCHOOL_DAY'],
      ['an end before the start', { endTime: '13:00' }, 'DAY_MOVE_END_BEFORE_START'],
    ])('400s %s, and asks nothing of the school', async (_what, wrong, code) => {
      harness.tx['studentGroup']!['findUnique']!.mockClear();
      const answer = await request(http()).post(`${path}/preview`).set('x-test-user', admin()).send({ ...wanted, ...wrong }).expect(400);
      expect(answer.body).toMatchObject({ code });
      expect(harness.tx['studentGroup']!['findUnique']).not.toHaveBeenCalled();
    });

    it('400s a class the school does not have', async () => {
      harness.tx['studentGroup']!['findUnique']!.mockResolvedValue(null);
      const answer = await request(http()).post(`${path}/preview`).set('x-test-user', admin()).send(wanted).expect(400);
      expect(answer.body).toMatchObject({ code: 'STUDENT_GROUP_NOT_FOUND' });
    });

    it('is 404 to take away a lesson the school does not have, and 409 one that was not added', async () => {
      harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(null);
      await request(http()).delete(`${path}/${LESSON_ID}`).set('x-test-user', admin()).expect(404);
      harness.tx['calendarLesson']!['delete']!.mockClear();
      harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue({ ...lessonRow(), addedAt: null, movesFrom: [], movesTo: [], lessonLogs: [], _count: { attendanceRecords: 0 } });
      const answer = await request(http()).delete(`${path}/${LESSON_ID}`).set('x-test-user', admin()).expect(409);
      expect(answer.body).toMatchObject({ code: 'EXTRA_LESSON_NOT_ADDED' });
      expect(harness.tx['calendarLesson']!['delete']).not.toHaveBeenCalled();
    });
  });

  describe('a lesson moved for its date', () => {
    // Tuesday 24 March 2099, 10:00 to 11:00 on the school's clock; the move is to Thursday 26 at 14:00.
    const moving = (overrides: Record<string, unknown> = {}) => ({
      ...lessonRow(),
      date: new Date('2099-03-24T00:00:00.000Z'),
      startsAt: new Date('2099-03-24T09:00:00.000Z'),
      endsAt: new Date('2099-03-24T10:00:00.000Z'),
      movedFromDate: null,
      movedFromStartsAt: null,
      movedFromEndsAt: null,
      movedFromRoomId: null,
      school: { timezone: 'Europe/Stockholm' },
      studentGroup: { academicYearId: YEAR_ID, academicYear: { startDate: new Date('2098-08-18T00:00:00.000Z'), endDate: new Date('2099-06-10T00:00:00.000Z') } },
      teachers: [{ teacherId: TEACHER_ID, role: 'LEAD' }],
      extraGroups: [],
      participants: [],
      movesFrom: [],
      movesTo: [],
      activityLinks: [],
      ...overrides,
    });
    const to = { date: '2099-03-26', startTime: '14:00', endTime: '15:00', roomId: null };
    const preview = `/api/v1/calendar-lessons/${LESSON_ID}/move/preview`;
    const move = `/api/v1/calendar-lessons/${LESSON_ID}/move`;
    const lessonIs = (row: Record<string, unknown> | null) => {
      harness.tx['calendarLesson']!['findUnique']!.mockResolvedValue(row);
      harness.tx['coverRequestLesson']!['count']!.mockResolvedValue(0);
    };

    it('is for the administrator: a teacher is refused both routes', async () => {
      harness.tx['calendarLesson']!['update']!.mockClear();
      const teacher = asUser({ role: Role.TEACHER });
      await request(http()).post(preview).set('x-test-user', teacher).send(to).expect(403);
      await request(http()).patch(move).set('x-test-user', teacher).send({ ...to, version: 'v1' }).expect(403);
      expect(harness.tx['calendarLesson']!['update']).not.toHaveBeenCalled();
    });

    it('is Drift’s: an administrator who only reads is refused both routes', async () => {
      const reader = asUser({ adminProfile: 'LASARE' } as never);
      const asked = await request(http()).post(preview).set('x-test-user', reader).send(to).expect(403);
      expect(asked.body).toMatchObject({ code: 'AREA_NOT_YOURS' });
      const written = await request(http()).patch(move).set('x-test-user', reader).send({ ...to, version: 'v1' }).expect(403);
      expect(written.body).toMatchObject({ code: 'AREA_NOT_YOURS' });
    });

    it('is 404 for a lesson the school does not have', async () => {
      lessonIs(null);
      await request(http()).post(preview).set('x-test-user', admin()).send(to).expect(404);
      await request(http()).patch(move).set('x-test-user', admin()).send({ ...to, version: 'v1' }).expect(404);
    });

    it.each([
      ['a day that is not one', { date: '2099-02-30' }],
      ['a time that is not one', { startTime: '25:00' }],
      ['a room that is not an id', { roomId: 'sal 1' }],
      ['a field the route does not take', { note: 'x' }],
      ['a place to undo from that is not whole', { from: { date: '2099-03-26' } }],
      ['a field in the place to undo from that the route does not take', { from: { date: '2099-03-26', startTime: '14:00', endTime: '15:00', roomId: null, note: 'x' } }],
    ])('400s %s', async (_what, wrong) => {
      await request(http()).post(preview).set('x-test-user', admin()).send({ ...to, ...wrong }).expect(400);
    });

    it('400s a move without the version the preview gave, and a rule that does not exist', async () => {
      await request(http()).patch(move).set('x-test-user', admin()).send(to).expect(400);
      await request(http()).patch(move).set('x-test-user', admin()).send({ ...to, version: 'v1', accept: ['TEACHER'] }).expect(400);
    });

    it('asks what stands against the moved lessons of one day: the day is said, and only an administrator asks', async () => {
      const path = '/api/v1/calendar-lessons/moved-stops';
      harness.tx['calendarLesson']!['findMany']!.mockResolvedValue([]);
      await request(http()).get(`${path}?date=2099-03-24`).set('x-test-user', admin()).expect(200, []);
      await request(http()).get(`${path}?date=2099-03-24`).set('x-test-user', asUser({ adminProfile: 'LASARE' } as never)).expect(200, []);
      await request(http()).get(`${path}?date=2099-03-24`).set('x-test-user', asUser({ role: Role.TEACHER })).expect(403);
      await request(http()).get(path).set('x-test-user', admin()).expect(400);
      await request(http()).get(`${path}?date=2099-02-30`).set('x-test-user', admin()).expect(400);
    });

    it('asks what stands against lessons where they are, for whoever may reinstate them, and takes a list of lesson ids alone', async () => {
      const path = '/api/v1/calendar-lessons/standing-stops';
      lessonIs(null);
      await request(http()).post(path).set('x-test-user', admin()).send({ lessonIds: [LESSON_ID] }).expect(200, []);
      await request(http()).post(path).set('x-test-user', asUser({ role: Role.TEACHER })).send({ lessonIds: [LESSON_ID] }).expect(403);
      const reader = await request(http()).post(path).set('x-test-user', asUser({ adminProfile: 'LASARE' } as never)).send({ lessonIds: [LESSON_ID] }).expect(403);
      expect(reader.body).toMatchObject({ code: 'AREA_NOT_YOURS' });
      const many = (count: number) => Array.from({ length: count }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
      await request(http()).post(path).set('x-test-user', admin()).send({ lessonIds: many(50) }).expect(200, []);
      await request(http()).post(`${path}?open=1`).set('x-test-user', admin()).send({ lessonIds: many(2) }).expect(200, []);
      for (const query of ['open=ja', 'alla=1']) await request(http()).post(`${path}?${query}`).set('x-test-user', admin()).send({ lessonIds: [LESSON_ID] }).expect(400);
      // Only `?open=1` asks for a lesson whose teacher is merely absent: a tab loaded before this release sends no parameter and must get what it got.
      const asked = jest.spyOn(harness.app.get(DayMoveService), 'standingStops');
      await request(http()).post(path).set('x-test-user', admin()).send({ lessonIds: [LESSON_ID] }).expect(200);
      await request(http()).post(`${path}?open=1`).set('x-test-user', admin()).send({ lessonIds: [LESSON_ID] }).expect(200);
      expect(asked.mock.calls.map((call) => call[2])).toEqual([false, true]);
      asked.mockRestore();
      for (const body of [{}, { lessonIds: [] }, { lessonIds: ['sal 1'] }, { lessonIds: [LESSON_ID, LESSON_ID] }, { lessonIds: many(51) }, { lessonIds: [LESSON_ID], note: 'x' }]) {
        await request(http()).post(path).set('x-test-user', admin()).send(body).expect(400);
      }
    });

    it('reinstates and answers what stands against the lesson: of one that has ended, nothing is asked', async () => {
      lessonIs(moving({ status: 'CANCELLED', date: new Date('2020-03-24T00:00:00.000Z'), startsAt: new Date('2020-03-24T09:00:00.000Z'), endsAt: new Date('2020-03-24T10:00:00.000Z') }));
      harness.tx['calendarLesson']!['update']!.mockResolvedValue({ id: LESSON_ID, status: 'SCHEDULED', note: null });
      const response = await request(http()).patch(`/api/v1/calendar-lessons/${LESSON_ID}/reinstate`).set('x-test-user', admin()).expect(200);
      expect(response.body).toEqual({ id: LESSON_ID, status: 'SCHEDULED', note: null, stops: [] });
    });

    it('says why a lesson is not moved, by code', async () => {
      lessonIs(moving({ status: 'CANCELLED' }));
      const response = await request(http()).post(preview).set('x-test-user', admin()).send(to).expect(409);
      expect(response.body).toMatchObject({ code: 'DAY_MOVE_NOT_SCHEDULED', params: { status: 'CANCELLED' } });
    });

    it('takes the place an Ångra starts from, and refuses a lesson that no longer stands there', async () => {
      lessonIs(moving());
      const from = { date: '2099-03-26', startTime: '14:00', endTime: '15:00', roomId: null };
      const response = await request(http()).post(preview).set('x-test-user', admin()).send({ ...to, from }).expect(409);
      expect(response.body).toMatchObject({ code: 'DAY_MOVE_MOVED_SINCE' });
    });
  });

  describe('version snapshots', () => {
    it('creates a snapshot', async () => {
      harness.tx['academicYear']!['findUnique']!.mockResolvedValue({
        id: YEAR_ID,
        schoolId: '33333333-3333-4333-8333-333333333333',
      });
      harness.tx['masterLesson']!['findMany']!.mockResolvedValue([]);
      harness.tx['scheduleVersion']!['create']!.mockResolvedValue({
        id: VERSION_ID,
        name: 'Före omgenerering',
        createdAt: new Date('2026-08-17T10:00:00.000Z'),
        lessonCount: 0,
      });

      await request(http())
        .post('/api/v1/schedule-versions')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, name: 'Före omgenerering' })
        .expect(201);
    });

    // A name of zero-width characters passes trim() and is a row nobody can tell from the next in the list (g518 L-7).
    it.each(['\u200B', '\u200D\uFEFF', ' \u2060 ', '\u2800', '\u3164'])('rejects a snapshot name nobody can see (%j)', async (name) => {
      await request(http())
        .post('/api/v1/schedule-versions')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, name })
        .expect(400);
    });

    it('rejects renaming a snapshot to a name nobody can see', async () => {
      await request(http())
        .patch(`/api/v1/schedule-versions/${VERSION_ID}`)
        .set('x-test-user', admin())
        .send({ name: '\u200B' })
        .expect(400);
    });

    it('rejects an empty snapshot name', async () => {
      await request(http())
        .post('/api/v1/schedule-versions')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, name: '' })
        .expect(400);
    });

    it('400s a list request with no year', async () => {
      await request(http())
        .get('/api/v1/schedule-versions')
        .set('x-test-user', admin())
        .expect(400);
    });

    // What a restore says it knows (409 RESTORE_LOSES_HAND_WORK): the count the school was shown, a count and nothing else. And what an Ångra of a Ta in expects the year to
    // hold (409 RESTORE_CHANGED_SINCE): the 32 hex digits Ta in answered.
    it.each<[string, unknown]>([
      ['a negative count', { confirmHandChanged: -1 }],
      ['a count that is not a number', { confirmHandChanged: 'tre' }],
      ['a count that is not whole', { confirmHandChanged: 1.5 }],
      ['something else than the count', { confirmHandChanged: 1, restoreEverything: true }],
      ['a state that is not one', { expectedState: 'as before' }],
      ['an empty state', { expectedState: '' }],
    ])('400s a restore that sends %s', async (_what, body) => {
      await request(http())
        .post(`/api/v1/schedule-versions/${VERSION_ID}/restore`)
        .set('x-test-user', admin())
        .send(body as object)
        .expect(400);
    });

    it.each<[string, unknown]>([
      ['no body', undefined],
      ['an empty body', {}],
      ['the count', { confirmHandChanged: 3 }],
      ['the state a Ta in left, with the count', { confirmHandChanged: 3, expectedState: '0123456789abcdef'.repeat(2) }],
    ])('takes a restore that sends %s past validation: the version it names is not there, and that is what it answers', async (_what, body) => {
      harness.tx['scheduleVersion']!['findUnique']!.mockResolvedValue(null);
      const call = request(http()).post(`/api/v1/schedule-versions/${VERSION_ID}/restore`).set('x-test-user', admin());
      await (body === undefined ? call : call.send(body as object)).expect(404);
    });

    // What a restore would break (R1): a read of the version, asked before the reader confirms. The administrator's request gets through the pipe to the handler (the version is
    // not there, and that is what it answers); a teacher's is the guard's.
    it('answers the check of a restore for a version that is not there with 404, and denies it to a teacher', async () => {
      harness.tx['scheduleVersion']!['findUnique']!.mockResolvedValue(null);
      await request(http()).get(`/api/v1/schedule-versions/${VERSION_ID}/restore-check`).set('x-test-user', admin()).expect(404);
      await request(http()).get(`/api/v1/schedule-versions/${VERSION_ID}/restore-check`).set('x-test-user', asUser({ role: 'TEACHER' as never })).expect(403);
      await request(http()).get('/api/v1/schedule-versions/not-a-uuid/restore-check').set('x-test-user', admin()).expect(400);
    });

    it('denies a teacher restoring a snapshot over the live timetable', async () => {
      await request(http())
        .post(`/api/v1/schedule-versions/${VERSION_ID}/restore`)
        .set('x-test-user', asUser({ role: 'TEACHER' as never }))
        .send({})
        .expect(403);
    });
  });
});
