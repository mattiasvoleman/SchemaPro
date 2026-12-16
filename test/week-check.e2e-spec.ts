import request from 'supertest';
import { AxiosError } from 'axios';
import { of, throwError } from 'rxjs';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';
import { forgetStaffingWorld } from './utils/staffing-world';

/**
 * Kontrollera veckan over HTTP, as an administrator: the route through the real
 * routing table, ValidationPipe, JwtAuthGuard and RolesGuard with the areas, the
 * problem filter, and the real fetch of Generera (OptimizationProxyService.
 * prepareSchedule) with the engine stubbed (HttpService).
 *
 * What a unit spec cannot see is pinned here: that the engine is asked at the
 * route with the week the fetch built, that nothing is written, that no id of
 * the engine's reaches the answer, that an older engine's 404 leaves as the
 * function that is coming, that a refusal about a post's days is worded for the
 * caller as the synchronous trigger words it, and which profiles may ask. A 403
 * row alone stops at the guard (rbac-rows-cover-no-handler): the admin round
 * trips below are what cover the controller.
 */

const YEAR_ID = '44444444-4444-4444-8444-444444444444';
const SUBJECT_ID = '99999999-9999-4999-8999-999999999999';
const GROUP_ID = '88888888-8888-4888-8888-888888888888';
const EVA = '12121212-eeee-4eee-8eee-121212121212';
const POST = '13131313-eeee-4eee-8eee-131313131313';
const HIDDEN_ENGLISH =
  "A teacher's limit on how many days a week they teach is one of the reasons the timetable could not be made. " +
  'The limit is shown to the principal, a full administrator and anyone with HR read access.';

describe('Kontrollera veckan (e2e)', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();
  const admin = () => asUser({});
  const as = (adminProfile: string) => asUser({ adminProfile } as never);
  const post = () => request(http()).post('/api/v1/optimization/week-check');

  /** One post, taught by Eva, whose post allows teaching on three days: a week the fetch can build. */
  const givenAWeek = () => {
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
    harness.tx['teacherEmployment']!['findMany']!.mockResolvedValue([
      { id: POST, academicYearId: YEAR_ID, userId: EVA, maxTeachingDaysPerWeek: 3, user: { firstName: 'Eva', lastName: 'Ek' } },
    ]);
  };

  /** The engine's answer to the check, as an HTTP answer the stubbed HttpService returns. */
  const engineAnswers = (data: Record<string, unknown>) => harness.http.post.mockReturnValueOnce(of({ data }));

  /** The engine's refusal of a request, as axios reports it. */
  const engineRefuses = (status: number, data: Record<string, unknown>) => {
    const refused = new AxiosError('boom');
    refused.response = { status, data } as never;
    harness.http.post.mockReturnValueOnce(throwError(() => refused));
  };

  beforeAll(async () => {
    harness = await createTestApp();
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    // The school's year, as the check reads it before it fetches the week (the select of its id alone); the fetch's own reads of it stay empty.
    harness.tx['academicYear']!['findUnique']!.mockReset().mockImplementation(async (args: { select?: Record<string, boolean> }) =>
      Object.keys(args.select ?? {}).join() === 'id' ? { id: YEAR_ID } : undefined,
    );
  });

  afterEach(() => {
    harness.tx['teacherEmployment']!['findMany']!.mockReset().mockResolvedValue([]);
    harness.tx['teachingRequirement']!['findMany']!.mockReset().mockResolvedValue([]);
  });

  describe('the week as the engine is asked about it', () => {
    it('answers 200 for a full administrator with the engine\'s verdict, years and rows, whitelisted, and asks the engine at its route with the week the fetch built', async () => {
      givenAWeek();
      engineAnswers({
        requestId: '55555555-5555-4555-8555-555555555555',
        verdict: 'TIGHT',
        years: [{ year: 9, demandMinutes: 2120, capacityMinutes: 2275, percent: 93, over: false }],
        conflicts: {
          summary: '',
          summaryCode: '',
          summaryParams: {},
          conflicts: [
            {
              category: 'REQUIREMENT_DEMAND',
              code: 'TIGHT_WEEK_LOAD',
              params: { grades: '9', demandMinutes: 2120, capacityMinutes: 2275, percent: 93 },
              message: 'Year 9 needs at least 2120 of the 2275 minutes (93 %).',
              requirementIds: [],
              roomIds: [],
              constraintIds: [],
              resourceIds: [],
            },
          ],
        },
        skipped: ['LUNCH_STAGE'],
        elapsedMs: 210,
      });

      const response = await post().set('x-test-user', admin()).send({ academicYearId: YEAR_ID }).expect(200);

      expect(response.body).toEqual({
        verdict: 'TIGHT',
        years: [{ year: 9, demandMinutes: 2120, capacityMinutes: 2275, percent: 93, over: false, freeMinutes: 0, widenMinutes: 0, shortMinutes: 0 }],
        conflicts: {
          summary: '',
          summaryCode: '',
          summaryParams: {},
          conflicts: [
            {
              category: 'REQUIREMENT_DEMAND',
              code: 'TIGHT_WEEK_LOAD',
              params: { grades: '9', demandMinutes: 2120, capacityMinutes: 2275, percent: 93 },
              message: 'Year 9 needs at least 2120 of the 2275 minutes (93 %).',
              resourceNames: [],
            },
          ],
        },
        skipped: ['LUNCH_STAGE'],
        elapsedMs: 210,
        checkedBy: 'ENGINE',
      });
      // Asked once, at the engine's route, with the service key, a wait of seconds, and Generera's own request: the
      // post the fetch read, anonymised (no real id of Eva's, the group's or the subject's).
      expect(harness.http.post).toHaveBeenCalledTimes(1);
      const [url, sent, options] = harness.http.post.mock.calls[0] as unknown as [string, { requirements: unknown[] }, { timeout: number; headers: Record<string, string> }];
      expect(url).toMatch(/\/api\/v1\/check-week$/);
      expect(sent.requirements).toHaveLength(1);
      expect(options.timeout).toBe(30_000);
      expect(options.headers['X-API-Key']).toBeTruthy();
      for (const real of [EVA, GROUP_ID, SUBJECT_ID]) expect(JSON.stringify(sent)).not.toContain(real);
    });

    it('writes nothing: no run is stored, no lesson is deleted or created', async () => {
      givenAWeek();
      engineAnswers({ requestId: 'r', verdict: 'OK', years: [], conflicts: null, skipped: ['LUNCH_STAGE'], elapsedMs: 3 });

      await post().set('x-test-user', admin()).send({ academicYearId: YEAR_ID }).expect(200);

      expect(harness.tx['optimizationJob']!['create']).not.toHaveBeenCalled();
      expect(harness.tx['optimizationJob']!['update']).not.toHaveBeenCalled();
      expect(harness.tx['masterLesson']!['deleteMany']).not.toHaveBeenCalled();
      expect(harness.tx['masterLesson']!['createMany']).not.toHaveBeenCalled();
    });

    it('answers 404 for a year the school has not got, and wakes nothing', async () => {
      harness.tx['academicYear']!['findUnique']!.mockReset().mockResolvedValue(null);

      const response = await post().set('x-test-user', admin()).send({ academicYearId: YEAR_ID }).expect(404);

      expect(response.body).toMatchObject({ status: 404, detail: 'Academic year not found.' });
      expect(harness.http.post).not.toHaveBeenCalled();
    });

    it('says a week with nothing to place is OK without waking the engine', async () => {
      // No timplansposter: the fetch reads an empty demand.
      const response = await post().set('x-test-user', admin()).send({ academicYearId: YEAR_ID }).expect(200);

      expect(response.body).toMatchObject({ verdict: 'OK', skipped: ['ENGINE'], checkedBy: 'GATEWAY', years: [], conflicts: null });
      expect(harness.http.post).not.toHaveBeenCalled();
    });
  });

  describe('when the gateway answers itself', () => {
    afterEach(() => {
      forgetStaffingWorld(harness.tx);
    });

    it('answers a post without a teacher as the refusal Generera gives, without waking the engine', async () => {
      harness.tx['staffingPolicy']!['findUnique']!.mockResolvedValue({ unstaffedGeneration: 'REFUSE' });
      harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([
        { id: '12121212-1212-4212-8212-121212121212', subject: { name: 'Matematik' }, studentGroup: { name: '7A' } },
      ]);

      const response = await post().set('x-test-user', admin()).send({ academicYearId: YEAR_ID }).expect(200);

      expect(response.body).toMatchObject({
        verdict: 'IMPOSSIBLE',
        checkedBy: 'GATEWAY',
        years: [],
        skipped: [],
        conflicts: {
          summaryCode: 'STAFF_UNSTAFFED_REQUIREMENTS',
          summaryParams: { count: 1 },
          conflicts: [expect.objectContaining({ code: 'STAFF_UNSTAFFED_REQUIREMENTS', resourceNames: ['Matematik för 7A'] })],
        },
      });
      expect(harness.http.post).not.toHaveBeenCalled();
    });
  });

  describe('when the engine cannot answer', () => {
    it('says an older engine\'s 404 as the function that is coming, in Swedish, with its own code, and not as an engine error', async () => {
      givenAWeek();
      engineRefuses(404, { code: 'HTTP_ERROR', message: 'Not Found' });

      const response = await post().set('x-test-user', admin()).send({ academicYearId: YEAR_ID }).expect(503);

      expect(response.body).toMatchObject({
        code: 'ENGINE_LACKS_WEEK_CHECK',
        detail: 'Schemamotorn är äldre än API:t och kan inte kontrollera veckan ännu. Försök igen om några minuter.',
      });
      expect(JSON.stringify(response.body)).not.toContain('The AI engine returned an error');
    });

    it('leaves a refusal of the payload as the 400 Generera gives, with the engine\'s code and values', async () => {
      givenAWeek();
      engineRefuses(400, {
        code: 'INVALID_SCHEDULE_INPUT',
        message: 'Student group g brings 30 students to lunch, more than the dining hall\'s 20 seats.',
        details: { code: 'LUNCH_HEADCOUNT_EXCEEDS_SEATS', params: { seats: 20, headcount: 30 } },
      });

      const response = await post().set('x-test-user', admin()).send({ academicYearId: YEAR_ID }).expect(400);

      expect(response.body).toMatchObject({ code: 'LUNCH_HEADCOUNT_EXCEEDS_SEATS', params: { seats: 20, headcount: 30 } });
    });

    describe('a refusal about a post\'s days (HR data)', () => {
      const refuseOverEvasDays = () => {
        givenAWeek();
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

      it('answers a schemaläggare without HR-läs with the hidden sentence, as the synchronous trigger does', async () => {
        refuseOverEvasDays();

        const response = await post()
          .set('x-test-user', asUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false } as never))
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

        const response = await post()
          .set('x-test-user', asUser({ adminProfile: 'REKTOR', hrRead: true } as never))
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
   * WHAT THE WEEK WOULD BE IF TEACHERS COULD BE CHOSEN (/week-check/choice): the
   * same fetch, up to twelve checks of the engine in a row, and an answer that
   * names subjects, years and figures and nothing the engine saw. The engine is
   * stubbed, so these pin what a unit spec cannot: the route through the real
   * table and guards, the real fetch, that every payload asked about is
   * anonymous, that nothing is written, and which profiles may ask.
   */
  describe('what the week would be with teacher choice', () => {
    const ANNA = '15151515-eeee-4eee-8eee-151515151515';
    const postChoice = () => request(http()).post('/api/v1/optimization/week-check/choice');
    const tightAnswer = (percent: number, years = [9]) => ({
      requestId: 'r',
      verdict: 'TIGHT',
      years: years.map((year) => ({ year, demandMinutes: Math.round((percent * 2275) / 100), capacityMinutes: 2275, percent, over: false })),
      conflicts: null,
      skipped: ['LUNCH_STAGE'],
      elapsedMs: 5,
    });

    beforeEach(() => {
      // The year with the columns the choice reads (and only those): the fetch's own reads of it stay as they were.
      harness.tx['academicYear']!['findUnique']!.mockReset().mockImplementation(async (args: { select?: Record<string, boolean> }) => {
        const keys = Object.keys(args.select ?? {}).join();
        if (keys === 'id') return { id: YEAR_ID };
        if (keys === 'id,startDate,endDate,gradeNumbering') {
          return { id: YEAR_ID, startDate: new Date('2026-08-17'), endDate: new Date('2027-06-11'), gradeNumbering: 'NIOARIG' };
        }
        return undefined;
      });
      // Two teachers qualified for the post's subject, in every year, with no end.
      harness.tx['teacherSubjectQualification']!['findMany']!.mockResolvedValue(
        [EVA, ANNA].map((userId) => ({
          userId,
          subjectId: SUBJECT_ID,
          minGradeLevel: 1,
          maxGradeLevel: 9,
          kind: 'BEHORIG',
          validFrom: null,
          validTo: null,
        })),
      );
      harness.tx['subject']!['findMany']!.mockImplementation(async (args: { select?: Record<string, boolean> }) =>
        Object.keys(args?.select ?? {}).join() === 'id,name' ? [{ id: SUBJECT_ID, name: 'Matematik' }] : [],
      );
    });

    afterEach(() => {
      harness.tx['teacherSubjectQualification']!['findMany']!.mockReset().mockResolvedValue([]);
      harness.tx['subject']!['findMany']!.mockReset().mockResolvedValue([]);
    });

    it('asks the week as it stands and then the floor, and answers with the year\'s figures and no id of anyone\'s', async () => {
      givenAWeek();
      engineAnswers(tightAnswer(93));
      engineAnswers({ requestId: 'r', verdict: 'OK', years: [], conflicts: null, skipped: ['LUNCH_STAGE'], elapsedMs: 3 });

      const response = await postChoice().set('x-test-user', admin()).send({ academicYearId: YEAR_ID }).expect(200);

      expect(response.body).toMatchObject({
        status: 'DONE',
        qualificationsRecorded: true,
        releasedPosts: 1,
        notRun: 0,
        calls: 2,
        years: [
          {
            year: 9,
            today: { kind: 'LOAD', percent: 93, atLeast: false, over: false },
            floor: { kind: 'UNDER', below: 85 },
            whatIf: [],
          },
        ],
      });
      expect(harness.http.post).toHaveBeenCalledTimes(2);
      const sent = harness.http.post.mock.calls.map((call) => call as unknown as [string, { requirements: { teacherId: string }[] }]);
      for (const [url] of sent) expect(url).toMatch(/\/api\/v1\/check-week$/);
      // The floor's post has a teacher of its own: not the one the week as it stands has.
      expect(sent[1]![1].requirements[0]!.teacherId).not.toBe(sent[0]![1].requirements[0]!.teacherId);
      // The year's own id goes to the engine as it does in Generera's request; nothing else of the school's does.
      for (const real of [EVA, ANNA, GROUP_ID, SUBJECT_ID]) expect(JSON.stringify(sent)).not.toContain(real);
      for (const real of [EVA, ANNA, GROUP_ID, SUBJECT_ID, YEAR_ID]) expect(JSON.stringify(response.body)).not.toContain(real);
    });

    it('writes nothing: no run is stored, no lesson is deleted or created', async () => {
      givenAWeek();
      engineAnswers(tightAnswer(93));
      engineAnswers(tightAnswer(90));

      await postChoice().set('x-test-user', admin()).send({ academicYearId: YEAR_ID }).expect(200);

      expect(harness.tx['optimizationJob']!['create']).not.toHaveBeenCalled();
      expect(harness.tx['masterLesson']!['deleteMany']).not.toHaveBeenCalled();
      expect(harness.tx['masterLesson']!['createMany']).not.toHaveBeenCalled();
    });

    it('says there is no year to ask about when the check counted none tight, after one engine call', async () => {
      givenAWeek();
      engineAnswers({ requestId: 'r', verdict: 'OK', years: [], conflicts: null, skipped: ['LUNCH_STAGE'], elapsedMs: 3 });

      const response = await postChoice().set('x-test-user', admin()).send({ academicYearId: YEAR_ID }).expect(200);

      expect(response.body).toMatchObject({ status: 'NO_TIGHT_YEAR', years: [], calls: 1 });
      expect(harness.http.post).toHaveBeenCalledTimes(1);
    });

    it('asks the engine nothing about a week with nothing to place', async () => {
      const response = await postChoice().set('x-test-user', admin()).send({ academicYearId: YEAR_ID }).expect(200);

      expect(response.body).toMatchObject({ status: 'NOT_ASKED', years: [], calls: 0 });
      expect(harness.http.post).not.toHaveBeenCalled();
    });

    it('answers 404 for a year the school has not got, and wakes nothing', async () => {
      harness.tx['academicYear']!['findUnique']!.mockReset().mockResolvedValue(null);

      await postChoice().set('x-test-user', admin()).send({ academicYearId: YEAR_ID }).expect(404);

      expect(harness.http.post).not.toHaveBeenCalled();
    });

    it('says an older engine\'s 404 as the function that is coming, as the check does', async () => {
      givenAWeek();
      engineRefuses(404, { code: 'HTTP_ERROR', message: 'Not Found' });

      const response = await postChoice().set('x-test-user', admin()).send({ academicYearId: YEAR_ID }).expect(503);

      expect(response.body).toMatchObject({ code: 'ENGINE_LACKS_WEEK_CHECK' });
    });

    it.each([
      ['a teacher', asUser({ role: 'TEACHER', adminProfile: undefined, hrRead: undefined } as never)],
      ['an expedition administrator, who writes no Schemaläggning', as('EXPEDITION')],
      ['a läsare, who writes no area', as('LASARE')],
    ])('refuses %s at the guard, before anything is read or asked', async (_who, principal) => {
      await postChoice().set('x-test-user', principal).send({ academicYearId: YEAR_ID }).expect(403);

      expect(harness.tx['teachingRequirement']!['findMany']).not.toHaveBeenCalled();
      expect(harness.http.post).not.toHaveBeenCalled();
    });

    it.each([
      ['a full administrator', as('FULL')],
      ['a rektor', as('REKTOR')],
      ['a schemaläggare', as('SCHEMALAGGARE')],
    ])('lets %s through to the handler', async (_who, principal) => {
      givenAWeek();
      engineAnswers({ requestId: 'r', verdict: 'OK', years: [], conflicts: null, skipped: ['LUNCH_STAGE'], elapsedMs: 3 });

      const response = await postChoice().set('x-test-user', principal).send({ academicYearId: YEAR_ID }).expect(200);

      expect(response.body.status).toBe('NO_TIGHT_YEAR');
    });

    it.each([
      ['no year', {}],
      ['a year that is no uuid', { academicYearId: 'latest' }],
      ['a field the route does not read', { academicYearId: YEAR_ID, weights: { spread: 4 } }],
    ])('refuses %s with 400 and reads nothing', async (_label, body) => {
      await postChoice().set('x-test-user', admin()).send(body).expect(400);

      expect(harness.tx['teachingRequirement']!['findMany']).not.toHaveBeenCalled();
      expect(harness.http.post).not.toHaveBeenCalled();
    });
  });

  describe('who may ask, and what is refused first', () => {
    it.each([
      ['a teacher', asUser({ role: 'TEACHER', adminProfile: undefined, hrRead: undefined } as never)],
      ['an expedition administrator, who writes no Schemaläggning', as('EXPEDITION')],
      ['a läsare, who writes no area', as('LASARE')],
    ])('refuses %s at the guard, before anything is read or asked', async (_who, principal) => {
      await post().set('x-test-user', principal).send({ academicYearId: YEAR_ID }).expect(403);

      expect(harness.tx['teachingRequirement']!['findMany']).not.toHaveBeenCalled();
      expect(harness.http.post).not.toHaveBeenCalled();
    });

    it.each([
      ['a full administrator', as('FULL')],
      ['a rektor', as('REKTOR')],
      ['a schemaläggare', as('SCHEMALAGGARE')],
    ])('lets %s through to the handler', async (_who, principal) => {
      givenAWeek();
      engineAnswers({ requestId: 'r', verdict: 'OK', years: [], conflicts: null, skipped: ['LUNCH_STAGE'], elapsedMs: 3 });

      const response = await post().set('x-test-user', principal).send({ academicYearId: YEAR_ID }).expect(200);

      expect(response.body.verdict).toBe('OK');
    });

    it.each([
      ['no year', {}],
      ['a year that is no uuid', { academicYearId: 'latest' }],
      ['a field the route does not read', { academicYearId: YEAR_ID, weights: { spread: 4 } }],
    ])('refuses %s with 400 and reads nothing', async (_label, body) => {
      await post().set('x-test-user', admin()).send(body).expect(400);

      expect(harness.tx['teachingRequirement']!['findMany']).not.toHaveBeenCalled();
      expect(harness.http.post).not.toHaveBeenCalled();
    });
  });
});
