import { createHash } from 'node:crypto';
import request from 'supertest';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';

/**
 * Publicering over HTTP: the routes resolve, the DTOs take what the admin's
 * dialog sends and refuse what it must not, every route is the admin's, and
 * the old POST /calendar/publish still answers exactly what it answered.
 *
 * The database is mocked here, as in every e2e spec; what the rows do under
 * RLS is section 27 of scripts/test/rls-policies.sql, and the services'
 * transactions against Postgres are the adapter probe's.
 */

const YEAR_ID = '44444444-4444-4444-8444-444444444444';
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const time = (h: number) => new Date(Date.UTC(1970, 0, 1, h));

describe('Publicering (e2e)', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();
  const admin = () => asUser({ role: 'SCHOOL_ADMIN' as never });

  beforeAll(async () => {
    harness = await createTestApp();
  });
  afterAll(async () => {
    await harness.close();
  });

  beforeEach(() => {
    const { tx } = harness;
    jest.clearAllMocks();
    // A publication leaves a version of the grundschema (E9): the snapshot reads the year's lessons and writes one row, which this world answers.
    tx.scheduleVersion.create.mockResolvedValue({ id: '77777777-7777-4777-8777-777777777777', academicYearId: YEAR_ID, name: 'Publicering', lessonCount: 0, createdAt: new Date('2026-11-28T10:00:00.000Z') });
    tx.academicYear.findUnique.mockResolvedValue({
      id: YEAR_ID,
      startDate: day('2026-08-17'),
      endDate: day('2027-06-11'),
      isActive: true,
      predecessorId: null,
      school: { timezone: 'Europe/Stockholm' },
    });
    tx.publicationSettings.findUnique.mockResolvedValue(null);
    tx.lunchSetting.findUnique.mockResolvedValue({ lunchEnabled: true });
    tx.staffingPolicy.findUnique.mockResolvedValue(null);
    tx.masterLesson.findMany.mockResolvedValue([
      {
        id: '55555555-5555-4555-8555-555555555555',
        subjectId: 'sub',
        studentGroupId: 'grp',
        teacherId: 'tea',
        coTeacherId: null,
        roomId: 'room',
        dayOfWeek: 1,
        startTime: time(8),
        endTime: time(9),
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
        isParked: false,
        extraGroups: [],
        participants: [],
        subject: { name: 'Matematik' },
        studentGroup: { name: '7B' },
      },
    ]);
    tx.calendarLesson.create.mockResolvedValue({ id: 'cl' });
    tx.timetablePublication.findMany.mockResolvedValue([]);
    tx.timetablePublication.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'pub-1',
      kind: data.kind,
      outcome: data.outcome,
      publishMode: data.publishMode,
      validFrom: data.validFrom,
      validTo: data.validTo,
      publishedAt: new Date('2026-10-12T08:00:00Z'),
      publishedByUserId: data.publishedByUserId ?? null,
      created: data.created ?? 0,
      cancelled: data.cancelled ?? 0,
      skipped: data.skipped ?? 0,
      moved: 0,
      removed: 0,
      adopted: 0,
      lessonCount: null,
      gates: data.gates ?? [],
      acknowledgedWarnings: data.acknowledgedWarnings ?? false,
    }));
    tx.publicationSettings.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({
      publishMode: 'DIRECT',
      gateClashes: 'WARN',
      gateParked: 'WARN',
      gateUnplaced: 'WARN',
      gateUnstaffed: 'WARN',
      gateMissingTeacher: 'WARN',
      gateMissingRoom: 'WARN',
      gateStaffing: 'WARN',
      gateTimplan: 'WARN',
      gateOverlap: 'WARN',
      gatePast: 'WARN',
      gateLunch: 'WARN',
      gateWeekSplit: 'WARN',
      gateGap: 'WARN',
      gateDayOpsLost: 'WARN',
      ...create,
    }));
  });

  describe('the admin round trip', () => {
    it('reads the defaults, stores a REFUSE and reads it back', async () => {
      const before = await request(http()).get('/api/v1/publication-settings').set('x-test-user', admin()).expect(200);
      expect(before.body).toMatchObject({ publishMode: 'DIRECT', gateClashes: 'WARN', stored: false });

      const put = await request(http())
        .put('/api/v1/publication-settings')
        .set('x-test-user', admin())
        .send({ gateMissingRoom: 'REFUSE' })
        .expect(200);
      expect(put.body).toMatchObject({ gateMissingRoom: 'REFUSE', gateClashes: 'WARN', stored: true });
      expect(harness.tx.publicationSettings.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ update: { gateMissingRoom: 'REFUSE' } }),
      );
    });

    it('refuses a gate mode that is not WARN or REFUSE, and a field that is not a gate', async () => {
      await request(http())
        .put('/api/v1/publication-settings')
        .set('x-test-user', admin())
        .send({ gateClashes: 'IGNORE' })
        .expect(400);
      await request(http())
        .put('/api/v1/publication-settings')
        .set('x-test-user', admin())
        .send({ publishMode: 'DRAFT' })
        .expect(400);
    });

    it('previews, then publishes what it previewed, with its validity', async () => {
      const preview = await request(http())
        .post('/api/v1/publications/preview')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, validFrom: '2026-11-02', validTo: '2026-12-18' })
        .expect(200);
      expect(preview.body).toMatchObject({ validFrom: '2026-11-02', validTo: '2026-12-18', refused: false });
      expect(harness.tx.timetablePublication.create).not.toHaveBeenCalled();

      const published = await request(http())
        .post('/api/v1/publications')
        .set('x-test-user', admin())
        .send({
          academicYearId: YEAR_ID,
          validFrom: '2026-11-02',
          validTo: '2026-12-18',
          expectedDigest: preview.body.digest,
          // Run after 2 November and the range starts in the past: a warning.
          acknowledgeWarnings: true,
        })
        .expect(200);
      expect(published.body.publication).toMatchObject({
        kind: 'PUBLISH',
        outcome: 'PUBLISHED',
        validFrom: '2026-11-02',
        validTo: '2026-12-18',
      });
    });

    it('lists the timeline', async () => {
      const response = await request(http())
        .get(`/api/v1/publications?academicYearId=${YEAR_ID}`)
        .set('x-test-user', admin())
        .expect(200);
      expect(response.body).toMatchObject({ academicYearId: YEAR_ID, publications: [], segments: [], validNow: null });
    });

    it('answers 409 with the code when the school refuses, and 409 when a warning is not acknowledged', async () => {
      harness.tx.publicationSettings.findUnique.mockResolvedValue({ publishMode: 'DIRECT', gateLunch: 'REFUSE' });
      harness.tx.lunchSetting.findUnique.mockResolvedValue({ lunchEnabled: false });
      const refused = await request(http())
        .post('/api/v1/publications')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, acknowledgeWarnings: true })
        .expect(409);
      expect(refused.body).toMatchObject({ code: 'PUBLISH_GATES_REFUSED', params: { refused: 'PUB_LUNCH_NOT_SET' } });

      harness.tx.publicationSettings.findUnique.mockResolvedValue(null);
      const unacknowledged = await request(http())
        .post('/api/v1/publications')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID })
        .expect(409);
      expect(unacknowledged.body).toMatchObject({ code: 'PUBLISH_WARNINGS_UNACKNOWLEDGED' });
    });

    it('refuses a malformed range and a digest that is not one', async () => {
      await request(http())
        .post('/api/v1/publications/preview')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, validFrom: '12/11/2026' })
        .expect(400);
      await request(http())
        .post('/api/v1/publications')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, expectedDigest: 'abc' })
        .expect(400);
    });

    it('keeps the old POST /calendar/publish answer, and logs it', async () => {
      const response = await request(http())
        .post('/api/v1/calendar/publish')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, fromDate: '2026-11-02', toDate: '2026-11-08' })
        .expect(200);
      expect(Object.keys(response.body).sort()).toEqual(['cancelled', 'created', 'fromDate', 'skipped', 'toDate']);
      expect(response.body).toMatchObject({ created: 1, fromDate: '2026-11-02', toDate: '2026-11-08' });
      expect(harness.tx.timetablePublication.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ kind: 'LEGACY_PUBLISH', validFrom: day('2026-11-02'), validTo: day('2026-11-08') }),
        }),
      );
    });
  });

  // G2: what the board in Direkt says is not in the calendar. The year is far ahead, so "from today" is the whole of it whenever this runs.
  describe('the lessons not in the calendar', () => {
    const ask = (user = admin(), yearId = YEAR_ID) => request(http()).get(`/api/v1/publications/pending-lessons?academicYearId=${yearId}`).set('x-test-user', user);
    const asks = (query: { strings?: string[] }) => query.strings?.join('?').includes('NOT EXISTS') === true;
    const yearOf = (start: string, end: string) =>
      harness.tx.academicYear.findUnique.mockResolvedValue({ id: YEAR_ID, startDate: day(start), endDate: day(end), isActive: true, predecessorId: null, school: { timezone: 'Europe/Stockholm' } });
    const missing = (value: boolean) => harness.tx.$queryRaw.mockImplementation(async (query: { strings?: string[] }) => (asks(query) ? [{ missing: value }] : []));

    beforeEach(() => yearOf('2096-08-13', '2097-06-07'));
    afterEach(() => {
      harness.tx.$queryRaw.mockReset();
      harness.tx.$queryRaw.mockResolvedValue([]);
    });

    it('counts where a lesson is not in the calendar, the figure the preview gives, and writes nothing', async () => {
      missing(true);
      const counted = await ask().expect(200);
      expect(counted.body).toMatchObject({ academicYearId: YEAR_ID, publishMode: 'DIRECT' });
      expect(counted.body.created).toBeGreaterThan(30);
      expect(harness.tx.$executeRaw).not.toHaveBeenCalled();
      expect(harness.tx.calendarRast.deleteMany).not.toHaveBeenCalled();

      const preview = await request(http()).post('/api/v1/publications/preview').set('x-test-user', admin()).send({ academicYearId: YEAR_ID }).expect(200);
      expect(counted.body.created).toBe(preview.body.result.created);
    });

    it('answers 0 without counting where no lesson is wholly missing, asked of the year from its start to its end', async () => {
      missing(false);
      const response = await ask().expect(200);
      expect(response.body).toEqual({ academicYearId: YEAR_ID, publishMode: 'DIRECT', created: 0 });
      expect(harness.tx.masterLesson.findMany).not.toHaveBeenCalled();
      const [asked] = harness.tx.$queryRaw.mock.calls.map(([query]) => query as { strings: string[]; values: unknown[] }).filter(asks);
      expect(asked!.values).toEqual(expect.arrayContaining([YEAR_ID, '2096-08-13', '2097-06-07']));
    });

    it('counts nothing for a school in utkast, or for a year that is over', async () => {
      harness.tx.$queryRaw.mockImplementation(async (query: { strings?: string[] }) => (query.strings?.join('?').includes('school_publish_mode') ? [{ mode: 'DRAFT' }] : [{ missing: true }]));
      expect((await ask().expect(200)).body).toEqual({ academicYearId: YEAR_ID, publishMode: 'DRAFT', created: 0 });

      missing(true);
      yearOf('2020-08-17', '2021-06-11');
      expect((await ask().expect(200)).body).toEqual({ academicYearId: YEAR_ID, publishMode: 'DIRECT', created: 0 });
      expect(harness.tx.masterLesson.findMany).not.toHaveBeenCalled();
    });

    it('is read by every administrator, the läsare included, and by no teacher; a year that is not an id is refused', async () => {
      missing(false);
      for (const adminProfile of ['FULL', 'REKTOR', 'SCHEMALAGGARE', 'EXPEDITION', 'LASARE']) {
        await ask(asUser({ role: 'SCHOOL_ADMIN' as never, adminProfile: adminProfile as never })).expect(200);
      }
      await ask(asUser({ role: 'TEACHER' as never })).expect(403);
      await ask(admin(), 'none').expect(400);
    });
  });

  describe('the draft layer', () => {
    it('switches to DRAFT, recording a BASELINE per year with a grundschema', async () => {
      harness.tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
      harness.tx.academicYear.findMany.mockResolvedValue([
        { id: YEAR_ID, name: '2026/27', startDate: day('2026-08-17'), endDate: day('2027-06-11') },
      ]);
      harness.tx.publishedLesson.createMany.mockResolvedValue({ count: 1 });
      const response = await request(http())
        .post('/api/v1/publication-settings/mode')
        .set('x-test-user', admin())
        .send({ publishMode: 'DRAFT' })
        .expect(200);
      expect(response.body.publishMode).toBe('DRAFT');
      expect(response.body.baselines).toEqual([
        expect.objectContaining({ academicYearId: YEAR_ID, validTo: '2027-06-11', lessonCount: 1 }),
      ]);
      expect(harness.tx.timetablePublication.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ kind: 'BASELINE', publishMode: 'DRAFT', lessonCount: 1 }) }),
      );
      // The exclusive lock first.
      expect(harness.tx.$queryRaw.mock.calls[0]![0].strings.join('?')).toContain('app.enter_publication');
    });

    describe('the question before a change in Direkt that reaches families (P5)', () => {
      /** What app.direct_reach_facts answers: the latest publication of the year that still holds, and whether the school has answered. */
      const facts = (answered: boolean) => [
        {
          publishedAt: new Date('2026-10-01T08:00:00Z'),
          validFrom: day('2026-10-01'),
          validTo: day('2027-06-11'),
          acknowledgedAt: answered ? new Date('2026-10-02T08:00:00Z') : null,
          answered,
        },
      ];
      const arrange = (mode: 'DIRECT' | 'DRAFT', rows: unknown[]) => {
        harness.tx.academicYear.findFirst.mockResolvedValue({ id: YEAR_ID });
        harness.tx.user.count.mockResolvedValue(412);
        harness.tx.$queryRaw.mockImplementation(async (query: { sql?: string }) => {
          const text = query.sql ?? '';
          if (/direct_reach_facts/.test(text)) return rows;
          if (/GuardianStudents/.test(text)) return [{ n: 689 }];
          return [{ mode }];
        });
      };

      // What these tests stub is theirs: the next test in the file reads the mode and the year as the file's own beforeEach leaves them.
      afterEach(() => {
        harness.tx.$queryRaw.mockReset();
        harness.tx.$queryRaw.mockResolvedValue([]);
        harness.tx.user.count.mockReset();
        harness.tx.academicYear.findFirst.mockReset();
      });

      it('says to ask, which period it is about and how many can get a notice, to every administrator profile, the läsare included', async () => {
        arrange('DIRECT', facts(false));
        for (const adminProfile of ['FULL', 'REKTOR', 'SCHEMALAGGARE', 'EXPEDITION', 'LASARE']) {
          const response = await request(http())
            .get('/api/v1/publication-settings/direct-reach')
            .set('x-test-user', asUser({ role: 'SCHOOL_ADMIN' as never, adminProfile: adminProfile as never }))
            .expect(200);
          expect(response.body).toEqual({
            academicYearId: YEAR_ID,
            mode: 'DIRECT',
            period: { from: '2026-10-01', to: '2027-06-11' },
            acknowledgedAt: null,
            ask: true,
            audience: { pupils: 412, guardians: 689 },
          });
        }
      });

      it('asks nothing in utkast, or once the school has answered, and counts nobody then', async () => {
        arrange('DRAFT', facts(false));
        const draft = await request(http()).get('/api/v1/publication-settings/direct-reach').set('x-test-user', admin()).expect(200);
        expect(draft.body).toMatchObject({ mode: 'DRAFT', ask: false, audience: null });
        arrange('DIRECT', facts(true));
        const answered = await request(http()).get('/api/v1/publication-settings/direct-reach').set('x-test-user', admin()).expect(200);
        expect(answered.body).toMatchObject({ ask: false, audience: null, acknowledgedAt: '2026-10-02T08:00:00.000Z' });
      });

      it('takes a läsår of its own and refuses what is not an id', async () => {
        arrange('DIRECT', facts(false));
        await request(http()).get('/api/v1/publication-settings/direct-reach?academicYearId=not-an-id').set('x-test-user', admin()).expect(400);
        harness.tx.academicYear.findUnique.mockResolvedValue({ id: YEAR_ID });
        await request(http()).get(`/api/v1/publication-settings/direct-reach?academicYearId=${YEAR_ID}`).set('x-test-user', admin()).expect(200);
      });

      it('lets the profiles that write Publicering answer, writes the answer and answers with the view', async () => {
        arrange('DIRECT', facts(true));
        harness.tx.$queryRaw.mockImplementation(async (query: { sql?: string }) => {
          const text = query.sql ?? '';
          if (/direct_reach_facts/.test(text)) return facts(true);
          if (/now\(\)/.test(text)) return [{ now: new Date('2026-10-02T08:00:00.000Z') }];
          return [{ mode: 'DIRECT' }];
        });
        for (const adminProfile of ['FULL', 'REKTOR', 'SCHEMALAGGARE']) {
          harness.tx.publicationSettings.upsert.mockClear();
          const response = await request(http())
            .post('/api/v1/publication-settings/direct-reach/acknowledge')
            .set('x-test-user', asUser({ role: 'SCHOOL_ADMIN' as never, adminProfile: adminProfile as never }))
            .send({})
            .expect(200);
          expect(response.body).toMatchObject({ ask: false });
          expect(harness.tx.publicationSettings.upsert).toHaveBeenCalledWith(
            expect.objectContaining({ update: { directReachAcknowledgedAt: new Date('2026-10-02T08:00:00.000Z') } }),
          );
        }
      });

      it('refuses an answer from a profile that does not write Publicering, by the area, before anything is written', async () => {
        arrange('DIRECT', facts(false));
        for (const adminProfile of ['EXPEDITION', 'LASARE']) {
          harness.tx.publicationSettings.upsert.mockClear();
          const response = await request(http())
            .post('/api/v1/publication-settings/direct-reach/acknowledge')
            .set('x-test-user', asUser({ role: 'SCHOOL_ADMIN' as never, adminProfile: adminProfile as never }))
            .send({})
            .expect(403);
          expect(response.body.code).toBeDefined();
          expect(harness.tx.publicationSettings.upsert).not.toHaveBeenCalled();
        }
      });
    });

    it('refuses a mode that is not DIRECT or DRAFT', async () => {
      await request(http())
        .post('/api/v1/publication-settings/mode')
        .set('x-test-user', admin())
        .send({ publishMode: 'LIVE' })
        .expect(400);
    });

    it('answers the draft state against what is published', async () => {
      harness.tx.publicationPendingRemoval.count.mockResolvedValue(0);
      const response = await request(http())
        .get(`/api/v1/publications/state?academicYearId=${YEAR_ID}`)
        .set('x-test-user', admin())
        .expect(200);
      expect(response.body).toMatchObject({ academicYearId: YEAR_ID, publishMode: 'DIRECT', pendingRemovals: 0 });
      expect(response.body.added).toHaveLength(1);
    });

    it('refuses discard and refill to a DIRECT school, and the old route to a DRAFT one', async () => {
      const discard = await request(http())
        .post('/api/v1/publications/discard')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID })
        .expect(409);
      expect(discard.body.code).toBe('PUBLISH_NOT_DRAFT');
      const refill = await request(http())
        .post('/api/v1/publications/refill')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID })
        .expect(409);
      expect(refill.body.code).toBe('PUBLISH_NOT_DRAFT');

      harness.tx.publicationSettings.findUnique.mockResolvedValue({ publishMode: 'DRAFT' });
      const legacy = await request(http())
        .post('/api/v1/calendar/publish')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID })
        .expect(409);
      expect(legacy.body.code).toBe('PUBLISH_MODE_DRAFT');
      expect(harness.tx.calendarLesson.create).not.toHaveBeenCalled();
    });

    it('never publishes a draft from a day that has begun', async () => {
      harness.tx.publicationSettings.findUnique.mockResolvedValue({ publishMode: 'DRAFT' });
      // The publication lock answers the school's mode (app.enter_publication), the same as the settings say.
      harness.tx.$queryRaw.mockImplementation(async (query: { strings?: string[] }) => (query.strings?.join('?').includes('app.enter_publication') ? [{ mode: 'DRAFT' }] : []));
      const response = await request(http())
        .post('/api/v1/publications/preview')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, validFrom: '2026-08-17' })
        .expect(400);
      expect(response.body.code).toBe('PUBLISH_FROM_IN_PAST');
    });
  });

  describe('bulk avbokning', () => {
    const BATCH_ID = '66666666-6666-4666-8666-666666666666';
    const future = (n: number) => ({
      id: `aaaaaaaa-0000-4000-8000-00000000000${n}`,
      date: day('2099-03-0' + n),
      startsAt: new Date(`2099-03-0${n}T07:00:00.000Z`),
      endsAt: new Date(`2099-03-0${n}T08:00:00.000Z`),
      status: 'SCHEDULED',
      note: null,
      studentGroupId: 'g9a',
      studentGroup: { name: '9A', gradeLevel: 9 },
      subject: { name: 'Matematik' },
      extraGroups: [],
      _count: { attendanceRecords: 0 },
    });
    const selection = {
      academicYearId: YEAR_ID,
      name: 'Prao åk 9',
      cause: 'EVENT',
      fromDate: '2027-03-01',
      toDate: '2027-03-05',
      scope: 'GRADES',
      minGradeLevel: 9,
      maxGradeLevel: 9,
    };
    const stored = {
      id: BATCH_ID,
      academicYearId: YEAR_ID,
      name: 'Prao åk 9',
      cause: 'EVENT',
      fromDate: day('2027-03-01'),
      toDate: day('2027-03-05'),
      startTime: null,
      endTime: null,
      scope: 'GRADES',
      minGradeLevel: 9,
      maxGradeLevel: 9,
      groupIds: [],
      cancelled: 2,
      createdAt: new Date('2026-10-12T08:00:00Z'),
      createdByUserId: null,
      reversedAt: null,
      reinstated: 0,
      skippedRoomTaken: 0,
      notifies: false,
      _count: { credits: 0 },
    };

    beforeEach(() => {
      harness.tx.calendarLesson.findMany.mockResolvedValue([future(1), future(2)]);
      harness.tx.cancellationBatch.create.mockResolvedValue({ id: BATCH_ID });
      harness.tx.cancellationBatch.update.mockResolvedValue(stored);
      harness.tx.cancellationBatch.findUnique.mockResolvedValue(stored);
      harness.tx.calendarLesson.updateMany.mockResolvedValue({ count: 2 });
    });

    it('previews, then cancels what it previewed, with the note pupils read and the cause the timplan counts', async () => {
      const preview = await request(http())
        .post('/api/v1/cancellation-batches/preview')
        .set('x-test-user', admin())
        .send(selection)
        .expect(200);
      expect(preview.body).toMatchObject({ matched: 2, excluded: { started: 0, notScheduled: 0, attendance: 0 } });
      expect(preview.body.lessons[0]).toEqual(expect.objectContaining({ subjectName: 'Matematik', groupName: '9A' }));
      expect(JSON.stringify(preview.body)).not.toMatch(/studentId|firstName|email/);

      const created = await request(http())
        .post('/api/v1/cancellation-batches')
        .set('x-test-user', admin())
        .send({ ...selection, expectedDigest: preview.body.digest })
        .expect(201);
      expect(created.body).toMatchObject({ cancelled: 2, credits: 0, batch: { id: BATCH_ID, cause: 'EVENT' } });
      expect(harness.tx.calendarLesson.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: 'CANCELLED', cancelCause: 'EVENT', note: 'Inställd: Prao åk 9' } }),
      );
      expect(harness.tx.cancellationBatchLesson.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ batchId: BATCH_ID, previousNote: null }),
          expect.objectContaining({ batchId: BATCH_ID, previousNote: null }),
        ],
      });
    });

    it('answers 409 when the lessons changed since the preview', async () => {
      const response = await request(http())
        .post('/api/v1/cancellation-batches')
        .set('x-test-user', admin())
        .send({ ...selection, expectedDigest: 'a'.repeat(64) })
        .expect(409);
      expect(response.body.code).toBe('CANCELLATION_STALE');
      expect(harness.tx.calendarLesson.updateMany).not.toHaveBeenCalled();
    });

    it('refuses what the table refuses, with the field named', async () => {
      const cases: Array<[Record<string, unknown>, number]> = [
        [{ ...selection, toDate: '2027-04-02' }, 400], // 33 days
        [{ ...selection, cause: 'TEACHER_UNAVAILABLE' }, 400],
        [{ ...selection, scope: 'GRADES', minGradeLevel: undefined }, 400],
        [{ ...selection, scope: 'SCHOOL' }, 400], // a span on SCHOOL
        [{ ...selection, startTime: '13:00' }, 400], // half a window
        [{ ...selection, name: '' }, 400],
      ];
      for (const [body, status] of cases) {
        await request(http()).post('/api/v1/cancellation-batches/preview').set('x-test-user', admin()).send(body).expect(status);
      }
    });

    it('refuses a credit for a batch with a time window: a day partly held is not a whole day to count', async () => {
      const response = await request(http())
        .post('/api/v1/cancellation-batches')
        .set('x-test-user', admin())
        .send({ ...selection, startTime: '08:00', endTime: '12:00', credit: { minutes: 300 } })
        .expect(400);
      expect(response.body.code).toBe('CANCELLATION_CREDIT');
    });

    it('lists, previews the reversal, reverses once, and refuses a second time', async () => {
      harness.tx.cancellationBatch.findMany.mockResolvedValue([{ ...stored, toDate: day('2026-01-01') }]);
      const list = await request(http())
        .get(`/api/v1/cancellation-batches?academicYearId=${YEAR_ID}`)
        .set('x-test-user', admin())
        .expect(200);
      expect(list.body).toEqual([expect.objectContaining({ id: BATCH_ID, addedSince: 0 })]);

      harness.tx.cancellationBatchLesson.findMany.mockResolvedValue([
        { previousNote: 'Ta med böcker', calendarLesson: { ...future(1), masterLessonId: 'm1', status: 'CANCELLED', cancelCause: 'EVENT', roomId: null } },
        { previousNote: null, calendarLesson: { ...future(2), masterLessonId: 'm2', status: 'CANCELLED', cancelCause: 'EVENT', roomId: 'room' } },
        // Its lesson has moved to Thursday since the batch: the week has it there.
        { previousNote: null, calendarLesson: { ...future(3), masterLessonId: 'm3', status: 'CANCELLED', cancelCause: 'EVENT', roomId: null } },
      ]);
      // 1, 2 and 3 March 2099 are a Sunday, a Monday and a Tuesday; 08:00 in Stockholm.
      const slot = (id: string, dayOfWeek: number) => ({
        id,
        isParked: false,
        dayOfWeek,
        startTime: new Date('1970-01-01T08:00:00.000Z'),
        endTime: new Date('1970-01-01T09:00:00.000Z'),
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
      });
      harness.tx.masterLesson.findMany.mockResolvedValue([slot('m1', 7), slot('m2', 1), slot('m3', 4)]);
      // Another lesson stands in every room asked about: the room test is one raw statement for all the lessons that have a room.
      harness.tx.$queryRaw.mockImplementation(async (query: { strings?: string[]; values?: unknown[] }) =>
        (query.strings ?? []).join('?').includes('EXISTS (SELECT 1 FROM "CalendarLessons"') ? ((query.values?.[1] ?? []) as string[]).map((lessonId) => ({ lessonId })) : [],
      );
      const preview = await request(http())
        .post(`/api/v1/cancellation-batches/${BATCH_ID}/reverse/preview`)
        .set('x-test-user', admin())
        .expect(200);
      expect(preview.body).toMatchObject({ reinstate: 1, notReinstatable: 0, creditsDeleted: 0 });
      expect(preview.body.skippedRoomTaken).toEqual([expect.objectContaining({ roomId: 'room', by: 'LESSON' })]);
      expect(preview.body.removedTemplateMoved).toEqual([{ lessonId: future(3).id, date: '2099-03-03' }]);

      await request(http()).post(`/api/v1/cancellation-batches/${BATCH_ID}/reverse`).set('x-test-user', admin()).expect(200);
      expect(harness.tx.calendarLesson.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [future(1).id] }, status: 'CANCELLED', cancelCause: 'EVENT' },
        data: { status: 'SCHEDULED', cancelCause: null, note: 'Ta med böcker' },
      });
      // The moved lesson's old slot goes, under the plan's own guard.
      expect(harness.tx.calendarLesson.deleteMany).toHaveBeenCalledWith({
        where: expect.objectContaining({ id: { in: [future(3).id] }, status: 'CANCELLED', cancelCause: 'EVENT' }),
      });

      harness.tx.cancellationBatch.findUnique.mockResolvedValue({ ...stored, reversedAt: new Date() });
      const again = await request(http()).post(`/api/v1/cancellation-batches/${BATCH_ID}/reverse`).set('x-test-user', admin()).expect(409);
      expect(again.body.code).toBe('CANCELLATION_REVERSED');
    });
    describe('the digest', () => {
      const PUPIL = 'bbbbbbbb-0000-4000-8000-000000000001';
      const GUARDIAN = 'bbbbbbbb-0000-4000-8000-000000000002';
      const TEACHER = 'bbbbbbbb-0000-4000-8000-000000000003';
      /** Every digest row written, by recipient: its type and meta. */
      const digests = () =>
        new Map(
          harness.tx.notification.createMany.mock.calls.flatMap(([arg]) =>
            (arg as { data: { userId: string; type: string; meta: Record<string, unknown> }[] }).data.map(
              (row) => [row.userId, { type: row.type, ...row.meta }] as const,
            ),
          ),
        );

      beforeEach(() => {
        // 9A's one pupil sits both lessons through the home class; a guardian;
        // the first lesson's teacher.
        harness.tx.user.findMany.mockImplementation((query: { where?: { studentGroupId?: unknown } }) =>
          Promise.resolve(query?.where?.studentGroupId ? [{ id: PUPIL, studentGroupId: 'g9a' }] : []),
        );
        harness.tx.studentGroupMember.findMany.mockResolvedValue([]);
        harness.tx.calendarLessonStudent.findMany.mockResolvedValue([]);
        harness.tx.guardianStudent.findMany.mockResolvedValue([{ guardianId: GUARDIAN, studentId: PUPIL }]);
        harness.tx.calendarLessonTeacher.findMany.mockResolvedValue([{ calendarLessonId: future(1).id, teacherId: TEACHER }]);
      });

      it('the preview says who a digest would reach, and a create sends none unless it is ticked', async () => {
        const preview = await request(http())
          .post('/api/v1/cancellation-batches/preview')
          .set('x-test-user', admin())
          .send(selection)
          .expect(200);
        expect(preview.body.audience).toEqual({ pupils: 1, guardians: 1, teachers: 1 });

        await request(http())
          .post('/api/v1/cancellation-batches')
          .set('x-test-user', admin())
          .send({ ...selection, expectedDigest: preview.body.digest })
          .expect(201);
        expect(harness.tx.cancellationBatch.create).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ notifies: false }) }),
        );
        expect(harness.tx.notification.createMany).not.toHaveBeenCalled();

        const refused = await request(http())
          .post('/api/v1/cancellation-batches')
          .set('x-test-user', admin())
          .send({ ...selection, expectedDigest: preview.body.digest, notify: 'ja' })
          .expect(400);
        expect(JSON.stringify(refused.body)).toContain('notify');
      });

      it('ticked: each person is told once, with their own lessons and days, and the batch remembers it', async () => {
        const preview = await request(http())
          .post('/api/v1/cancellation-batches/preview')
          .set('x-test-user', admin())
          .send(selection)
          .expect(200);
        await request(http())
          .post('/api/v1/cancellation-batches')
          .set('x-test-user', admin())
          .send({ ...selection, expectedDigest: preview.body.digest, notify: true })
          .expect(201);
        expect(harness.tx.cancellationBatch.create).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ notifies: true }) }),
        );
        const told = digests();
        const both = { type: 'CANCELLATION_DIGEST', batchId: BATCH_ID, name: 'Prao åk 9', reversed: false };
        expect(told).toEqual(
          new Map([
            [PUPIL, { ...both, lessonCount: 2, startDate: '2099-03-01', endDate: '2099-03-02' }],
            [GUARDIAN, { ...both, lessonCount: 2, startDate: '2099-03-01', endDate: '2099-03-02' }],
            [TEACHER, { ...both, lessonCount: 1, startDate: '2099-03-01', endDate: '2099-03-01' }],
          ]),
        );
      });

      const reversible = () => {
        harness.tx.cancellationBatchLesson.findMany.mockResolvedValue([
          { previousNote: null, calendarLesson: { ...future(1), masterLessonId: 'm1', status: 'CANCELLED', cancelCause: 'EVENT', roomId: null } },
        ]);
        // 1 March 2099 is a Sunday, 08:00 in Stockholm.
        harness.tx.masterLesson.findMany.mockResolvedValue([
          {
            id: 'm1',
            isParked: false,
            dayOfWeek: 7,
            startTime: new Date('1970-01-01T08:00:00.000Z'),
            endTime: new Date('1970-01-01T09:00:00.000Z'),
            recurrence: 'ALL_WEEKS',
            startDate: null,
            endDate: null,
          },
        ]);
        // The lesson the reversal reinstates, as the digest reads it.
        harness.tx.calendarLesson.findMany.mockResolvedValue([future(1)]);
      };

      it('a batch that told tells again about the lessons its reversal reinstates', async () => {
        reversible();
        harness.tx.cancellationBatch.findUnique.mockResolvedValue({ ...stored, notifies: true });
        const preview = await request(http())
          .post(`/api/v1/cancellation-batches/${BATCH_ID}/reverse/preview`)
          .set('x-test-user', admin())
          .expect(200);
        expect(preview.body).toMatchObject({ reinstate: 1, notify: 3 });
        expect(harness.tx.notification.createMany).not.toHaveBeenCalled();

        const reversed = await request(http())
          .post(`/api/v1/cancellation-batches/${BATCH_ID}/reverse`)
          .set('x-test-user', admin())
          .expect(200);
        expect(reversed.body).toMatchObject({ reinstate: 1, notify: 3 });
        const again = { type: 'CANCELLATION_DIGEST', batchId: BATCH_ID, name: 'Prao åk 9', reversed: true, lessonCount: 1, startDate: '2099-03-01', endDate: '2099-03-01' };
        expect(digests()).toEqual(new Map([[PUPIL, again], [GUARDIAN, again], [TEACHER, again]]));
      });

      it('a batch that told nobody stays silent when it is reversed', async () => {
        reversible();
        const preview = await request(http())
          .post(`/api/v1/cancellation-batches/${BATCH_ID}/reverse/preview`)
          .set('x-test-user', admin())
          .expect(200);
        expect(preview.body).toMatchObject({ reinstate: 1, notify: 0 });
        await request(http()).post(`/api/v1/cancellation-batches/${BATCH_ID}/reverse`).set('x-test-user', admin()).expect(200);
        expect(harness.tx.notification.createMany).not.toHaveBeenCalled();
        expect(harness.tx.guardianStudent.findMany).not.toHaveBeenCalled();
      });
    });
  });

  describe('the public viewer\'s links', () => {
    const LINK_ID = '77777777-7777-4777-8777-777777777777';
    const TEACHER_ID = '88888888-8888-4888-8888-888888888888';
    const row = (data: Record<string, unknown>) => ({
      id: LINK_ID,
      academicYearId: YEAR_ID,
      kind: data.kind,
      targetGroupId: data.targetGroupId ?? null,
      targetTeacherId: data.targetTeacherId ?? null,
      targetRoomId: data.targetRoomId ?? null,
      targetStudentId: data.targetStudentId ?? null,
      label: data.label ?? null,
      createdAt: new Date('2026-10-12T08:00:00Z'),
      revokedAt: null,
      lastUsedAt: null,
    });

    it('makes a link and shows its token once, storing only the hash', async () => {
      harness.tx.publicTimetableLink.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => row(data));
      const response = await request(http())
        .post('/api/v1/public-links')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, kind: 'TEACHER', targetId: TEACHER_ID })
        .expect(201);
      // A code: 100 random bits in four groups of five, kept as the hash of its canonical spelling.
      expect(response.body.token).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/);
      const stored = harness.tx.publicTimetableLink.create.mock.calls[0]![0].data;
      expect(stored.tokenHash).toBe(createHash('sha256').update(response.body.token.replaceAll('-', '')).digest('hex'));
      expect(JSON.stringify(stored)).not.toContain(response.body.token);
      expect(JSON.stringify(stored)).not.toContain(response.body.token.replaceAll('-', ''));
      expect(response.body.link).toEqual(expect.objectContaining({ kind: 'TEACHER', targetId: TEACHER_ID }));
      expect(response.body.link).not.toHaveProperty('tokenHash');
    });

    it('refuses a teacher link with a name of its own, and a pupil\'s link without its pupil', async () => {
      for (const body of [
        { academicYearId: YEAR_ID, kind: 'TEACHER', targetId: TEACHER_ID, label: 'Anna' },
        { academicYearId: YEAR_ID, kind: 'TEACHER', label: 'Alla lärare' },
        { academicYearId: YEAR_ID, kind: 'STUDENT' },
      ]) {
        const response = await request(http()).post('/api/v1/public-links').set('x-test-user', admin()).send(body).expect(400);
        expect(response.body.code).toBe('PUBLIC_LINK_SHAPE');
      }
    });

    it('makes the list of teachers (a teacher link with no teacher) and a pupil\'s link, which is never an index', async () => {
      harness.tx.publicTimetableLink.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => row(data));
      const list = await request(http()).post('/api/v1/public-links').set('x-test-user', admin()).send({ academicYearId: YEAR_ID, kind: 'TEACHER' }).expect(201);
      expect(list.body.link).toEqual(expect.objectContaining({ kind: 'TEACHER', targetId: null }));
      const pupil = await request(http()).post('/api/v1/public-links').set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, kind: 'STUDENT', targetId: TEACHER_ID, label: 'Barn 1' }).expect(201);
      expect(harness.tx.publicTimetableLink.create.mock.calls.at(-1)![0].data).toMatchObject({ kind: 'STUDENT', targetStudentId: TEACHER_ID, label: 'Barn 1' });
      expect(pupil.body.link.kind).toBe('STUDENT');
    });

    it('lists without tokens and revokes', async () => {
      harness.tx.publicTimetableLink.findMany.mockResolvedValue([row({ kind: 'ROOM' })]);
      const list = await request(http()).get(`/api/v1/public-links?academicYearId=${YEAR_ID}`).set('x-test-user', admin()).expect(200);
      expect(JSON.stringify(list.body)).not.toMatch(/token/i);
      harness.tx.publicTimetableLink.findUnique.mockResolvedValue({ id: LINK_ID, revokedAt: null });
      harness.tx.publicTimetableLink.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
        ...row({ kind: 'ROOM' }),
        revokedAt: data.revokedAt,
      }));
      const revoked = await request(http()).post(`/api/v1/public-links/${LINK_ID}/revoke`).set('x-test-user', admin()).expect(200);
      expect(revoked.body.revokedAt).not.toBeNull();
    });

    it('hides a teacher from every public timetable', async () => {
      harness.tx.teacherPublicLabel.upsert.mockResolvedValue({ userId: TEACHER_ID, hidden: true });
      await request(http()).put(`/api/v1/teacher-public-labels/${TEACHER_ID}`).set('x-test-user', admin()).send({ hidden: true }).expect(200);
      expect(harness.tx.teacherPublicLabel.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ create: expect.objectContaining({ userId: TEACHER_ID, hidden: true }) }),
      );
    });

    it('refuses teachers\' pages that would name nobody, and a minimum outside 3..30', async () => {
      const unnamed = await request(http())
        .put('/api/v1/publication-settings')
        .set('x-test-user', admin())
        .send({ viewerTeacherMode: 'CODE' })
        .expect(400);
      expect(unnamed.body.code).toBe('PUBLIC_TEACHERS_UNNAMED');
      // A list of pupils would be a register of where they are: a pupil's schedule is a code or off.
      const pupils = await request(http()).put('/api/v1/publication-settings').set('x-test-user', admin()).send({ viewerStudentMode: 'LIST' }).expect(400);
      expect(pupils.body.code).toBe('PUBLIC_STUDENTS_NOT_LISTED');
      await request(http()).put('/api/v1/publication-settings').set('x-test-user', admin()).send({ publicMinGroupSize: 2 }).expect(400);
      const ok = await request(http())
        .put('/api/v1/publication-settings')
        .set('x-test-user', admin())
        .send({ viewerTeacherMode: 'CODE', publicTeacherDisplay: 'SIGNATURE' })
        .expect(200);
      // Nothing else is on, and the viewer is for staff until the school says otherwise.
      expect(ok.body).toMatchObject({
        viewerTeacherMode: 'CODE', publicTeacherDisplay: 'SIGNATURE', viewerAudience: 'STAFF', viewerClassMode: 'OFF', viewerStudentMode: 'OFF',
      });
      expect(ok.body).not.toHaveProperty('publicViewerEnabled');
    });
  });

  describe('schemabrytande aktivitet', () => {
    const SUBJECT = '99999999-9999-4999-8999-999999999999';
    const GROUP = '12121212-1212-4212-8212-121212121212';
    const TEACHER = '13131313-1313-4313-8313-131313131313';
    const body = {
      academicYearId: YEAR_ID,
      name: 'Friluftsdag åk 7',
      fromDate: '2026-11-10',
      toDate: '2026-11-11',
      scope: 'GROUPS',
      groupIds: [GROUP],
      replacementSubjectId: SUBJECT,
      description: 'Samling vid skolgården',
      teachers: [{ studentGroupId: GROUP, teacherId: TEACHER, role: 'LEAD' }],
      credits: [{ subjectId: SUBJECT, minutes: 120 }],
    };

    it('refuses what the tables refuse, with the field named', async () => {
      const cases: Array<[string, Record<string, unknown>]> = [
        ['replacementSubjectId', { ...body, replacementSubjectId: undefined }],
        ['replacementSubjectId', { ...body, replacementSubjectId: 'matte' }],
        ['name', { ...body, name: '' }],
        ['name', { ...body, name: 'x'.repeat(81) }], // the credit's name is at most 80
        ['fromDate', { ...body, fromDate: '10 nov' }],
        ['description', { ...body, description: 'x'.repeat(301) }],
        ['teachers', { ...body, teachers: [{ studentGroupId: GROUP, teacherId: TEACHER, role: 'SUBSTITUTE' }] }], // a vikarie is the lesson's
        ['teachers', { ...body, teachers: [{ studentGroupId: 'g', teacherId: TEACHER }] }],
        ['credits', { ...body, credits: [{ subjectId: SUBJECT, minutes: 0 }] }],
        ['credits', { ...body, credits: [{ subjectId: SUBJECT, minutes: 601 }] }],
        ['credits', { ...body, credits: Array.from({ length: 13 }, () => ({ subjectId: SUBJECT, minutes: 10 })) }],
        ['scope', { ...body, scope: 'KLASS' }],
        ['notify', { ...body, notify: 'ja' }],
        ['cause', { ...body, cause: 'TEACHER_UNAVAILABLE' }], // not a field: an activity is always an event
      ];
      for (const [field, payload] of cases) {
        const response = await request(http()).post('/api/v1/schedule-activities/preview').set('x-test-user', admin()).send(payload);
        // `cause` is unknown to the DTO and removed by the whitelist when that is on; every other case is a 400 naming its field.
        if (field === 'cause') {
          expect([200, 400]).toContain(response.status);
        } else {
          expect({ field, status: response.status }).toEqual({ field, status: 400 });
          expect(JSON.stringify(response.body)).toContain(field);
        }
      }
    });

    it('refuses a span the avbokning would refuse, by the same rules and codes', async () => {
      const response = await request(http())
        .post('/api/v1/schedule-activities/preview')
        .set('x-test-user', admin())
        .send({ ...body, toDate: '2027-04-02' }) // 33 days
        .expect(400);
      expect(response.body.code).toBe('CANCELLATION_RANGE');
      const half = await request(http())
        .post('/api/v1/schedule-activities/preview')
        .set('x-test-user', admin())
        .send({ ...body, startTime: '08:00' })
        .expect(400);
      expect(half.body.code).toBe('CANCELLATION_RANGE');
    });
  });

  describe('every route is the admin\'s', () => {
    const routes = [
      ['GET', '/api/v1/publication-settings'],
      ['PUT', '/api/v1/publication-settings'],
      ['POST', '/api/v1/publication-settings/mode'],
      ['GET', '/api/v1/publication-settings/direct-reach'],
      ['POST', '/api/v1/publication-settings/direct-reach/acknowledge'],
      ['GET', `/api/v1/publications?academicYearId=${YEAR_ID}`],
      ['GET', `/api/v1/publications/state?academicYearId=${YEAR_ID}`],
      ['POST', '/api/v1/publications/preview'],
      ['POST', '/api/v1/publications'],
      ['POST', '/api/v1/publications/discard'],
      ['POST', '/api/v1/publications/refill'],
      ['POST', '/api/v1/calendar/publish'],
      ['POST', '/api/v1/cancellation-batches/preview'],
      ['POST', '/api/v1/cancellation-batches'],
      ['GET', `/api/v1/cancellation-batches?academicYearId=${YEAR_ID}`],
      ['POST', '/api/v1/cancellation-batches/66666666-6666-4666-8666-666666666666/reapply'],
      ['POST', '/api/v1/cancellation-batches/66666666-6666-4666-8666-666666666666/reverse/preview'],
      ['POST', '/api/v1/cancellation-batches/66666666-6666-4666-8666-666666666666/reverse'],
      ['POST', '/api/v1/schedule-activities/preview'],
      ['POST', '/api/v1/schedule-activities'],
      ['GET', `/api/v1/schedule-activities?academicYearId=${YEAR_ID}`],
      ['POST', '/api/v1/schedule-activities/66666666-6666-4666-8666-666666666666/preview'],
      ['PATCH', '/api/v1/schedule-activities/66666666-6666-4666-8666-666666666666'],
      ['POST', '/api/v1/schedule-activities/66666666-6666-4666-8666-666666666666/reapply'],
      ['POST', '/api/v1/schedule-activities/66666666-6666-4666-8666-666666666666/remove/preview'],
      ['POST', '/api/v1/schedule-activities/66666666-6666-4666-8666-666666666666/remove'],
      ['GET', `/api/v1/public-links?academicYearId=${YEAR_ID}`],
      ['POST', '/api/v1/public-links'],
      ['POST', '/api/v1/public-links/77777777-7777-4777-8777-777777777777/revoke'],
      ['GET', '/api/v1/teacher-public-labels'],
      ['PUT', '/api/v1/teacher-public-labels/88888888-8888-4888-8888-888888888888'],
    ] as const;
    const send = (method: string, path: string) => {
      const agent = request(http());
      return method === 'GET' ? agent.get(path) : method === 'PUT' ? agent.put(path) : method === 'PATCH' ? agent.patch(path) : agent.post(path);
    };

    it.each(
      routes.flatMap(([method, path]) => (['TEACHER', 'STUDENT', 'GUARDIAN'] as const).map((role) => [role, method, path])),
    )('refuses a %s on %s %s', async (role, method, path) => {
      await send(method, path)
        .set('x-test-user', asUser({ role: role as never }))
        .send({ academicYearId: YEAR_ID })
        .expect(403);
      expect(harness.tx.timetablePublication.create).not.toHaveBeenCalled();
    });

    it.each(routes)('refuses %s %s without a principal', async (method, path) => {
      await send(method, path).send({ academicYearId: YEAR_ID }).expect(401);
    });
  });
});
