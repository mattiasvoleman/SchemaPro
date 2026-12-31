import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { AxiosError } from 'axios';
import { of, throwError } from 'rxjs';
import { lockingRead, rawSql, type LockedTable } from './utils/locking-read';
import { asUser, createTestApp, type TestHarness } from './utils/test-app';
import { recordedReads } from './utils/recorded-reads';
import { forgetStaffingWorld, givenStaffingWorld, type StaffingWorld } from './utils/staffing-world';
import { GRUNDSKOLA_2024, IDS, defaultRolloverRows, givenRolloverWorld, staffingRows, type Row } from './utils/rollover-world';
import { rolloverRowsAtFa4a3d6 } from './utils/rollover-rows-fa4a3d6';
import type { PrismaMock } from './utils/prisma-mock';
import { Role } from '../src/auth/enums/role.enum';
import { PrismaService } from '../src/database/prisma.service';
import type { AiEngineScheduleRequest } from '../src/optimization/interfaces/ai-engine-payload.interface';
import type { StaffRequest } from '../src/optimization/interfaces/staffing.interface';

/**
 * The Kom igång → Planering surface over HTTP: läsår, salstyper, klasser and
 * undervisningsgrupper, timplan and tillgänglighet.
 *
 * These are the routes an admin walks on their first day, and the ones whose
 * failures reach a school as "det går inte att spara" with no further clue.
 * A service spec cannot see a route that does not resolve, a path param the
 * UUID pipe rejects, or a DTO that refuses the payload the form submits —
 * so those are what this suite asserts.
 */

const YEAR_ID = '44444444-4444-4444-8444-444444444444';
const GROUP_ID = '55555555-5555-4555-8555-555555555555';
const TYPE_ID = '66666666-6666-4666-8666-666666666666';
const SUBJECT_ID = '99999999-9999-4999-8999-999999999999';
const STUDENT_ID = '88888888-8888-4888-8888-888888888888';
const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';

/** A `@db.Time` value as Prisma hands it back: a Date anchored at 1970-01-01. */
const wallClock = (time: string): Date => new Date(`1970-01-01T${time}:00.000Z`);

/** What Prisma throws when RLS hides the row a write names. */
const notFound = () =>
  new Prisma.PrismaClientKnownRequestError('Simulated P2025', {
    code: 'P2025',
    clientVersion: Prisma.prismaVersion.client,
  });

describe('Planning surface (e2e)', () => {
  let harness: TestHarness;
  const http = () => harness.app.getHttpServer();
  const admin = () => asUser({});

  /**
   * Answers the locking read an update() takes from `rows`, as the table would
   * (see lockingRead): a read that drops its lock, its key or a column throws,
   * and the request 500s instead of passing on a row it never asked for.
   */
  const givenLockedRows = (table: LockedTable, rows: Record<string, unknown>[]) => {
    // The auto-vivifying tx hands back a model proxy for `$queryRaw`, and a
    // proxy is not callable.
    const queryRaw = jest.fn((...call: unknown[]) =>
      Promise.resolve(lockingRead(table, rows, call)),
    );
    Object.assign(harness.tx, { $queryRaw: queryRaw });
    return queryRaw;
  };

  beforeAll(async () => {
    harness = await createTestApp();
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    // The harness outlives the test, and the table one test answered from is
    // not the next one's.
    delete (harness.tx as Record<string, unknown>)['$queryRaw'];
  });

  describe('academic years', () => {
    it('creates one from the form payload', async () => {
      harness.tx['academicYear']!['create']!.mockResolvedValue({ id: YEAR_ID });

      const response = await request(http())
        .post('/api/v1/academic-years')
        .set('x-test-user', admin())
        .send({
          name: '2026/2027',
          startDate: '2026-08-17',
          endDate: '2027-06-11',
          isActive: true,
        })
        .expect(201);

      expect(response.body).toMatchObject({ id: YEAR_ID });
      const args = harness.tx['academicYear']!['create']!.mock.calls[0]?.[0] as {
        data: { schoolId: string };
      };
      expect(args.data.schoolId).toBe(SCHOOL_ID);
    });

    it('rejects a date that is not a date', async () => {
      await request(http())
        .post('/api/v1/academic-years')
        .set('x-test-user', admin())
        .send({ name: '2026/2027', startDate: 'hösten', endDate: '2027-06-11' })
        .expect(400);
    });

    it('404s rather than 500s on a path that does not exist', async () => {
      // The failure a school actually reports is a 404 on save. Pin the shape
      // of the routing table so a renamed prefix fails here, not in the field.
      await request(http())
        .post('/api/v1/academic-year')
        .set('x-test-user', admin())
        .send({ name: 'x', startDate: '2026-08-17', endDate: '2027-06-11' })
        .expect(404);
    });

    it('deletes with 204 and no body', async () => {
      harness.tx['academicYear']!['delete']!.mockResolvedValue({ id: YEAR_ID });

      const response = await request(http())
        .delete(`/api/v1/academic-years/${YEAR_ID}`)
        .set('x-test-user', admin())
        .expect(204);

      expect(response.body).toEqual({});
    });

    it('400s on an id that is not a v4 uuid, before touching the database', async () => {
      await request(http())
        .delete('/api/v1/academic-years/not-a-uuid')
        .set('x-test-user', admin())
        .expect(400);

      expect(harness.tx['academicYear']!['delete']).not.toHaveBeenCalled();
    });
  });

  describe('room types', () => {
    it('lists them with the usage counts the UI disables delete on', async () => {
      harness.tx['roomType']!['findMany']!.mockResolvedValue([
        { id: TYPE_ID, name: 'Textilslöjd', _count: { rooms: 2, subjects: 1 } },
      ]);

      const response = await request(http())
        .get('/api/v1/room-types')
        .set('x-test-user', admin())
        .expect(200);

      expect(response.body).toEqual([
        { id: TYPE_ID, name: 'Textilslöjd', _count: { rooms: 2, subjects: 1 } },
      ]);
    });

    it('creates one', async () => {
      harness.tx['roomType']!['create']!.mockResolvedValue({
        id: TYPE_ID,
        name: 'Hemkunskapssal',
      });

      await request(http())
        .post('/api/v1/room-types')
        .set('x-test-user', admin())
        .send({ name: 'Hemkunskapssal' })
        .expect(201);
    });

    it('refuses to delete one still in use, and says by what', async () => {
      harness.tx['roomType']!['findUnique']!.mockResolvedValue({
        id: TYPE_ID,
        _count: { rooms: 3, subjects: 2 },
      });

      const response = await request(http())
        .delete(`/api/v1/room-types/${TYPE_ID}`)
        .set('x-test-user', admin())
        .expect(400);

      // RFC-7807 body, in Swedish, naming both counts — this is the text an
      // admin reads, so it is worth pinning end to end.
      expect(response.body).toMatchObject({ status: 400 });
      expect(JSON.stringify(response.body)).toContain('3 sal(ar) och 2 ämne(n)');
      expect(harness.tx['roomType']!['delete']).not.toHaveBeenCalled();
    });
  });

  describe('classes and teaching groups', () => {
    it('creates a class for a year', async () => {
      harness.tx['studentGroup']!['create']!.mockResolvedValue({ id: GROUP_ID });

      await request(http())
        .post('/api/v1/student-groups')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, name: '7A', gradeLevel: 7 })
        .expect(201);
    });

    it('creates a teaching group, which the timplan lists separately', async () => {
      harness.tx['studentGroup']!['create']!.mockResolvedValue({ id: GROUP_ID });

      await request(http())
        .post('/api/v1/student-groups')
        .set('x-test-user', admin())
        .send({
          academicYearId: YEAR_ID,
          name: 'Ma71',
          kind: 'TEACHING_GROUP',
          // A level group legitimately carries a year — the old "no gradeLevel
          // means teaching group" guess got exactly this case wrong.
          gradeLevel: 7,
        })
        .expect(201);

      const args = harness.tx['studentGroup']!['create']!.mock.calls[0]?.[0] as {
        data: { kind: string; gradeLevel: number };
      };
      expect(args.data).toMatchObject({ kind: 'TEACHING_GROUP', gradeLevel: 7 });
    });

    it('defaults to a home class when no kind is given', async () => {
      harness.tx['studentGroup']!['create']!.mockResolvedValue({ id: GROUP_ID });

      await request(http())
        .post('/api/v1/student-groups')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, name: '7A', gradeLevel: 7 })
        .expect(201);

      const args = harness.tx['studentGroup']!['create']!.mock.calls[0]?.[0] as {
        data: { kind: string };
      };
      expect(args.data.kind).toBe('CLASS');
    });

    it('rejects a kind that is not one of the two', async () => {
      await request(http())
        .post('/api/v1/student-groups')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, name: 'Ma71', kind: 'NIVÅGRUPP' })
        .expect(400);
    });

    it('rejects a grade level outside the Swedish 0–12 range', async () => {
      await request(http())
        .post('/api/v1/student-groups')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, name: 'Gy1', gradeLevel: 13 })
        .expect(400);
    });

    it('replaces the member list wholesale', async () => {
      harness.tx['studentGroup']!['findUnique']!.mockResolvedValue({
        id: GROUP_ID,
      });
      harness.tx['user']!['findMany']!.mockResolvedValue([
        { id: STUDENT_ID, role: 'STUDENT' },
      ]);
      harness.tx['studentGroupMember']!['deleteMany']!.mockResolvedValue({
        count: 0,
      });
      harness.tx['studentGroupMember']!['createMany']!.mockResolvedValue({
        count: 1,
      });

      await request(http())
        .put(`/api/v1/student-groups/${GROUP_ID}/members`)
        .set('x-test-user', admin())
        .send({ studentIds: [STUDENT_ID] })
        .expect(200);
    });

    it('rejects a member list holding something that is not a uuid', async () => {
      await request(http())
        .put(`/api/v1/student-groups/${GROUP_ID}/members`)
        .set('x-test-user', admin())
        .send({ studentIds: ['alma@example.com'] })
        .expect(400);
    });

    it('lists members', async () => {
      harness.tx['studentGroupMember']!['findMany']!.mockResolvedValue([]);

      await request(http())
        .get(`/api/v1/student-groups/${GROUP_ID}/members`)
        .set('x-test-user', admin())
        .expect(200);
    });

    // Halvklasser: "Dela klassen" and placing pupils, round-tripped as the
    // admin, so the handlers and not only the guard are covered.
    it('splits a class in two halves', async () => {
      harness.tx['studentGroup']!['findUnique']!.mockResolvedValue({
        name: '7A',
        kind: 'CLASS',
        academicYearId: YEAR_ID,
        gradeLevel: 7,
        _count: { halves: 0 },
      });
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([]);
      harness.tx['studentGroup']!['createManyAndReturn']!.mockResolvedValue([{ id: 'h1' }, { id: 'h2' }]);

      await request(http())
        .post(`/api/v1/student-groups/${GROUP_ID}/halves`)
        .set('x-test-user', admin())
        .send({ names: ['7A:1', '7A:2'] })
        .expect(201);
      expect(harness.tx['studentGroup']!['createManyAndReturn']).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ name: '7A:1', kind: 'TEACHING_GROUP', halfOfId: GROUP_ID }),
          expect.objectContaining({ name: '7A:2', kind: 'TEACHING_GROUP', halfOfId: GROUP_ID }),
        ],
      });
    });

    it('refuses three names for two halves', async () => {
      await request(http())
        .post(`/api/v1/student-groups/${GROUP_ID}/halves`)
        .set('x-test-user', admin())
        .send({ names: ['A', 'B', 'C'] })
        .expect(400);
    });

    it('places the pupils of a class in its halves', async () => {
      const H1 = '7a000001-0000-4000-8000-000000000001';
      const H2 = '7a000002-0000-4000-8000-000000000002';
      harness.tx['studentGroup']!['findUnique']!.mockResolvedValue({
        id: GROUP_ID,
        name: '7A',
        predecessorId: null,
        halves: [{ id: H1 }, { id: H2 }],
      });
      harness.tx['user']!['findMany']!.mockResolvedValue([{ id: STUDENT_ID }]);
      harness.tx['studentGroupMember']!['deleteMany']!.mockResolvedValue({ count: 0 });
      harness.tx['studentGroupMember']!['createMany']!.mockResolvedValue({ count: 1 });

      const response = await request(http())
        .put(`/api/v1/student-groups/${GROUP_ID}/halves/members`)
        .set('x-test-user', admin())
        .send({ halves: [{ groupId: H1, studentIds: [STUDENT_ID] }, { groupId: H2, studentIds: [] }] })
        .expect(200);
      expect(response.body).toEqual({ placed: 1, unplaced: 0 });
    });

    it('refuses a placement whose half is no uuid', async () => {
      await request(http())
        .put(`/api/v1/student-groups/${GROUP_ID}/halves/members`)
        .set('x-test-user', admin())
        .send({ halves: [{ groupId: '7A:1', studentIds: [] }] })
        .expect(400);
    });

    // Massåtgärder: the lists' selection acted on in one call. Each handler is
    // reached by an administrator's request, not only refused by the guard
    // (the area gates are in admin-areas.e2e-spec.ts).
    describe('bulk actions (Massåtgärder)', () => {
      const OTHER_ID = '5b5b5b5b-5b5b-4b5b-8b5b-5b5b5b5b5b5b';
      const MISSING_ID = '5c5c5c5c-5c5c-4c5c-8c5c-5c5c5c5c5c5c';
      const DELETE = '/api/v1/student-groups/bulk-delete';
      const UPDATE = '/api/v1/student-groups/bulk-update';
      const manyIds = (count: number) => Array.from({ length: count }, () => randomUUID());
      const post = (path: string, body: unknown) =>
        request(http()).post(path).set('x-test-user', admin()).send(body as object);
      const groups = () => harness.tx['studentGroup']!;

      /*
       * A bulk statement answers with the rows it wrote, here every row its
       * `id in` names: writeAll tries the rows one by one when the count
       * falls short. Reset after, since the harness outlives the test.
       */
      const writesEveryRowNamed = ({ where }: { where?: { id?: { in?: string[] } } }) =>
        Promise.resolve({ count: where?.id?.in?.length ?? 0 });
      beforeEach(() => {
        harness.tx['studentGroup']!['updateMany']!.mockImplementation(writesEveryRowNamed);
        harness.tx['studentGroup']!['deleteMany']!.mockImplementation(writesEveryRowNamed);
      });
      afterEach(() => {
        harness.tx['studentGroup']!['updateMany']!.mockReset();
        harness.tx['studentGroup']!['deleteMany']!.mockReset();
      });

      it('answers a dry-run delete 200 with the report and what goes with the groups', async () => {
        // The groups themselves, then the halves of a class the call does not name.
        groups()['findMany']!
          .mockResolvedValueOnce([{ id: GROUP_ID, halfOfId: null, ss12000Id: 'ss-1' }])
          .mockResolvedValueOnce([{ id: OTHER_ID }]);
        // The inventory's counts (src/common/removal-inventory.ts) are SQL, one per table.
        const tables: Record<string, number> = {
          Users: 12,
          StudentGroupMembers: 30,
          TeachingRequirements: 4,
          MasterLessons: 7,
          MasterLessonGroups: 3,
          CalendarLessons: 200,
          PublicTimetableLinks: 1,
          StudentEnrollments: 25,
          TeacherDuties: 1,
        };
        Object.assign(harness.tx, {
          $queryRaw: jest.fn((first: { text?: string }) =>
            Promise.resolve(
              typeof first.text === 'string' && first.text.startsWith('SELECT count(*)')
                ? [{ n: tables[/FROM "(\w+)"/.exec(first.text)![1]!] ?? 0 }]
                : [],
            ),
          ),
        });
        harness.tx['attendanceRecord']!['count']!.mockResolvedValueOnce(1000);
        harness.tx['lessonLog']!['count']!.mockResolvedValueOnce(6);
        harness.tx['studentGroup']!['count']!.mockResolvedValueOnce(0);

        const response = await post(DELETE, { ids: [GROUP_ID], dryRun: true }).expect(200);

        expect(response.body).toEqual({
          applied: false,
          dryRun: true,
          done: [GROUP_ID],
          refused: [],
          consequences: {
            halves: 1,
            homePupils: 12,
            memberships: 30,
            requirements: 4,
            masterLessons: 7,
            sharedLessons: 3,
            calendarLessons: 200,
            availabilityConstraints: 0,
            lunchSittings: 0,
            calendarBreaks: 0,
            timplanCredits: 0,
            publicLinks: 1,
            successors: 0,
            attendanceMarks: 1000,
            lessonLogs: 6,
            enrolments: 25,
            mentorDuties: 1,
            classTeacher: 0,
            comingTasks: 0,
            consentLists: 0,
            fromSource: 1,
          },
        });
        // Counted, not done: a dry run deletes nothing (src/common/bulk.ts).
        expect(groups()['deleteMany']).not.toHaveBeenCalled();
        expect(groups()['delete']).not.toHaveBeenCalled();
      });

      it('deletes the selection in one request and answers 200 applied, with no consequences', async () => {
        groups()['findMany']!.mockResolvedValueOnce([
          { id: GROUP_ID, halfOfId: null, ss12000Id: null },
          { id: OTHER_ID, halfOfId: null, ss12000Id: null },
        ]);

        const response = await post(DELETE, { ids: [OTHER_ID, GROUP_ID], dryRun: false }).expect(200);

        expect(response.body).toEqual({ applied: true, dryRun: false, done: [GROUP_ID, OTHER_ID], refused: [] });
        expect(groups()['deleteMany']).toHaveBeenCalledWith({ where: { id: { in: [GROUP_ID, OTHER_ID] } } });
      });

      it('sets an årskurs on the selection and answers 200 applied with the report', async () => {
        groups()['findMany']!.mockResolvedValueOnce([
          { id: GROUP_ID, kind: 'TEACHING_GROUP', halfOfId: null, gradeLevel: 6, replacesSubjectId: null },
        ]);

        const response = await post(UPDATE, { ids: [GROUP_ID], changes: { gradeLevel: 7 }, dryRun: false }).expect(200);

        expect(response.body).toEqual({ applied: true, dryRun: false, done: [GROUP_ID], refused: [] });
        expect(groups()['updateMany']).toHaveBeenCalledWith({
          where: { id: { in: [GROUP_ID] } },
          data: { gradeLevel: 7 },
        });
      });

      it('takes an upper-case subject as the database has it, lower case: it is the subject, and written so', async () => {
        // An id with letters, so that its upper case is another string.
        const SVA = 'abcdef12-3456-4abc-8def-abcdef123456';
        groups()['findMany']!.mockResolvedValueOnce([
          { id: GROUP_ID, kind: 'TEACHING_GROUP', halfOfId: null, gradeLevel: 6, replacesSubjectId: SVA },
          { id: OTHER_ID, kind: 'TEACHING_GROUP', halfOfId: null, gradeLevel: 6, replacesSubjectId: null },
        ]);
        harness.tx['subject']!['findUnique']!.mockResolvedValueOnce({ id: SVA });

        const response = await post(UPDATE, {
          ids: [GROUP_ID, OTHER_ID],
          changes: { replacesSubjectId: SVA.toUpperCase() },
          dryRun: false,
        }).expect(200);

        expect(response.body).toMatchObject({ applied: true, done: [GROUP_ID, OTHER_ID] });
        // The group that has it already is not written again: compared as the database spells it.
        expect(groups()['updateMany']).toHaveBeenCalledWith({
          where: { id: { in: [OTHER_ID] } },
          data: { replacesSubjectId: SVA },
        });
      });

      it('answers 200, not 409, for rows it refused: the report names each with the single route’s code and sentence', async () => {
        groups()['findMany']!.mockResolvedValueOnce([
          { id: GROUP_ID, kind: 'CLASS', halfOfId: null, gradeLevel: 6, replacesSubjectId: null },
        ]);

        const response = await post(UPDATE, {
          ids: [GROUP_ID, MISSING_ID],
          changes: { replacesSubjectId: SUBJECT_ID },
          dryRun: true,
        }).expect(200);

        expect(response.body).toEqual({
          applied: false,
          dryRun: true,
          done: [],
          refused: [
            {
              id: GROUP_ID,
              code: 'REPLACING_GROUP_NOT_A_TEACHING_GROUP',
              message:
                'En klass är elevernas hemklass och kan inte ersätta sina egna lektioner i ett ämne. Gör en undervisningsgrupp för SvA.',
            },
            { id: MISSING_ID, code: 'BULK_ROW_NOT_FOUND', message: expect.stringContaining('finns inte längre') },
          ],
        });
        expect(groups()['updateMany']).not.toHaveBeenCalled();
      });

      it('answers 400 for the whole call when the subject is not the school’s', async () => {
        groups()['findMany']!.mockResolvedValueOnce([
          { id: GROUP_ID, kind: 'TEACHING_GROUP', halfOfId: null, gradeLevel: 6, replacesSubjectId: null },
        ]);
        harness.tx['subject']!['findUnique']!.mockResolvedValueOnce(null);

        const response = await post(UPDATE, { ids: [GROUP_ID], changes: { replacesSubjectId: SUBJECT_ID }, dryRun: false }).expect(400);

        expect(response.body.detail).toContain('ämnet finns inte i skolan');
        expect(groups()['updateMany']).not.toHaveBeenCalled();
      });

      it('takes 500 ids, the most a call may name', async () => {
        groups()['findMany']!.mockResolvedValueOnce([]);

        const response = await post(DELETE, { ids: manyIds(500), dryRun: false }).expect(200);

        expect(response.body.refused).toHaveLength(500);
        expect(response.body.applied).toBe(false);
      });

      it.each([
        ['501 ids', { ids: manyIds(501), dryRun: false }],
        ['no ids', { ids: [], dryRun: false }],
        ['an id that is no uuid', { ids: ['7A'], dryRun: false }],
        ['an id that is a name', { ids: [GROUP_ID, 'Ma71'], dryRun: false }],
        ['a dryRun that is not a boolean', { ids: [GROUP_ID], dryRun: 'yes' }],
        // Required, and a boolean: a null or a missing one that read as "no" would delete for real.
        ['a dryRun that is null', { ids: [GROUP_ID], dryRun: null }],
        ['no dryRun', { ids: [GROUP_ID] }],
        ['expected counts that are not an object', { ids: [GROUP_ID], dryRun: false, expected: 3 }],
        ['a field it does not know', { ids: [GROUP_ID], dryRun: false, force: true }],
      ])('refuses a bulk delete with %s, before any transaction', async (_what, body) => {
        await post(DELETE, body).expect(400);
        expect(harness.prisma.withRls).not.toHaveBeenCalled();
        expect(groups()['deleteMany']).not.toHaveBeenCalled();
      });

      it.each([
        ['501 ids', { ids: manyIds(501), changes: { gradeLevel: 7 }, dryRun: false }],
        ['an id that is no uuid', { ids: ['7A'], changes: { gradeLevel: 7 }, dryRun: false }],
        ['no changes', { ids: [GROUP_ID], dryRun: false }],
        ['changes that are not an object', { ids: [GROUP_ID], changes: 7, dryRun: false }],
        ['changes that name nothing', { ids: [GROUP_ID], changes: {}, dryRun: false }],
        ['an årskurs outside 0–12', { ids: [GROUP_ID], changes: { gradeLevel: 13 }, dryRun: false }],
        ['a subject that is no uuid', { ids: [GROUP_ID], changes: { replacesSubjectId: 'Svenska' }, dryRun: false }],
        ['a field a bulk update may not set', { ids: [GROUP_ID], changes: { name: '7B' }, dryRun: false }],
        ['a kind', { ids: [GROUP_ID], changes: { kind: 'CLASS' }, dryRun: false }],
        ['no dryRun', { ids: [GROUP_ID], changes: { gradeLevel: 7 } }],
      ])('refuses a bulk update with %s, before any transaction', async (_what, body) => {
        await post(UPDATE, body).expect(400);
        expect(harness.prisma.withRls).not.toHaveBeenCalled();
        expect(groups()['updateMany']).not.toHaveBeenCalled();
      });

      it('takes upper-case ids as the database has them, lower case: the row is found, not refused', async () => {
        groups()['findMany']!.mockResolvedValueOnce([{ id: GROUP_ID, halfOfId: null, ss12000Id: null }]);

        const response = await post(DELETE, { ids: [GROUP_ID.toUpperCase()], dryRun: false }).expect(200);

        expect(response.body).toEqual({ applied: true, dryRun: false, done: [GROUP_ID], refused: [] });
        expect(groups()['findMany']).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: [GROUP_ID] } } }));
      });

      it('deletes nothing when what goes with the groups grew since the dry run the call confirms, and says which', async () => {
        groups()['findMany']!
          .mockResolvedValueOnce([{ id: GROUP_ID, halfOfId: null, ss12000Id: null }])
          .mockResolvedValueOnce([]);
        Object.assign(harness.tx, {
          $queryRaw: jest.fn((first: { text?: string }) =>
            Promise.resolve(
              typeof first.text === 'string' && first.text.includes('FROM "CalendarLessons"') ? [{ n: 3 }] : [{ n: 0 }],
            ),
          ),
        });
        harness.tx['attendanceRecord']!['count']!.mockResolvedValueOnce(0);
        harness.tx['lessonLog']!['count']!.mockResolvedValueOnce(0);
        harness.tx['studentGroup']!['count']!.mockResolvedValueOnce(0);

        const response = await post(DELETE, { ids: [GROUP_ID], dryRun: false, expected: { calendarLessons: 2 } }).expect(200);

        expect(response.body).toMatchObject({
          applied: false,
          dryRun: false,
          done: [GROUP_ID],
          consequencesGrew: ['calendarLessons'],
          consequences: { calendarLessons: 3 },
        });
        expect(groups()['deleteMany']).not.toHaveBeenCalled();
      });

      it('denies a teacher both routes', async () => {
        for (const path of [DELETE, UPDATE]) {
          await request(http())
            .post(path)
            .set('x-test-user', asUser({ role: Role.TEACHER }))
            .send({ ids: [GROUP_ID], changes: { gradeLevel: 7 } })
            .expect(403);
        }
        expect(harness.prisma.withRls).not.toHaveBeenCalled();
      });
    });
  });

  describe('parallella block (teaching blocks)', () => {
    const BLOCK_ID = '77777777-7777-4777-8777-777777777777';
    const TEACHING_BLOCKS: LockedTable = {
      name: 'TeachingBlocks',
      columns: ['id', 'schoolId', 'academicYearId', 'name', 'createdAt', 'updatedAt'],
      lock: 'FOR UPDATE',
    };

    it('creates a block with its rows and answers them back', async () => {
      harness.tx['teachingBlock']!['create']!.mockResolvedValue({
        id: BLOCK_ID,
        academicYearId: YEAR_ID,
        name: 'Språkval åk 7',
      });
      harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([
        {
          id: SUBJECT_ID,
          academicYearId: YEAR_ID,
          blockId: null,
          subject: { name: 'Tyska' },
          studentGroup: { name: 'Ty7' },
          block: null,
        },
      ]);
      harness.tx['teachingRequirement']!['updateMany']!.mockResolvedValue({ count: 1 });

      const response = await request(http())
        .post('/api/v1/teaching-blocks')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, name: 'Språkval åk 7', requirementIds: [SUBJECT_ID] })
        .expect(201);

      expect(response.body).toEqual({
        id: BLOCK_ID,
        academicYearId: YEAR_ID,
        name: 'Språkval åk 7',
        requirementIds: [SUBJECT_ID],
      });
    });

    it('refuses a member that is not an id before the service runs', async () => {
      await request(http())
        .post('/api/v1/teaching-blocks')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, name: 'Språkval åk 7', requirementIds: ['7A'] })
        .expect(400);
      expect(harness.tx['teachingBlock']!['create']).not.toHaveBeenCalled();
    });

    it('renames a block under its row lock', async () => {
      const queryRaw = givenLockedRows(TEACHING_BLOCKS, [
        { id: BLOCK_ID, academicYearId: YEAR_ID, name: 'Språkval åk 7' },
      ]);
      harness.tx['teachingBlock']!['update']!.mockResolvedValue({
        id: BLOCK_ID,
        academicYearId: YEAR_ID,
        name: 'Moderna språk åk 7',
      });

      await request(http())
        .patch(`/api/v1/teaching-blocks/${BLOCK_ID}`)
        .set('x-test-user', admin())
        .send({ name: 'Moderna språk åk 7' })
        .expect(200);
      expect(queryRaw).toHaveBeenCalledTimes(1);
    });

    it('deletes a block', async () => {
      harness.tx['teachingBlock']!['delete']!.mockResolvedValue({ id: BLOCK_ID });

      await request(http())
        .delete(`/api/v1/teaching-blocks/${BLOCK_ID}`)
        .set('x-test-user', admin())
        .expect(204);
    });

    it('is the administrator’s alone', async () => {
      await request(http())
        .post('/api/v1/teaching-blocks')
        .set('x-test-user', asUser({ role: Role.TEACHER }))
        .send({ academicYearId: YEAR_ID, name: 'Språkval åk 7' })
        .expect(403);
      expect(harness.tx['teachingBlock']!['create']).not.toHaveBeenCalled();
    });
  });

  describe('timplan (teaching requirements)', () => {
    it('creates a requirement', async () => {
      harness.tx['teachingRequirement']!['create']!.mockResolvedValue({
        id: SUBJECT_ID,
      });

      await request(http())
        .post('/api/v1/teaching-requirements')
        .set('x-test-user', admin())
        .send({
          academicYearId: YEAR_ID,
          subjectId: SUBJECT_ID,
          studentGroupId: GROUP_ID,
          lessonsPerWeek: 3,
          minutesPerLesson: 60,
        })
        .expect(201);
    });

    // Dela i halvklass, round-tripped as the admin, so the handler and not
    // only the guard is covered: 7A's slöjd replaced by four posts on two new
    // halves, in one block per term, and 7A's hemkunskap by two, half a term
    // each.
    const SPLIT_POST = '17171717-1717-4717-8717-171717171717';
    const TEXTIL = '18181818-1818-4818-8818-181818181818';
    const TRA = '19191919-1919-4919-8919-191919191919';
    const givenSplittable = (subjects: { id: string; name: string }[], blockNames: [string, string]) => {
      // Once each, so nothing here answers for a later test.
      harness.tx['teachingRequirement']!['findUnique']!
        .mockResolvedValueOnce({ studentGroupId: GROUP_ID, academicYearId: YEAR_ID })
        .mockResolvedValueOnce({
          id: SPLIT_POST,
          academicYearId: YEAR_ID,
          subjectId: SUBJECT_ID,
          studentGroupId: GROUP_ID,
          teacherId: null,
          coTeacherId: null,
          teacherLoadPercent: 100,
          coTeacherLoadPercent: 100,
          lessonsPerWeek: 2,
          minutesPerLesson: 60,
          lessonLengths: [],
          minutesBefore: 0,
          minutesAfter: 0,
          ownDistribution: false,
          maxLessonsPerDay: null,
          minDaysBetween: null,
          blockId: null,
          recurrence: 'ALL_WEEKS',
          startDate: null,
          endDate: null,
          updatedAt: new Date('2026-10-20T08:00:00Z'),
          subject: { name: 'Slöjd' },
          block: null,
          studentGroup: { id: GROUP_ID, name: '7A', kind: 'CLASS', halves: [] },
          // Delade lektioner: a post with no share, as the read counts it.
          _count: { shares: 0 },
        });
      // The class's lock answers nothing; the year's bounds answer the year.
      // Removed again by afterEach.
      Object.assign(harness.tx, {
        $queryRaw: jest.fn(async (strings: TemplateStringsArray) =>
          strings.join('?').includes('"AcademicYears"')
            ? [{ startDate: new Date('2026-08-17T00:00:00Z'), endDate: new Date('2027-06-11T00:00:00Z') }]
            : [],
        ),
      });
      harness.tx['subject']!['findMany']!.mockResolvedValueOnce(subjects);
      harness.tx['studentGroup']!['findUnique']!.mockResolvedValueOnce({
        name: '7A',
        kind: 'CLASS',
        academicYearId: YEAR_ID,
        gradeLevel: 7,
        _count: { halves: 0 },
      });
      // No name taken, no half with either subject (an earlier test's rows
      // would otherwise answer).
      harness.tx['studentGroup']!['findMany']!.mockResolvedValueOnce([]);
      harness.tx['teachingRequirement']!['findMany']!.mockResolvedValueOnce([]);
      harness.tx['teachingBlock']!['findMany']!.mockResolvedValueOnce([]);
      harness.tx['studentGroup']!['createManyAndReturn']!.mockResolvedValueOnce([
        { id: 'h1', name: '7A:1' },
        { id: 'h2', name: '7A:2' },
      ]);
      harness.tx['teachingRequirement']!['deleteMany']!.mockResolvedValueOnce({ count: 1 });
      harness.tx['teachingBlock']!['create']!
        .mockResolvedValueOnce({ id: 'ht', name: blockNames[0] })
        .mockResolvedValueOnce({ id: 'vt', name: blockNames[1] });
      harness.tx['teachingRequirement']!['createManyAndReturn']!.mockImplementationOnce(
        async ({ data }: { data: Record<string, unknown>[] }) => data.map((row, index) => ({ ...row, id: `r${index}` })),
      );
    };

    it('splits a class’s post by term into its halves', async () => {
      const POST = SPLIT_POST;
      givenSplittable(
        [
          { id: TEXTIL, name: 'Textilslöjd' },
          { id: TRA, name: 'Trä- och metallslöjd' },
        ],
        ['Slöjd 7A HT', 'Slöjd 7A VT'],
      );

      const response = await request(http())
        .post(`/api/v1/teaching-requirements/${POST}/term-halves`)
        .set('x-test-user', admin())
        .send({ subjects: [{ subjectId: TEXTIL }, { subjectId: TRA }], springStartDate: '2027-01-11' })
        .expect(201);

      expect(response.body.removedRequirementId).toBe(POST);
      expect(response.body.blocks).toEqual([
        { id: 'ht', name: 'Slöjd 7A HT', requirementIds: ['r0', 'r2'] },
        { id: 'vt', name: 'Slöjd 7A VT', requirementIds: ['r1', 'r3'] },
      ]);
      // The dates as the plain days they are, not as instants.
      expect(
        response.body.requirements.map((row: { startDate: string | null; endDate: string | null }) => [row.startDate, row.endDate]),
      ).toEqual([
        [null, '2027-01-10'],
        ['2027-01-11', null],
        [null, '2027-01-10'],
        ['2027-01-11', null],
      ]);
    });

    it('splits a class’s post into its halves, one subject in turn over half a term each, at their own pace', async () => {
      givenSplittable([{ id: SUBJECT_ID, name: 'Hemkunskap' }], ['Hemkunskap 7A HT1', 'Hemkunskap 7A HT2']);

      const response = await request(http())
        .post(`/api/v1/teaching-requirements/${SPLIT_POST}/term-halves`)
        .set('x-test-user', admin())
        .send({
          subjects: [{ subjectId: SUBJECT_ID }],
          periods: [
            { startDate: '2026-08-17', endDate: '2026-10-30' },
            { startDate: '2026-11-02', endDate: '2027-01-08' },
          ],
          lessons: [60, 60],
          blockNames: ['Hemkunskap 7A HT1', 'Hemkunskap 7A HT2'],
        })
        .expect(201);

      expect(response.body.blocks).toEqual([
        { id: 'ht', name: 'Hemkunskap 7A HT1', requirementIds: ['r0'] },
        { id: 'vt', name: 'Hemkunskap 7A HT2', requirementIds: ['r1'] },
      ]);
      expect(
        response.body.requirements.map((row: Record<string, unknown>) => [
          row.studentGroupId, row.lessonsPerWeek, row.minutesPerLesson, row.startDate, row.endDate,
        ]),
      ).toEqual([
        ['h1', 2, 60, null, '2026-10-30'],
        ['h2', 2, 60, '2026-11-02', '2027-01-08'],
      ]);
    });

    it('brings the class’s own post in the second subject down in the same save, and answers it', async () => {
      // Hemkunskap swapped with slöjd: 7A's slöjd 2 × 40 given back as 2 × 25.
      const CLASS_SLOJD = '77777777-7777-4777-8777-777777777771';
      givenSplittable(
        [
          { id: SUBJECT_ID, name: 'Hemkunskap' },
          { id: TRA, name: 'Slöjd' },
        ],
        ['Hemkunskap 7A HT', 'Hemkunskap 7A VT'],
      );
      harness.tx['teachingRequirement']!['findFirst']!.mockResolvedValueOnce({
        id: CLASS_SLOJD,
        teacherId: null,
        coTeacherId: null,
        lessonsPerWeek: 2,
        minutesPerLesson: 40,
        lessonLengths: [],
        shares: [],
      });
      harness.tx['teachingRequirement']!['update']!.mockImplementationOnce(
        async ({ data }: { data: Record<string, unknown> }) => ({
          id: CLASS_SLOJD,
          subjectId: TRA,
          studentGroupId: GROUP_ID,
          lessonLengths: [],
          startDate: null,
          endDate: null,
          ...data,
        }),
      );

      const response = await request(http())
        .post(`/api/v1/teaching-requirements/${SPLIT_POST}/term-halves`)
        .set('x-test-user', admin())
        .send({
          subjects: [{ subjectId: SUBJECT_ID }, { subjectId: TRA }],
          springStartDate: '2027-01-11',
          lessons: [70],
          blockNames: ['Hemkunskap 7A HT', 'Hemkunskap 7A VT'],
          adjustedPost: { requirementId: CLASS_SLOJD, lessons: [25, 25] },
        })
        .expect(201);

      expect(harness.tx['teachingRequirement']!['update']).toHaveBeenCalledWith({
        where: { id: CLASS_SLOJD },
        data: { lessonsPerWeek: 2, minutesPerLesson: 25, lessonLengths: [] },
      });
      expect(response.body.adjustedRequirement).toEqual(
        expect.objectContaining({ id: CLASS_SLOJD, lessonsPerWeek: 2, minutesPerLesson: 25, startDate: null }),
      );
    });

    // Each body breaks one rule and is otherwise valid, so each 400 is that
    // rule's and no other's: the pipe answers before the service reads.
    const TERM_SPLIT = { subjects: [{ subjectId: SUBJECT_ID }, { subjectId: GROUP_ID }], springStartDate: '2027-01-11' };
    const PERIOD = { startDate: '2026-08-17', endDate: '2026-10-30' };
    it.each([
      ['no subject', { ...TERM_SPLIT, subjects: [] }, 'subjects'],
      ['three subjects', { ...TERM_SPLIT, subjects: [{ subjectId: SUBJECT_ID }, { subjectId: GROUP_ID }, { subjectId: YEAR_ID }] }, 'subjects'],
      ['one period', { subjects: TERM_SPLIT.subjects, periods: [PERIOD] }, 'periods'],
      ['a period end no calendar has', { subjects: TERM_SPLIT.subjects, periods: [PERIOD, { startDate: '2027-02-01', endDate: '2027-02-30' }] }, 'endDate'],
      ['a period without an end', { subjects: TERM_SPLIT.subjects, periods: [PERIOD, { startDate: '2027-02-01' }] }, 'endDate'],
      ['no lessons', { ...TERM_SPLIT, lessons: [] }, 'lessons'],
      ['a lesson of ten minutes', { ...TERM_SPLIT, lessons: [60, 10] }, 'lessons'],
      ['a lesson in half minutes', { ...TERM_SPLIT, lessons: [30.5] }, 'lessons'],
      ['a subject that is no id', { ...TERM_SPLIT, subjects: [{ subjectId: 'textil' }, { subjectId: SUBJECT_ID }] }, 'subjects'],
      ['a co-teacher that is no id', { ...TERM_SPLIT, subjects: [{ subjectId: SUBJECT_ID, coTeacherId: 'Cecilia' }, { subjectId: GROUP_ID }] }, 'subjects'],
      ['a spring start no calendar has', { ...TERM_SPLIT, springStartDate: '2027-02-30' }, 'springStartDate'],
      ['three half ids', { ...TERM_SPLIT, halfIds: [SUBJECT_ID, GROUP_ID, YEAR_ID] }, 'halfIds'],
      ['an adjusted post that is no id', { ...TERM_SPLIT, adjustedPost: { requirementId: 'slöjd', lessons: [40] } }, 'adjustedPost'],
      ['an adjusted post with a lesson of ten minutes', { ...TERM_SPLIT, adjustedPost: { requirementId: GROUP_ID, lessons: [10] } }, 'adjustedPost.lessons'],
    ])('refuses a term split with %s before the service runs', async (_, body, field) => {
      const response = await request(http())
        .post(`/api/v1/teaching-requirements/${SUBJECT_ID}/term-halves`)
        .set('x-test-user', admin())
        .send(body)
        .expect(400);
      expect(JSON.stringify(response.body)).toContain(field);
      expect(harness.tx['teachingRequirement']!['findUnique']).not.toHaveBeenCalled();
    });

    it('rejects a period date that no calendar has', async () => {
      // 2026 is not a leap year, and April has 30 days. Both shapes are
      // /^\d{4}-\d{2}-\d{2}$/ and both were accepted before, then rolled over
      // by `new Date` to the 1st of the following month — an admin's typo
      // became a period that quietly meant something else. Asserted over HTTP
      // because it is the validation pipe, not the service, that has to answer.
      for (const startDate of ['2026-02-29', '2026-04-31']) {
        await request(http())
          .post('/api/v1/teaching-requirements')
          .set('x-test-user', admin())
          .send({
            academicYearId: YEAR_ID,
            subjectId: SUBJECT_ID,
            studentGroupId: GROUP_ID,
            startDate,
          })
          .expect(400);
      }
      expect(harness.tx['teachingRequirement']!['create']).not.toHaveBeenCalled();
    });

    it('rejects a lesson length outside the schedulable range', async () => {
      for (const minutesPerLesson of [5, 600]) {
        await request(http())
          .post('/api/v1/teaching-requirements')
          .set('x-test-user', admin())
          .send({
            academicYearId: YEAR_ID,
            subjectId: SUBJECT_ID,
            studentGroupId: GROUP_ID,
            minutesPerLesson,
          })
          .expect(400);
      }
    });
  });

  /*
   * Lektionslängder over HTTP: the list through the validation pipe, the
   * merge and the response, on POST and PATCH. A uniform row's request and
   * response carry no list at all, which is the promise to a school that
   * never splits.
   */
  describe('timplan lektionslängder', () => {
    const REQUIREMENT_ID = '16161616-1616-4616-8616-161616161616';
    const SPLIT = {
      id: REQUIREMENT_ID,
      academicYearId: YEAR_ID,
      subjectId: SUBJECT_ID,
      studentGroupId: GROUP_ID,
      teacherId: null,
      coTeacherId: null,
      lessonsPerWeek: 2,
      minutesPerLesson: 80,
      lessonLengths: [80, 40],
      startDate: null,
      endDate: null,
    };

    /** The row the database would hand back for the data that was written. */
    const echo = (stored: Record<string, unknown>) => ({ data }: { data: Record<string, unknown> }) =>
      Promise.resolve({ ...stored, ...data });

    const post = (body: Record<string, unknown>) =>
      request(http())
        .post('/api/v1/teaching-requirements')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, subjectId: SUBJECT_ID, studentGroupId: GROUP_ID, ...body });
    const patch = (body: Record<string, unknown>) =>
      request(http())
        .patch(`/api/v1/teaching-requirements/${REQUIREMENT_ID}`)
        .set('x-test-user', admin())
        .send(body);
    const written = (method: 'create' | 'update') =>
      (harness.tx['teachingRequirement']![method]!.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    const givenStored = (row: Record<string, unknown>) =>
      harness.tx['teachingRequirement']!['findUnique']!.mockResolvedValue(row);

    afterEach(() => {
      harness.tx['teachingRequirement']!['findUnique']!.mockReset();
    });

    it('POST 1 × 80 + 1 × 40: 201 with the list, the count and the longest', async () => {
      harness.tx['teachingRequirement']!['create']!.mockImplementation(echo({ ...SPLIT, lessonLengths: [] }));

      const response = await post({ lessonLengths: [40, 80] }).expect(201);

      expect(written('create')).toMatchObject({ lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [80, 40] });
      expect(response.body).toMatchObject({ lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [80, 40] });
    });

    it('POST a uniform row: no list written and none answered', async () => {
      harness.tx['teachingRequirement']!['create']!.mockImplementation(echo({ ...SPLIT, lessonLengths: [] }));

      const response = await post({ lessonsPerWeek: 3, minutesPerLesson: 60 }).expect(201);

      expect(written('create')).not.toHaveProperty('lessonLengths');
      expect(response.body).toMatchObject({ lessonsPerWeek: 3, minutesPerLesson: 60 });
      expect(response.body).not.toHaveProperty('lessonLengths');
    });

    it('PATCH with the stored scalars keeps the split and writes no length field', async () => {
      givenStored(SPLIT);
      harness.tx['teachingRequirement']!['update']!.mockImplementation(echo(SPLIT));

      const response = await patch({ lessonsPerWeek: 2, minutesPerLesson: 80, minutesBefore: 10 }).expect(200);

      expect(written('update')).toEqual({ minutesBefore: 10 });
      expect(response.body).toMatchObject({ lessonLengths: [80, 40], minutesBefore: 10 });
    });

    it('PATCH with other scalars makes the row uniform as they say', async () => {
      givenStored(SPLIT);
      harness.tx['teachingRequirement']!['update']!.mockImplementation(echo(SPLIT));

      const response = await patch({ lessonsPerWeek: 3, minutesPerLesson: 60 }).expect(200);

      expect(written('update')).toEqual({ lessonsPerWeek: 3, minutesPerLesson: 60, lessonLengths: [] });
      expect(response.body).not.toHaveProperty('lessonLengths');
    });

    it('PATCH [] makes the row uniform at its count and longest', async () => {
      givenStored(SPLIT);
      harness.tx['teachingRequirement']!['update']!.mockImplementation(echo(SPLIT));

      await patch({ lessonLengths: [] }).expect(200);

      expect(written('update')).toEqual({ lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [] });
    });

    it.each<[string, Record<string, unknown>, string | null, string]>([
      ['scalars that contradict the list', { lessonLengths: [80, 40], lessonsPerWeek: 3 }, 'LESSON_LENGTHS_MISMATCH', 'lessonLengths: 2 lektioner'],
      ['a fourth different length', { lessonLengths: [90, 80, 60, 40] }, 'LESSON_LENGTHS_TOO_MANY_KINDS', 'högst tre olika'],
      ['a length between slots', { lessonLengths: [60, 42] }, null, 'Närmast är 40 eller 45 minuter'],
      ['a length past 240', { lessonLengths: [245, 40] }, null, 'lessonLengths: högst 240 minuter'],
      ['null', { lessonLengths: null }, null, 'lessonLengths: anges som en lista'],
    ])('400 on %s, on POST and on PATCH, and nothing written', async (_case, body, code, says) => {
      givenStored(SPLIT);

      const created = await post(body).expect(400);
      const patched = await patch(body).expect(400);

      for (const response of [created, patched]) {
        if (code) expect(response.body).toMatchObject({ code });
        expect(JSON.stringify(response.body)).toContain(says);
      }
      expect(harness.tx['teachingRequirement']!['create']).not.toHaveBeenCalled();
      expect(harness.tx['teachingRequirement']!['update']).not.toHaveBeenCalled();
    });
  });

  /*
   * The staffing policy at the timplan's two write points, over HTTP: WARN is
   * the write with `warnings` in the body, REFUSE is a 409 problem carrying the
   * code AND the params the web renders its sentence from, with the table not
   * written, and OFF asks nothing. The questions themselves are pinned in
   * src/staffing/staffing-checks.spec.ts.
   */
  describe('timplan under the staffing policy', () => {
    const KARIN = '12121212-1212-4212-8212-121212121212';
    const POST_KARIN = '13131313-1313-4313-8313-131313131313';
    const REQUIREMENT_ID = '14141414-1414-4414-8414-141414141414';
    const OTHER_SUBJECT = '15151515-1515-4515-8515-151515151515';

    /** Karin carries 8 × 120 = 960 of a 1 000-minute target; behörig in neither subject. */
    const world = (overrides: StaffingWorld = {}): StaffingWorld => ({
      year: { id: YEAR_ID, startDate: new Date('2026-08-17'), endDate: new Date('2027-06-11') },
      groups: [{ id: GROUP_ID, name: '7A', gradeLevel: 7 }],
      subjects: [
        { id: SUBJECT_ID, name: 'Matematik' },
        { id: OTHER_SUBJECT, name: 'Fysik' },
      ],
      employments: [{ id: POST_KARIN, userId: KARIN }],
      requirements: [
        {
          id: 'held',
          subjectId: OTHER_SUBJECT,
          studentGroupId: GROUP_ID,
          teacherId: KARIN,
          coTeacherId: null,
          lessonsPerWeek: 8,
          minutesPerLesson: 120,
        },
      ],
      qualifications: [{ userId: STUDENT_ID, subjectId: SUBJECT_ID, minGradeLevel: 7, maxGradeLevel: 9 }],
      ...overrides,
    });

    const create = (body: Record<string, unknown> = {}) =>
      request(http())
        .post('/api/v1/teaching-requirements')
        .set('x-test-user', admin())
        .send({
          academicYearId: YEAR_ID,
          subjectId: SUBJECT_ID,
          studentGroupId: GROUP_ID,
          teacherId: KARIN,
          lessonsPerWeek: 1,
          minutesPerLesson: 60,
          ...body,
        });

    beforeEach(() => {
      harness.tx['teachingRequirement']!['create']!.mockResolvedValue({
        id: REQUIREMENT_ID,
        startDate: null,
        endDate: null,
      });
      harness.tx['teachingRequirement']!['update']!.mockResolvedValue({
        id: REQUIREMENT_ID,
        startDate: null,
        endDate: null,
      });
    });

    afterEach(() => {
      forgetStaffingWorld(harness.tx);
      harness.tx['teachingRequirement']!['findUnique']!.mockReset();
    });

    it('WARN: 201, the row written, and the finding in `warnings`', async () => {
      givenStaffingWorld(harness.tx, world());

      const response = await create().expect(201);

      expect(response.body.warnings).toEqual([
        {
          code: 'STAFF_TEACHER_NOT_QUALIFIED',
          params: { role: 'TEACHER', subject: 'Matematik', grades: '7' },
        },
      ]);
      expect(harness.tx['teachingRequirement']!['create']).toHaveBeenCalledTimes(1);
    });

    it('REFUSE: 409 with the code, the params and the Swedish — and the table untouched', async () => {
      givenStaffingWorld(harness.tx, world({ policy: { qualificationMode: 'REFUSE' } }));

      const response = await create().expect(409);

      expect(response.body).toMatchObject({
        status: 409,
        code: 'STAFF_TEACHER_NOT_QUALIFIED',
        params: { role: 'TEACHER', subject: 'Matematik', grades: '7' },
        detail: 'Läraren saknar behörighet i Matematik för åk 7.',
      });
      expect(harness.tx['teachingRequirement']!['create']).not.toHaveBeenCalled();
    });

    it('REFUSE over target on a PATCH: 409 naming minutes and limit, and the row untouched', async () => {
      const handle = givenStaffingWorld(
        harness.tx,
        world({
          policy: { overAllocationMode: 'REFUSE', qualificationMode: 'OFF' },
          requirements: [
            ...world().requirements!,
            {
              id: REQUIREMENT_ID,
              subjectId: SUBJECT_ID,
              studentGroupId: GROUP_ID,
              teacherId: KARIN,
              coTeacherId: null,
              lessonsPerWeek: 1,
              minutesPerLesson: 60,
            },
          ],
        }),
      );
      harness.tx['teachingRequirement']!['findUnique']!.mockResolvedValue({
        academicYearId: YEAR_ID,
        subjectId: SUBJECT_ID,
        studentGroupId: GROUP_ID,
        teacherId: KARIN,
        coTeacherId: null,
      });

      // 960 + 60 = 1 020 today; 4 × 60 makes it 1 200, past the 1 100 limit.
      const response = await request(http())
        .patch(`/api/v1/teaching-requirements/${REQUIREMENT_ID}`)
        .set('x-test-user', admin())
        .send({ lessonsPerWeek: 4 })
        .expect(409);

      expect(response.body).toMatchObject({
        code: 'STAFF_TEACHER_OVER_TARGET',
        params: { role: 'TEACHER', minutes: 1200, target: 1000, limit: 1100, tolerance: 10 },
      });
      expect(handle.locked).toEqual([[POST_KARIN]]);
      expect(harness.tx['teachingRequirement']!['update']).not.toHaveBeenCalled();
    });

    /*
     * THE ORDINANCE'S HIGHEST LEVEL (SFS 2026:1487 3 §), over HTTP (the review of #404, L-4). Only STAFF_TEACHER_OVER_TARGET had a row
     * through the real filter: the question is pinned in staffing-checks.spec.ts, and what a client gets of it is the code and FLAT params
     * the page words its sentence from. Karin teaches årskurs 7: 13 lessons of 60 minutes over the 43 weeks of the läsår are 559 hours
     * against the edge of 600, and 14 are 602.
     */
    describe('the ordinance\'s highest level of teaching time', () => {
      const band = (over: Record<string, unknown>) => ({
        schoolForm: 'GRUNDSKOLA',
        gradeNumbering: 'NIOARIG',
        gradeFrom: 1,
        gradeTo: 6,
        teachingHoursLow: 550,
        teachingHoursHigh: 650,
        planningFloorPercent: 100,
        teachingSection: '3 § p. 1',
        planningSection: '4 § p. 1',
        note: null,
        ...over,
      });
      const scopeWorld = () =>
        givenStaffingWorld(
          harness.tx,
          world({
            policy: { assignmentScopeMode: 'REFUSE', overAllocationMode: 'OFF', qualificationMode: 'OFF' },
            requirements: [
              { id: REQUIREMENT_ID, subjectId: SUBJECT_ID, studentGroupId: GROUP_ID, teacherId: KARIN, coTeacherId: null, lessonsPerWeek: 13, minutesPerLesson: 60 },
            ],
          }),
        );
      const patchToFourteen = (reader: string) => {
        harness.tx['teachingRequirement']!['findUnique']!.mockResolvedValue({
          academicYearId: YEAR_ID,
          subjectId: SUBJECT_ID,
          studentGroupId: GROUP_ID,
          teacherId: KARIN,
          coTeacherId: null,
          lessonsPerWeek: 13,
          minutesPerLesson: 60,
          lessonLengths: [],
          recurrence: 'ALL_WEEKS',
          blockId: null,
          startDate: null,
          endDate: null,
        });
        return request(http())
          .patch(`/api/v1/teaching-requirements/${REQUIREMENT_ID}`)
          .set('x-test-user', reader)
          .send({ lessonsPerWeek: 14 });
      };

      beforeEach(() => {
        harness.tx['assignmentScopeVersion']!['findFirst']!.mockResolvedValue({
          code: 'SFS2026:1487',
          sfs: 'SFS 2026:1487',
          title: 'Förordning',
          validFrom: new Date('2020-01-01T00:00:00.000Z'),
          validTo: null,
          source: 'https://example.invalid/sfs',
        });
        harness.tx['assignmentScopeBand']!['findMany']!.mockResolvedValue([
          band({}),
          band({ gradeFrom: 7, gradeTo: 9, teachingHoursLow: 500, teachingHoursHigh: 600, planningFloorPercent: 110, teachingSection: '3 § p. 2' }),
        ]);
        harness.tx['assignmentScopeAssessment']!['findMany']!.mockResolvedValue([]);
      });

      afterEach(() => {
        for (const model of ['assignmentScopeVersion', 'assignmentScopeBand', 'assignmentScopeAssessment']) {
          for (const method of ['findFirst', 'findMany']) harness.tx[model]![method]?.mockReset();
        }
      });

      it('REFUSE on a PATCH: 409 with the code, and the hours and the limit as flat params, for a reader of the post\'s hours (a full administrator)', async () => {
        scopeWorld();

        const response = await patchToFourteen(admin()).expect(409);

        expect(response.body).toMatchObject({
          status: 409,
          code: 'STAFF_TEACHER_OVER_SCOPE',
          params: { role: 'TEACHER', hours: '602', limit: '600' },
        });
        expect(harness.tx['teachingRequirement']!['update']).not.toHaveBeenCalled();
      });

      it('REFUSE for a reader who may not see the post (a schemaläggare without HR-läs): the hidden code, and no more than the role in params', async () => {
        scopeWorld();

        const response = await patchToFourteen(asUser({ adminProfile: 'SCHEMALAGGARE' as never, hrRead: false })).expect(409);

        expect(response.body).toMatchObject({ status: 409, code: 'STAFF_TEACHER_OVER_SCOPE_HIDDEN', params: { role: 'TEACHER' } });
        expect(Object.keys(response.body.params)).toEqual(['role']);
        // The hours are not in the body anywhere. Not the trace id, which is a random UUID: one in a hundred holds "600" or "602"
        // among its digits, and this assertion failed the API job of #474 for that reason alone.
        const { traceId: _traceId, ...withoutTrace } = response.body as Record<string, unknown>;
        expect(JSON.stringify(withoutTrace)).not.toMatch(/602|600/);
        expect(harness.tx['teachingRequirement']!['update']).not.toHaveBeenCalled();
      });
    });

    it('delade lektioner: a share removed under its förläggning is a 409 that names the förläggning flat in params, and no person', async () => {
      const BO = '55555555-5555-4555-8555-555555555555';
      // The post's row lock before its shares are replaced (lockPostForShares).
      givenStaffingWorld(harness.tx, world({ policy: { qualificationMode: 'OFF', overAllocationMode: 'OFF' } }), () =>
        Promise.resolve([{ id: REQUIREMENT_ID }]),
      );
      harness.tx['teachingRequirement']!['findUnique']!.mockResolvedValue({
        academicYearId: YEAR_ID,
        subjectId: SUBJECT_ID,
        studentGroupId: GROUP_ID,
        teacherId: KARIN,
        coTeacherId: null,
        lessonsPerWeek: 3,
        minutesPerLesson: 60,
        lessonLengths: [],
        recurrence: 'ALL_WEEKS',
        blockId: null,
        shares: [{ teacherId: BO, lessons: 1, minutes: 60 }],
      });
      harness.tx['teachingRequirement']!['update']!.mockResolvedValue({ id: REQUIREMENT_ID, schoolId: SCHOOL_ID, teacherId: KARIN });
      harness.tx['teachingRequirementPlacement']!['findMany']!.mockResolvedValue([
        {
          id: 'p-1',
          requirementId: REQUIREMENT_ID,
          teacherId: BO,
          dayOfWeek: 2,
          startTime: new Date('1970-01-01T10:00:00.000Z'),
          minutes: 60,
          recurrence: 'ODD_WEEKS',
        },
        {
          id: 'p-2',
          requirementId: REQUIREMENT_ID,
          teacherId: BO,
          dayOfWeek: 4,
          startTime: new Date('1970-01-01T10:00:00.000Z'),
          minutes: 60,
          recurrence: 'EVEN_WEEKS',
        },
      ]);

      const response = await request(http())
        .patch(`/api/v1/teaching-requirements/${REQUIREMENT_ID}`)
        .set('x-test-user', admin())
        .send({ shares: [] })
        .expect(409);

      expect(response.body).toMatchObject({
        code: 'REQUIREMENT_PLACEMENTS_DO_NOT_FIT',
        params: { reason: 'TEACHER', day: 2, start: '10:00', end: '11:00', weeks: 'ODD_WEEKS' },
      });
      expect(response.body.detail).toMatch(/^Förläggningen tisdag 10:00–11:00 måste ändras först\./);
      expect(JSON.stringify(response.body)).not.toContain(BO);
      expect(harness.tx['teachingRequirementPlacement']!['updateMany']).not.toHaveBeenCalled();
    });

    it('delade lektioner: a post that starts to share and leaves its lead fewer lessons than are placed is TEACHER_COUNT, not unstaffed (review of #298, MEDEL-3)', async () => {
      const BO = '55555555-5555-4555-8555-555555555555';
      givenStaffingWorld(harness.tx, world({ policy: { qualificationMode: 'OFF', overAllocationMode: 'OFF' } }), () =>
        Promise.resolve([{ id: REQUIREMENT_ID }]),
      );
      harness.tx['teachingRequirement']!['findUnique']!.mockResolvedValue({
        academicYearId: YEAR_ID,
        subjectId: SUBJECT_ID,
        studentGroupId: GROUP_ID,
        teacherId: KARIN,
        coTeacherId: null,
        lessonsPerWeek: 3,
        minutesPerLesson: 60,
        lessonLengths: [],
        recurrence: 'ALL_WEEKS',
        blockId: null,
        shares: [],
      });
      harness.tx['teachingRequirement']!['update']!.mockResolvedValue({ id: REQUIREMENT_ID, schoolId: SCHOOL_ID, teacherId: KARIN });
      // Karin's two placed lessons on a post that shares nothing: the rows name nobody, the post's teacher is theirs.
      harness.tx['teachingRequirementPlacement']!['findMany']!.mockResolvedValue([
        { id: 'p-1', requirementId: REQUIREMENT_ID, teacherId: null, dayOfWeek: 2, startTime: new Date('1970-01-01T10:00:00.000Z'), minutes: 60, recurrence: 'ALL_WEEKS' },
        { id: 'p-2', requirementId: REQUIREMENT_ID, teacherId: null, dayOfWeek: 4, startTime: new Date('1970-01-01T10:00:00.000Z'), minutes: 60, recurrence: 'ALL_WEEKS' },
      ]);

      // Bo is given two of the three: Karin keeps one for her two placed.
      const response = await request(http())
        .patch(`/api/v1/teaching-requirements/${REQUIREMENT_ID}`)
        .set('x-test-user', admin())
        .send({ shares: [{ teacherId: BO, lessons: 2, minutes: 60 }] })
        .expect(409);

      expect(response.body.code).toBe('REQUIREMENT_PLACEMENTS_DO_NOT_FIT');
      expect(response.body.params).toEqual({ reason: 'TEACHER_COUNT', day: 4, start: '10:00', end: '11:00', weeks: 'ALL_WEEKS', requirementId: REQUIREMENT_ID });
      expect(response.body.detail).toContain('välj en annan lärare');
      expect(response.body.detail).not.toContain('togs bort');
      expect(harness.tx['teachingRequirementPlacement']!['updateMany']).not.toHaveBeenCalled();
    });

    it('OFF: 201 with no warnings, and no post locked', async () => {
      const handle = givenStaffingWorld(
        harness.tx,
        world({ policy: { qualificationMode: 'OFF', overAllocationMode: 'OFF' } }),
      );

      const response = await create({ lessonsPerWeek: 10 }).expect(201);

      expect(response.body.warnings).toEqual([]);
      expect(handle.locked).toEqual([]);
      expect(harness.tx['teachingRequirement']!['create']).toHaveBeenCalledTimes(1);
    });
  });

  describe('tillgänglighet (availability constraints)', () => {
    it('creates a teacher constraint for a weekday', async () => {
      harness.tx['availabilityConstraint']!['create']!.mockResolvedValue({
        id: TYPE_ID,
      });

      await request(http())
        .post('/api/v1/availability-constraints')
        .set('x-test-user', admin())
        .send({
          resourceType: 'TEACHER',
          userId: STUDENT_ID,
          dayOfWeek: 5,
          startTime: '13:00',
          endTime: '16:00',
          type: 'UNAVAILABLE',
        })
        .expect(201);
    });

    it('rejects a weekday outside 1–7', async () => {
      await request(http())
        .post('/api/v1/availability-constraints')
        .set('x-test-user', admin())
        .send({
          resourceType: 'TEACHER',
          userId: STUDENT_ID,
          dayOfWeek: 0,
          startTime: '13:00',
          endTime: '16:00',
        })
        .expect(400);
    });

    it('rejects an unknown resource type', async () => {
      await request(http())
        .post('/api/v1/availability-constraints')
        .set('x-test-user', admin())
        .send({
          resourceType: 'CARETAKER',
          startTime: '13:00',
          endTime: '16:00',
        })
        .expect(400);
    });
  });

  describe('lunch och matsalens platser', () => {
    it('returns null before anyone has defined lunch', async () => {
      harness.tx['lunchSetting']!['findUnique']!.mockResolvedValue(null);

      const response = await request(http())
        .get('/api/v1/lunch-settings')
        .set('x-test-user', admin())
        .expect(200);

      // Not an invented default: the publish warning turns on being able to
      // tell "not decided yet" from "decided to be 11:00".
      expect(response.body).toEqual({});
    });

    it('saves the window, the break and the number of seats', async () => {
      // The two time columns are @db.Time, which Prisma reads as `Date`s at
      // 1970-01-01. `{ id }` alone could never come back from the database, and
      // a fixture that cannot occur is what let the endpoint ship those Dates
      // to a client asking for a clock.
      harness.tx['lunchSetting']!['upsert']!.mockResolvedValue({
        id: TYPE_ID,
        lunchStartTime: new Date('1970-01-01T11:00:00.000Z'),
        lunchEndTime: new Date('1970-01-01T13:00:00.000Z'),
      });

      const saved = await request(http())
        .put('/api/v1/lunch-settings')
        .set('x-test-user', admin())
        .send({
          lunchEnabled: true,
          lunchStartTime: '10:45',
          lunchEndTime: '12:30',
          lunchMinutes: 30,
          diningSeats: 180,
        })
        .expect(200);

      // Over the wire as a wall clock. While the row went out unserialised this
      // read "1970-01-01T11:00:00.000Z", the lunch card cut it to "1970-", and
      // <input type="time"> drew an empty box on every load.
      expect(saved.body).toMatchObject({
        lunchStartTime: '11:00',
        lunchEndTime: '13:00',
      });

      const args = harness.tx['lunchSetting']!['upsert']!.mock.calls[0]?.[0] as {
        where: { schoolId: string };
        create: { diningSeats: number };
      };
      expect(args.where.schoolId).toBe(SCHOOL_ID);
      expect(args.create.diningSeats).toBe(180);
    });

    it.each([
      // The solver grid is five minutes now, not fifteen: a 40-minute break and
      // a 10:50 start are both legal on it, and a school with 40-minute lessons
      // is why it moved. What is still refused is a time between slots.
      ['a break that is not a whole number of slots', { lunchMinutes: 37 }],
      ['a window ending after the school day', { lunchEndTime: '18:30' }],
      ['a start off the grid', { lunchStartTime: '10:52' }],
      ['a window too short for the break', { lunchEndTime: '11:00' }],
    ])('400s on %s, before it can be replayed on every run', async (_label, patch) => {
      // A saved setting is replayed on every generation, and the gateway throws
      // the engine's explanation away — so the only place these can still be
      // explained is the moment they are typed.
      await request(http())
        .put('/api/v1/lunch-settings')
        .set('x-test-user', admin())
        .send({
          lunchEnabled: true,
          lunchStartTime: '10:45',
          lunchEndTime: '12:30',
          lunchMinutes: 30,
          ...patch,
        })
        .expect(400);

      expect(harness.tx['lunchSetting']!['upsert']).not.toHaveBeenCalled();
    });

    it('400s a window carrying a second, which the table would answer with a 500', async () => {
      // The same defect as on teacher-work-rules, on the one other table whose
      // CHECK counts seconds. The DTO takes HH:MM:SS because that is what
      // PostgREST hands back, and assertFitsTheSolverGrid reads only hours and
      // minutes — so 11:00:30 to 11:30 measured as a whole thirty minutes, sat
      // on the grid, and went to the database, whose
      // LunchSettings_window_fits_break counts 1770 seconds against 1800 and
      // refuses it. That refusal is not a Prisma code this gateway maps, so the
      // admin got a 500 with no field named. The status code is the contract
      // here, not the sentence.
      await request(http())
        .put('/api/v1/lunch-settings')
        .set('x-test-user', admin())
        .send({
          lunchEnabled: true,
          lunchStartTime: '11:00:30',
          lunchEndTime: '11:30:00',
          lunchMinutes: 30,
        })
        .expect(400);

      expect(harness.tx['lunchSetting']!['upsert']).not.toHaveBeenCalled();
    });

    it('still takes the zero seconds PostgREST writes out', async () => {
      // Why the DTO admits HH:MM:SS at all. Refusing the second must not refuse
      // the round-trip it exists for.
      harness.tx['lunchSetting']!['upsert']!.mockResolvedValue({
        id: TYPE_ID,
        lunchStartTime: new Date('1970-01-01T10:45:00.000Z'),
        lunchEndTime: new Date('1970-01-01T12:30:00.000Z'),
      });

      await request(http())
        .put('/api/v1/lunch-settings')
        .set('x-test-user', admin())
        .send({
          lunchEnabled: true,
          lunchStartTime: '10:45:00',
          lunchEndTime: '12:30:00',
          lunchMinutes: 30,
        })
        .expect(200);
    });

    it('turns the pupils\' håltimmar on and off, and keeps it through a save that does not name it', async () => {
      // Elevernas håltimmar: the switch rides the same upsert as the rest of
      // the row. Named, it is written on both arms; left out, as by a
      // Skolregler tab from before it, it is written on neither.
      harness.tx['lunchSetting']!['upsert']!.mockResolvedValue({
        id: TYPE_ID,
        lunchStartTime: new Date('1970-01-01T10:45:00.000Z'),
        lunchEndTime: new Date('1970-01-01T12:30:00.000Z'),
        generatorKeepsPupilGapsDown: true,
      });
      const body = { lunchEnabled: true, lunchStartTime: '10:45', lunchEndTime: '12:30', lunchMinutes: 30 };

      const saved = await request(http())
        .put('/api/v1/lunch-settings')
        .set('x-test-user', admin())
        .send({ ...body, generatorKeepsPupilGapsDown: true })
        .expect(200);
      expect(saved.body).toMatchObject({ generatorKeepsPupilGapsDown: true });
      await request(http())
        .put('/api/v1/lunch-settings')
        .set('x-test-user', admin())
        .send({ ...body, generatorKeepsPupilGapsDown: false })
        .expect(200);
      await request(http()).put('/api/v1/lunch-settings').set('x-test-user', admin()).send(body).expect(200);

      const calls = harness.tx['lunchSetting']!['upsert']!.mock.calls.map(
        (call: unknown[]) => call[0] as { create: Record<string, unknown>; update: Record<string, unknown> },
      );
      expect(calls.map((call) => call.update['generatorKeepsPupilGapsDown'])).toEqual([true, false, undefined]);
      expect(calls.map((call) => call.create['generatorKeepsPupilGapsDown'])).toEqual([true, false, undefined]);
      expect(calls[2]!.update).not.toHaveProperty('generatorKeepsPupilGapsDown');
    });

    it('400s the pupils\' håltimmar switch sent as null or a string, before the NOT NULL column 500s', async () => {
      for (const value of [null, 'true']) {
        await request(http())
          .put('/api/v1/lunch-settings')
          .set('x-test-user', admin())
          .send({ lunchEnabled: true, lunchStartTime: '10:45', lunchEndTime: '12:30', lunchMinutes: 30, generatorKeepsPupilGapsDown: value })
          .expect(400);
      }
      expect(harness.tx['lunchSetting']!['upsert']).not.toHaveBeenCalled();
    });

    it('turns Bästa möjliga schema on and off, and keeps it through a save that does not name it', async () => {
      // The school's switch for the mode in which its own shaping rules may
      // give way: written on both arms when named, on neither when a Skolregler
      // tab from before it saves the row (withdrawing the consent a colleague
      // gave would strand every candidate with deviations on the page).
      harness.tx['lunchSetting']!['upsert']!.mockResolvedValue({
        id: TYPE_ID,
        lunchStartTime: new Date('1970-01-01T10:45:00.000Z'),
        lunchEndTime: new Date('1970-01-01T12:30:00.000Z'),
        generatorBestEffort: true,
      });
      const body = { lunchEnabled: true, lunchStartTime: '10:45', lunchEndTime: '12:30', lunchMinutes: 30 };

      const saved = await request(http())
        .put('/api/v1/lunch-settings')
        .set('x-test-user', admin())
        .send({ ...body, generatorBestEffort: true })
        .expect(200);
      expect(saved.body).toMatchObject({ generatorBestEffort: true });
      await request(http()).put('/api/v1/lunch-settings').set('x-test-user', admin()).send({ ...body, generatorBestEffort: false }).expect(200);
      await request(http()).put('/api/v1/lunch-settings').set('x-test-user', admin()).send(body).expect(200);

      const calls = harness.tx['lunchSetting']!['upsert']!.mock.calls.map(
        (call: unknown[]) => call[0] as { create: Record<string, unknown>; update: Record<string, unknown> },
      );
      expect(calls.map((call) => call.update['generatorBestEffort'])).toEqual([true, false, undefined]);
      expect(calls.map((call) => call.create['generatorBestEffort'])).toEqual([true, false, undefined]);
      expect(calls[2]!.update).not.toHaveProperty('generatorBestEffort');
    });

    it('400s the Bästa möjliga schema switch sent as null or a string', async () => {
      for (const value of [null, 'true', 1]) {
        await request(http())
          .put('/api/v1/lunch-settings')
          .set('x-test-user', admin())
          .send({ lunchEnabled: true, lunchStartTime: '10:45', lunchEndTime: '12:30', lunchMinutes: 30, generatorBestEffort: value })
          .expect(400);
      }
      expect(harness.tx['lunchSetting']!['upsert']).not.toHaveBeenCalled();
    });

    it('400s on a seat count sent as a string', async () => {
      // enableImplicitConversion is off, so "180" is not 180 anywhere.
      await request(http())
        .put('/api/v1/lunch-settings')
        .set('x-test-user', admin())
        .send({
          lunchEnabled: true,
          lunchStartTime: '10:45',
          lunchEndTime: '12:30',
          lunchMinutes: 30,
          diningSeats: '180',
        })
        .expect(400);
    });

    it('denies a teacher on both verbs', async () => {
      for (const send of [
        () => request(http()).get('/api/v1/lunch-settings'),
        () => request(http()).put('/api/v1/lunch-settings'),
      ]) {
        await send()
          .set('x-test-user', asUser({ role: 'TEACHER' as never }))
          .send({})
          .expect(403);
      }
    });
  });

  // The RBAC table at the bottom proves a teacher is turned away from the three
  // routes below, and that 403 comes from RolesGuard before any handler runs.
  // What follows is the admin getting through: the route resolving, the DTO
  // taking the body the page actually sends through the real ValidationPipe,
  // the school stamped by the service rather than the client, and @db.Time
  // leaving as a clock rather than a 1970 timestamp.

  describe('lunchsittningar (lunch servings)', () => {
    const SERVING_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    const storedServing = (overrides: Record<string, unknown> = {}) => ({
      id: SERVING_ID,
      schoolId: SCHOOL_ID,
      minGradeLevel: 4,
      maxGradeLevel: 6,
      dayOfWeek: null,
      startTime: wallClock('11:00'),
      endTime: wallClock('11:30'),
      seats: null,
      createdAt: new Date('2026-08-31T09:00:00.000Z'),
      updatedAt: new Date('2026-08-31T09:00:00.000Z'),
      ...overrides,
    });

    /** The stored sitting, found by its own id under update()'s lock and by nothing else. */
    const givenServing = (overrides: Record<string, unknown> = {}) =>
      givenLockedRows(
        { name: 'LunchServings', columns: Object.keys(storedServing()), lock: 'FOR UPDATE' },
        [storedServing(overrides)],
      );

    it('lists the flow as clock times, and only the fields the page reads', async () => {
      harness.tx['lunchServing']!['findMany']!.mockResolvedValue([storedServing()]);

      const response = await request(http())
        .get('/api/v1/lunch-servings')
        .set('x-test-user', admin())
        .expect(200);

      // The row carries @db.Time Dates and the school's id. Neither is what the
      // page reads, and the Dates are what the lunch-settings route once sent
      // to a client asking for a clock.
      expect(response.body).toEqual([
        {
          id: SERVING_ID,
          minGradeLevel: 4,
          maxGradeLevel: 6,
          dayOfWeek: null,
          startTime: '11:00',
          endTime: '11:30',
          seats: null,
        },
      ]);
    });

    it('creates the every-day sitting for the caller’s school, null day and seats included', async () => {
      harness.tx['lunchServing']!['create']!.mockResolvedValue(storedServing());

      // The page's body (admin/lunch-servings/page.tsx): an empty seats field is
      // sent as null, the hall's own limit, and "every day" as dayOfWeek: null.
      const response = await request(http())
        .post('/api/v1/lunch-servings')
        .set('x-test-user', admin())
        .send({
          minGradeLevel: 4,
          maxGradeLevel: 6,
          dayOfWeek: null,
          startTime: '11:00',
          endTime: '11:30',
          seats: null,
        })
        .expect(201);

      expect(response.body).toMatchObject({ id: SERVING_ID, startTime: '11:00', endTime: '11:30' });
      const args = harness.tx['lunchServing']!['create']!.mock.calls[0]?.[0] as {
        data: { schoolId: string; dayOfWeek: number | null; seats: number | null };
      };
      expect(args.data).toMatchObject({ schoolId: SCHOOL_ID, dayOfWeek: null, seats: null });
    });

    it('400s a sitting with no chairs, before it reaches the database', async () => {
      await request(http())
        .post('/api/v1/lunch-servings')
        .set('x-test-user', admin())
        .send({ minGradeLevel: 4, maxGradeLevel: 6, startTime: '11:00', endTime: '11:30', seats: 0 })
        .expect(400);

      expect(harness.tx['lunchServing']!['create']).not.toHaveBeenCalled();
    });

    it('checks a PATCH against the stored window, not the payload alone', async () => {
      // Sent alone, 10:30 is a valid time. Against the stored 11:00 it is a
      // sitting that ends before it begins.
      givenServing();

      await request(http())
        .patch(`/api/v1/lunch-servings/${SERVING_ID}`)
        .set('x-test-user', admin())
        .send({ endTime: '10:30' })
        .expect(400);

      expect(harness.tx['lunchServing']!['update']).not.toHaveBeenCalled();
    });

    it('writes only the fields a PATCH names', async () => {
      givenServing();
      harness.tx['lunchServing']!['update']!.mockResolvedValue(storedServing({ seats: 60 }));

      const response = await request(http())
        .patch(`/api/v1/lunch-servings/${SERVING_ID}`)
        .set('x-test-user', admin())
        .send({ seats: 60 })
        .expect(200);

      expect(response.body).toMatchObject({ seats: 60, startTime: '11:00' });
      expect(harness.tx['lunchServing']!['update']).toHaveBeenCalledWith({
        where: { id: SERVING_ID },
        data: { seats: 60 },
      });
    });

    it('deletes with 204 and no body', async () => {
      harness.tx['lunchServing']!['delete']!.mockResolvedValue(storedServing());

      const response = await request(http())
        .delete(`/api/v1/lunch-servings/${SERVING_ID}`)
        .set('x-test-user', admin())
        .expect(204);

      expect(response.body).toEqual({});
      expect(harness.tx['lunchServing']!['delete']).toHaveBeenCalledWith({
        where: { id: SERVING_ID },
      });
    });

    it('400s on an id that is not a v4 uuid, before touching the table', async () => {
      // update() reads the row under a lock, so that read is what the pipe has
      // to stop; findUnique is not called on this path at all.
      const queryRaw = givenServing();

      await request(http())
        .patch('/api/v1/lunch-servings/not-a-uuid')
        .set('x-test-user', admin())
        .send({ seats: 60 })
        .expect(400);

      expect(queryRaw).not.toHaveBeenCalled();
    });

    it('404s on a sitting RLS hides, rather than a 500', async () => {
      harness.tx['lunchServing']!['delete']!.mockRejectedValueOnce(notFound());

      await request(http())
        .delete(`/api/v1/lunch-servings/${SERVING_ID}`)
        .set('x-test-user', admin())
        .expect(404);
    });
  });

  describe('raster', () => {
    const RAST_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

    /**
     * What the admin page sends, for a create and an edit alike: its submit
     * builds one object from the whole form (admin/rasts/page.tsx), and its
     * "every day" option is `dayOfWeek: null`.
     */
    const PAGE_BODY = {
      name: 'Förmiddagsrast',
      minGradeLevel: 4,
      maxGradeLevel: 6,
      dayOfWeek: null,
      startTime: '09:40',
      endTime: '10:00',
      requiresLessonBefore: false,
    };

    const storedRast = (overrides: Record<string, unknown> = {}) => ({
      id: RAST_ID,
      schoolId: SCHOOL_ID,
      name: 'Förmiddagsrast',
      minGradeLevel: 4,
      maxGradeLevel: 6,
      dayOfWeek: null,
      startTime: wallClock('09:40'),
      endTime: wallClock('10:00'),
      requiresLessonBefore: false,
      createdAt: new Date('2026-09-05T09:00:00.000Z'),
      updatedAt: new Date('2026-09-05T09:00:00.000Z'),
      ...overrides,
    });

    /** The stored rast, found by its own id under update()'s lock and by nothing else. */
    const givenRast = (overrides: Record<string, unknown> = {}) =>
      givenLockedRows(
        { name: 'Rasts', columns: Object.keys(storedRast()), lock: 'FOR UPDATE' },
        [storedRast(overrides)],
      );

    it('lists them as clock times, with whether a lesson must come first', async () => {
      harness.tx['rast']!['findMany']!.mockResolvedValue([storedRast()]);

      const response = await request(http())
        .get('/api/v1/rasts')
        .set('x-test-user', admin())
        .expect(200);

      expect(response.body).toEqual([
        {
          id: RAST_ID,
          name: 'Förmiddagsrast',
          minGradeLevel: 4,
          maxGradeLevel: 6,
          dayOfWeek: null,
          startTime: '09:40',
          endTime: '10:00',
          requiresLessonBefore: false,
        },
      ]);
    });

    it('creates the every-day rast the page sends, for the caller’s school and with its rule', async () => {
      // The rule is sent switched on: the page's default is false, and so is
      // the service's, so a flag that never reached the row would pass unseen.
      harness.tx['rast']!['create']!.mockResolvedValue(storedRast({ requiresLessonBefore: true }));

      const response = await request(http())
        .post('/api/v1/rasts')
        .set('x-test-user', admin())
        .send({ ...PAGE_BODY, requiresLessonBefore: true })
        .expect(201);

      expect(response.body).toMatchObject({
        id: RAST_ID,
        startTime: '09:40',
        endTime: '10:00',
        requiresLessonBefore: true,
      });
      const args = harness.tx['rast']!['create']!.mock.calls[0]?.[0] as {
        data: { schoolId: string; dayOfWeek: number | null; requiresLessonBefore: boolean };
      };
      expect(args.data).toMatchObject({
        schoolId: SCHOOL_ID,
        dayOfWeek: null,
        requiresLessonBefore: true,
      });
    });

    it('400s the lesson-before rule sent as the string "true"', async () => {
      // enableImplicitConversion is off, so "true" is not true anywhere. Refused
      // here it is a 400 the form can show, not a type error from the database.
      await request(http())
        .post('/api/v1/rasts')
        .set('x-test-user', admin())
        .send({ ...PAGE_BODY, requiresLessonBefore: 'true' })
        .expect(400);

      expect(harness.tx['rast']!['create']).not.toHaveBeenCalled();
    });

    it('takes the whole form back as an edit, not only the field that changed', async () => {
      givenRast();
      harness.tx['rast']!['update']!.mockResolvedValue(
        storedRast({ dayOfWeek: 5, requiresLessonBefore: true }),
      );

      const response = await request(http())
        .patch(`/api/v1/rasts/${RAST_ID}`)
        .set('x-test-user', admin())
        .send({ ...PAGE_BODY, dayOfWeek: 5, requiresLessonBefore: true })
        .expect(200);

      expect(response.body).toMatchObject({
        id: RAST_ID,
        dayOfWeek: 5,
        startTime: '09:40',
        requiresLessonBefore: true,
      });
      expect(harness.tx['rast']!['update']).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: RAST_ID },
          data: expect.objectContaining({ dayOfWeek: 5, requiresLessonBefore: true }),
        }),
      );
    });

    it('deletes with 204 and no body', async () => {
      harness.tx['rast']!['delete']!.mockResolvedValue(storedRast());

      const response = await request(http())
        .delete(`/api/v1/rasts/${RAST_ID}`)
        .set('x-test-user', admin())
        .expect(204);

      expect(response.body).toEqual({});
      expect(harness.tx['rast']!['delete']).toHaveBeenCalledWith({ where: { id: RAST_ID } });
    });

    it('400s on an id that is not a v4 uuid, before touching the table', async () => {
      await request(http())
        .delete('/api/v1/rasts/1')
        .set('x-test-user', admin())
        .expect(400);

      expect(harness.tx['rast']!['delete']).not.toHaveBeenCalled();
    });

    it('404s on a rast RLS hides, rather than a 500', async () => {
      harness.tx['rast']!['delete']!.mockRejectedValueOnce(notFound());

      await request(http())
        .delete(`/api/v1/rasts/${RAST_ID}`)
        .set('x-test-user', admin())
        .expect(404);
    });
  });

  describe('en lunch lagd för hand (lunch sittings)', () => {
    const SITTING_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

    /** What the grid sends when the school clicks a meal onto a day (admin/timetable/page.tsx). */
    const PLACE_BODY = {
      academicYearId: YEAR_ID,
      studentGroupId: GROUP_ID,
      dayOfWeek: 2,
      startTime: '13:00',
    };

    const storedSitting = (overrides: Record<string, unknown> = {}) => ({
      id: SITTING_ID,
      schoolId: SCHOOL_ID,
      academicYearId: YEAR_ID,
      studentGroupId: GROUP_ID,
      dayOfWeek: 2,
      startTime: wallClock('13:00'),
      endTime: wallClock('13:30'),
      headcount: 24,
      isGenerated: false,
      startDate: null,
      endDate: null,
      createdAt: new Date('2026-09-11T09:00:00.000Z'),
      updatedAt: new Date('2026-09-11T09:00:00.000Z'),
      ...overrides,
    });

    // Lunch on and thirty minutes long, and GROUP_ID a class of YEAR_ID with 24
    // pupils at home in it: what every placement reads before it writes.
    beforeEach(() => {
      harness.tx['lunchSetting']!['findUnique']!.mockResolvedValue({
        lunchEnabled: true,
        lunchMinutes: 30,
      });
      // The class check is asked of the year, with the class as a relation filter.
      harness.tx['academicYear']!['findFirst']!.mockResolvedValue({ isActive: true, predecessorId: null });
      harness.tx['user']!['count']!.mockResolvedValue(24);
    });

    // clearAllMocks keeps a stubbed value, so these would otherwise answer for
    // every describe below this one.
    afterEach(() => {
      harness.tx['lunchSetting']!['findUnique']!.mockReset();
      harness.tx['academicYear']!['findFirst']!.mockReset();
      harness.tx['user']!['count']!.mockReset();
    });

    it('places the meal the grid sends as the school’s, as long as lunch is', async () => {
      // The class has no meal that day (the placing reads before it writes), so it is created.
      harness.tx['lunchSitting']!['findMany']!.mockResolvedValue([]);
      harness.tx['lunchSitting']!['create']!.mockResolvedValue(storedSitting());

      const response = await request(http())
        .post('/api/v1/lunch-sittings')
        .set('x-test-user', admin())
        .send(PLACE_BODY)
        .expect(201);

      expect(response.body).toEqual({
        id: SITTING_ID,
        studentGroupId: GROUP_ID,
        dayOfWeek: 2,
        startTime: '13:00',
        endTime: '13:30',
        headcount: 24,
        isGenerated: false,
        startDate: null,
        endDate: null,
      });
      // The end is the school's one lunch length after the start, the tenant
      // comes from the principal, and false is what makes the next run keep
      // the meal and send it back as a pin.
      const args = harness.tx['lunchSitting']!['create']!.mock.calls[0]?.[0] as {
        data: { schoolId: string; endTime: Date; headcount: number; isGenerated: boolean };
      };
      expect(args.data).toMatchObject({
        schoolId: SCHOOL_ID,
        endTime: wallClock('13:30'),
        headcount: 24,
        isGenerated: false,
      });
    });

    it('400s a body that names its own end, before anything is read', async () => {
      // Only the start: the length is the school's lunchMinutes, and an end in
      // the body would be a second answer to how long lunch is — one a meal
      // placed by hand would go on giving after the setting changed.
      await request(http())
        .post('/api/v1/lunch-sittings')
        .set('x-test-user', admin())
        .send({ ...PLACE_BODY, endTime: '13:45' })
        .expect(400);

      expect(harness.tx['lunchSetting']!['findUnique']).not.toHaveBeenCalled();
      expect(harness.tx['lunchSitting']!['create']).not.toHaveBeenCalled();
      expect(harness.tx['lunchSitting']!['update']).not.toHaveBeenCalled();
    });

    it('moves the solver’s meal as a drag sends it: pinned, a lunch long, in place of that day’s', async () => {
      harness.tx['lunchSitting']!['findUnique']!.mockResolvedValue(
        storedSitting({ isGenerated: true }),
      );
      harness.tx['lunchSitting']!['deleteMany']!.mockResolvedValue({ count: 1 });
      harness.tx['lunchSitting']!['update']!.mockResolvedValue(
        storedSitting({ dayOfWeek: 3, startTime: wallClock('13:15'), endTime: wallClock('13:45') }),
      );

      // A drag names both the day and the start (moveLunch in the grid).
      const response = await request(http())
        .patch(`/api/v1/lunch-sittings/${SITTING_ID}`)
        .set('x-test-user', admin())
        .send({ dayOfWeek: 3, startTime: '13:15' })
        .expect(200);

      expect(response.body).toMatchObject({
        dayOfWeek: 3,
        startTime: '13:15',
        endTime: '13:45',
        isGenerated: false,
      });
      // A class has one meal on a date, so Wednesday's meal makes way for the one
      // dragged onto it rather than failing on the exclusion constraint.
      expect(harness.tx['lunchSitting']!['deleteMany']).toHaveBeenCalledWith({
        where: { academicYearId: YEAR_ID, studentGroupId: GROUP_ID, dayOfWeek: 3 },
      });
      expect(harness.tx['lunchSitting']!['update']).toHaveBeenCalledWith({
        where: { id: SITTING_ID },
        data: {
          dayOfWeek: 3,
          startTime: wallClock('13:15'),
          endTime: wallClock('13:45'),
          isGenerated: false,
        },
      });
    });

    it('removes a meal placed by hand with 204 and no body', async () => {
      harness.tx['lunchSitting']!['findUnique']!.mockResolvedValue(storedSitting());

      const response = await request(http())
        .delete(`/api/v1/lunch-sittings/${SITTING_ID}`)
        .set('x-test-user', admin())
        .expect(204);

      expect(response.body).toEqual({});
      expect(harness.tx['lunchSitting']!['delete']).toHaveBeenCalledWith({
        where: { id: SITTING_ID },
      });
    });

    it('refuses to remove the solver’s meal, which would leave the day with none', async () => {
      harness.tx['lunchSitting']!['findUnique']!.mockResolvedValue(
        storedSitting({ isGenerated: true }),
      );

      await request(http())
        .delete(`/api/v1/lunch-sittings/${SITTING_ID}`)
        .set('x-test-user', admin())
        .expect(400);

      expect(harness.tx['lunchSitting']!['delete']).not.toHaveBeenCalled();
    });

    it('400s on an id that is not a v4 uuid, before touching the table', async () => {
      await request(http())
        .patch('/api/v1/lunch-sittings/not-a-uuid')
        .set('x-test-user', admin())
        .send({ dayOfWeek: 3 })
        .expect(400);

      expect(harness.tx['lunchSitting']!['findUnique']).not.toHaveBeenCalled();
    });

    it('404s on a meal RLS hides, rather than a 500', async () => {
      // Under RLS another school's row reads as no row at all.
      harness.tx['lunchSitting']!['findUnique']!.mockResolvedValue(null);

      await request(http())
        .delete(`/api/v1/lunch-sittings/${SITTING_ID}`)
        .set('x-test-user', admin())
        .expect(404);

      expect(harness.tx['lunchSitting']!['delete']).not.toHaveBeenCalled();
    });
  });

  describe('låsta tider för en årskurs', () => {
    it('creates a year-range lock that names no resource', async () => {
      harness.tx['availabilityConstraint']!['create']!.mockResolvedValue({
        id: TYPE_ID,
      });

      await request(http())
        .post('/api/v1/availability-constraints')
        .set('x-test-user', admin())
        .send({
          resourceType: 'GRADE_LEVEL',
          minGradeLevel: 4,
          maxGradeLevel: 6,
          dayOfWeek: 3,
          startTime: '11:30',
          endTime: '12:00',
          reason: 'Lunch',
        })
        .expect(201);

      const args = harness.tx['availabilityConstraint']!['create']!.mock
        .calls[0]?.[0] as { data: { minGradeLevel: number; userId: null } };
      expect(args.data).toMatchObject({ minGradeLevel: 4, userId: null });
    });

    it('400s a year-range lock with no bounds', async () => {
      await request(http())
        .post('/api/v1/availability-constraints')
        .set('x-test-user', admin())
        .send({
          resourceType: 'GRADE_LEVEL',
          dayOfWeek: 3,
          startTime: '11:30',
          endTime: '12:00',
        })
        .expect(400);
    });

    it('400s a year outside the Swedish 0-12 range', async () => {
      await request(http())
        .post('/api/v1/availability-constraints')
        .set('x-test-user', admin())
        .send({
          resourceType: 'GRADE_LEVEL',
          minGradeLevel: 13,
          dayOfWeek: 3,
          startTime: '11:30',
          endTime: '12:00',
        })
        .expect(400);
    });

    it('400s a year-range lock that also names a group', async () => {
      await request(http())
        .post('/api/v1/availability-constraints')
        .set('x-test-user', admin())
        .send({
          resourceType: 'GRADE_LEVEL',
          minGradeLevel: 4,
          studentGroupId: GROUP_ID,
          dayOfWeek: 3,
          startTime: '11:30',
          endTime: '12:00',
        })
        .expect(400);
    });
  });

  describe('lärarnas arbetstid', () => {
    /*
     * The one resource in this module a TEACHER may write, so the round trip is
     * what covers it: an RBAC row stops at the guard and proves nothing about the
     * handler, and the ownership rule lives in the handler.
     */
    const TEACHER_ID = '22222222-2222-4222-8222-222222222222';
    const COLLEAGUE_ID = '77777777-7777-4777-8777-777777777777';
    const teacher = () => asUser({ role: 'TEACHER' as never });

    const storedRule = (userId: string) => ({
      id: '10101010-1010-4010-8010-101010101010',
      schoolId: SCHOOL_ID,
      userId,
      lunchMinutes: 30,
      lunchStartTime: wallClock('10:30'),
      lunchEndTime: wallClock('13:30'),
      minDailyRestMinutes: 660,
      maxTeachingMinutesPerDay: null as number | null,
      preferredFreeDayOfWeek: null as number | null,
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
      updatedAt: new Date('2026-09-01T00:00:00.000Z'),
    });

    beforeEach(() => {
      // Whose rule may exist is a question about Users.role, asked inside the
      // writing transaction because a CHECK cannot read another table.
      harness.tx['user']!['findUnique']!.mockResolvedValue({ role: 'TEACHER' });
    });

    it('an admin writes any teacher’s row, and gets clocks back', async () => {
      harness.tx['teacherWorkRule']!['upsert']!.mockResolvedValue(
        storedRule(COLLEAGUE_ID),
      );

      const response = await request(http())
        .put(`/api/v1/teacher-work-rules/${COLLEAGUE_ID}`)
        .set('x-test-user', admin())
        .send({
          lunchMinutes: 30,
          lunchStartTime: '10:30',
          lunchEndTime: '13:30',
          minDailyRestMinutes: 660,
        })
        .expect(200);

      // A timestamp here is what emptied the lunch card's time inputs; the form
      // reads these into <input type="time">.
      expect(response.body).toMatchObject({
        userId: COLLEAGUE_ID,
        lunchStartTime: '10:30',
        lunchEndTime: '13:30',
        minDailyRestMinutes: 660,
      });
      expect(JSON.stringify(response.body)).not.toContain('1970');
    });

    it('a teacher writes their own', async () => {
      harness.tx['teacherWorkRule']!['upsert']!.mockResolvedValue(
        storedRule(TEACHER_ID),
      );

      await request(http())
        .put(`/api/v1/teacher-work-rules/${TEACHER_ID}`)
        .set('x-test-user', teacher())
        .send({ minDailyRestMinutes: 660 })
        .expect(200);
    });

    it('403s a teacher writing a colleague’s, without touching the table', async () => {
      await request(http())
        .put(`/api/v1/teacher-work-rules/${COLLEAGUE_ID}`)
        .set('x-test-user', teacher())
        .send({ minDailyRestMinutes: 660 })
        .expect(403);

      expect(harness.tx['teacherWorkRule']!['upsert']).not.toHaveBeenCalled();
    });

    it('403s a teacher deleting a colleague’s', async () => {
      await request(http())
        .delete(`/api/v1/teacher-work-rules/${COLLEAGUE_ID}`)
        .set('x-test-user', teacher())
        .expect(403);

      expect(harness.tx['teacherWorkRule']!['delete']).not.toHaveBeenCalled();
    });

    it('204s a delete of one’s own row', async () => {
      // A teacher's delete names the condition the trigger holds it to: a
      // row with no cap and no wish (20261123090000), which this one is.
      harness.tx['teacherWorkRule']!['deleteMany']!.mockResolvedValue({ count: 1 });

      await request(http())
        .delete(`/api/v1/teacher-work-rules/${TEACHER_ID}`)
        .set('x-test-user', teacher())
        .expect(204);

      expect(harness.tx['teacherWorkRule']!['deleteMany']).toHaveBeenCalledWith({
        where: { userId: TEACHER_ID, maxTeachingMinutesPerDay: null, preferredFreeDayOfWeek: null },
      });
      expect(harness.tx['teacherWorkRule']!['update']).not.toHaveBeenCalled();
    });

    describe('lärarens dag: the daily cap and the wished free day (20261123090000)', () => {
      it('an admin sets a colleague’s cap and wish, gets them back, and every reader lists them', async () => {
        const stored = { ...storedRule(COLLEAGUE_ID), maxTeachingMinutesPerDay: 270, preferredFreeDayOfWeek: 5 };
        harness.tx['teacherWorkRule']!['upsert']!.mockResolvedValue(stored);

        const response = await request(http())
          .put(`/api/v1/teacher-work-rules/${COLLEAGUE_ID}`)
          .set('x-test-user', admin())
          .send({
            lunchMinutes: 30,
            lunchStartTime: '10:30',
            lunchEndTime: '13:30',
            minDailyRestMinutes: 660,
            maxTeachingMinutesPerDay: 270,
            preferredFreeDayOfWeek: 5,
          })
          .expect(200);

        expect(response.body).toMatchObject({ maxTeachingMinutesPerDay: 270, preferredFreeDayOfWeek: 5 });
        expect(harness.tx['teacherWorkRule']!['upsert']).toHaveBeenCalledWith(
          expect.objectContaining({
            create: expect.objectContaining({ maxTeachingMinutesPerDay: 270, preferredFreeDayOfWeek: 5 }),
            update: expect.objectContaining({ maxTeachingMinutesPerDay: 270, preferredFreeDayOfWeek: 5 }),
          }),
        );

        harness.tx['teacherWorkRule']!['findMany']!.mockResolvedValue([stored]);
        const list = await request(http()).get('/api/v1/teacher-work-rules').set('x-test-user', teacher()).expect(200);
        expect(list.body).toEqual([expect.objectContaining({ maxTeachingMinutesPerDay: 270, preferredFreeDayOfWeek: 5 })]);
      });

      it('keeps the cap when an admin’s lunch save leaves it out', async () => {
        harness.tx['teacherWorkRule']!['upsert']!.mockResolvedValue({ ...storedRule(COLLEAGUE_ID), maxTeachingMinutesPerDay: 270 });

        await request(http())
          .put(`/api/v1/teacher-work-rules/${COLLEAGUE_ID}`)
          .set('x-test-user', admin())
          .send({ minDailyRestMinutes: 660 })
          .expect(200);

        const [{ update }] = harness.tx['teacherWorkRule']!['upsert']!.mock.calls[0] as [{ update: Record<string, unknown> }];
        expect('maxTeachingMinutesPerDay' in update).toBe(false);
        expect('preferredFreeDayOfWeek' in update).toBe(false);
      });

      it('403s a teacher raising their own cap, saying who sets it, without writing', async () => {
        harness.tx['teacherWorkRule']!['findUnique']!.mockResolvedValue({ maxTeachingMinutesPerDay: 270, preferredFreeDayOfWeek: null });

        const response = await request(http())
          .put(`/api/v1/teacher-work-rules/${TEACHER_ID}`)
          .set('x-test-user', teacher())
          .send({ minDailyRestMinutes: 660, maxTeachingMinutesPerDay: 300 })
          .expect(403);

        expect(response.body.code).toBe('WORK_RULE_DAY_IS_PLANNED');
        expect(response.body.detail).toBe('Dagstaket och den önskade lediga dagen sätts av en administratör som planerar.');
        expect(harness.tx['teacherWorkRule']!['upsert']).not.toHaveBeenCalled();
      });

      it('lets a teacher save their lunch restating the cap, and writes the lunch alone', async () => {
        harness.tx['teacherWorkRule']!['findUnique']!.mockResolvedValue({ maxTeachingMinutesPerDay: 270, preferredFreeDayOfWeek: null });
        harness.tx['teacherWorkRule']!['upsert']!.mockResolvedValue({ ...storedRule(TEACHER_ID), maxTeachingMinutesPerDay: 270 });

        const response = await request(http())
          .put(`/api/v1/teacher-work-rules/${TEACHER_ID}`)
          .set('x-test-user', teacher())
          .send({ minDailyRestMinutes: 600, maxTeachingMinutesPerDay: 270, preferredFreeDayOfWeek: null })
          .expect(200);

        expect(response.body.maxTeachingMinutesPerDay).toBe(270);
        const [{ create, update }] = harness.tx['teacherWorkRule']!['upsert']!.mock.calls[0] as [
          { create: Record<string, unknown>; update: Record<string, unknown> },
        ];
        for (const data of [create, update]) {
          expect(Object.keys(data).filter((key) => key === 'maxTeachingMinutesPerDay' || key === 'preferredFreeDayOfWeek')).toEqual([]);
        }
      });

      it('a teacher’s delete of their own row keeps the cap: their lunch and rest go, the row stays', async () => {
        harness.tx['teacherWorkRule']!['deleteMany']!.mockResolvedValue({ count: 0 });
        harness.tx['teacherWorkRule']!['update']!.mockResolvedValue({ ...storedRule(TEACHER_ID), maxTeachingMinutesPerDay: 270 });

        await request(http())
          .delete(`/api/v1/teacher-work-rules/${TEACHER_ID}`)
          .set('x-test-user', teacher())
          .expect(204);

        expect(harness.tx['teacherWorkRule']!['update']).toHaveBeenCalledWith({
          where: { userId: TEACHER_ID },
          data: { lunchMinutes: null, lunchStartTime: null, lunchEndTime: null, minDailyRestMinutes: null },
        });
        expect(harness.tx['teacherWorkRule']!['delete']).not.toHaveBeenCalled();
      });

      /*
       * A web from before the two fields reads a row holding only a cap as
       * "Ingen arbetstidsregel" and sends a bare DELETE when its four fields
       * are empty. So a bare DELETE keeps the cap and the wish whoever sends
       * it, and only `?includeDay=true` — which the web of this release
       * sends, its form holding both — lets a planner delete the row whole.
       */
      const planner = () => asUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false } as never);

      it('a planner’s bare delete keeps the cap a colleague set: the lunch and rest go, the row stays', async () => {
        harness.tx['teacherWorkRule']!['deleteMany']!.mockResolvedValue({ count: 0 });
        harness.tx['teacherWorkRule']!['update']!.mockResolvedValue({ ...storedRule(COLLEAGUE_ID), maxTeachingMinutesPerDay: 270 });

        await request(http())
          .delete(`/api/v1/teacher-work-rules/${COLLEAGUE_ID}`)
          .set('x-test-user', planner())
          .expect(204);

        expect(harness.tx['teacherWorkRule']!['deleteMany']).toHaveBeenCalledWith({
          where: { userId: COLLEAGUE_ID, maxTeachingMinutesPerDay: null, preferredFreeDayOfWeek: null },
        });
        expect(harness.tx['teacherWorkRule']!['update']).toHaveBeenCalledWith({
          where: { userId: COLLEAGUE_ID },
          data: { lunchMinutes: null, lunchStartTime: null, lunchEndTime: null, minDailyRestMinutes: null },
        });
        expect(harness.tx['teacherWorkRule']!['delete']).not.toHaveBeenCalled();
      });

      it('and so does one that says includeDay=false', async () => {
        harness.tx['teacherWorkRule']!['deleteMany']!.mockResolvedValue({ count: 1 });

        await request(http())
          .delete(`/api/v1/teacher-work-rules/${COLLEAGUE_ID}?includeDay=false`)
          .set('x-test-user', admin())
          .expect(204);

        expect(harness.tx['teacherWorkRule']!['delete']).not.toHaveBeenCalled();
        expect(harness.tx['teacherWorkRule']!['update']).not.toHaveBeenCalled();
      });

      it('a planner’s delete with includeDay=true deletes the row, cap and wish with it', async () => {
        await request(http())
          .delete(`/api/v1/teacher-work-rules/${COLLEAGUE_ID}?includeDay=true`)
          .set('x-test-user', planner())
          .expect(204);

        expect(harness.tx['teacherWorkRule']!['delete']).toHaveBeenCalledWith({ where: { userId: COLLEAGUE_ID } });
        expect(harness.tx['teacherWorkRule']!['deleteMany']).not.toHaveBeenCalled();
      });

      it('a teacher’s delete with includeDay=true still keeps the cap: not refused, not obeyed', async () => {
        harness.tx['teacherWorkRule']!['deleteMany']!.mockResolvedValue({ count: 0 });
        harness.tx['teacherWorkRule']!['update']!.mockResolvedValue({ ...storedRule(TEACHER_ID), maxTeachingMinutesPerDay: 270 });

        await request(http())
          .delete(`/api/v1/teacher-work-rules/${TEACHER_ID}?includeDay=true`)
          .set('x-test-user', teacher())
          .expect(204);

        expect(harness.tx['teacherWorkRule']!['delete']).not.toHaveBeenCalled();
        expect(harness.tx['teacherWorkRule']!['update']).toHaveBeenCalledWith({
          where: { userId: TEACHER_ID },
          data: { lunchMinutes: null, lunchStartTime: null, lunchEndTime: null, minDailyRestMinutes: null },
        });
      });

      it('400s an includeDay that is not a flag, and a query key it does not know, before the table', async () => {
        for (const query of ['includeDay=yes', 'includeDay=1', 'everything=true']) {
          await request(http())
            .delete(`/api/v1/teacher-work-rules/${COLLEAGUE_ID}?${query}`)
            .set('x-test-user', admin())
            .expect(400);
        }
        expect(harness.tx['teacherWorkRule']!['delete']).not.toHaveBeenCalled();
        expect(harness.tx['teacherWorkRule']!['deleteMany']).not.toHaveBeenCalled();
      });

      it('400s a cap off the grid and a weekday that is none, before the table', async () => {
        for (const body of [{ maxTeachingMinutesPerDay: 272 }, { maxTeachingMinutesPerDay: 25 }, { preferredFreeDayOfWeek: 8 }]) {
          await request(http())
            .put(`/api/v1/teacher-work-rules/${COLLEAGUE_ID}`)
            .set('x-test-user', admin())
            .send(body)
            .expect(400);
        }
        expect(harness.tx['teacherWorkRule']!['upsert']).not.toHaveBeenCalled();
      });
    });

    it('400s half a lunch rule', async () => {
      // A length with no window is a lunch the solver may place at 07:00. The
      // table refuses it too; this is the route saying which field is missing.
      await request(http())
        .put(`/api/v1/teacher-work-rules/${TEACHER_ID}`)
        .set('x-test-user', admin())
        .send({ lunchMinutes: 30 })
        .expect(400);
    });

    it('400s a length off the solver grid', async () => {
      await request(http())
        .put(`/api/v1/teacher-work-rules/${TEACHER_ID}`)
        .set('x-test-user', admin())
        .send({ lunchMinutes: 7, lunchStartTime: '10:30', lunchEndTime: '13:30' })
        .expect(400);
    });

    it('400s a window carrying a second, which the table would answer with a 500', async () => {
      // The DTO takes HH:MM:SS, because that is what PostgREST hands back, and
      // the service's width check reads only hours and minutes — so 10:30:30 to
      // 11:00 measured as a whole thirty minutes and went to the database, whose
      // CHECK counts seconds and refused it. That refusal is not a Prisma code
      // this gateway maps, so the admin got a 500 with no field named. The
      // status code is the contract here, not the sentence.
      await request(http())
        .put(`/api/v1/teacher-work-rules/${TEACHER_ID}`)
        .set('x-test-user', admin())
        .send({
          lunchMinutes: 30,
          lunchStartTime: '10:30:30',
          lunchEndTime: '11:00:00',
        })
        .expect(400);
    });

    it('400s a path that is not a uuid, before any of that', async () => {
      await request(http())
        .put('/api/v1/teacher-work-rules/anna')
        .set('x-test-user', admin())
        .send({ minDailyRestMinutes: 660 })
        .expect(400);
    });

    it('lists the school’s rules for a teacher too', async () => {
      // A refused week names the rule row that did not fit, and a teacher who
      // cannot open it meets a refusal with no visible cause.
      harness.tx['teacherWorkRule']!['findMany']!.mockResolvedValue([
        storedRule(COLLEAGUE_ID),
      ]);

      const response = await request(http())
        .get('/api/v1/teacher-work-rules')
        .set('x-test-user', teacher())
        .expect(200);

      expect(response.body).toHaveLength(1);
    });

    it('404s a write against a row RLS hides', async () => {
      harness.tx['user']!['findUnique']!.mockResolvedValue(null);

      await request(http())
        .put(`/api/v1/teacher-work-rules/${COLLEAGUE_ID}`)
        .set('x-test-user', admin())
        .send({ minDailyRestMinutes: 660 })
        .expect(404);
    });
  });

  describe('nationella timplanen och ämneskopplingen', () => {
    /*
     * Two things the subjects form could not say before: which cell of the
     * statute a school subject feeds, and whether it is undervisning at all.
     * The create round trip is what covers the handler — the known-code lookup
     * and the Swedish refusal both live there, and the DTO alone cannot know a
     * code from a typo.
     */
    const NATIONAL_SUBJECT_ID = 'abababab-abab-4bab-8bab-abababababab';
    const teacher = () => asUser({ role: 'TEACHER' as never });
    const student = () => asUser({ role: 'STUDENT' as never });

    const storedSubject = (nationalCode: string | null, countsTowardTimplan = true) => ({
      id: NATIONAL_SUBJECT_ID,
      schoolId: SCHOOL_ID,
      name: 'Matematik',
      code: 'MA',
      color: null,
      requiredRoomTypeId: null,
      nationalCode,
      countsTowardTimplan,
      loadFactor: new Prisma.Decimal('1.000'),
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
      updatedAt: new Date('2026-09-01T00:00:00.000Z'),
    });

    const statute = () => {
      harness.tx['nationalTimplanVersion']!['findMany']!.mockResolvedValue([
        {
          id: '0b1e0b1e-0b1e-40b1-80b1-0b1e0b1e0b1e',
          code: 'SFS2023:945/B1',
          sfs: 'SFS 2023:945',
          title: 'Timplan för grundskolan',
          schoolForm: 'GRUNDSKOLA',
          totalHours: 6890,
          skolansValHours: 600,
          reductionCapPercent: 20,
          appliesFromCohortTerm: 'HT2024',
          supersededByCode: 'SFS2025:729',
          entries: [
            {
              subjectCode: 'MA',
              stage: 'LAG',
              hours: 420,
              minimumHoursPerChild: null,
              protectedFromReduction: true,
            },
          ],
        },
      ]);
      harness.tx['nationalSubject']!['findMany']!.mockResolvedValue([
        { code: 'MA', name: 'Matematik', parentCode: null, isGroup: false },
      ]);
    };

    it('an admin creates a subject with a national code, and reads both fields back', async () => {
      harness.tx['nationalSubject']!['findUnique']!.mockResolvedValue({ code: 'MA' });
      harness.tx['subject']!['create']!.mockResolvedValue(storedSubject('MA', true));

      const response = await request(http())
        .post('/api/v1/subjects')
        .set('x-test-user', admin())
        .send({ name: 'Matematik', code: 'MA', nationalCode: 'MA', countsTowardTimplan: true })
        .expect(201);

      expect(response.body).toMatchObject({
        id: NATIONAL_SUBJECT_ID,
        nationalCode: 'MA',
        countsTowardTimplan: true,
      });
      const args = harness.tx['subject']!['create']!.mock.calls[0]?.[0] as {
        data: { schoolId: string; nationalCode: string | null; countsTowardTimplan: boolean };
      };
      expect(args.data).toMatchObject({
        schoolId: SCHOOL_ID,
        nationalCode: 'MA',
        countsTowardTimplan: true,
      });
    });

    it('400s an unknown code in Swedish, naming the field, and writes nothing', async () => {
      // The FK would refuse it too, as a 409 about "a record"; the status and
      // the field name are the contract, the sentence is not.
      harness.tx['nationalSubject']!['findUnique']!.mockResolvedValue(null);

      const response = await request(http())
        .post('/api/v1/subjects')
        .set('x-test-user', admin())
        .send({ name: 'Matte', nationalCode: 'MATTE' })
        .expect(400);

      expect(response.body.detail).toContain('nationalCode');
      expect(response.body.detail).toContain('MATTE');
      expect(harness.tx['subject']!['create']).not.toHaveBeenCalled();
    });

    it('400s a flag that is not a boolean, before the handler', async () => {
      await request(http())
        .post('/api/v1/subjects')
        .set('x-test-user', admin())
        .send({ name: 'Resurs', countsTowardTimplan: 'nej' })
        .expect(400);

      expect(harness.tx['subject']!['create']).not.toHaveBeenCalled();
    });

    it('a PATCH clears the mapping with null and flags a subject as not undervisning', async () => {
      harness.tx['subject']!['update']!.mockResolvedValue(storedSubject(null, false));

      const response = await request(http())
        .patch(`/api/v1/subjects/${NATIONAL_SUBJECT_ID}`)
        .set('x-test-user', admin())
        .send({ nationalCode: null, countsTowardTimplan: false })
        .expect(200);

      expect(response.body).toMatchObject({ nationalCode: null, countsTowardTimplan: false });
      expect(harness.tx['subject']!['update']).toHaveBeenCalledWith({
        where: { id: NATIONAL_SUBJECT_ID },
        data: { nationalCode: null, countsTowardTimplan: false },
      });
      // Clearing is not a code to look up.
      expect(harness.tx['nationalSubject']!['findUnique']).not.toHaveBeenCalled();
    });

    describe('behörighet som i ett annat ämne (qualificationSubjectId)', () => {
      const SO = 'bcbcbcbc-bcbc-4cbc-8cbc-bcbcbcbcbcbc';
      const KEMI = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd';
      const subjectRows = (rows: Record<string, { id: string; name: string; qualificationSubjectId: string | null }>) => {
        harness.tx['subject']!['findFirst']!.mockImplementation(({ where }: { where: { id: string } }) =>
          Promise.resolve(rows[where.id] ?? null),
        );
        harness.tx['subject']!['findMany']!.mockImplementation(({ where }: { where: { qualificationSubjectId: string } }) =>
          Promise.resolve(Object.values(rows).filter((row) => row.qualificationSubjectId === where.qualificationSubjectId)),
        );
      };

      it('an admin points a subject at another and reads the pointer back; the write names the school’s own subject', async () => {
        subjectRows({ [SO]: { id: SO, name: 'SO', qualificationSubjectId: null } });
        harness.tx['subject']!['update']!.mockResolvedValue({ ...storedSubject(null), qualificationSubjectId: SO });

        const response = await request(http())
          .patch(`/api/v1/subjects/${NATIONAL_SUBJECT_ID}`)
          .set('x-test-user', admin())
          .send({ qualificationSubjectId: SO })
          .expect(200);

        expect(response.body).toMatchObject({ qualificationSubjectId: SO });
        expect(harness.tx['subject']!['update']).toHaveBeenCalledWith({
          where: { id: NATIONAL_SUBJECT_ID },
          data: { qualificationSubjectId: SO },
        });
      });

      it('an admin creates a subject that already takes its behörighet from another', async () => {
        subjectRows({ [SO]: { id: SO, name: 'SO', qualificationSubjectId: null } });
        harness.tx['subject']!['create']!.mockResolvedValue({ ...storedSubject(null), qualificationSubjectId: SO });

        const response = await request(http())
          .post('/api/v1/subjects')
          .set('x-test-user', admin())
          .send({ name: 'SO WS', qualificationSubjectId: SO })
          .expect(201);

        expect(response.body).toMatchObject({ qualificationSubjectId: SO });
        const args = harness.tx['subject']!['create']!.mock.calls[0]?.[0] as { data: { schoolId: string; qualificationSubjectId: string } };
        expect(args.data).toMatchObject({ schoolId: SCHOOL_ID, qualificationSubjectId: SO });
      });

      it('409s a chain with the code and the subjects named in Swedish, and writes nothing', async () => {
        // SO already takes its behörighet from Kemi: pointing SO WS at SO would be a chain.
        subjectRows({
          [SO]: { id: SO, name: 'SO', qualificationSubjectId: KEMI },
          [KEMI]: { id: KEMI, name: 'Kemi', qualificationSubjectId: null },
        });

        const response = await request(http())
          .patch(`/api/v1/subjects/${NATIONAL_SUBJECT_ID}`)
          .set('x-test-user', admin())
          .send({ qualificationSubjectId: SO })
          .expect(409);

        expect(response.body.code).toBe('SUBJECT_QUALIFICATION_SOURCE_INHERITS');
        expect(response.body.detail).toBe(
          'Ämnet "SO" har själv behörighet som i "Kemi". Välj "Kemi" i stället: behörighet följer bara ett steg.',
        );
        expect(harness.tx['subject']!['update']).not.toHaveBeenCalled();
      });

      it('409s a subject others take their behörighet from when it asks for one of its own', async () => {
        subjectRows({
          [NATIONAL_SUBJECT_ID]: { id: NATIONAL_SUBJECT_ID, name: 'SO', qualificationSubjectId: null },
          [SO]: { id: SO, name: 'SO WS', qualificationSubjectId: NATIONAL_SUBJECT_ID },
          [KEMI]: { id: KEMI, name: 'Kemi', qualificationSubjectId: null },
        });

        const response = await request(http())
          .patch(`/api/v1/subjects/${NATIONAL_SUBJECT_ID}`)
          .set('x-test-user', admin())
          .send({ qualificationSubjectId: KEMI })
          .expect(409);

        expect(response.body.code).toBe('SUBJECT_QUALIFICATION_IS_INHERITED');
        expect(response.body.detail).toContain('"SO WS" har behörighet som i det här ämnet');
        expect(harness.tx['subject']!['update']).not.toHaveBeenCalled();
      });

      it('409s a subject pointed at itself, and 400s an id that is no uuid, before the handler', async () => {
        const itself = await request(http())
          .patch(`/api/v1/subjects/${NATIONAL_SUBJECT_ID}`)
          .set('x-test-user', admin())
          .send({ qualificationSubjectId: NATIONAL_SUBJECT_ID })
          .expect(409);
        expect(itself.body.code).toBe('SUBJECT_QUALIFICATION_IS_ITSELF');

        await request(http())
          .patch(`/api/v1/subjects/${NATIONAL_SUBJECT_ID}`)
          .set('x-test-user', admin())
          .send({ qualificationSubjectId: 'SO' })
          .expect(400);
        expect(harness.tx['subject']!['update']).not.toHaveBeenCalled();
      });

      it('400s a source that is not one of the school’s subjects, and a teacher may not write the field at all', async () => {
        subjectRows({});
        const unknown = await request(http())
          .patch(`/api/v1/subjects/${NATIONAL_SUBJECT_ID}`)
          .set('x-test-user', admin())
          .send({ qualificationSubjectId: SO })
          .expect(400);
        expect(unknown.body.code).toBe('SUBJECT_QUALIFICATION_SOURCE_NOT_FOUND');

        await request(http())
          .patch(`/api/v1/subjects/${NATIONAL_SUBJECT_ID}`)
          .set('x-test-user', teacher())
          .send({ qualificationSubjectId: SO })
          .expect(403);
        expect(harness.tx['subject']!['update']).not.toHaveBeenCalled();
      });

      it('clears the pointer with null, which asks nothing of the other subjects', async () => {
        harness.tx['subject']!['update']!.mockResolvedValue({ ...storedSubject(null), qualificationSubjectId: null });

        await request(http())
          .patch(`/api/v1/subjects/${NATIONAL_SUBJECT_ID}`)
          .set('x-test-user', admin())
          .send({ qualificationSubjectId: null })
          .expect(200);

        expect(harness.tx['subject']!['update']).toHaveBeenCalledWith({
          where: { id: NATIONAL_SUBJECT_ID },
          data: { qualificationSubjectId: null },
        });
        expect(harness.tx['subject']!['findFirst']).not.toHaveBeenCalled();
      });
    });

    it('a PATCH writes the subject’s Faktor and answers it as a number; 3,5 and four decimals are 400 in Swedish, a teacher 403', async () => {
      harness.tx['subject']!['update']!.mockResolvedValue({
        ...storedSubject('SL'),
        loadFactor: new Prisma.Decimal('0.700'),
      });

      const response = await request(http())
        .patch(`/api/v1/subjects/${NATIONAL_SUBJECT_ID}`)
        .set('x-test-user', admin())
        .send({ loadFactor: 0.7 })
        .expect(200);
      expect(response.body.loadFactor).toBe(0.7);
      expect(harness.tx['subject']!['update']).toHaveBeenCalledWith({
        where: { id: NATIONAL_SUBJECT_ID },
        data: { loadFactor: 0.7 },
      });

      for (const loadFactor of [3.5, 0.4, 1.2345, null]) {
        const refused = await request(http())
          .patch(`/api/v1/subjects/${NATIONAL_SUBJECT_ID}`)
          .set('x-test-user', admin())
          .send({ loadFactor })
          .expect(400);
        expect(JSON.stringify(refused.body)).toContain('faktorn är ett tal mellan 0,5 och 3');
      }
      await request(http())
        .patch(`/api/v1/subjects/${NATIONAL_SUBJECT_ID}`)
        .set('x-test-user', teacher())
        .send({ loadFactor: 0.7 })
        .expect(403);
      expect(harness.tx['subject']!['update']).toHaveBeenCalledTimes(1);
    });

    it('404s a PATCH against a subject RLS hides', async () => {
      harness.tx['nationalSubject']!['findUnique']!.mockResolvedValue({ code: 'MA' });
      harness.tx['subject']!['update']!.mockRejectedValue(notFound());

      await request(http())
        .patch(`/api/v1/subjects/${NATIONAL_SUBJECT_ID}`)
        .set('x-test-user', admin())
        .send({ nationalCode: 'MA' })
        .expect(404);
    });

    it.each([
      ['TEACHER', teacher],
      ['STUDENT', student],
    ])('hands the statute to a %s', async (_role, principal) => {
      // Public information: a pupil asking how many hours of matematik the
      // law guarantees is asking the law, not the school.
      statute();

      const response = await request(http())
        .get('/api/v1/national-timplans')
        .set('x-test-user', principal())
        .expect(200);

      expect(response.body.versions).toHaveLength(1);
      expect(response.body.versions[0]).toMatchObject({
        code: 'SFS2023:945/B1',
        totalHours: 6890,
        entries: [{ subjectCode: 'MA', stage: 'LAG', hours: 420 }],
      });
      expect(response.body.subjects).toEqual([
        { code: 'MA', name: 'Matematik', parentCode: null, isGroup: false },
      ]);
    });

    it('is cacheable: Cache-Control, an ETag, and a 304 on If-None-Match', async () => {
      // The figures change on a deploy and not before, so a client holding
      // them costs nothing; the ETag is Express's own, computed from the body,
      // and the service orders every list so the same data gives the same tag.
      statute();

      const first = await request(http())
        .get('/api/v1/national-timplans')
        .set('x-test-user', admin())
        .expect(200);

      expect(first.headers['cache-control']).toBe('private, max-age=3600');
      const etag = first.headers['etag'];
      expect(etag).toBeDefined();

      await request(http())
        .get('/api/v1/national-timplans')
        .set('x-test-user', admin())
        .set('If-None-Match', etag!)
        .expect(304);
    });

    it('lets no cache keep a read that failed, though the route keeps its answer for an hour', async () => {
      statute();
      harness.tx['nationalTimplanVersion']!['findMany']!.mockRejectedValue(new Error('the database is gone'));

      const response = await request(http()).get('/api/v1/national-timplans').set('x-test-user', admin()).expect(500);

      expect(response.headers['cache-control']).toBe('private, no-store');
    });

    it('403s a principal with no school, rather than answering with six empty tables', async () => {
      await request(http())
        .get('/api/v1/national-timplans')
        .set('x-test-user', asUser({ schoolId: undefined }))
        .expect(403);

      expect(harness.tx['nationalTimplanVersion']!['findMany']).not.toHaveBeenCalled();
    });

    it('403s SYSTEM_ADMIN, who has no Users row and would read nothing under RLS', async () => {
      await request(http())
        .get('/api/v1/national-timplans')
        .set('x-test-user', asUser({ role: 'SYSTEM_ADMIN' as never, schoolId: undefined }))
        .expect(403);
    });
  });

  describe('tjänstefördelning', () => {
    /*
     * The module whose role lists differ per verb: a TEACHER reads their own
     * post, every behörighet and their own load, and writes nothing. The
     * writes stop at the guard with a 403 — so each controller also needs an
     * ADMIN round trip here, or no handler is covered at all.
     */
    const TEACHER_ID = '22222222-2222-4222-8222-222222222222';
    const COLLEAGUE_ID = '77777777-7777-4777-8777-777777777777';
    const teacher = () => asUser({ role: 'TEACHER' as never });

    /** Users as the post and behörighet writes lock the teacher's row: FOR NO KEY UPDATE. */
    const USERS: LockedTable = {
      name: 'Users',
      columns: ['id', 'schoolId', 'role', 'firstName', 'lastName', 'email', 'isActive', 'studentGroupId'],
      lock: 'FOR NO KEY UPDATE',
    };

    const storedEmployment = (userId: string, overrides: Record<string, unknown> = {}) => ({
      id: '20202020-2020-4020-8020-202020202020',
      schoolId: SCHOOL_ID,
      userId,
      academicYearId: YEAR_ID,
      employmentPercent: new Prisma.Decimal('80.000'),
      reductionPercent: new Prisma.Decimal('0.000'),
      contractKind: 'FERIE',
      teachingTargetMinutesPerWeek: null,
      signature: 'KOL',
      note: null,
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
      updatedAt: new Date('2026-09-01T00:00:00.000Z'),
      ...overrides,
    });

    const storedQualification = (userId: string) => ({
      id: '30303030-3030-4030-8030-303030303030',
      schoolId: SCHOOL_ID,
      userId,
      subjectId: SUBJECT_ID,
      minGradeLevel: 7,
      maxGradeLevel: 9,
      kind: 'LEGITIMATION',
      validFrom: null,
      validTo: new Date('2030-06-30T00:00:00.000Z'),
      note: null,
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
      updatedAt: new Date('2026-09-01T00:00:00.000Z'),
    });

    const storedPolicy = (overrides: Record<string, unknown> = {}) => ({
      id: '40404040-4040-4040-8040-404040404040',
      schoolId: SCHOOL_ID,
      fullTimeTeachingMinutesPerWeek: 1080,
      fullTimeRegulatedHoursPerYear: 1360,
      fullTimeAnnualHours: 1767,
      workDaysPerYear: 194,
      semesterHoursPerWeek: new Prisma.Decimal('40.0'),
      qualificationMode: 'WARN',
      overAllocationMode: 'WARN',
      overAllocationTolerancePercent: 10,
      loadModel: 'MINUTES',
      unstaffedGeneration: 'ALLOW',
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
      updatedAt: new Date('2026-09-01T00:00:00.000Z'),
      ...overrides,
    });

    describe('inställningar (staffing policy)', () => {
      it('an admin reads and writes the school’s row, and gets numbers back', async () => {
        harness.tx['staffingPolicy']!['findUnique']!.mockResolvedValue(storedPolicy());
        harness.tx['staffingPolicy']!['upsert']!.mockResolvedValue(storedPolicy());

        const read = await request(http())
          .get('/api/v1/staffing-policy')
          .set('x-test-user', admin())
          .expect(200);
        expect(read.body).toMatchObject({ fullTimeTeachingMinutesPerWeek: 1080, semesterHoursPerWeek: 40 });

        const written = await request(http())
          .put('/api/v1/staffing-policy')
          .set('x-test-user', admin())
          .send({ fullTimeTeachingMinutesPerWeek: 1080, overAllocationTolerancePercent: 10 })
          .expect(200);
        expect(written.body).toMatchObject({ semesterHoursPerWeek: 40 });
        const args = harness.tx['staffingPolicy']!['upsert']!.mock.calls[0]?.[0] as {
          create: Record<string, unknown>;
        };
        expect(args.create).toMatchObject({
          schoolId: SCHOOL_ID,
          fullTimeRegulatedHoursPerYear: 1360,
          unstaffedGeneration: 'ALLOW',
        });
      });

      it('writes the generation refusal through the handler, and 400s a mode it does not have', async () => {
        harness.tx['staffingPolicy']!['upsert']!.mockResolvedValue(
          storedPolicy({ unstaffedGeneration: 'REFUSE' }),
        );
        const written = await request(http())
          .put('/api/v1/staffing-policy')
          .set('x-test-user', admin())
          .send({ fullTimeTeachingMinutesPerWeek: 1080, unstaffedGeneration: 'REFUSE' })
          .expect(200);
        expect(written.body).toMatchObject({ unstaffedGeneration: 'REFUSE' });
        const args = harness.tx['staffingPolicy']!['upsert']!.mock.calls[0]?.[0] as {
          update: Record<string, unknown>;
        };
        expect(args.update).toMatchObject({ unstaffedGeneration: 'REFUSE' });

        await request(http())
          .put('/api/v1/staffing-policy')
          .set('x-test-user', admin())
          .send({ unstaffedGeneration: 'WARN' })
          .expect(400);
        expect(harness.tx['staffingPolicy']!['upsert']).toHaveBeenCalledTimes(1);
      });

      it('400s a tolerance over 50 % and a reglerad arbetstid larger than the year, in Swedish', async () => {
        await request(http())
          .put('/api/v1/staffing-policy')
          .set('x-test-user', admin())
          .send({ overAllocationTolerancePercent: 51 })
          .expect(400);

        const response = await request(http())
          .put('/api/v1/staffing-policy')
          .set('x-test-user', admin())
          .send({ fullTimeRegulatedHoursPerYear: 1800, fullTimeAnnualHours: 1767 })
          .expect(400);
        expect(JSON.stringify(response.body)).toContain('1800 h');
        expect(harness.tx['staffingPolicy']!['upsert']).not.toHaveBeenCalled();
      });

      it('writes the SS12000 switch through the handler, off unless sent, and 400s a string', async () => {
        harness.tx['staffingPolicy']!['upsert']!.mockResolvedValue(
          storedPolicy({ shareEmploymentWithIntegrations: true }),
        );
        const written = await request(http())
          .put('/api/v1/staffing-policy')
          .set('x-test-user', admin())
          .send({ fullTimeTeachingMinutesPerWeek: 1080, shareEmploymentWithIntegrations: true })
          .expect(200);
        expect(written.body).toMatchObject({ shareEmploymentWithIntegrations: true });
        const args = harness.tx['staffingPolicy']!['upsert']!.mock.calls[0]?.[0] as {
          update: Record<string, unknown>;
        };
        expect(args.update).toMatchObject({ shareEmploymentWithIntegrations: true });

        await request(http())
          .put('/api/v1/staffing-policy')
          .set('x-test-user', admin())
          .send({ fullTimeTeachingMinutesPerWeek: 1080 })
          .expect(200);
        const second = harness.tx['staffingPolicy']!['upsert']!.mock.calls[1]?.[0] as {
          update: Record<string, unknown>;
        };
        expect(second.update).toMatchObject({ shareEmploymentWithIntegrations: false });

        await request(http())
          .put('/api/v1/staffing-policy')
          .set('x-test-user', admin())
          .send({ shareEmploymentWithIntegrations: 'ja' })
          .expect(400);
        expect(harness.tx['staffingPolicy']!['upsert']).toHaveBeenCalledTimes(2);
      });

      it('403s a teacher on both verbs', async () => {
        await request(http()).get('/api/v1/staffing-policy').set('x-test-user', teacher()).expect(403);
        await request(http())
          .put('/api/v1/staffing-policy')
          .set('x-test-user', teacher())
          .send({})
          .expect(403);
      });
    });

    describe('tjänster (teacher employments)', () => {
      it('an admin lists the year and writes a colleague’s post, locking the Users row', async () => {
        harness.tx['teacherEmployment']!['findMany']!.mockResolvedValue([
          storedEmployment(COLLEAGUE_ID),
          storedEmployment(TEACHER_ID, { signature: 'ME' }),
        ]);
        const list = await request(http())
          .get(`/api/v1/teacher-employments?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .expect(200);
        expect(list.body).toHaveLength(2);
        expect(list.body[0]).toMatchObject({ employmentPercent: 80, reductionPercent: 0, periods: [] });
        expect(harness.tx['teacherEmployment']!['findMany']).toHaveBeenCalledWith({
          where: { academicYearId: YEAR_ID },
          orderBy: { userId: 'asc' },
          include: { periods: { orderBy: { validFrom: 'asc' } } },
        });

        const queryRaw = givenLockedRows(USERS, [{ id: COLLEAGUE_ID, role: 'TEACHER' }]);
        harness.tx['teacherEmployment']!['upsert']!.mockResolvedValue(
          storedEmployment(COLLEAGUE_ID, { reductionPercent: new Prisma.Decimal('20.000') }),
        );

        const response = await request(http())
          .put(`/api/v1/teacher-employments/${COLLEAGUE_ID}?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .send({ employmentPercent: 80, reductionPercent: 20, signature: 'KOL' })
          .expect(200);

        expect(response.body).toMatchObject({ userId: COLLEAGUE_ID, employmentPercent: 80, reductionPercent: 20 });
        expect(queryRaw).toHaveBeenCalledTimes(1);
        expect(harness.tx['teacherEmployment']!['upsert']).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              schoolId_userId_academicYearId: {
                schoolId: SCHOOL_ID,
                userId: COLLEAGUE_ID,
                academicYearId: YEAR_ID,
              },
            },
          }),
        );
      });

      it('writes deltid in days and hands it to a reader with HR-läs only (20261123090000)', async () => {
        givenLockedRows(USERS, [{ id: COLLEAGUE_ID, role: 'TEACHER' }]);
        harness.tx['teacherEmployment']!['upsert']!.mockResolvedValue(storedEmployment(COLLEAGUE_ID, { maxTeachingDaysPerWeek: 4 }));

        const saved = await request(http())
          .put(`/api/v1/teacher-employments/${COLLEAGUE_ID}?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .send({ employmentPercent: 80, signature: 'KOL', maxTeachingDaysPerWeek: 4 })
          .expect(200);
        expect(saved.body.maxTeachingDaysPerWeek).toBe(4);
        expect(harness.tx['teacherEmployment']!['upsert']).toHaveBeenCalledWith(
          expect.objectContaining({ update: expect.objectContaining({ maxTeachingDaysPerWeek: 4 }) }),
        );

        harness.tx['teacherEmployment']!['findMany']!.mockResolvedValue([storedEmployment(COLLEAGUE_ID, { maxTeachingDaysPerWeek: 4 })]);
        const hidden = await request(http())
          .get(`/api/v1/teacher-employments?academicYearId=${YEAR_ID}`)
          .set('x-test-user', asUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false } as never))
          .expect(200);
        expect(hidden.body[0]).toMatchObject({ maxTeachingDaysPerWeek: null, hrHidden: true, signature: 'KOL' });
        const shown = await request(http())
          .get(`/api/v1/teacher-employments?academicYearId=${YEAR_ID}`)
          .set('x-test-user', asUser({ adminProfile: 'SCHEMALAGGARE', hrRead: true } as never))
          .expect(200);
        expect(shown.body[0]).toMatchObject({ maxTeachingDaysPerWeek: 4 });
        expect(shown.body[0]).not.toHaveProperty('hrHidden');
      });

      it('400s deltid in days outside 1..6, before the table', async () => {
        const queryRaw = givenLockedRows(USERS, [{ id: COLLEAGUE_ID, role: 'TEACHER' }]);
        for (const days of [0, 7]) {
          await request(http())
            .put(`/api/v1/teacher-employments/${COLLEAGUE_ID}?academicYearId=${YEAR_ID}`)
            .set('x-test-user', admin())
            .send({ employmentPercent: 80, maxTeachingDaysPerWeek: days })
            .expect(400);
        }
        expect(queryRaw).not.toHaveBeenCalled();
        expect(harness.tx['teacherEmployment']!['upsert']).not.toHaveBeenCalled();
      });

      it('writes the limit on teaching in a row as a pair and hands it to a reader with HR-läs only, a teacher reading their own (20261218090000)', async () => {
        givenLockedRows(USERS, [{ id: COLLEAGUE_ID, role: 'TEACHER' }]);
        const limit = { maxConsecutiveTeachingMinutes: 180, consecutiveBreakMinutes: 30 };
        harness.tx['teacherEmployment']!['upsert']!.mockResolvedValue(storedEmployment(COLLEAGUE_ID, limit));

        const saved = await request(http())
          .put(`/api/v1/teacher-employments/${COLLEAGUE_ID}?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .send({ employmentPercent: 80, signature: 'KOL', ...limit })
          .expect(200);
        expect(saved.body).toMatchObject(limit);
        expect(harness.tx['teacherEmployment']!['upsert']).toHaveBeenCalledWith(
          expect.objectContaining({ update: expect.objectContaining(limit), create: expect.objectContaining(limit) }),
        );

        // Cleared as a pair, and kept when a PUT leaves it out.
        harness.tx['teacherEmployment']!['upsert']!.mockClear();
        await request(http())
          .put(`/api/v1/teacher-employments/${COLLEAGUE_ID}?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .send({ employmentPercent: 80, maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null })
          .expect(200);
        expect(harness.tx['teacherEmployment']!['upsert']).toHaveBeenLastCalledWith(
          expect.objectContaining({ update: expect.objectContaining({ maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null }) }),
        );
        await request(http())
          .put(`/api/v1/teacher-employments/${COLLEAGUE_ID}?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .send({ employmentPercent: 80 })
          .expect(200);
        const kept = (harness.tx['teacherEmployment']!['upsert']!.mock.calls.at(-1) as [{ update: Record<string, unknown> }])[0].update;
        expect(kept).not.toHaveProperty('maxConsecutiveTeachingMinutes');
        expect(kept).not.toHaveProperty('consecutiveBreakMinutes');

        harness.tx['teacherEmployment']!['findMany']!.mockResolvedValue([storedEmployment(COLLEAGUE_ID, limit)]);
        const hidden = await request(http())
          .get(`/api/v1/teacher-employments?academicYearId=${YEAR_ID}`)
          .set('x-test-user', asUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false } as never))
          .expect(200);
        expect(hidden.body[0]).toMatchObject({
          maxConsecutiveTeachingMinutes: null,
          consecutiveBreakMinutes: null,
          hrHidden: true,
          signature: 'KOL',
        });
        const shown = await request(http())
          .get(`/api/v1/teacher-employments?academicYearId=${YEAR_ID}`)
          .set('x-test-user', asUser({ adminProfile: 'SCHEMALAGGARE', hrRead: true } as never))
          .expect(200);
        expect(shown.body[0]).toMatchObject(limit);
        expect(shown.body[0]).not.toHaveProperty('hrHidden');

        harness.tx['teacherEmployment']!['findMany']!.mockResolvedValue([storedEmployment(TEACHER_ID, limit)]);
        const own = await request(http())
          .get(`/api/v1/teacher-employments?academicYearId=${YEAR_ID}`)
          .set('x-test-user', teacher())
          .expect(200);
        expect(own.body[0]).toMatchObject(limit);
        expect(own.body[0]).not.toHaveProperty('hrHidden');
      });

      it('400s a half pair and a limit or pause outside its bounds, before the table, with nothing written', async () => {
        const queryRaw = givenLockedRows(USERS, [{ id: COLLEAGUE_ID, role: 'TEACHER' }]);
        const refused = [
          { maxConsecutiveTeachingMinutes: 180 },
          { consecutiveBreakMinutes: 30 },
          { maxConsecutiveTeachingMinutes: 180, consecutiveBreakMinutes: null },
          { maxConsecutiveTeachingMinutes: 25, consecutiveBreakMinutes: 30 },
          { maxConsecutiveTeachingMinutes: 485, consecutiveBreakMinutes: 30 },
          { maxConsecutiveTeachingMinutes: 180, consecutiveBreakMinutes: 0 },
          { maxConsecutiveTeachingMinutes: 180, consecutiveBreakMinutes: 125 },
          { maxConsecutiveTeachingMinutes: 182, consecutiveBreakMinutes: 30 },
        ];
        for (const body of refused) {
          const response = await request(http())
            .put(`/api/v1/teacher-employments/${COLLEAGUE_ID}?academicYearId=${YEAR_ID}`)
            .set('x-test-user', admin())
            .send({ employmentPercent: 80, ...body })
            .expect(400);
          expect({ body, detail: JSON.stringify(response.body) }).toEqual({
            body,
            detail: expect.stringMatching(/gränsen för undervisning i följd|Pausen|Gränsen för undervisning i följd/),
          });
        }
        expect(queryRaw).not.toHaveBeenCalled();
        expect(harness.tx['teacherEmployment']!['upsert']).not.toHaveBeenCalled();
      });

      it('a teacher reads their own post only — the service narrows, not RLS alone', async () => {
        harness.tx['teacherEmployment']!['findMany']!.mockResolvedValue([storedEmployment(TEACHER_ID)]);

        const response = await request(http())
          .get(`/api/v1/teacher-employments?academicYearId=${YEAR_ID}`)
          .set('x-test-user', teacher())
          .expect(200);

        expect(response.body).toHaveLength(1);
        expect(harness.tx['teacherEmployment']!['findMany']).toHaveBeenCalledWith({
          where: { academicYearId: YEAR_ID, userId: TEACHER_ID },
          orderBy: { userId: 'asc' },
          include: { periods: { orderBy: { validFrom: 'asc' } } },
        });
      });

      describe('perioder (20261022120000)', () => {
        const PERIOD_ID = '50505050-5050-4050-8050-505050505050';
        const POST_ID = '20202020-2020-4020-8020-202020202020';
        const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
        const POSTS: LockedTable = { name: 'TeacherEmployments', columns: ['id'], lock: 'FOR NO KEY UPDATE' };
        const YEARS_SHARE: LockedTable = { name: 'AcademicYears', columns: ['id', 'startDate', 'endDate'], lock: 'FOR SHARE' };
        const givenPostAndYear = () => {
          const queryRaw = jest.fn((...call: unknown[]) =>
            Promise.resolve(
              rawSql(call).includes('"AcademicYears"')
                ? lockingRead(YEARS_SHARE, [{ id: YEAR_ID, startDate: day('2026-08-17'), endDate: day('2027-06-11') }], call)
                : lockingRead(POSTS, [{ id: POST_ID }], call),
            ),
          );
          Object.assign(harness.tx, { $queryRaw: queryRaw });
          return queryRaw;
        };

        it('an admin gives a colleague’s post a period from 1 November, through the whole stack', async () => {
          const queryRaw = givenPostAndYear();
          harness.tx['teacherEmployment']!['findUnique']!.mockResolvedValue({ id: POST_ID });
          harness.tx['teacherEmploymentPeriod']!['findMany']!.mockResolvedValue([]);
          harness.tx['teacherEmploymentPeriod']!['create']!.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
            Promise.resolve({ id: PERIOD_ID, ...data }),
          );

          const response = await request(http())
            .post(`/api/v1/teacher-employments/${COLLEAGUE_ID}/periods?academicYearId=${YEAR_ID}`)
            .set('x-test-user', admin())
            .send({ validFrom: '2026-11-01', employmentPercent: 80 })
            .expect(201);

          expect(response.body).toEqual({
            id: PERIOD_ID,
            employmentId: POST_ID,
            validFrom: '2026-11-01',
            validTo: null,
            employmentPercent: 80,
            reductionPercent: 0,
            teachingTargetMinutesPerWeek: null,
          });
          expect(queryRaw).toHaveBeenCalledTimes(2);
        });

        it('400s a date that does not exist and a period without Från, in Swedish, before the table', async () => {
          const queryRaw = givenPostAndYear();
          const missing = await request(http())
            .post(`/api/v1/teacher-employments/${COLLEAGUE_ID}/periods?academicYearId=${YEAR_ID}`)
            .set('x-test-user', admin())
            .send({ employmentPercent: 80 })
            .expect(400);
          expect(JSON.stringify(missing.body)).toContain('validFrom');
          const impossible = await request(http())
            .put(`/api/v1/teacher-employments/periods/${PERIOD_ID}`)
            .set('x-test-user', admin())
            .send({ validFrom: '2026-02-30', employmentPercent: 80 })
            .expect(400);
          expect(JSON.stringify(impossible.body)).toContain('ett datum som finns');
          expect(queryRaw).not.toHaveBeenCalled();
          expect(harness.tx['teacherEmploymentPeriod']!['create']).not.toHaveBeenCalled();
        });

        it('403s a teacher writing any period, their own post’s included, without touching the table', async () => {
          const queryRaw = givenPostAndYear();
          for (const target of [COLLEAGUE_ID, TEACHER_ID]) {
            await request(http())
              .post(`/api/v1/teacher-employments/${target}/periods?academicYearId=${YEAR_ID}`)
              .set('x-test-user', teacher())
              .send({ validFrom: '2026-11-01', employmentPercent: 80 })
              .expect(403);
          }
          await request(http())
            .put(`/api/v1/teacher-employments/periods/${PERIOD_ID}`)
            .set('x-test-user', teacher())
            .send({ validFrom: '2026-11-01', employmentPercent: 80 })
            .expect(403);
          await request(http())
            .delete(`/api/v1/teacher-employments/periods/${PERIOD_ID}`)
            .set('x-test-user', teacher())
            .expect(403);
          expect(queryRaw).not.toHaveBeenCalled();
          expect(harness.tx['teacherEmploymentPeriod']!['create']).not.toHaveBeenCalled();
          expect(harness.tx['teacherEmploymentPeriod']!['update']).not.toHaveBeenCalled();
          expect(harness.tx['teacherEmploymentPeriod']!['delete']).not.toHaveBeenCalled();
        });

        it('409s a period overlapping another of the post, naming its dates', async () => {
          givenPostAndYear();
          harness.tx['teacherEmployment']!['findUnique']!.mockResolvedValue({ id: POST_ID });
          harness.tx['teacherEmploymentPeriod']!['findMany']!.mockResolvedValue([{ validFrom: day('2027-01-07'), validTo: null }]);
          const response = await request(http())
            .post(`/api/v1/teacher-employments/${COLLEAGUE_ID}/periods?academicYearId=${YEAR_ID}`)
            .set('x-test-user', admin())
            .send({ validFrom: '2026-11-01', employmentPercent: 80 })
            .expect(409);
          expect(response.body.code).toBe('EMPLOYMENT_PERIOD_OVERLAP');
          expect(JSON.stringify(response.body)).toContain('2027-01-07 till 2027-06-11');
          expect(harness.tx['teacherEmploymentPeriod']!['create']).not.toHaveBeenCalled();
        });
      });

      it('403s a teacher writing a colleague’s post — or their own — without touching the table', async () => {
        const queryRaw = givenLockedRows(USERS, [{ id: COLLEAGUE_ID, role: 'TEACHER' }]);

        for (const target of [COLLEAGUE_ID, TEACHER_ID]) {
          await request(http())
            .put(`/api/v1/teacher-employments/${target}?academicYearId=${YEAR_ID}`)
            .set('x-test-user', teacher())
            .send({ employmentPercent: 100 })
            .expect(403);
          await request(http())
            .delete(`/api/v1/teacher-employments/${target}?academicYearId=${YEAR_ID}`)
            .set('x-test-user', teacher())
            .expect(403);
        }

        expect(queryRaw).not.toHaveBeenCalled();
        expect(harness.tx['teacherEmployment']!['upsert']).not.toHaveBeenCalled();
        expect(harness.tx['teacherEmployment']!['delete']).not.toHaveBeenCalled();
      });

      it('400s a post over 100 %, and a nedsättning larger than the post, naming both', async () => {
        const queryRaw = givenLockedRows(USERS, [{ id: COLLEAGUE_ID, role: 'TEACHER' }]);

        const over = await request(http())
          .put(`/api/v1/teacher-employments/${COLLEAGUE_ID}?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .send({ employmentPercent: 100.5 })
          .expect(400);
        expect(JSON.stringify(over.body)).toContain('över 100 %');

        const reduction = await request(http())
          .put(`/api/v1/teacher-employments/${COLLEAGUE_ID}?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .send({ employmentPercent: 80, reductionPercent: 90 })
          .expect(400);
        expect(JSON.stringify(reduction.body)).toContain('90 %');

        expect(queryRaw).not.toHaveBeenCalled();
        expect(harness.tx['teacherEmployment']!['upsert']).not.toHaveBeenCalled();
      });

      describe('historik (GET /teacher-employments/:userId/history)', () => {
        const version = (n: number, overrides: Record<string, unknown> = {}) => ({
          id: `0000000${n}-0000-4000-8000-000000000000`,
          version: n,
          entity: 'EMPLOYMENT',
          entityId: '12121212-1212-4212-8212-121212121212',
          action: n === 1 ? 'CREATE' : 'UPDATE',
          before: n === 1 ? null : { id: 'e', userId: COLLEAGUE_ID, academicYearId: YEAR_ID, employmentPercent: 100 },
          after: { id: 'e', userId: COLLEAGUE_ID, academicYearId: YEAR_ID, employmentPercent: n === 1 ? 100 : 80 },
          actorId: '11111111-1111-4111-8111-111111111111',
          createdAt: new Date(`2026-10-0${n}T12:00:00.000Z`),
          ...overrides,
        });

        it('an admin reads a teacher’s versions, newest first, with what each changed', async () => {
          harness.tx['teacherEmploymentLog']!['findMany']!.mockResolvedValue([version(2), version(1)]);
          const response = await request(http())
            .get(`/api/v1/teacher-employments/${COLLEAGUE_ID}/history?academicYearId=${YEAR_ID}`)
            .set('x-test-user', admin())
            .expect(200);
          expect(response.body.truncated).toBe(false);
          expect(response.body.entries.map((entry: { version: number }) => entry.version)).toEqual([2, 1]);
          expect(response.body.entries[0]).toMatchObject({
            action: 'UPDATE',
            changes: [{ field: 'employmentPercent', before: 100, after: 80 }],
          });
          expect(harness.tx['teacherEmploymentLog']!['findMany']).toHaveBeenCalledWith(
            expect.objectContaining({ where: { userId: COLLEAGUE_ID, academicYearId: YEAR_ID } }),
          );
        });

        it('leaves deltid in days out of Historik for a reader without HR-läs, versions and all (20261123090000)', async () => {
          const post = { id: 'e', userId: COLLEAGUE_ID, academicYearId: YEAR_ID, employmentPercent: 100 };
          harness.tx['teacherEmploymentLog']!['findMany']!.mockResolvedValue([
            version(3, { before: { ...post, maxTeachingDaysPerWeek: null }, after: { ...post, maxTeachingDaysPerWeek: 4 } }),
            version(2, {
              before: { ...post, maxTeachingDaysPerWeek: 4 },
              after: { ...post, employmentPercent: 80, maxTeachingDaysPerWeek: 3 },
            }),
            version(1),
          ]);
          const hidden = await request(http())
            .get(`/api/v1/teacher-employments/${COLLEAGUE_ID}/history?academicYearId=${YEAR_ID}`)
            .set('x-test-user', asUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false } as never))
            .expect(200);
          // Two of the three are left out, and the numbers of the two that are not are not handed over: they would have a hole.
          expect(hidden.body.entries.map((entry: { id: string }) => entry.id)).toEqual([version(2).id, version(1).id]);
          expect(JSON.stringify(hidden.body)).not.toContain('"version"');
          expect(hidden.body.entries[0].changes).toEqual([{ field: 'employmentPercent', before: null, after: null, hrHidden: true }]);
          expect(JSON.stringify(hidden.body)).not.toContain('maxTeachingDaysPerWeek');

          const shown = await request(http())
            .get(`/api/v1/teacher-employments/${COLLEAGUE_ID}/history?academicYearId=${YEAR_ID}`)
            .set('x-test-user', asUser({ adminProfile: 'SCHEMALAGGARE', hrRead: true } as never))
            .expect(200);
          expect(shown.body.entries.map((entry: { version: number }) => entry.version)).toEqual([3, 2, 1]);
          expect(shown.body.entries[0].changes).toEqual([{ field: 'maxTeachingDaysPerWeek', before: null, after: 4 }]);
        });

        it('leaves the limit on teaching in a row out of Historik for a reader without HR-läs, versions and all (20261218090000)', async () => {
          const post = { id: 'e', userId: COLLEAGUE_ID, academicYearId: YEAR_ID, employmentPercent: 100 };
          const none = { maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null };
          const set = { maxConsecutiveTeachingMinutes: 180, consecutiveBreakMinutes: 30 };
          harness.tx['teacherEmploymentLog']!['findMany']!.mockResolvedValue([
            version(3, { before: { ...post, ...none }, after: { ...post, ...set } }),
            version(2, { before: { ...post, ...set }, after: { ...post, employmentPercent: 80, maxConsecutiveTeachingMinutes: 150, consecutiveBreakMinutes: 20 } }),
            version(1),
          ]);
          const hidden = await request(http())
            .get(`/api/v1/teacher-employments/${COLLEAGUE_ID}/history?academicYearId=${YEAR_ID}`)
            .set('x-test-user', asUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false } as never))
            .expect(200);
          expect(hidden.body.entries.map((entry: { id: string }) => entry.id)).toEqual([version(2).id, version(1).id]);
          expect(JSON.stringify(hidden.body)).not.toContain('"version"');
          expect(hidden.body.entries[0].changes).toEqual([{ field: 'employmentPercent', before: null, after: null, hrHidden: true }]);
          expect(JSON.stringify(hidden.body)).not.toMatch(/onsecutive|BreakMinutes/);

          const shown = await request(http())
            .get(`/api/v1/teacher-employments/${COLLEAGUE_ID}/history?academicYearId=${YEAR_ID}`)
            .set('x-test-user', asUser({ adminProfile: 'SCHEMALAGGARE', hrRead: true } as never))
            .expect(200);
          expect(shown.body.entries.map((entry: { version: number }) => entry.version)).toEqual([3, 2, 1]);
          expect(shown.body.entries[0].changes).toEqual([
            { field: 'maxConsecutiveTeachingMinutes', before: null, after: 180 },
            { field: 'consecutiveBreakMinutes', before: null, after: 30 },
          ]);
        });

        it('a teacher reads their own and gets 403 for a colleague before anything is read', async () => {
          harness.tx['teacherEmploymentLog']!['findMany']!.mockResolvedValue([]);
          await request(http())
            .get(`/api/v1/teacher-employments/${TEACHER_ID}/history?academicYearId=${YEAR_ID}`)
            .set('x-test-user', teacher())
            .expect(200);
          const refused = await request(http())
            .get(`/api/v1/teacher-employments/${COLLEAGUE_ID}/history?academicYearId=${YEAR_ID}`)
            .set('x-test-user', teacher())
            .expect(403);
          expect(JSON.stringify(refused.body)).toContain('din egen tjänst');
          expect(harness.tx['teacherEmploymentLog']!['findMany']).toHaveBeenCalledTimes(1);
        });

        it('403s a pupil and a guardian, 401s an integration key, 400s a malformed id or year', async () => {
          for (const role of ['STUDENT', 'GUARDIAN']) {
            await request(http())
              .get(`/api/v1/teacher-employments/${COLLEAGUE_ID}/history?academicYearId=${YEAR_ID}`)
              .set('x-test-user', asUser({ role: role as never }))
              .expect(403);
          }
          await request(http())
            .get(`/api/v1/teacher-employments/${COLLEAGUE_ID}/history?academicYearId=${YEAR_ID}`)
            .set('x-api-key', `sp_${'a'.repeat(48)}`)
            .expect(401);
          await request(http())
            .get(`/api/v1/teacher-employments/not-a-uuid/history?academicYearId=${YEAR_ID}`)
            .set('x-test-user', admin())
            .expect(400);
          await request(http())
            .get(`/api/v1/teacher-employments/${COLLEAGUE_ID}/history?academicYearId=2026`)
            .set('x-test-user', admin())
            .expect(400);
          expect(harness.tx['teacherEmploymentLog']!['findMany']).not.toHaveBeenCalled();
        });
      });

      it('400s a missing or malformed academicYearId before anything else', async () => {
        await request(http())
          .get('/api/v1/teacher-employments')
          .set('x-test-user', admin())
          .expect(400);
        await request(http())
          .put(`/api/v1/teacher-employments/${COLLEAGUE_ID}?academicYearId=2026`)
          .set('x-test-user', admin())
          .send({ employmentPercent: 80 })
          .expect(400);
      });

      it('404s a write against a user RLS hides', async () => {
        givenLockedRows(USERS, []);

        await request(http())
          .put(`/api/v1/teacher-employments/${COLLEAGUE_ID}?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .send({ employmentPercent: 80 })
          .expect(404);
        expect(harness.tx['teacherEmployment']!['upsert']).not.toHaveBeenCalled();
      });

      it('409s a signature another teacher holds this year, naming it', async () => {
        givenLockedRows(USERS, [{ id: COLLEAGUE_ID, role: 'TEACHER' }]);
        harness.tx['teacherEmployment']!['upsert']!.mockRejectedValue(
          new Prisma.PrismaClientKnownRequestError('dup', {
            code: 'P2002',
            clientVersion: Prisma.prismaVersion.client,
          }),
        );

        const response = await request(http())
          .put(`/api/v1/teacher-employments/${COLLEAGUE_ID}?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .send({ employmentPercent: 80, signature: 'ABC' })
          .expect(409);
        expect(response.body.detail).toContain('Signaturen "ABC"');
      });

      it('204s an admin’s delete, keyed on teacher and year', async () => {
        harness.tx['teacherEmployment']!['delete']!.mockResolvedValue(storedEmployment(COLLEAGUE_ID));

        await request(http())
          .delete(`/api/v1/teacher-employments/${COLLEAGUE_ID}?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .expect(204);

        expect(harness.tx['teacherEmployment']!['delete']).toHaveBeenCalledWith({
          where: {
            schoolId_userId_academicYearId: {
              schoolId: SCHOOL_ID,
              userId: COLLEAGUE_ID,
              academicYearId: YEAR_ID,
            },
          },
        });
      });
    });

    describe('behörigheter (teacher qualifications)', () => {
      it('a teacher reads the school’s list, a colleague’s rows included', async () => {
        harness.tx['teacherSubjectQualification']!['findMany']!.mockResolvedValue([
          storedQualification(COLLEAGUE_ID),
        ]);

        const response = await request(http())
          .get(`/api/v1/teacher-qualifications?userId=${COLLEAGUE_ID}`)
          .set('x-test-user', teacher())
          .expect(200);

        expect(response.body).toEqual([
          expect.objectContaining({ userId: COLLEAGUE_ID, kind: 'LEGITIMATION', validTo: '2030-06-30' }),
        ]);
      });

      it('lists the stored rows alone by default and, with ?inherited=true, adds the derived ones marked viaSubjectId', async () => {
        const SO_WS = 'dededede-dede-4ede-8ede-dededededede';
        harness.tx['teacherSubjectQualification']!['findMany']!.mockResolvedValue([
          { ...storedQualification(COLLEAGUE_ID), id: 'q-so' },
        ]);
        harness.tx['subject']!['findMany']!.mockResolvedValue([{ id: SO_WS, qualificationSubjectId: SUBJECT_ID }]);

        const stored = await request(http())
          .get('/api/v1/teacher-qualifications')
          .set('x-test-user', admin())
          .expect(200);
        expect(stored.body).toHaveLength(1);
        expect(stored.body[0]).not.toHaveProperty('viaSubjectId');

        const withDerived = await request(http())
          .get('/api/v1/teacher-qualifications?inherited=true')
          .set('x-test-user', admin())
          .expect(200);
        expect(withDerived.body).toHaveLength(2);
        expect(withDerived.body[1]).toMatchObject({
          id: `q-so:${SO_WS}`,
          subjectId: SO_WS,
          viaSubjectId: SUBJECT_ID,
          userId: COLLEAGUE_ID,
          kind: 'LEGITIMATION',
          validTo: '2030-06-30',
        });

        await request(http())
          .get('/api/v1/teacher-qualifications?inherited=kanske')
          .set('x-test-user', admin())
          .expect(400);
      });

      it('an admin replaces a teacher’s list wholesale', async () => {
        givenLockedRows(USERS, [{ id: COLLEAGUE_ID, role: 'TEACHER' }]);
        harness.tx['subject']!['findMany']!.mockResolvedValue([{ id: SUBJECT_ID }]);
        harness.tx['teacherSubjectQualification']!['findMany']!.mockResolvedValue([
          storedQualification(COLLEAGUE_ID),
        ]);

        const response = await request(http())
          .put(`/api/v1/teacher-qualifications/${COLLEAGUE_ID}`)
          .set('x-test-user', admin())
          .send({
            items: [
              { subjectId: SUBJECT_ID, minGradeLevel: 7, maxGradeLevel: 9, kind: 'LEGITIMATION', validTo: '2030-06-30' },
            ],
          })
          .expect(200);

        expect(response.body).toHaveLength(1);
        expect(harness.tx['teacherSubjectQualification']!['deleteMany']).toHaveBeenCalledWith({
          where: { userId: COLLEAGUE_ID },
        });
        expect(harness.tx['teacherSubjectQualification']!['createMany']).toHaveBeenCalledWith({
          data: [
            expect.objectContaining({
              schoolId: SCHOOL_ID,
              userId: COLLEAGUE_ID,
              subjectId: SUBJECT_ID,
              kind: 'LEGITIMATION',
              validTo: new Date('2030-06-30T00:00:00.000Z'),
            }),
          ],
        });
      });

      it('403s a teacher writing any list, their own included', async () => {
        await request(http())
          .put(`/api/v1/teacher-qualifications/${TEACHER_ID}`)
          .set('x-test-user', teacher())
          .send({ items: [] })
          .expect(403);
        expect(harness.tx['teacherSubjectQualification']!['deleteMany']).not.toHaveBeenCalled();
      });

      it('400s a reversed grade span and a subject outside the school, naming them', async () => {
        const reversed = await request(http())
          .put(`/api/v1/teacher-qualifications/${COLLEAGUE_ID}`)
          .set('x-test-user', admin())
          .send({ items: [{ subjectId: SUBJECT_ID, minGradeLevel: 9, maxGradeLevel: 7, kind: 'BEHORIG' }] })
          .expect(400);
        expect(JSON.stringify(reversed.body)).toContain('7–9, inte 9–7');

        givenLockedRows(USERS, [{ id: COLLEAGUE_ID, role: 'TEACHER' }]);
        harness.tx['subject']!['findMany']!.mockResolvedValue([]);
        const foreign = await request(http())
          .put(`/api/v1/teacher-qualifications/${COLLEAGUE_ID}`)
          .set('x-test-user', admin())
          .send({ items: [{ subjectId: SUBJECT_ID, minGradeLevel: 7, maxGradeLevel: 9, kind: 'BEHORIG' }] })
          .expect(400);
        expect(JSON.stringify(foreign.body)).toContain(SUBJECT_ID);
        expect(harness.tx['teacherSubjectQualification']!['deleteMany']).not.toHaveBeenCalled();
      });

      it('404s a write against a user RLS hides', async () => {
        givenLockedRows(USERS, []);
        await request(http())
          .put(`/api/v1/teacher-qualifications/${COLLEAGUE_ID}`)
          .set('x-test-user', admin())
          .send({ items: [] })
          .expect(404);
      });
    });

    describe('belastning (staffing load)', () => {
      const yearRow = () => ({
        startDate: new Date('2026-08-17T00:00:00.000Z'),
        endDate: new Date('2027-06-11T00:00:00.000Z'),
      });
      const requirementRow = (overrides: Record<string, unknown> = {}) => ({
        id: '50505050-5050-4050-8050-505050505050',
        subjectId: SUBJECT_ID,
        studentGroupId: GROUP_ID,
        teacherId: COLLEAGUE_ID,
        coTeacherId: null,
        lessonsPerWeek: 10,
        minutesPerLesson: 60,
        teacherLoadPercent: 100,
        coTeacherLoadPercent: 100,
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
        subject: { name: 'Matematik' },
        studentGroup: { name: '7A', gradeLevel: 7 },
        ...overrides,
      });

      beforeEach(() => {
        // clearAllMocks keeps implementations, so the behörighet list and the
        // roster reads an earlier test stubbed would reach the report here.
        harness.tx['teacherSubjectQualification']!['findMany']!.mockResolvedValue([]);
        harness.tx['schoolBreak']!['findMany']!.mockResolvedValue([]);
        harness.tx['user']!['findMany']!.mockResolvedValue([]);
        harness.tx['studentGroupMember']!['findMany']!.mockResolvedValue([]);
        harness.tx['academicYear']!['findUnique']!.mockResolvedValue(yearRow());
        harness.tx['staffingPolicy']!['findUnique']!.mockResolvedValue(storedPolicy());
        harness.tx['teacherEmployment']!['findMany']!.mockResolvedValue([
          storedEmployment(COLLEAGUE_ID),
          storedEmployment(TEACHER_ID, { signature: 'ME', employmentPercent: new Prisma.Decimal('100.000') }),
        ]);
        harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([
          requirementRow(),
          requirementRow({ id: '60606060-6060-4060-8060-606060606060', teacherId: TEACHER_ID, lessonsPerWeek: 2 }),
          requirementRow({ id: '70707070-7070-4070-8070-707070707070', teacherId: null, lessonsPerWeek: 3 }),
        ]);
      });

      it('an admin reads the whole school’s report', async () => {
        const response = await request(http())
          .get(`/api/v1/staffing/load?academicYearId=${YEAR_ID}&horizon=planned`)
          .set('x-test-user', admin())
          .expect(200);

        expect(response.body).toMatchObject({
          academicYearId: YEAR_ID,
          horizon: 'planned',
          year: { startDate: '2026-08-17', endDate: '2027-06-11' },
          qualificationsRecorded: false,
          totals: { teacherMinutesPerWeek: 720, lessonMinutesPerWeek: 900 },
        });
        expect(response.body.teachers).toHaveLength(2);
        expect(response.body.teachers).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              userId: COLLEAGUE_ID,
              targetMinutesPerWeek: 865,
              assignedMinutesPerWeek: 600,
              status: 'UNDER',
              subjects: [expect.objectContaining({ subjectName: 'Matematik', percentOfEmployment: 80 })],
            }),
          ]),
        );
        expect(response.body.unstaffedRequirements).toEqual([
          expect.objectContaining({ groupName: '7A', minutesPerWeek: 180, gradeSpan: { min: 7, max: 7 } }),
        ]);
      });

      it('a teacher reads their own row and none of the admin’s lists', async () => {
        const response = await request(http())
          .get(`/api/v1/staffing/load?academicYearId=${YEAR_ID}`)
          .set('x-test-user', teacher())
          .expect(200);

        expect(response.body.teachers).toEqual([
          expect.objectContaining({ userId: TEACHER_ID, assignedMinutesPerWeek: 120 }),
        ]);
        expect(response.body.unstaffedRequirements).toEqual([]);
      });

      it('400s a horizon that does not exist, naming the two that do, and a missing year', async () => {
        const response = await request(http())
          .get(`/api/v1/staffing/load?academicYearId=${YEAR_ID}&horizon=x`)
          .set('x-test-user', admin())
          .expect(400);
        expect(response.body.detail).toContain('"scheduled"');
        await request(http()).get('/api/v1/staffing/load').set('x-test-user', admin()).expect(400);
      });

      /** The grundschema: ten 60-minute Ma lessons of the colleague's in 7A, one parked. */
      const masterRow = (id: string, overrides: Record<string, unknown> = {}) => ({
        id,
        subjectId: SUBJECT_ID,
        studentGroupId: GROUP_ID,
        teacherId: COLLEAGUE_ID,
        coTeacherId: null,
        dayOfWeek: 1,
        startTime: new Date('1970-01-01T08:00:00.000Z'),
        endTime: new Date('1970-01-01T09:00:00.000Z'),
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
        isParked: false,
        subject: { name: 'Matematik' },
        studentGroup: { name: '7A' },
        extraGroups: [],
        ...overrides,
      });

      it('horizon=scheduled charges the grundschema through the handler: an untouched schedule reads as planned, the lists are not computed', async () => {
        harness.tx['masterLesson']!['findMany']!.mockResolvedValue([
          ...Array.from({ length: 10 }, (_, i) => masterRow(`80808080-8080-4080-8080-8080808080${String(i).padStart(2, '0')}`)),
          masterRow('80808080-8080-4080-8080-8080808080ff', { isParked: true }),
        ]);
        const response = await request(http())
          .get(`/api/v1/staffing/load?academicYearId=${YEAR_ID}&horizon=scheduled`)
          .set('x-test-user', admin())
          .expect(200);
        expect(response.body).toMatchObject({ horizon: 'scheduled', listsComputed: false, unstaffedRequirements: [] });
        expect(response.body.teachers).toHaveLength(2);
        expect(response.body.teachers).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ userId: COLLEAGUE_ID, assignedMinutesPerWeek: 600, requirementCount: 10 }),
            expect.objectContaining({ userId: TEACHER_ID, assignedMinutesPerWeek: 0 }),
          ]),
        );
      });

      describe('SCB:s Pedagogisk personal (GET /staffing/scb-file)', () => {
        const UNIT_ID = 'abababab-abab-4bab-8bab-abababababab';
        const path = `/api/v1/staffing/scb-file?academicYearId=${YEAR_ID}`;
        const givenSchool = () => {
          // One row answers both reads of the year: its bounds, its name and school.
          harness.tx['academicYear']!['findUnique']!.mockResolvedValue({
            ...yearRow(),
            name: '2026/27',
            school: { name: 'Norra skolan', timezone: 'Europe/Stockholm' },
          });
          harness.tx['teacherEmployment']!['findMany']!.mockResolvedValue([
            storedEmployment(COLLEAGUE_ID, { employmentForm: 'TILLSVIDARE', firstTeacherPercent: 10, lecturerPercent: null }),
            storedEmployment(TEACHER_ID, {
              signature: 'ME',
              employmentPercent: new Prisma.Decimal('100.000'),
              employmentForm: null,
              firstTeacherPercent: null,
              lecturerPercent: null,
            }),
          ]);
          harness.tx['subject']!['findMany']!.mockResolvedValue([
            { id: SUBJECT_ID, nationalCode: 'MA', code: 'MA', name: 'Matematik' },
          ]);
          harness.tx['academicYearTimplan']!['findMany']!.mockResolvedValue([
            { gradeLevel: 7, localTimplan: { schoolForm: 'GRUNDSKOLA' } },
          ]);
          harness.tx['schoolUnit']!['findMany']!.mockResolvedValue([
            { id: UNIT_ID, name: 'Norra skolan', code: '12345678', gradeFrom: 0, gradeTo: 9 },
          ]);
          harness.tx['teacherDuty']!['findMany']!.mockResolvedValue([]);
          // The roster reads ask Users too; only the names read selects firstName.
          harness.tx['user']!['findMany']!.mockImplementation((args: { select?: Record<string, unknown> }) =>
            Promise.resolve(
              args?.select && 'firstName' in args.select
                ? [
                    { id: COLLEAGUE_ID, firstName: 'Karin', lastName: 'Ols', role: 'TEACHER' },
                    { id: TEACHER_ID, firstName: 'Mats', lastName: 'Ek', role: 'TEACHER' },
                  ]
                : [],
            ),
          );
        };

        // clearAllMocks keeps answers: the tables this section filled answer
        // empty again, as the auto-vivified mock does, for the suites after it.
        afterEach(() => {
          for (const model of ['user', 'subject', 'academicYearTimplan', 'schoolUnit', 'teacherDuty']) {
            harness.tx[model]!['findMany']!.mockReset();
            harness.tx[model]!['findMany']!.mockResolvedValue([]);
          }
          harness.tx['academicYear']!['findUnique']!.mockReset();
        });

        it('an admin downloads the file: SCB’s text, the rows for a CSV, what is missing, and a läslogg entry per kind', async () => {
          givenSchool();
          const response = await request(http()).get(path).set('x-test-user', admin()).expect(200);

          expect(response.headers['cache-control']).toBe('no-store');
          expect(response.body).toMatchObject({
            filename: 'scb-pedagogisk-personal-2026-27.txt',
            matdatum: '2026-10-15',
            specVersionDate: '2026-05-07',
          });
          expect(response.body.columns).toHaveLength(80);
          const lines = (response.body.text as string).split('\r\n');
          expect(lines.pop()).toBe('');
          // No header row: Ek before Ols, each a person.
          expect(lines).toHaveLength(2);
          expect(lines.map((line) => line.split(';')[5])).toEqual(['Mats Ek', 'Karin Ols']);
          const [ek, ols] = response.body.rows as string[][];
          const at = (row: string[], name: string) => row[(response.body.columns as string[]).indexOf(name)];
          expect([at(ols!, 'SkolenhetsKod'), at(ols!, 'PersonNr'), at(ols!, 'AnstForm'), at(ols!, 'OmfLarare'), at(ols!, 'ForsteLarare'), at(ols!, 'OmfMatematik')]).toEqual(
            ['12345678', '', 'T', '80', '10', '100'],
          );
          expect(at(ek!, 'AnstForm')).toBe('');
          expect(response.body.missing).toEqual([
            { line: 1, name: 'Mats Ek', unit: 'Norra skolan', verksamhetstyp: '6', fields: ['ANSTFORM'] },
          ]);
          // Every teacher the file names, as EMPLOYMENT and as PEOPLE, in the read's transaction.
          const reads = recordedReads(harness.tx);
          expect(reads.map((read) => read.kind)).toEqual(['EMPLOYMENT', 'PEOPLE']);
          for (const read of reads) expect([...read.ids].sort()).toEqual([COLLEAGUE_ID, TEACHER_ID].sort());
        });

        it('is the admin’s alone: a teacher is refused at the guard, and nothing is read or recorded', async () => {
          givenSchool();
          await request(http()).get(path).set('x-test-user', teacher()).expect(403);
          await request(http()).get(path).expect(401);
          // Of the administrators, the ones who read HR data: a schemaläggare
          // without HR-läs is told so, by code, before anything is read.
          const planner = await request(http())
            .get(path)
            .set('x-test-user', asUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false } as never))
            .expect(403);
          expect(planner.body.code).toBe('HR_NOT_YOURS');
          await request(http())
            .get(path)
            .set('x-test-user', asUser({ adminProfile: 'SCHEMALAGGARE', hrRead: true } as never))
            .expect(200);
          harness.tx['teacherEmployment']!['findMany']!.mockClear();
          harness.tx['$executeRaw']!.mockClear();
          await request(http())
            .get(path)
            .set('x-test-user', asUser({ adminProfile: 'EXPEDITION' } as never))
            .expect(403);
          expect(harness.tx['teacherEmployment']!['findMany']).not.toHaveBeenCalled();
          expect(recordedReads(harness.tx)).toEqual([]);
        });

        it('400s a year that is not a uuid, and a missing one', async () => {
          await request(http()).get('/api/v1/staffing/scb-file?academicYearId=nope').set('x-test-user', admin()).expect(400);
          await request(http()).get('/api/v1/staffing/scb-file').set('x-test-user', admin()).expect(400);
        });

        it('404s a year RLS does not show, before anything is recorded', async () => {
          harness.tx['academicYear']!['findUnique']!.mockResolvedValue(null);
          await request(http()).get(path).set('x-test-user', admin()).expect(404);
          expect(recordedReads(harness.tx)).toEqual([]);
        });
      });

      describe('genomfört (GET /staffing/delivered)', () => {
        /** C (the published range) and E (who held what), as Postgres would answer them. */
        const givenCalendar = (published: boolean) => {
          const queryRaw = jest.fn((statement: { sql: string; values: unknown[] }) =>
            Promise.resolve(
              statement.sql.includes('GROUPING SETS')
                ? [{ masterLessonId: null, total: 1, day: null, aheadRows: 0, firstDate: published ? '2026-08-17' : null, lastDate: published ? '2027-06-11' : null }]
                : [
                    { kind: 'T', personId: COLLEAGUE_ID, role: 'LEAD', subjectId: SUBJECT_ID, studentGroupId: GROUP_ID, extraGroupIds: [], bucket: 'DELIVERED', minutes: 540, lessons: 9 },
                    { kind: 'T', personId: TEACHER_ID, role: 'SUBSTITUTE', subjectId: SUBJECT_ID, studentGroupId: GROUP_ID, extraGroupIds: [], bucket: 'DELIVERED', minutes: 60, lessons: 1 },
                    { kind: 'C', personId: COLLEAGUE_ID, role: 'LEAD', subjectId: SUBJECT_ID, studentGroupId: GROUP_ID, extraGroupIds: [], bucket: 'DELIVERED', minutes: 60, lessons: 1 },
                    ...(statement.sql.includes(`SELECT 'G'`)
                      ? [{ kind: 'G', personId: null, role: null, subjectId: SUBJECT_ID, studentGroupId: GROUP_ID, extraGroupIds: null, bucket: 'CANCELLED_MANUAL', minutes: 60, lessons: 1 }]
                      : []),
                  ],
            ),
          );
          Object.assign(harness.tx, { $queryRaw: queryRaw });
          harness.tx['academicYear']!['findUnique']!.mockImplementation((args: { select?: Record<string, unknown> }) =>
            Promise.resolve(args.select && 'school' in args.select ? { school: { timezone: 'Europe/Stockholm' } } : yearRow()),
          );
          harness.tx['masterLesson']!['findMany']!.mockResolvedValue([masterRow('80808080-8080-4080-8080-808080808001')]);
          return queryRaw;
        };

        it('an admin reads every teacher, the bortfall per group and the totals, ids only', async () => {
          givenCalendar(true);
          const response = await request(http())
            .get(`/api/v1/staffing/delivered?academicYearId=${YEAR_ID}&from=2026-09-07&to=2026-09-18`)
            .set('x-test-user', admin())
            .expect(200);
          expect(response.body).toMatchObject({
            academicYearId: YEAR_ID,
            from: '2026-09-07',
            to: '2026-09-18',
            loadModel: 'MINUTES',
            published: { from: '2026-08-17', through: '2027-06-11' },
            groupLosses: [expect.objectContaining({ studentGroupId: GROUP_ID, cancelledManual: 60, lessons: 1 })],
          });
          const colleague = response.body.teachers.find((row: { userId: string }) => row.userId === COLLEAGUE_ID);
          // Planned 10 × 60 a week over two weeks; one Monday lesson a week scheduled.
          expect(colleague).toMatchObject({ planned: 1200, scheduled: 120, delivered: 540, coveredByOthersMinutes: 60 });
          const me = response.body.teachers.find((row: { userId: string }) => row.userId === TEACHER_ID);
          expect(me).toMatchObject({ delivered: 60, substituteMinutes: 60 });
          expect(response.body.totals).toMatchObject({ delivered: 600, substituteMinutes: 60 });
          expect(JSON.stringify(response.body)).not.toMatch(/firstName|lastName|email/);
        });

        it('a teacher reads their own row alone, with no bortfall per group and no totals', async () => {
          const queryRaw = givenCalendar(true);
          const response = await request(http())
            .get(`/api/v1/staffing/delivered?academicYearId=${YEAR_ID}&from=2026-09-07&to=2026-09-18`)
            .set('x-test-user', asUser({ role: 'TEACHER' as never }))
            .expect(200);
          expect(response.body.teachers.map((row: { userId: string }) => row.userId)).toEqual([TEACHER_ID]);
          expect(response.body.groupLosses).toEqual([]);
          expect(response.body.totals).toBeNull();
          // E was asked for their id, not filtered afterwards.
          const e = queryRaw.mock.calls[1]![0] as { sql: string; values: unknown[] };
          expect(e.values).toContain(TEACHER_ID);
          expect(e.sql).not.toContain(`SELECT 'G'`);
        });

        it('400s a start after its end and a malformed day, in Swedish; 404s a hidden year', async () => {
          givenCalendar(true);
          const reversed = await request(http())
            .get(`/api/v1/staffing/delivered?academicYearId=${YEAR_ID}&from=2026-10-01&to=2026-09-01`)
            .set('x-test-user', admin())
            .expect(400);
          expect(JSON.stringify(reversed.body)).toContain('periodens början ligger efter dess slut');
          await request(http())
            .get(`/api/v1/staffing/delivered?academicYearId=${YEAR_ID}&from=2026-02-30`)
            .set('x-test-user', admin())
            .expect(400);
          await request(http()).get('/api/v1/staffing/delivered').set('x-test-user', admin()).expect(400);
          harness.tx['academicYear']!['findUnique']!.mockResolvedValue(null);
          await request(http())
            .get(`/api/v1/staffing/delivered?academicYearId=${YEAR_ID}`)
            .set('x-test-user', admin())
            .expect(404);
        });

        it('says so when nothing is published, and asks no crediting statement', async () => {
          const queryRaw = givenCalendar(false);
          const response = await request(http())
            .get(`/api/v1/staffing/delivered?academicYearId=${YEAR_ID}&from=2026-09-07&to=2026-09-18`)
            .set('x-test-user', admin())
            .expect(200);
          expect(response.body.published).toBeNull();
          expect(response.body.notices.map((notice: { code: string }) => notice.code)).toContain('STAFFING_NOTHING_PUBLISHED');
          expect(queryRaw).toHaveBeenCalledTimes(1);
        });

        it('403s a pupil and a guardian, and 401s an integration key', async () => {
          for (const role of ['STUDENT', 'GUARDIAN']) {
            await request(http())
              .get(`/api/v1/staffing/delivered?academicYearId=${YEAR_ID}`)
              .set('x-test-user', asUser({ role: role as never }))
              .expect(403);
          }
          await request(http())
            .get(`/api/v1/staffing/delivered?academicYearId=${YEAR_ID}`)
            .set('x-api-key', `sp_${'a'.repeat(48)}`)
            .expect(401);
        });
      });

      it('404s a year RLS hides', async () => {
        harness.tx['academicYear']!['findUnique']!.mockResolvedValue(null);
        await request(http())
          .get(`/api/v1/staffing/load?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .expect(404);
      });

      it('ranks the staff for one row for an admin; 403 for a teacher, 400 without an id, 404 for a hidden row', async () => {
        harness.tx['teachingRequirement']!['findUnique']!.mockResolvedValue({
          academicYearId: YEAR_ID,
          subjectId: SUBJECT_ID,
          studentGroup: { predecessorId: null },
        });
        // The staff read selects the role and the mark: a row without them is nobody who may be offered a post.
        harness.tx['user']!['findMany']!.mockResolvedValue([
          { id: COLLEAGUE_ID, role: 'TEACHER', teaches: false },
          { id: TEACHER_ID, role: 'TEACHER', teaches: false },
        ]);
        const response = await request(http())
          .get(`/api/v1/staffing/suggest-teachers?requirementId=70707070-7070-4070-8070-707070707070`)
          .set('x-test-user', admin())
          .expect(200);
        expect(response.body).toMatchObject({
          requirementId: '70707070-7070-4070-8070-707070707070',
          teacherMinutesPerWeek: 180,
          qualificationsRecorded: false,
        });
        // Both teach 7A Ma already; the colleague has 865 − 600 − 180 = 85
        // left, the teacher 1080 − 120 − 180 = 780, so the teacher first.
        expect(response.body.candidates).toEqual([
          expect.objectContaining({ userId: TEACHER_ID, remainingMinutesPerWeek: 780, wouldExceed: false }),
          expect.objectContaining({ userId: COLLEAGUE_ID, remainingMinutesPerWeek: 85, teachesGroupAlready: true }),
        ]);

        await request(http())
          .get(`/api/v1/staffing/suggest-teachers?requirementId=70707070-7070-4070-8070-707070707070`)
          .set('x-test-user', teacher())
          .expect(403);
        await request(http())
          .get('/api/v1/staffing/suggest-teachers')
          .set('x-test-user', admin())
          .expect(400);
        // Delade lektioner: a share is asked for by its length, and only one
        // nobody teaches; the row here has no share at all.
        const noShare = await request(http())
          .get(`/api/v1/staffing/suggest-teachers?requirementId=70707070-7070-4070-8070-707070707070&shareMinutes=60`)
          .set('x-test-user', admin())
          .expect(400);
        expect(noShare.body.detail).toContain('ingen andel utan lärare');
        await request(http())
          .get(`/api/v1/staffing/suggest-teachers?requirementId=70707070-7070-4070-8070-707070707070&shareMinutes=sextio`)
          .set('x-test-user', admin())
          .expect(400);
        harness.tx['teachingRequirement']!['findUnique']!.mockResolvedValue(null);
        await request(http())
          .get(`/api/v1/staffing/suggest-teachers?requirementId=70707070-7070-4070-8070-707070707070`)
          .set('x-test-user', admin())
          .expect(404);
      });

      it('names last year’s teacher of the subject, and ranks them before room left', async () => {
        const PREDECESSOR_GROUP = '80808080-8080-4080-8080-808080808080';
        harness.tx['teachingRequirement']!['findUnique']!.mockResolvedValue({
          academicYearId: YEAR_ID,
          subjectId: SUBJECT_ID,
          studentGroup: { predecessorId: PREDECESSOR_GROUP },
        });
        // The staff read selects the role and the mark: a row without them is nobody who may be offered a post.
        harness.tx['user']!['findMany']!.mockResolvedValue([
          { id: COLLEAGUE_ID, role: 'TEACHER', teaches: false },
          { id: TEACHER_ID, role: 'TEACHER', teaches: false },
        ]);
        const thisYear = [
          requirementRow(),
          requirementRow({ id: '60606060-6060-4060-8060-606060606060', teacherId: TEACHER_ID, lessonsPerWeek: 2 }),
          requirementRow({ id: '70707070-7070-4070-8070-707070707070', teacherId: null, lessonsPerWeek: 3 }),
        ];
        harness.tx['teachingRequirement']!['findMany']!.mockImplementation(((args: { where: Record<string, unknown> }) =>
          Promise.resolve(
            args.where['studentGroupId'] === PREDECESSOR_GROUP
              ? [
                  {
                    teacherId: null,
                    coTeacherId: COLLEAGUE_ID,
                    studentGroup: { name: '6A', academicYear: { name: '2025/26' } },
                  },
                ]
              : thisYear,
          )) as never);

        const response = await request(http())
          .get(`/api/v1/staffing/suggest-teachers?requirementId=70707070-7070-4070-8070-707070707070`)
          .set('x-test-user', admin())
          .expect(200);

        expect(response.body.lastYear).toEqual({ groupName: '6A', yearName: '2025/26' });
        // Without continuity the teacher (780 left) leads the colleague (85
        // left); the colleague co-taught 6A Ma last year, which ranks first.
        expect(response.body.candidates).toEqual([
          expect.objectContaining({ userId: COLLEAGUE_ID, taughtLastYear: true, remainingMinutesPerWeek: 85 }),
          expect.objectContaining({ userId: TEACHER_ID, taughtLastYear: false, remainingMinutesPerWeek: 780 }),
        ]);
        expect(harness.tx['teachingRequirement']!['findMany']!).toHaveBeenLastCalledWith(
          expect.objectContaining({ where: { studentGroupId: PREDECESSOR_GROUP, subjectId: SUBJECT_ID } }),
        );
        // Back to the block's own stub, which later blocks have always inherited.
        harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue(thisYear);
      });

      it('lists the unstaffed rows for an admin, and 403s a teacher', async () => {
        const response = await request(http())
          .get(`/api/v1/staffing/unstaffed?academicYearId=${YEAR_ID}`)
          .set('x-test-user', admin())
          .expect(200);
        expect(response.body).toEqual([
          expect.objectContaining({ subjectName: 'Matematik', groupName: '7A', minutesPerWeek: 180 }),
        ]);

        await request(http())
          .get(`/api/v1/staffing/unstaffed?academicYearId=${YEAR_ID}`)
          .set('x-test-user', teacher())
          .expect(403);
      });
    });

    describe('uppdrag (teacher duties)', () => {
      const DUTY_ID = '80808080-8080-4080-8080-808080808080';
      const CONSTRAINT_ID = '90909090-9090-4090-8090-909090909090';
      const DUTIES: LockedTable = {
        name: 'TeacherDuties',
        columns: ['id', 'schoolId', 'userId', 'academicYearId', 'label', 'validFrom', 'validTo'],
        lock: 'FOR NO KEY UPDATE',
      };
      const storedDuty = (overrides: Record<string, unknown> = {}) => ({
        id: DUTY_ID,
        schoolId: SCHOOL_ID,
        userId: COLLEAGUE_ID,
        academicYearId: YEAR_ID,
        kind: 'RASTVAKT',
        label: 'Rastvakt tisdag',
        minutesPerWeek: 20,
        countsAsTeaching: false,
        subjectId: null,
        studentGroupId: null,
        note: null,
        validFrom: null,
        validTo: null,
        createdAt: new Date('2026-09-01T00:00:00.000Z'),
        updatedAt: new Date('2026-09-01T00:00:00.000Z'),
        // Its times through their links (20261017090000).
        slots: [{ availabilityConstraint: { dayOfWeek: 2, startTime: wallClock('10:00'), endTime: wallClock('10:20') } }],
        ...overrides,
      });
      const body = {
        userId: COLLEAGUE_ID,
        academicYearId: YEAR_ID,
        kind: 'RASTVAKT',
        label: 'Rastvakt tisdag',
        minutesPerWeek: 20,
        blockedSlot: { dayOfWeek: 2, startTime: '10:00', endTime: '10:20' },
      };

      it('an admin lists, creates with a slot, patches and deletes — every handler reached', async () => {
        harness.tx['teacherDuty']!['findMany']!.mockResolvedValue([storedDuty()]);
        const list = await request(http())
          .get(`/api/v1/teacher-duties?academicYearId=${YEAR_ID}&userId=${COLLEAGUE_ID}`)
          .set('x-test-user', admin())
          .expect(200);
        expect(list.body).toEqual([
          expect.objectContaining({
            id: DUTY_ID,
            validFrom: null,
            validTo: null,
            slots: [{ dayOfWeek: 2, startTime: '10:00', endTime: '10:20' }],
            // The previous web's field, for one release.
            blockedSlot: { dayOfWeek: 2, startTime: '10:00', endTime: '10:20' },
          }),
        ]);
        expect(harness.tx['teacherDuty']!['findMany']).toHaveBeenCalledWith(
          expect.objectContaining({ where: { academicYearId: YEAR_ID, userId: COLLEAGUE_ID } }),
        );

        // The staff lock, then the year's bounds FOR SHARE for the Till.
        const yearBounds: LockedTable = { name: 'AcademicYears', columns: ['id', 'startDate', 'endDate'], lock: 'FOR SHARE' };
        Object.assign(harness.tx, {
          $queryRaw: jest.fn((...call: unknown[]) =>
            Promise.resolve(
              rawSql(call).includes('"AcademicYears"')
                ? lockingRead(yearBounds, [{ id: YEAR_ID, startDate: new Date('2026-08-17T00:00:00.000Z'), endDate: new Date('2027-06-11T00:00:00.000Z') }], call)
                : lockingRead(USERS, [{ id: COLLEAGUE_ID, role: 'TEACHER' }], call),
            ),
          ),
        });
        harness.tx['availabilityConstraint']!['create']!.mockResolvedValue({ id: CONSTRAINT_ID });
        harness.tx['teacherDuty']!['create']!.mockResolvedValue({ id: DUTY_ID });
        harness.tx['teacherDuty']!['findUniqueOrThrow']!.mockResolvedValue(storedDuty());
        const created = await request(http())
          .post('/api/v1/teacher-duties')
          .set('x-test-user', admin())
          .send({ ...body, blockedSlot: undefined, slots: [body.blockedSlot], validTo: '2026-12-18' })
          .expect(201);
        expect(created.body).toMatchObject({ id: DUTY_ID, slots: [{ dayOfWeek: 2, startTime: '10:00', endTime: '10:20' }] });
        expect(harness.tx['availabilityConstraint']!['create']).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ resourceType: 'TEACHER', type: 'UNAVAILABLE', userId: COLLEAGUE_ID, dayOfWeek: 2 }),
          }),
        );
        expect(harness.tx['teacherDutySlot']!['createMany']).toHaveBeenCalledWith({
          data: [{ schoolId: SCHOOL_ID, teacherDutyId: DUTY_ID, availabilityConstraintId: CONSTRAINT_ID }],
        });
        expect(harness.tx['teacherDuty']!['create']).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ validFrom: null, validTo: new Date('2026-12-18T00:00:00.000Z') }) }),
        );

        givenLockedRows(DUTIES, [storedDuty()]);
        harness.tx['teacherDuty']!['update']!.mockResolvedValue(storedDuty({ minutesPerWeek: 30 }));
        const patched = await request(http())
          .patch(`/api/v1/teacher-duties/${DUTY_ID}`)
          .set('x-test-user', admin())
          .send({ minutesPerWeek: 30, countsAsTeaching: true })
          .expect(200);
        expect(patched.body).toMatchObject({ minutesPerWeek: 30 });

        harness.tx['teacherDutySlot']!['findMany']!.mockResolvedValue([{ availabilityConstraintId: CONSTRAINT_ID }]);
        await request(http())
          .delete(`/api/v1/teacher-duties/${DUTY_ID}`)
          .set('x-test-user', admin())
          .expect(204);
        expect(harness.tx['teacherDuty']!['delete']).toHaveBeenCalledWith({ where: { id: DUTY_ID } });
        expect(harness.tx['availabilityConstraint']!['deleteMany']).toHaveBeenCalledWith({
          where: { id: { in: [CONSTRAINT_ID] } },
        });
      });

      it('a teacher reads their own uppdrag, 403s on a colleague’s, and writes nothing', async () => {
        harness.tx['teacherDuty']!['findMany']!.mockResolvedValue([storedDuty({ userId: TEACHER_ID })]);
        await request(http())
          .get(`/api/v1/teacher-duties?academicYearId=${YEAR_ID}`)
          .set('x-test-user', teacher())
          .expect(200);
        expect(harness.tx['teacherDuty']!['findMany']).toHaveBeenCalledWith(
          expect.objectContaining({ where: { academicYearId: YEAR_ID, userId: TEACHER_ID } }),
        );

        await request(http())
          .get(`/api/v1/teacher-duties?academicYearId=${YEAR_ID}&userId=${COLLEAGUE_ID}`)
          .set('x-test-user', teacher())
          .expect(403);

        await request(http()).post('/api/v1/teacher-duties').set('x-test-user', teacher()).send(body).expect(403);
        await request(http())
          .patch(`/api/v1/teacher-duties/${DUTY_ID}`)
          .set('x-test-user', teacher())
          .send({ minutesPerWeek: 30 })
          .expect(403);
        await request(http())
          .delete(`/api/v1/teacher-duties/${DUTY_ID}`)
          .set('x-test-user', teacher())
          .expect(403);
        expect(harness.tx['teacherDuty']!['create']).not.toHaveBeenCalled();
        expect(harness.tx['teacherDuty']!['update']).not.toHaveBeenCalled();
        expect(harness.tx['teacherDuty']!['delete']).not.toHaveBeenCalled();
      });

      it('400s what the table would refuse, a slot off the grid and a constraint id in the body', async () => {
        const tooMuch = await request(http())
          .post('/api/v1/teacher-duties')
          .set('x-test-user', admin())
          .send({ ...body, minutesPerWeek: 2401 })
          .expect(400);
        expect(JSON.stringify(tooMuch.body)).toContain('minutesPerWeek: högst 2400 minuter');

        const offGrid = await request(http())
          .post('/api/v1/teacher-duties')
          .set('x-test-user', admin())
          .send({ ...body, blockedSlot: { dayOfWeek: 2, startTime: '10:00', endTime: '10:22' } })
          .expect(400);
        expect(offGrid.body.detail).toContain('blockedSlot.endTime');

        await request(http())
          .patch(`/api/v1/teacher-duties/${DUTY_ID}`)
          .set('x-test-user', admin())
          .send({ blockedConstraintId: CONSTRAINT_ID })
          .expect(400);
        await request(http())
          .get('/api/v1/teacher-duties?academicYearId=2026')
          .set('x-test-user', admin())
          .expect(400);
        expect(harness.tx['teacherDuty']!['create']).not.toHaveBeenCalled();
      });

      it('404s a duty RLS hides, and 409s a slot the database refuses to link', async () => {
        givenLockedRows(DUTIES, []);
        await request(http())
          .patch(`/api/v1/teacher-duties/${DUTY_ID}`)
          .set('x-test-user', admin())
          .send({ minutesPerWeek: 30 })
          .expect(404);
        await request(http())
          .delete(`/api/v1/teacher-duties/${DUTY_ID}`)
          .set('x-test-user', admin())
          .expect(404);

        givenLockedRows(USERS, [{ id: COLLEAGUE_ID, role: 'TEACHER' }]);
        harness.tx['availabilityConstraint']!['create']!.mockResolvedValue({ id: CONSTRAINT_ID });
        harness.tx['teacherDuty']!['create']!.mockResolvedValue({ id: DUTY_ID });
        // The link is the row the database refuses (TeacherDutySlots_are_the_teachers).
        harness.tx['teacherDutySlot']!['createMany']!.mockRejectedValue(
          new Prisma.PrismaClientKnownRequestError('TEACHER_DUTY_BLOCK_MISMATCH: x', {
            code: 'P2010',
            clientVersion: Prisma.prismaVersion.client,
            meta: {
              driverAdapterError: {
                cause: {
                  originalCode: 'TD409',
                  originalMessage: 'TEACHER_DUTY_BLOCK_MISMATCH: x',
                  detail: `teacherDutyId=${DUTY_ID} availabilityConstraintId=${CONSTRAINT_ID}`,
                  kind: 'postgres',
                },
              },
            },
          }),
        );
        const refused = await request(http())
          .post('/api/v1/teacher-duties')
          .set('x-test-user', admin())
          .send(body)
          .expect(409);
        expect(refused.body.code).toBe('TEACHER_DUTY_BLOCK_MISMATCH');
        harness.tx['teacherDuty']!['create']!.mockReset();
      });

      it('400s an uppdrag for a pupil, naming why', async () => {
        givenLockedRows(USERS, [{ id: COLLEAGUE_ID, role: 'STUDENT' }]);
        const response = await request(http())
          .post('/api/v1/teacher-duties')
          .set('x-test-user', admin())
          .send(body)
          .expect(400);
        expect(response.body.detail).toBe('Ett uppdrag hör till en lärare. Elever och vårdnadshavare undervisar inte.');
      });
    });
  });

  describe('lokala timplaner', () => {
    /*
     * A school's own timplan and the decision that fixes it. TEACHER reads the
     * three GETs; every write is the admin's and stops at the guard for anyone
     * else — so each verb has an admin round trip that reaches its handler,
     * and the decided-state rules (409 TIMPLAN_IS_DECIDED) are asserted over
     * HTTP with the problem code a client acts on.
     */
    const PLAN_ID = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
    const COPY_ID = 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2';
    const VERSION_ID = 'c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3';
    const ADMIN_USER_ID = '22222222-2222-4222-8222-222222222222';
    const teacher = () => asUser({ role: 'TEACHER' as never });
    const student = () => asUser({ role: 'STUDENT' as never });

    const MODELS = ['localTimplan', 'localTimplanEntry', 'nationalTimplanVersion', 'nationalSubject', 'subject'];
    /**
     * clearAllMocks keeps implementations, and a plan stubbed here must not
     * answer a subjects test further down. Reset to the harness's defaults —
     * every findMany an empty table — before and after each case.
     */
    const resetModels = () => {
      for (const model of MODELS) {
        for (const method of Object.values(harness.tx[model]!)) method.mockReset();
        harness.tx[model]!['findMany']!.mockResolvedValue([]);
      }
    };
    beforeEach(resetModels);
    afterEach(resetModels);

    const storedPlan = (overrides: Record<string, unknown> = {}) => ({
      id: PLAN_ID,
      schoolId: SCHOOL_ID,
      name: 'Grundskolan 2024',
      schoolForm: 'GRUNDSKOLA',
      nationalTimplanVersionId: VERSION_ID,
      planningWeeks: new Prisma.Decimal('35.6'),
      status: 'DRAFT',
      decidedAt: null,
      decidedByUserId: null,
      decisionNote: null,
      copiedFromId: null,
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
      updatedAt: new Date('2026-09-01T00:00:00.000Z'),
      ...overrides,
    });
    const decidedPlan = () =>
      storedPlan({
        status: 'DECIDED',
        decidedAt: new Date('2026-05-12T10:00:00.000Z'),
        decidedByUserId: ADMIN_USER_ID,
        decisionNote: 'Beslutat av huvudman 2026-05-12',
      });
    const maEntry = (gradeLevel: number, minutesPerWeek: number) => ({
      id: `e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e${gradeLevel}`,
      subjectId: SUBJECT_ID,
      gradeLevel,
      minutesPerWeek,
      note: null,
    });

    /** Bilaga 1's matematik cells and the pool, as the check reads them. */
    const givenTheStatute = () => {
      harness.tx['nationalTimplanVersion']!['findUnique']!.mockImplementation(
        (args: { select?: { entries?: unknown } }) =>
          Promise.resolve(
            args.select?.entries
              ? {
                  code: 'SFS2023:945/B1',
                  schoolForm: 'GRUNDSKOLA',
                  totalHours: 6890,
                  skolansValHours: 600,
                  reductionCapPercent: 20,
                  appliesFromCohortTerm: 'HT2024',
                  entries: [
                    { subjectCode: 'MA', stage: 'LAG', hours: 420, minimumHoursPerChild: null, protectedFromReduction: true },
                  ],
                }
              : { code: 'SFS2023:945/B1', schoolForm: 'GRUNDSKOLA' },
          ),
      );
      harness.tx['nationalSubject']!['findMany']!.mockResolvedValue([
        { code: 'MA', name: 'Matematik', parentCode: null },
      ]);
    };

    /** The decided-plan trigger's refusal, as @prisma/adapter-pg delivers it. */
    const triggerRefusal = () => {
      const message = 'TIMPLAN_IS_DECIDED: lokal timplan "Grundskolan 2024" är beslutad och dess poster kan inte ändras';
      return new Prisma.PrismaClientKnownRequestError(`Database error. Code: \`TP409\`. Message: \`${message}\``, {
        code: 'P2039',
        clientVersion: Prisma.prismaVersion.client,
        meta: {
          driverAdapterError: {
            cause: { originalCode: 'TP409', originalMessage: message, detail: `localTimplanId=${PLAN_ID}` },
          },
        },
      });
    };

    it('an admin creates a plan, and reads planningWeeks back as a number', async () => {
      givenTheStatute();
      harness.tx['localTimplan']!['create']!.mockResolvedValue(storedPlan());

      const response = await request(http())
        .post('/api/v1/local-timplans')
        .set('x-test-user', admin())
        .send({ name: 'Grundskolan 2024', schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: VERSION_ID })
        .expect(201);

      expect(response.body).toMatchObject({ id: PLAN_ID, planningWeeks: 35.6, status: 'DRAFT', entries: [] });
      expect(harness.tx['localTimplan']!['create']).toHaveBeenCalledWith({
        data: expect.objectContaining({ schoolId: SCHOOL_ID, planningWeeks: '35.6' }),
      });
    });

    it('an admin lists, reads, renames and deletes a plan', async () => {
      harness.tx['localTimplan']!['findMany']!.mockResolvedValueOnce([
        { ...storedPlan(), _count: { entries: 3 } },
      ]);
      const list = await request(http()).get('/api/v1/local-timplans').set('x-test-user', admin()).expect(200);
      expect(list.body).toEqual([expect.objectContaining({ id: PLAN_ID, entryCount: 3, planningWeeks: 35.6 })]);

      harness.tx['localTimplan']!['findUnique']!.mockResolvedValueOnce({ ...storedPlan(), entries: [maEntry(4, 180)] });
      const one = await request(http()).get(`/api/v1/local-timplans/${PLAN_ID}`).set('x-test-user', admin()).expect(200);
      expect(one.body.entries).toEqual([expect.objectContaining({ gradeLevel: 4, minutesPerWeek: 180 })]);

      harness.tx['localTimplan']!['findUnique']!.mockResolvedValueOnce(storedPlan());
      harness.tx['localTimplan']!['update']!.mockResolvedValueOnce(storedPlan({ name: 'Grundskolan 2025' }));
      await request(http())
        .patch(`/api/v1/local-timplans/${PLAN_ID}`)
        .set('x-test-user', admin())
        .send({ name: 'Grundskolan 2025', planningWeeks: 36 })
        .expect(200);
      expect(harness.tx['localTimplan']!['update']).toHaveBeenCalledWith({
        where: { id: PLAN_ID },
        data: { name: 'Grundskolan 2025', planningWeeks: '36.0' },
      });

      harness.tx['localTimplan']!['delete']!.mockResolvedValueOnce(decidedPlan());
      const gone = await request(http())
        .delete(`/api/v1/local-timplans/${PLAN_ID}`)
        .set('x-test-user', admin())
        .expect(204);
      expect(gone.body).toEqual({});
    });

    it('an admin replaces the entries and gets the verdicts back in the same answer', async () => {
      givenTheStatute();
      harness.tx['localTimplan']!['findUnique']!
        .mockResolvedValueOnce(storedPlan())
        .mockResolvedValueOnce({ ...storedPlan(), entries: [maEntry(1, 236), maEntry(2, 236), maEntry(3, 235)] });
      harness.tx['subject']!['findMany']!
        .mockResolvedValueOnce([{ id: SUBJECT_ID }])
        .mockResolvedValueOnce([{ id: SUBJECT_ID, name: 'Matematik', nationalCode: 'MA', countsTowardTimplan: true }]);

      const response = await request(http())
        .put(`/api/v1/local-timplans/${PLAN_ID}/entries`)
        .set('x-test-user', admin())
        .send({
          entries: [
            { subjectId: SUBJECT_ID, gradeLevel: 1, minutesPerWeek: 236 },
            { subjectId: SUBJECT_ID, gradeLevel: 2, minutesPerWeek: 236 },
            { subjectId: SUBJECT_ID, gradeLevel: 3, minutesPerWeek: 235, note: 'skolans val' },
          ],
        })
        .expect(200);

      expect(response.body.plan.entries).toHaveLength(3);
      expect(response.body.check.verdicts[0]).toMatchObject({
        code: 'TIMPLAN_PROTECTED_SUBJECT_REDUCED',
        severity: 'warning',
        message: 'Matematik i lågstadiet: 419,4 h planerat, 0,6 h under målet 420 h. Ämnet får inte minskas för skolans val.',
      });
      expect(harness.tx['localTimplanEntry']!['createMany']).toHaveBeenCalledWith({
        data: expect.arrayContaining([
          expect.objectContaining({ schoolId: SCHOOL_ID, localTimplanId: PLAN_ID, gradeLevel: 3, note: 'skolans val' }),
        ]),
      });
    });

    it('an admin decides a draft, stamped with their own id', async () => {
      harness.tx['localTimplan']!['findUnique']!
        .mockResolvedValueOnce(storedPlan())
        .mockResolvedValueOnce(decidedPlan());
      harness.tx['localTimplan']!['updateMany']!.mockResolvedValueOnce({ count: 1 });

      const response = await request(http())
        .post(`/api/v1/local-timplans/${PLAN_ID}/decide`)
        .set('x-test-user', admin())
        .send({ decisionNote: 'Beslutat av huvudman 2026-05-12' })
        .expect(200);

      expect(response.body).toMatchObject({ status: 'DECIDED', decidedByUserId: ADMIN_USER_ID });
      expect(harness.tx['localTimplan']!['updateMany']).toHaveBeenCalledWith({
        where: { id: PLAN_ID, status: 'DRAFT' },
        data: expect.objectContaining({ decidedByUserId: ADMIN_USER_ID, status: 'DECIDED' }),
      });
    });

    it('an admin reopens a decided plan, and copies one, each into a new draft (201)', async () => {
      for (const action of ['reopen', 'copy']) {
        harness.tx['localTimplan']!['findUnique']!
          .mockResolvedValueOnce({ ...decidedPlan(), entries: [maEntry(4, 180)] })
          .mockResolvedValueOnce({ ...storedPlan({ id: COPY_ID, copiedFromId: PLAN_ID }), entries: [maEntry(4, 180)] });
        harness.tx['localTimplan']!['create']!.mockResolvedValueOnce(storedPlan({ id: COPY_ID }));

        const response = await request(http())
          .post(`/api/v1/local-timplans/${PLAN_ID}/${action}`)
          .set('x-test-user', admin())
          .send({})
          .expect(201);

        expect(response.body).toMatchObject({ id: COPY_ID, copiedFromId: PLAN_ID, status: 'DRAFT' });
      }
      expect(harness.tx['localTimplan']!['create']!.mock.calls.map((call) => call[0].data.name)).toEqual([
        'Grundskolan 2024 (utkast)',
        'Grundskolan 2024 (kopia)',
      ]);
      expect(harness.tx['localTimplanEntry']!['createMany']).toHaveBeenCalledTimes(2);
    });

    it('a teacher reads the list, a plan and its check — and a pupil reads none of them here', async () => {
      givenTheStatute();
      await request(http()).get('/api/v1/local-timplans').set('x-test-user', teacher()).expect(200);

      harness.tx['localTimplan']!['findUnique']!.mockResolvedValueOnce({ ...storedPlan(), entries: [] });
      await request(http()).get(`/api/v1/local-timplans/${PLAN_ID}`).set('x-test-user', teacher()).expect(200);

      harness.tx['localTimplan']!['findUnique']!.mockResolvedValueOnce({ ...storedPlan(), entries: [] });
      const check = await request(http())
        .get(`/api/v1/local-timplans/${PLAN_ID}/check`)
        .set('x-test-user', teacher())
        .expect(200);
      expect(check.body).toMatchObject({ localTimplanId: PLAN_ID, total: { guaranteedHours: 6890 } });
      // An empty plan is under mål everywhere; it is still a 200 with warnings, not a refusal.
      expect(check.body.verdicts.map((v: { code: string }) => v.code)).toEqual([
        'TIMPLAN_PROTECTED_SUBJECT_REDUCED',
        'TIMPLAN_TOTAL_BELOW_GUARANTEE',
      ]);

      for (const role of [student(), asUser({ role: 'GUARDIAN' as never })]) {
        await request(http()).get('/api/v1/local-timplans').set('x-test-user', role).expect(403);
      }
    });

    it('403s every write for a teacher, before any table is touched', async () => {
      const writes: [string, string, object][] = [
        ['post', '/api/v1/local-timplans', { name: 'X', schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: VERSION_ID }],
        ['patch', `/api/v1/local-timplans/${PLAN_ID}`, { name: 'X' }],
        ['delete', `/api/v1/local-timplans/${PLAN_ID}`, {}],
        ['put', `/api/v1/local-timplans/${PLAN_ID}/entries`, { entries: [] }],
        ['post', `/api/v1/local-timplans/${PLAN_ID}/decide`, { decisionNote: 'x' }],
        ['post', `/api/v1/local-timplans/${PLAN_ID}/reopen`, {}],
        ['post', `/api/v1/local-timplans/${PLAN_ID}/copy`, {}],
      ];
      for (const [verb, path, body] of writes) {
        const agent = request(http()) as unknown as Record<string, (p: string) => request.Test>;
        await agent[verb]!(path).set('x-test-user', teacher()).send(body).expect(403);
      }
      for (const method of ['findUnique', 'create', 'update', 'updateMany', 'delete']) {
        expect(harness.tx['localTimplan']![method]).not.toHaveBeenCalled();
      }
    });

    it('400s a body the table would refuse, naming the field, before the database', async () => {
      const weeks = await request(http())
        .post('/api/v1/local-timplans')
        .set('x-test-user', admin())
        .send({ name: 'X', schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: VERSION_ID, planningWeeks: 41 })
        .expect(400);
      expect(JSON.stringify(weeks.body)).toContain('planningWeeks: högst 40,0 veckor.');

      await request(http())
        .post('/api/v1/local-timplans')
        .set('x-test-user', admin())
        .send({ name: '   ', schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: VERSION_ID })
        .expect(400);

      const grade = await request(http())
        .put(`/api/v1/local-timplans/${PLAN_ID}/entries`)
        .set('x-test-user', admin())
        .send({ entries: [{ subjectId: SUBJECT_ID, gradeLevel: 12, minutesPerWeek: 60 }] })
        .expect(400);
      expect(JSON.stringify(grade.body)).toContain('gradeLevel: högsta årskurs är 11.');

      await request(http())
        .post(`/api/v1/local-timplans/${PLAN_ID}/decide`)
        .set('x-test-user', admin())
        .send({ decisionNote: '  ' })
        .expect(400);

      await request(http())
        .patch(`/api/v1/local-timplans/${PLAN_ID}`)
        .set('x-test-user', admin())
        .send({ schoolForm: 'SAMESKOLA' })
        .expect(400);

      await request(http()).get('/api/v1/local-timplans/not-a-uuid').set('x-test-user', admin()).expect(400);

      // A list of lists: ValidateNested used to descend into it, the pipe let
      // it through, and the service read cells without a subject (a 500).
      const nested = await request(http())
        .put(`/api/v1/local-timplans/${PLAN_ID}/entries`)
        .set('x-test-user', admin())
        .send({ entries: [[{ subjectId: SUBJECT_ID, gradeLevel: 1, minutesPerWeek: 60 }]] })
        .expect(400);
      expect(JSON.stringify(nested.body)).toContain('entries: varje post anges som ett objekt.');

      // 100 × "a" + U+FE0F is 200 code points: within MaxLength's count, past
      // the CHECK's char_length, so it reached the database as a 500.
      const selected = await request(http())
        .post('/api/v1/local-timplans')
        .set('x-test-user', admin())
        .send({ name: 'a\uFE0F'.repeat(100), schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: VERSION_ID })
        .expect(400);
      expect(JSON.stringify(selected.body)).toContain('name: namnet kan vara högst 100 tecken.');

      expect(harness.tx['localTimplan']!['findUnique']).not.toHaveBeenCalled();
      expect(harness.tx['localTimplan']!['create']).not.toHaveBeenCalled();
    });

    it('reads a subject id written in capitals as the same subject', async () => {
      const lower = 'abcdef12-3456-4789-8abc-def012345678';
      givenTheStatute();
      harness.tx['localTimplan']!['findUnique']!
        .mockResolvedValueOnce(storedPlan())
        .mockResolvedValueOnce({ ...storedPlan(), entries: [{ ...maEntry(1, 236), subjectId: lower }] });
      harness.tx['subject']!['findMany']!
        .mockResolvedValueOnce([{ id: lower }])
        .mockResolvedValueOnce([{ id: lower, name: 'Matematik', nationalCode: 'MA', countsTowardTimplan: true }]);

      await request(http())
        .put(`/api/v1/local-timplans/${PLAN_ID}/entries`)
        .set('x-test-user', admin())
        .send({ entries: [{ subjectId: lower.toUpperCase(), gradeLevel: 1, minutesPerWeek: 236 }] })
        .expect(200);

      expect(harness.tx['subject']!['findMany']).toHaveBeenNthCalledWith(1, {
        where: { id: { in: [lower] } },
        select: { id: true },
      });
      expect(harness.tx['localTimplanEntry']!['createMany']).toHaveBeenCalledWith({
        data: [expect.objectContaining({ subjectId: lower })],
      });
    });

    it('400s a version of another school form, naming both forms', async () => {
      harness.tx['nationalTimplanVersion']!['findUnique']!.mockResolvedValueOnce({
        code: 'SFS2023:945/B4',
        schoolForm: 'SAMESKOLA',
      });

      const response = await request(http())
        .post('/api/v1/local-timplans')
        .set('x-test-user', admin())
        .send({ name: 'X', schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: VERSION_ID })
        .expect(400);
      expect(response.body.detail).toContain('SFS2023:945/B4 är timplanen för sameskolan');
    });

    it('404s a plan RLS hides, on a read, an entries write and a delete', async () => {
      harness.tx['localTimplan']!['findUnique']!.mockResolvedValue(null);
      await request(http()).get(`/api/v1/local-timplans/${PLAN_ID}`).set('x-test-user', admin()).expect(404);
      await request(http())
        .put(`/api/v1/local-timplans/${PLAN_ID}/entries`)
        .set('x-test-user', admin())
        .send({ entries: [] })
        .expect(404);

      harness.tx['localTimplan']!['delete']!.mockRejectedValueOnce(notFound());
      await request(http()).delete(`/api/v1/local-timplans/${PLAN_ID}`).set('x-test-user', admin()).expect(404);
      expect(harness.tx['localTimplanEntry']!['deleteMany']).not.toHaveBeenCalled();
    });

    it('409s TIMPLAN_IS_DECIDED for a rename, an entries write and a second decide of a decided plan', async () => {
      const calls: [string, string, object][] = [
        ['patch', `/api/v1/local-timplans/${PLAN_ID}`, { name: 'X' }],
        ['put', `/api/v1/local-timplans/${PLAN_ID}/entries`, { entries: [] }],
        ['post', `/api/v1/local-timplans/${PLAN_ID}/decide`, { decisionNote: 'igen' }],
      ];
      for (const [verb, path, body] of calls) {
        harness.tx['localTimplan']!['findUnique']!.mockResolvedValueOnce(decidedPlan());
        const agent = request(http()) as unknown as Record<string, (p: string) => request.Test>;
        const response = await agent[verb]!(path).set('x-test-user', admin()).send(body).expect(409);
        expect(response.body).toMatchObject({ status: 409, code: 'TIMPLAN_IS_DECIDED' });
        expect(response.body.detail).toContain('"Grundskolan 2024" är beslutad');
      }
      expect(harness.tx['localTimplan']!['update']).not.toHaveBeenCalled();
      expect(harness.tx['localTimplan']!['updateMany']).not.toHaveBeenCalled();
      expect(harness.tx['localTimplanEntry']!['deleteMany']).not.toHaveBeenCalled();
    });

    it('409s the trigger’s refusal — a plan decided mid-save — with the same code, never a 500', async () => {
      harness.tx['localTimplan']!['findUnique']!.mockResolvedValueOnce(storedPlan());
      harness.tx['subject']!['findMany']!.mockResolvedValueOnce([{ id: SUBJECT_ID }]);
      harness.tx['localTimplanEntry']!['createMany']!.mockRejectedValueOnce(triggerRefusal());

      const response = await request(http())
        .put(`/api/v1/local-timplans/${PLAN_ID}/entries`)
        .set('x-test-user', admin())
        .send({ entries: [{ subjectId: SUBJECT_ID, gradeLevel: 4, minutesPerWeek: 180 }] })
        .expect(409);
      expect(response.body).toMatchObject({ code: 'TIMPLAN_IS_DECIDED' });
      expect(response.body.detail).toContain('"Grundskolan 2024"');
    });

    it('409s reopening a draft, which is edited as it stands', async () => {
      harness.tx['localTimplan']!['findUnique']!.mockResolvedValueOnce({ ...storedPlan(), entries: [] });

      const response = await request(http())
        .post(`/api/v1/local-timplans/${PLAN_ID}/reopen`)
        .set('x-test-user', admin())
        .send({})
        .expect(409);
      expect(response.body).toMatchObject({ code: 'TIMPLAN_IS_DRAFT' });
      expect(harness.tx['localTimplan']!['create']).not.toHaveBeenCalled();
    });

    it('409s a name the school already uses', async () => {
      givenTheStatute();
      harness.tx['localTimplan']!['create']!.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: Prisma.prismaVersion.client }),
      );

      const response = await request(http())
        .post('/api/v1/local-timplans')
        .set('x-test-user', admin())
        .send({ name: 'Grundskolan 2024', schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: VERSION_ID })
        .expect(409);
      expect(response.body.detail).toContain('heter "Grundskolan 2024"');
    });
  });

  describe('timplan per årskurs', () => {
    /*
     * The year dialog's "Timplan per årskurs" over HTTP: a round trip that
     * reaches the handler and writes the diff, the DTO's refusals with their
     * field names, the 404 for a year RLS hides, the guard for a teacher — and
     * the delete of a plan some year follows, refused with the years named.
     */
    const PLAN_ID = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
    const YEARS: LockedTable = {
      name: 'AcademicYears',
      columns: ['id', 'schoolId', 'name', 'startDate', 'endDate', 'isActive', 'gradeNumbering'],
      lock: 'FOR NO KEY UPDATE',
    };
    const MODELS = ['academicYearTimplan', 'localTimplan', 'academicYear'];
    const resetModels = () => {
      for (const model of MODELS) {
        for (const method of Object.values(harness.tx[model]!)) method.mockReset();
        harness.tx[model]!['findMany']!.mockResolvedValue([]);
      }
    };
    beforeEach(resetModels);
    afterEach(resetModels);

    it('400s a plan for årskurs 0 of a tioårig year, which has no förskoleklass, and writes nothing', async () => {
      givenLockedRows(YEARS, [{ id: YEAR_ID, schoolId: SCHOOL_ID, gradeNumbering: 'TIOARIG' }]);
      const response = await request(http())
        .put(`/api/v1/academic-years/${YEAR_ID}/timplans`)
        .set('x-test-user', admin())
        .send({ timplans: [{ gradeLevel: 0, localTimplanId: PLAN_ID }] })
        .expect(400);
      expect(JSON.stringify(response.body)).toContain('tioårigt och har ingen förskoleklass');
      expect(harness.tx['academicYearTimplan']!['create']).not.toHaveBeenCalled();
    });

    it('an admin replaces the year’s mapping and reads it back, draft marked', async () => {
      givenLockedRows(YEARS, [{ id: YEAR_ID, schoolId: SCHOOL_ID }]);
      harness.tx['localTimplan']!['findMany']!.mockResolvedValueOnce([{ id: PLAN_ID }]);
      harness.tx['academicYearTimplan']!['findMany']!
        .mockResolvedValueOnce([{ gradeLevel: 9, localTimplanId: PLAN_ID }])
        .mockResolvedValueOnce([
          { gradeLevel: 7, localTimplanId: PLAN_ID, localTimplan: { name: 'Grundskolan 2027', status: 'DRAFT', nationalVersion: { appliesFromCohortTerm: 'HT2024' } } },
        ]);

      const response = await request(http())
        .put(`/api/v1/academic-years/${YEAR_ID}/timplans`)
        .set('x-test-user', admin())
        .send({ timplans: [{ gradeLevel: 7, localTimplanId: PLAN_ID.toUpperCase() }, { gradeLevel: 9, localTimplanId: null }] })
        .expect(200);

      expect(response.body).toEqual([
        { gradeLevel: 7, localTimplanId: PLAN_ID, planName: 'Grundskolan 2027', planStatus: 'DRAFT', planTioarig: false },
      ]);
      expect(harness.tx['academicYearTimplan']!['deleteMany']).toHaveBeenCalledWith({
        where: { academicYearId: YEAR_ID, gradeLevel: { in: [9] } },
      });
      expect(harness.tx['academicYearTimplan']!['create']).toHaveBeenCalledWith({
        data: { schoolId: SCHOOL_ID, academicYearId: YEAR_ID, gradeLevel: 7, localTimplanId: PLAN_ID },
      });

      harness.tx['academicYear']!['findUnique']!.mockResolvedValueOnce({ id: YEAR_ID });
      harness.tx['academicYearTimplan']!['findMany']!.mockResolvedValueOnce([
        { gradeLevel: 7, localTimplanId: PLAN_ID, localTimplan: { name: 'Grundskolan 2027', status: 'DRAFT', nationalVersion: { appliesFromCohortTerm: 'HT2024' } } },
      ]);
      const read = await request(http())
        .get(`/api/v1/academic-years/${YEAR_ID}/timplans`)
        .set('x-test-user', admin())
        .expect(200);
      expect(read.body).toEqual(response.body);
    });

    it('a new year answers with the årskurser it follows the newest decided plan in', async () => {
      harness.tx['academicYear']!['create']!.mockResolvedValueOnce({ id: YEAR_ID, name: '2027/2028' });
      harness.tx['localTimplan']!['findMany']!.mockResolvedValueOnce([
        {
          id: PLAN_ID,
          name: 'Grundskolan 2024',
          status: 'DECIDED',
          nationalVersion: { schoolForm: 'GRUNDSKOLA', appliesFromCohortTerm: 'HT2024' },
          entries: [],
        },
      ]);

      const response = await request(http())
        .post('/api/v1/academic-years')
        .set('x-test-user', admin())
        .send({ name: '2027/2028', startDate: '2027-08-16', endDate: '2028-06-09' })
        .expect(201);

      expect(response.body.timplans.map((row: { gradeLevel: number }) => row.gradeLevel)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(harness.tx['academicYearTimplan']!['createMany']).toHaveBeenCalledTimes(1);
    });

    it('400s a grade outside 0..11, a missing plan field and the same grade twice, naming the field', async () => {
      const bodies: [object, string][] = [
        [{ timplans: [{ gradeLevel: 12, localTimplanId: null }] }, 'gradeLevel: högsta årskurs är 11.'],
        [{ timplans: [{ gradeLevel: 4 }] }, 'localTimplanId: den lokala timplanen anges med sitt id, eller null för ingen.'],
        [{ timplans: [[{ gradeLevel: 4, localTimplanId: null }]] }, 'timplans: varje årskurs anges som ett objekt.'],
        [
          { timplans: [{ gradeLevel: 4, localTimplanId: null }, { gradeLevel: 4, localTimplanId: PLAN_ID }] },
          'rad 2 gäller samma årskurs 4 som rad 1',
        ],
      ];
      for (const [body, message] of bodies) {
        const response = await request(http())
          .put(`/api/v1/academic-years/${YEAR_ID}/timplans`)
          .set('x-test-user', admin())
          .send(body)
          .expect(400);
        expect(JSON.stringify(response.body)).toContain(message);
      }
      expect(harness.tx['academicYearTimplan']!['create']).not.toHaveBeenCalled();
    });

    it('404s a year RLS hides, on the read and on the write', async () => {
      givenLockedRows(YEARS, []);
      harness.tx['academicYear']!['findUnique']!.mockResolvedValueOnce(null);
      await request(http()).get(`/api/v1/academic-years/${YEAR_ID}/timplans`).set('x-test-user', admin()).expect(404);
      await request(http())
        .put(`/api/v1/academic-years/${YEAR_ID}/timplans`)
        .set('x-test-user', admin())
        .send({ timplans: [] })
        .expect(404);
    });

    it('stops a teacher at the guard on both verbs', async () => {
      const teacher = asUser({ role: 'TEACHER' as never });
      await request(http()).get(`/api/v1/academic-years/${YEAR_ID}/timplans`).set('x-test-user', teacher).expect(403);
      await request(http())
        .put(`/api/v1/academic-years/${YEAR_ID}/timplans`)
        .set('x-test-user', teacher)
        .send({ timplans: [] })
        .expect(403);
      expect(harness.tx['academicYearTimplan']!['findMany']).not.toHaveBeenCalled();
    });

    it('409s TIMPLAN_IN_USE for the delete of a plan a year follows, naming the year', async () => {
      harness.tx['academicYearTimplan']!['findMany']!.mockResolvedValueOnce([{ academicYear: { name: '2026/2027' } }]);

      const response = await request(http())
        .delete(`/api/v1/local-timplans/${PLAN_ID}`)
        .set('x-test-user', admin())
        .expect(409);

      expect(response.body).toMatchObject({ status: 409, code: 'TIMPLAN_IN_USE' });
      expect(response.body.detail).toContain('läsåret "2026/2027"');
      expect(harness.tx['localTimplan']!['delete']).not.toHaveBeenCalled();
    });
  });

  describe('timplanstäckning (planerat mot timplan)', () => {
    /*
     * GET /timplan-coverage over HTTP: the admin's round trip reaches the
     * handler and gets the pupil level; a teacher gets the same document
     * without a pupil in it; a pupil is stopped at the guard; the query DTO
     * refuses a layer that does not exist yet and a missing year.
     */
    const PLAN_ID = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
    const MODELS = [
      'academicYear', 'academicYearTimplan', 'localTimplan', 'subject', 'studentGroup',
      'teachingRequirement', 'schoolBreak', 'user', 'studentGroupMember', 'masterLesson',
      'timplanCredit', 'availabilityConstraint',
    ];
    const resetModels = () => {
      for (const model of MODELS) {
        for (const method of Object.values(harness.tx[model]!)) method.mockReset();
        harness.tx[model]!['findMany']!.mockResolvedValue([]);
      }
    };
    beforeEach(resetModels);
    afterEach(resetModels);

    const givenTheYear = () => {
      harness.tx['academicYear']!['findUnique']!.mockResolvedValue({
        startDate: new Date('2026-08-17T00:00:00.000Z'),
        endDate: new Date('2027-06-11T00:00:00.000Z'),
      });
      harness.tx['academicYearTimplan']!['findMany']!.mockResolvedValue([{ gradeLevel: 7, localTimplanId: PLAN_ID }]);
      harness.tx['localTimplan']!['findMany']!.mockResolvedValue([
        { id: PLAN_ID, name: 'Grundskolan 2024', status: 'DECIDED', entries: [{ subjectId: SUBJECT_ID, gradeLevel: 7, minutesPerWeek: 180 }], nationalVersion: { appliesFromCohortTerm: 'HT2024' } },
      ]);
      harness.tx['subject']!['findMany']!.mockResolvedValue([
        { id: SUBJECT_ID, name: 'Matematik', nationalCode: 'MA', countsTowardTimplan: true },
      ]);
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: GROUP_ID, name: '7A', kind: 'CLASS', gradeLevel: 7 }]);
      harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([
        { id: TYPE_ID, studentGroupId: GROUP_ID, subjectId: SUBJECT_ID, lessonsPerWeek: 2, minutesPerLesson: 60, recurrence: 'ALL_WEEKS', startDate: null, endDate: null },
      ]);
      harness.tx['user']!['findMany']!.mockResolvedValue([{ id: STUDENT_ID, studentGroupId: GROUP_ID }]);
    };

    it('an admin reads the year’s planned coverage, pupil level included', async () => {
      givenTheYear();
      const response = await request(http())
        .get(`/api/v1/timplan-coverage?academicYearId=${YEAR_ID}&layer=planned`)
        .set('x-test-user', admin())
        .expect(200);

      expect(response.body).toMatchObject({ academicYearId: YEAR_ID, layer: 'planned', pupilLevel: true, pupilCount: 1 });
      expect(response.body.groups[0].lines[0]).toMatchObject({
        targetMinutesPerWeek: 180,
        plannedMinutesPerWeek: 120,
        deltaMinutesPerWeek: -60,
        status: 'UNDER',
      });
      expect(response.body.verdicts).toEqual([
        expect.objectContaining({
          code: 'TIMPLAN_GROUP_UNDERPLANNED',
          message: '7A: Matematik är planerat till 120 min/vecka, 60 under målet 180 min/vecka för åk 7.',
        }),
      ]);
      // The pupil is short only because 7A is: counted, not listed line by line.
      expect(response.body).toMatchObject({ pupils: [], pupilsBelowTarget: 1 });
      expect(response.body.groups[0].lines[0].pupils).toEqual({ min: 120, median: 120, max: 120, below: 1 });
    });

    it('counts a split row by its lessons’ minutes: 1 × 80 + 1 × 40 is 120, not 160', async () => {
      givenTheYear();
      harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([
        {
          id: TYPE_ID, studentGroupId: GROUP_ID, subjectId: SUBJECT_ID,
          lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [80, 40],
          recurrence: 'ALL_WEEKS', startDate: null, endDate: null,
        },
      ]);

      const response = await request(http())
        .get(`/api/v1/timplan-coverage?academicYearId=${YEAR_ID}&layer=planned`)
        .set('x-test-user', admin())
        .expect(200);

      const query = harness.tx['teachingRequirement']!['findMany']!.mock.calls[0]![0] as { select: object };
      expect(query.select).toMatchObject({ lessonLengths: true });
      expect(response.body.groups[0].lines[0]).toMatchObject({
        targetMinutesPerWeek: 180,
        plannedMinutesPerWeek: 120,
        status: 'UNDER',
      });
    });

    it('a teacher reads the group level, with no pupil in the answer', async () => {
      givenTheYear();
      const response = await request(http())
        .get(`/api/v1/timplan-coverage?academicYearId=${YEAR_ID}`)
        .set('x-test-user', asUser({ role: 'TEACHER' as never }))
        .expect(200);

      expect(response.body).toMatchObject({ pupilLevel: false, pupils: null, pupilsBelowTarget: null });
      expect(JSON.stringify(response.body)).not.toContain(STUDENT_ID);
    });

    it('stops a pupil and a guardian at the guard, on every layer', async () => {
      for (const layer of ['', '&layer=planned', '&layer=scheduled', '&layer=delivered']) {
        for (const role of ['STUDENT', 'GUARDIAN']) {
          await request(http())
            .get(`/api/v1/timplan-coverage?academicYearId=${YEAR_ID}${layer}`)
            .set('x-test-user', asUser({ role: role as never }))
            .expect(403);
        }
      }
      expect(harness.tx['academicYear']!['findUnique']).not.toHaveBeenCalled();
    });

    describe('the planned layer’s pupils of one class (GET /timplan-coverage/planned/pupils)', () => {
      /*
       * The admin's round trip reaches the handler, which the 403 rows do not:
       * a request stopped at the guard never runs it. The pupil here is short
       * only because 7A is, so the overview counts them and lists no one; this
       * route is where they can be read.
       */
      const PUPILS = `/api/v1/timplan-coverage/planned/pupils?academicYearId=${YEAR_ID}&studentGroupId=${GROUP_ID}`;

      it('an admin reads every pupil of the class with every line, including the pupil the overview only counts', async () => {
        givenTheYear();
        const overview = await request(http())
          .get(`/api/v1/timplan-coverage?academicYearId=${YEAR_ID}&layer=planned`)
          .set('x-test-user', admin())
          .expect(200);
        expect(overview.body).toMatchObject({ pupils: [], pupilsBelowTarget: 1 });

        const response = await request(http()).get(PUPILS).set('x-test-user', admin()).expect(200);

        expect(response.body).toEqual({
          academicYearId: YEAR_ID,
          layer: 'planned',
          studentGroupId: GROUP_ID,
          gradeLevel: 7,
          pupils: [
            {
              pupilId: STUDENT_ID,
              homeGroupId: GROUP_ID,
              gradeLevel: 7,
              lines: [
                {
                  key: `subject:${SUBJECT_ID}`,
                  alternativeCode: null,
                  subjectIds: [SUBJECT_ID],
                  targetMinutesPerWeek: 180,
                  plannedMinutesPerWeek: 120,
                  deltaMinutesPerWeek: -60,
                  status: 'UNDER',
                  sources: [{ studentGroupId: GROUP_ID, subjectId: SUBJECT_ID, minutesPerWeek: 120 }],
                  doublePlannedSubjectIds: [],
                  alternativeSubjectIds: [],
                },
              ],
            },
          ],
        });
        // The figures are the overview's: one pupil of one under target.
        expect(overview.body.groups[0].lines[0].pupils).toEqual({ min: 120, median: 120, max: 120, below: 1 });
      });

      it('reads the ids in capitals as in lower case, as the overview’s query does', async () => {
        // The pipe lower-cases both ids: the service compares the class id as
        // a string, so a capital would be "no such class". A class id with
        // letters in it, since the fixture ids above are all digits.
        const CLASS_AB = 'abcdefab-abcd-4bcd-8bcd-abcdefabcdef';
        givenTheYear();
        harness.tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: CLASS_AB, name: '7A', kind: 'CLASS', gradeLevel: 7 }]);
        harness.tx['teachingRequirement']!['findMany']!.mockResolvedValue([
          { id: TYPE_ID, studentGroupId: CLASS_AB, subjectId: SUBJECT_ID, lessonsPerWeek: 2, minutesPerLesson: 60, recurrence: 'ALL_WEEKS', startDate: null, endDate: null },
        ]);
        harness.tx['user']!['findMany']!.mockResolvedValue([{ id: STUDENT_ID, studentGroupId: CLASS_AB }]);
        const url = (year: string, group: string) =>
          `/api/v1/timplan-coverage/planned/pupils?academicYearId=${year}&studentGroupId=${group}`;

        const lower = await request(http()).get(url(YEAR_ID, CLASS_AB)).set('x-test-user', admin()).expect(200);
        const capitals = await request(http())
          .get(url(YEAR_ID.toUpperCase(), CLASS_AB.toUpperCase()))
          .set('x-test-user', admin())
          .expect(200);

        expect(capitals.body).toEqual(lower.body);
        expect(capitals.body).toMatchObject({ studentGroupId: CLASS_AB, pupils: [{ pupilId: STUDENT_ID }] });
      });

      it('stops a teacher, a pupil and a guardian at the guard, before anything is read', async () => {
        givenTheYear();
        for (const role of ['TEACHER', 'STUDENT', 'GUARDIAN']) {
          const response = await request(http())
            .get(PUPILS)
            .set('x-test-user', asUser({ role: role as never }))
            .expect(403);
          expect(JSON.stringify(response.body)).not.toContain(STUDENT_ID);
        }
        expect(harness.tx['academicYear']!['findUnique']).not.toHaveBeenCalled();
      });

      it('400s a missing or malformed year or class, naming the field, and reads nothing', async () => {
        const cases: [string, string][] = [
          [`?studentGroupId=${GROUP_ID}`, 'academicYearId: läsåret anges med sitt id.'],
          [`?academicYearId=${YEAR_ID}`, 'studentGroupId: klassen anges med sitt id.'],
          [`?academicYearId=${YEAR_ID}&studentGroupId=7A`, 'studentGroupId: klassen anges med sitt id.'],
          [`?academicYearId=2026&studentGroupId=${GROUP_ID}`, 'academicYearId: läsåret anges med sitt id.'],
        ];
        for (const [query, message] of cases) {
          const response = await request(http())
            .get(`/api/v1/timplan-coverage/planned/pupils${query}`)
            .set('x-test-user', admin())
            .expect(400);
          expect(JSON.stringify(response.body)).toContain(message);
        }
        expect(harness.tx['academicYear']!['findUnique']).not.toHaveBeenCalled();
      });

      it('404s a year RLS hides and a group that is no class of the year', async () => {
        harness.tx['academicYear']!['findUnique']!.mockResolvedValue(null);
        const year = await request(http()).get(PUPILS).set('x-test-user', admin()).expect(404);
        expect(year.body.detail).toBe('Läsåret finns inte.');

        givenTheYear();
        const group = await request(http())
          .get(PUPILS.replace(GROUP_ID, 'c9c9c9c9-c9c9-4c9c-8c9c-c9c9c9c9c9c9'))
          .set('x-test-user', admin())
          .expect(404);
        expect(group.body.detail).toBe('Klassen finns inte i läsåret.');
      });
    });

    const t = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
    const givenTheSchedule = () => {
      givenTheYear();
      harness.tx['masterLesson']!['findMany']!.mockResolvedValue(
        ['08:00', '10:00'].map((start, index) => ({
          id: `b0b0b0b0-b0b0-4b0b-8b0b-b0b0b0b0b0b${index}`,
          studentGroupId: GROUP_ID,
          subjectId: SUBJECT_ID,
          startTime: t(start),
          endTime: t(start === '08:00' ? '09:00' : '10:55'),
          recurrence: 'ALL_WEEKS',
          startDate: null,
          endDate: null,
          isParked: false,
          extraGroups: [],
          participants: [],
        })),
      );
    };

    it('an admin reads the scheduled layer, and drills into a group for every pupil', async () => {
      givenTheSchedule();
      const response = await request(http())
        .get(`/api/v1/timplan-coverage?academicYearId=${YEAR_ID}&layer=scheduled`)
        .set('x-test-user', admin())
        .expect(200);
      expect(response.body).toMatchObject({ academicYearId: YEAR_ID, layer: 'scheduled', pupilLevel: true, lessonCount: 2 });
      expect(response.body.groups[0].lines[0]).toMatchObject({
        plannedMinutesPerWeek: 120,
        scheduledMinutesPerWeek: 115,
        deltaMinutesPerWeek: -5,
        percent: 96,
        status: 'SHORT',
      });
      expect(response.body.verdicts).toEqual([
        expect.objectContaining({
          code: 'TIMPLAN_SCHEDULE_SHORT',
          message: '7A: Matematik har 115 min/vecka i grundschemat, 5 under planerade 120 min/vecka.',
        }),
      ]);
      expect(response.body.pupils).toEqual([]);

      const drilled = await request(http())
        .get(`/api/v1/timplan-coverage?academicYearId=${YEAR_ID}&layer=scheduled&studentGroupId=${GROUP_ID}`)
        .set('x-test-user', admin())
        .expect(200);
      expect(drilled.body.pupils).toEqual([
        expect.objectContaining({ pupilId: STUDENT_ID, lines: [expect.objectContaining({ scheduledMinutesPerWeek: 115 })] }),
      ]);
    });

    it('a teacher reads the scheduled layer at group level, drill-down or not, with no pupil in it', async () => {
      givenTheSchedule();
      for (const query of ['', `&studentGroupId=${GROUP_ID}`]) {
        const response = await request(http())
          .get(`/api/v1/timplan-coverage?academicYearId=${YEAR_ID}&layer=scheduled${query}`)
          .set('x-test-user', asUser({ role: 'TEACHER' as never }))
          .expect(200);
        expect(response.body).toMatchObject({ pupilLevel: false, pupils: null, pupilsBelowPlanned: null });
        expect(JSON.stringify(response.body)).not.toContain(STUDENT_ID);
      }
    });

    /**
     * The aggregate statements, answered by what each one asks for — the
     * harness has no database, so the SQL's own text routes the answer. The
     * year: 7A matematik delivered 10 × 60, one lesson cancelled for the
     * teacher, two ahead; nothing else.
     */
    const givenTheCalendar = (published: { from: string | null; through: string | null }) => {
      givenTheYear();
      const queryRaw = jest.fn((query: { sql?: string; strings?: string[] }) => {
        const text = query.sql ?? (query.strings ?? []).join('?');
        // A reader that is not the admin and finds no master lesson asks the
        // school's publish mode (published-grundschema.ts): DIRECT here.
        if (text.includes('app.school_publish_mode')) return Promise.resolve([{ mode: 'DIRECT' }]);
        if (text.includes('"aheadRows"')) {
          // Only the grand total of GROUPING SETS: no master lesson has rows.
          return Promise.resolve([
            { masterLessonId: null, total: 1, aheadRows: 0, firstDate: published.from, lastDate: published.through },
          ]);
        }
        if (text.includes('GROUP BY 1, 2, 3, 4, 5')) {
          const row = (bucket: string, lessons: number) => ({
            studentGroupId: GROUP_ID, subjectId: SUBJECT_ID, bucket, extraGroupIds: [], studentIds: [], minutes: lessons * 60, lessons,
          });
          return Promise.resolve([row('DELIVERED', 10), row('CANCELLED_TEACHER_UNAVAILABLE', 1), row('AHEAD', 2)]);
        }
        if (text.includes('= ANY(')) return Promise.resolve([]);
        return Promise.reject(new Error(`unexpected statement: ${text.slice(0, 80)}`));
      });
      Object.assign(harness.tx, { $queryRaw: queryRaw });
      return queryRaw;
    };

    it('an admin reads the delivered layer: compact lines in the overview, the breakdown in the drill-down', async () => {
      const queryRaw = givenTheCalendar({ from: '2026-08-17', through: '2026-10-23' });
      const overview = await request(http())
        .get(`/api/v1/timplan-coverage?academicYearId=${YEAR_ID}&layer=delivered`)
        .set('x-test-user', admin())
        .expect(200);
      expect(overview.body).toMatchObject({
        academicYearId: YEAR_ID,
        layer: 'delivered',
        published: { from: '2026-08-17', through: '2026-10-23' },
        pupilLevel: true,
        pupilCount: 1,
      });
      expect(overview.body.groups[0].lostByCause).toEqual({ cancelledTeacherUnavailable: 60 });
      const line = overview.body.groups[0].lines[0];
      expect(line).toMatchObject({ publishedMinutes: 660, deliveredMinutes: 600, lostMinutes: 60, deliveredPercent: 91 });
      expect(line).not.toHaveProperty('projection');
      // C (with the published range), then A+B; D only with credit or break days.
      expect(queryRaw).toHaveBeenCalledTimes(2);
      for (const verdict of overview.body.verdicts) expect(typeof verdict.message).toBe('string');

      const drilled = await request(http())
        .get(`/api/v1/timplan-coverage?academicYearId=${YEAR_ID}&layer=delivered&studentGroupId=${GROUP_ID}`)
        .set('x-test-user', admin())
        .expect(200);
      expect(drilled.body.groups[0].lines[0]).toMatchObject({
        lost: { cancelledTeacherUnavailable: 60 },
        projection: { deliveredSoFar: 600, calendarAhead: 120 },
      });
      expect(drilled.body.pupils).toEqual([expect.objectContaining({ pupilId: STUDENT_ID })]);
    });

    it('a teacher reads the delivered layer at group level, drill-down included, with no pupil in it', async () => {
      givenTheCalendar({ from: '2026-08-17', through: '2026-10-23' });
      for (const query of ['', `&studentGroupId=${GROUP_ID}`]) {
        const response = await request(http())
          .get(`/api/v1/timplan-coverage?academicYearId=${YEAR_ID}&layer=delivered${query}`)
          .set('x-test-user', asUser({ role: 'TEACHER' as never }))
          .expect(200);
        expect(response.body).toMatchObject({ pupilLevel: false, pupils: null, pupilsBelowPlanned: null });
        expect(JSON.stringify(response.body)).not.toContain(STUDENT_ID);
        expect(response.body.groups[0].lines[0].deliveredMinutes).toBe(600);
      }
    });

    it('a year with no published calendar answers 200 with one notice and nothing else', async () => {
      givenTheCalendar({ from: null, through: null });
      const response = await request(http())
        .get(`/api/v1/timplan-coverage?academicYearId=${YEAR_ID}&layer=delivered`)
        .set('x-test-user', admin())
        .expect(200);
      expect(response.body).toMatchObject({ published: null, groups: [], pupils: [] });
      expect(response.body.verdicts).toEqual([
        expect.objectContaining({ code: 'TIMPLAN_NOT_PUBLISHED', severity: 'notice' }),
      ]);
    });

    it('400s a drill-down on the planned layer, whose answer keeps its shape', async () => {
      for (const query of [`&studentGroupId=${GROUP_ID}`, `&layer=planned&studentGroupId=${GROUP_ID}`]) {
        const response = await request(http())
          .get(`/api/v1/timplan-coverage?academicYearId=${YEAR_ID}${query}`)
          .set('x-test-user', admin())
          .expect(400);
        expect(response.body.detail).toContain('studentGroupId: ');
      }
    });

    it('400s an unknown layer, and a missing or malformed year, naming the field', async () => {
      const cases: [string, string][] = [
        [`?academicYearId=${YEAR_ID}&layer=weekly`, "layer: 'planned'"],
        ['', 'academicYearId: läsåret anges med sitt id.'],
        ['?academicYearId=2026', 'academicYearId: läsåret anges med sitt id.'],
      ];
      for (const [query, message] of cases) {
        const response = await request(http())
          .get(`/api/v1/timplan-coverage${query}`)
          .set('x-test-user', admin())
          .expect(400);
        expect(JSON.stringify(response.body)).toContain(message);
      }
      expect(harness.tx['academicYear']!['findUnique']).not.toHaveBeenCalled();
    });

    it('404s a year RLS hides', async () => {
      harness.tx['academicYear']!['findUnique']!.mockResolvedValue(null);
      const response = await request(http())
        .get(`/api/v1/timplan-coverage?academicYearId=${YEAR_ID}`)
        .set('x-test-user', admin())
        .expect(404);
      expect(response.body.detail).toBe('Läsåret finns inte.');
    });
  });

  describe('tillgodoräknad tid (timplan-credits)', () => {
    /*
     * /timplan-credits over HTTP: the admin's round trip POST → GET → PATCH
     * (the scope replaced whole) → DELETE reaches every handler; a teacher
     * reads and writes nothing; a pupil is stopped at the guard; the DTO and
     * the service's year rule answer 400 naming the field.
     */
    const CREDIT_ID = 'c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1';
    const MODELS = ['academicYear', 'timplanCredit', 'studentGroup', 'subject'];
    const resetModels = () => {
      for (const model of MODELS) {
        for (const method of Object.values(harness.tx[model]!)) method.mockReset();
        harness.tx[model]!['findMany']!.mockResolvedValue([]);
      }
    };
    beforeEach(resetModels);
    afterEach(resetModels);

    const YEAR = {
      id: YEAR_ID,
      name: '2026/27',
      startDate: new Date('2026-08-17T00:00:00.000Z'),
      endDate: new Date('2027-06-11T00:00:00.000Z'),
    };
    const row = (overrides: Record<string, unknown> = {}) => ({
      id: CREDIT_ID,
      academicYearId: YEAR_ID,
      date: new Date('2026-09-25T00:00:00.000Z'),
      minutes: 300,
      subjectId: SUBJECT_ID,
      studentGroupId: null,
      minGradeLevel: 7,
      maxGradeLevel: 9,
      name: 'Friluftsdag',
      note: null,
      ...overrides,
    });

    it('an admin creates, lists, re-scopes and deletes a credit', async () => {
      const tx = harness.tx;
      tx['academicYear']!['findUnique']!.mockResolvedValue(YEAR);
      tx['subject']!['findUnique']!.mockResolvedValue({ id: SUBJECT_ID });
      tx['studentGroup']!['findUnique']!.mockResolvedValue({ academicYearId: YEAR_ID, name: '7A' });
      tx['timplanCredit']!['create']!.mockImplementation((args: { data: Record<string, unknown> }) =>
        Promise.resolve(row(args.data)),
      );

      const created = await request(http())
        .post('/api/v1/timplan-credits')
        .set('x-test-user', admin())
        .send({
          academicYearId: YEAR_ID,
          date: '2026-09-25',
          minutes: 300,
          subjectId: SUBJECT_ID,
          minGradeLevel: 7,
          maxGradeLevel: 9,
          name: 'Friluftsdag',
        })
        .expect(201);
      expect(created.body).toEqual({
        id: CREDIT_ID,
        academicYearId: YEAR_ID,
        date: '2026-09-25',
        minutes: 300,
        subjectId: SUBJECT_ID,
        studentGroupId: null,
        minGradeLevel: 7,
        maxGradeLevel: 9,
        name: 'Friluftsdag',
        note: null,
      });

      tx['timplanCredit']!['findMany']!.mockResolvedValue([row()]);
      const listed = await request(http())
        .get(`/api/v1/timplan-credits?academicYearId=${YEAR_ID}`)
        .set('x-test-user', admin())
        .expect(200);
      expect(listed.body).toMatchObject([{ id: CREDIT_ID, date: '2026-09-25', minutes: 300 }]);

      tx['timplanCredit']!['findUnique']!.mockResolvedValue({ ...row(), academicYear: YEAR });
      tx['timplanCredit']!['update']!.mockImplementation((args: { data: Record<string, unknown> }) =>
        Promise.resolve(row(args.data)),
      );
      const patched = await request(http())
        .patch(`/api/v1/timplan-credits/${CREDIT_ID}`)
        .set('x-test-user', admin())
        .send({ studentGroupId: GROUP_ID })
        .expect(200);
      expect(patched.body).toMatchObject({ studentGroupId: GROUP_ID, minGradeLevel: null, maxGradeLevel: null });
      expect(tx['timplanCredit']!['update']!.mock.calls[0]![0]).toMatchObject({
        where: { id: CREDIT_ID },
        data: { studentGroupId: GROUP_ID, minGradeLevel: null, maxGradeLevel: null },
      });

      tx['timplanCredit']!['delete']!.mockResolvedValue({ id: CREDIT_ID });
      await request(http())
        .delete(`/api/v1/timplan-credits/${CREDIT_ID}`)
        .set('x-test-user', admin())
        .expect(204);
      expect(tx['timplanCredit']!['delete']).toHaveBeenCalledWith({ where: { id: CREDIT_ID }, select: { id: true } });
    });

    it('a teacher reads the year’s credits and writes none', async () => {
      harness.tx['academicYear']!['findUnique']!.mockResolvedValue(YEAR);
      harness.tx['timplanCredit']!['findMany']!.mockResolvedValue([row()]);
      const teacher = asUser({ role: 'TEACHER' as never });
      await request(http())
        .get(`/api/v1/timplan-credits?academicYearId=${YEAR_ID}`)
        .set('x-test-user', teacher)
        .expect(200);
      await request(http()).post('/api/v1/timplan-credits').set('x-test-user', teacher).send({}).expect(403);
      await request(http())
        .patch(`/api/v1/timplan-credits/${CREDIT_ID}`)
        .set('x-test-user', teacher)
        .send({ minutes: 60 })
        .expect(403);
      await request(http()).delete(`/api/v1/timplan-credits/${CREDIT_ID}`).set('x-test-user', teacher).expect(403);
      expect(harness.tx['timplanCredit']!['create']).not.toHaveBeenCalled();
      expect(harness.tx['timplanCredit']!['delete']).not.toHaveBeenCalled();
    });

    it('stops a pupil and a guardian at the guard', async () => {
      for (const role of ['STUDENT', 'GUARDIAN']) {
        await request(http())
          .get(`/api/v1/timplan-credits?academicYearId=${YEAR_ID}`)
          .set('x-test-user', asUser({ role: role as never }))
          .expect(403);
      }
      expect(harness.tx['timplanCredit']!['findMany']).not.toHaveBeenCalled();
    });

    it('400s a date outside the läsår and a group with a span, naming the field', async () => {
      harness.tx['academicYear']!['findUnique']!.mockResolvedValue(YEAR);
      const base = { academicYearId: YEAR_ID, date: '2026-09-25', minutes: 300, name: 'Friluftsdag' };
      const outside = await request(http())
        .post('/api/v1/timplan-credits')
        .set('x-test-user', admin())
        .send({ ...base, date: '2027-06-14' })
        .expect(400);
      expect(outside.body).toMatchObject({ code: 'TIMPLAN_CREDIT_OUTSIDE_YEAR' });
      expect(outside.body.detail).toContain('date: 2027-06-14 ligger utanför läsåret 2026/27');

      const both = await request(http())
        .post('/api/v1/timplan-credits')
        .set('x-test-user', admin())
        .send({ ...base, studentGroupId: GROUP_ID, minGradeLevel: 7, maxGradeLevel: 9 })
        .expect(400);
      expect(both.body).toMatchObject({ code: 'TIMPLAN_CREDIT_SCOPE' });
      expect(both.body.detail).toContain('studentGroupId: ');

      const minutes = await request(http())
        .post('/api/v1/timplan-credits')
        .set('x-test-user', admin())
        .send({ ...base, minutes: 3000 })
        .expect(400);
      expect(JSON.stringify(minutes.body)).toContain('minutes: 1 till 600 minuter');
      expect(harness.tx['timplanCredit']!['create']).not.toHaveBeenCalled();
    });
  });

  describe('skapa timplansposter (generate-requirements)', () => {
    /*
     * POST /local-timplans/:id/generate-requirements over HTTP: a preview and
     * an apply that reach the handler, the DTO's lesson bounds and grid with
     * their field names, the guard for a teacher, and the 404 for a plan RLS
     * hides.
     */
    const PLAN_ID = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
    const path = `/api/v1/local-timplans/${PLAN_ID}/generate-requirements`;
    const MODELS = ['localTimplan', 'academicYear', 'academicYearTimplan', 'studentGroup', 'teachingRequirement', 'subject'];
    const resetModels = () => {
      for (const model of MODELS) {
        for (const method of Object.values(harness.tx[model]!)) method.mockReset();
        harness.tx[model]!['findMany']!.mockResolvedValue([]);
      }
    };
    beforeEach(resetModels);
    afterEach(resetModels);

    const givenThePlan = () => {
      harness.tx['localTimplan']!['findUnique']!.mockResolvedValue({
        id: PLAN_ID,
        name: 'Grundskolan 2024',
        status: 'DECIDED',
        entries: [{ subjectId: SUBJECT_ID, gradeLevel: 7, minutesPerWeek: 175 }],
        nationalVersion: { appliesFromCohortTerm: 'HT2024' },
      });
      harness.tx['academicYear']!['findUnique']!.mockResolvedValue({ id: YEAR_ID });
      harness.tx['academicYearTimplan']!['findMany']!.mockResolvedValue([{ gradeLevel: 7 }]);
      harness.tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: GROUP_ID, name: '7A', gradeLevel: 7 }]);
      harness.tx['subject']!['findMany']!.mockResolvedValue([{ id: SUBJECT_ID, name: 'Matematik' }]);
    };

    it('an admin previews, then applies, and the apply writes the previewed row', async () => {
      givenThePlan();
      const preview = await request(http())
        .post(path)
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, minutesPerLesson: 60, dryRun: true })
        .expect(200);
      expect(preview.body).toMatchObject({ dryRun: true, created: 0, gradeLevels: [7] });
      expect(preview.body.rows).toEqual([
        expect.objectContaining({ groupName: '7A', subjectName: 'Matematik', lessonsPerWeek: 3, minutesPerLesson: 60, surplusMinutesPerWeek: 5 }),
      ]);
      expect(harness.tx['teachingRequirement']!['createManyAndReturn']).not.toHaveBeenCalled();

      harness.tx['teachingRequirement']!['createManyAndReturn']!.mockResolvedValueOnce([
        { id: TYPE_ID, studentGroupId: GROUP_ID, subjectId: SUBJECT_ID },
      ]);
      const applied = await request(http())
        .post(path)
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, minutesPerLesson: 60, dryRun: false })
        .expect(200);
      expect(applied.body).toMatchObject({ dryRun: false, created: 1 });
      expect(applied.body.rows[0]).toMatchObject({ requirementId: TYPE_ID });
      expect(harness.tx['teachingRequirement']!['createManyAndReturn']).toHaveBeenCalledWith(
        expect.objectContaining({ skipDuplicates: true }),
      );
    });

    it('SPLIT: previews 175 as 2 × 60 + 1 × 55, echoes the mode, and the apply writes the lengths', async () => {
      givenThePlan();
      const preview = await request(http())
        .post(path)
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, minutesPerLesson: 60, remainder: 'SPLIT', dryRun: true })
        .expect(200);
      expect(preview.body).toMatchObject({ remainder: 'SPLIT', dryRun: true, created: 0 });
      expect(preview.body.rows).toEqual([
        expect.objectContaining({
          lessonsPerWeek: 3,
          minutesPerLesson: 60,
          lessonLengths: [60, 60, 55],
          plannedMinutesPerWeek: 175,
          surplusMinutesPerWeek: 0,
        }),
      ]);

      harness.tx['teachingRequirement']!['createManyAndReturn']!.mockResolvedValueOnce([
        { id: TYPE_ID, studentGroupId: GROUP_ID, subjectId: SUBJECT_ID },
      ]);
      await request(http())
        .post(path)
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, minutesPerLesson: 60, remainder: 'SPLIT', dryRun: false })
        .expect(200);
      const written = harness.tx['teachingRequirement']!['createManyAndReturn']!.mock.calls[0]![0] as { data: Record<string, unknown>[] };
      expect(written.data[0]).toMatchObject({ lessonsPerWeek: 3, minutesPerLesson: 60, lessonLengths: [60, 60, 55] });
    });

    it('an omitted remainder answers and writes as before: 3 × 60, +5, no list, no echo', async () => {
      givenThePlan();
      const preview = await request(http())
        .post(path)
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, minutesPerLesson: 60, dryRun: true })
        .expect(200);
      expect(preview.body).not.toHaveProperty('remainder');
      expect(JSON.stringify(preview.body)).not.toContain('lessonLengths');

      harness.tx['teachingRequirement']!['createManyAndReturn']!.mockResolvedValueOnce([
        { id: TYPE_ID, studentGroupId: GROUP_ID, subjectId: SUBJECT_ID },
      ]);
      await request(http())
        .post(path)
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, minutesPerLesson: 60, dryRun: false })
        .expect(200);
      const written = harness.tx['teachingRequirement']!['createManyAndReturn']!.mock.calls[0]![0] as { data: Record<string, unknown>[] };
      expect(written.data[0]).not.toHaveProperty('lessonLengths');
    });

    it('400s a remainder that is neither SPLIT nor ROUND_UP, null included', async () => {
      for (const remainder of ['FOLD', null, 1]) {
        const response = await request(http())
          .post(path)
          .set('x-test-user', admin())
          .send({ academicYearId: YEAR_ID, minutesPerLesson: 60, remainder, dryRun: true })
          .expect(400);
        expect(JSON.stringify(response.body)).toContain('remainder: anges som SPLIT');
      }
      expect(harness.tx['localTimplan']!['findUnique']).not.toHaveBeenCalled();
    });

    it('400s a length off the grid or out of bounds, a missing dryRun and an override past 40 lessons, naming the field', async () => {
      const bodies: [object, string][] = [
        [{ academicYearId: YEAR_ID, minutesPerLesson: 37, dryRun: true }, 'minutesPerLesson: lektionslängden måste vara ett helt antal 5-minutersintervall'],
        [{ academicYearId: YEAR_ID, minutesPerLesson: 250, dryRun: true }, 'minutesPerLesson: högst 240 minuter per lektion.'],
        [{ academicYearId: YEAR_ID, minutesPerLesson: 60 }, 'dryRun: anges som true'],
        [
          {
            academicYearId: YEAR_ID,
            minutesPerLesson: 60,
            dryRun: false,
            overrides: [{ studentGroupId: GROUP_ID, subjectId: SUBJECT_ID, lessonsPerWeek: 41, minutesPerLesson: 60 }],
          },
          'overrides: högst 40 lektioner per vecka.',
        ],
      ];
      for (const [body, message] of bodies) {
        const response = await request(http()).post(path).set('x-test-user', admin()).send(body).expect(400);
        expect(JSON.stringify(response.body)).toContain(message);
      }
      expect(harness.tx['localTimplan']!['findUnique']).not.toHaveBeenCalled();
    });

    it('400s an override for a class and subject the plan gives no row', async () => {
      givenThePlan();
      const response = await request(http())
        .post(path)
        .set('x-test-user', admin())
        .send({
          academicYearId: YEAR_ID,
          minutesPerLesson: 60,
          dryRun: false,
          overrides: [{ studentGroupId: STUDENT_ID, subjectId: SUBJECT_ID, lessonsPerWeek: 2, minutesPerLesson: 60 }],
        })
        .expect(400);
      expect(response.body.detail).toContain('timplanen inte ger någon post');
      expect(harness.tx['teachingRequirement']!['createManyAndReturn']).not.toHaveBeenCalled();
    });

    it('stops a teacher at the guard, and 404s a plan RLS hides', async () => {
      await request(http())
        .post(path)
        .set('x-test-user', asUser({ role: 'TEACHER' as never }))
        .send({ academicYearId: YEAR_ID, minutesPerLesson: 60, dryRun: true })
        .expect(403);
      harness.tx['localTimplan']!['findUnique']!.mockResolvedValue(null);
      await request(http())
        .post(path)
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID, minutesPerLesson: 60, dryRun: true })
        .expect(404);
    });
  });

  describe('stadiesummor och undervisningstid (timplan-stages)', () => {
    /*
     * /timplan-stages over HTTP: the admin's round trip — the Stadium view,
     * the drill-down into a class, publishing the families' statement and
     * withdrawing it — reaches every handler; the card is a pupil's own and a
     * guardian's child's; teachers, pupils and guardians are stopped at the
     * guard on the admin's routes, and a teacher on the card. The world: an
     * active 2026/27 with 7A and 7B, Anna in 7A all year and Bo moved 7A → 7B
     * on 2 November, matematik mapped to MA, nothing published.
     */
    const ANNA = 'a1a1a1a1-0000-4000-8000-00000000000a';
    const BO = 'a1a1a1a1-0000-4000-8000-00000000000b';
    const C7A = 'c7c7c7c7-0000-4000-8000-0000000007a0';
    const C7B = 'c7c7c7c7-0000-4000-8000-0000000007b0';
    const MA = 'd0d0d0d0-0000-4000-8000-0000000000aa';
    const PUBLICATION = 'f0f0f0f0-0000-4000-8000-000000000001';
    const MODELS = [
      'academicYear', 'studentEnrollment', 'nationalTimplanVersion', 'nationalSubject', 'academicYearTimplan',
      'localTimplan', 'subject', 'studentGroup', 'teachingRequirement', 'schoolBreak', 'studentGroupMember',
      'timplanCredit', 'availabilityConstraint', 'masterLesson', 'timplanStatementPublication', 'timplanStatement',
    ];
    const resetModels = () => {
      for (const model of MODELS) {
        for (const method of Object.values(harness.tx[model]!)) method.mockReset();
        harness.tx[model]!['findMany']!.mockResolvedValue([]);
      }
    };
    beforeEach(resetModels);
    afterEach(resetModels);
    const seg = (studentId: string, group: string, from: string, to: string | null) => ({
      studentId,
      academicYearId: YEAR_ID,
      studentGroupId: group,
      gradeLevel: 7,
      validFrom: new Date(`${from}T00:00:00.000Z`),
      validTo: to === null ? null : new Date(`${to}T00:00:00.000Z`),
      source: 'RECORDED',
    });
    const givenTheSchool = (isActive = true) => {
      const tx = harness.tx;
      Object.assign(tx, { $queryRaw: jest.fn().mockResolvedValue([]) });
      tx['academicYear']!['findUnique']!.mockResolvedValue({
        id: YEAR_ID,
        startDate: new Date('2026-08-17T00:00:00.000Z'),
        endDate: new Date('2027-06-11T00:00:00.000Z'),
        isActive,
        school: { timezone: 'Europe/Stockholm' },
      });
      tx['academicYear']!['findMany']!.mockResolvedValue([
        { id: YEAR_ID, name: '2026/27', startDate: new Date('2026-08-17T00:00:00.000Z'), endDate: new Date('2027-06-11T00:00:00.000Z'), predecessorId: null },
      ]);
      tx['studentEnrollment']!['findMany']!
        .mockResolvedValueOnce([
          { studentId: ANNA, studentGroupId: C7A, gradeLevel: 7 },
          { studentId: BO, studentGroupId: C7B, gradeLevel: 7 },
        ])
        .mockResolvedValueOnce([
          seg(ANNA, C7A, '2026-08-17', null),
          seg(BO, C7A, '2026-08-17', '2026-11-02'),
          seg(BO, C7B, '2026-11-02', null),
        ]);
      tx['nationalTimplanVersion']!['findMany']!.mockResolvedValue([
        {
          code: 'SFS2023:945/B1', schoolForm: 'GRUNDSKOLA', totalHours: 6890, reductionCapPercent: 20,
          appliesFromCohortTerm: 'HT2024', appliesBy: 'STAGES_NOT_COMPLETED',
          entries: [{ subjectCode: 'MA', stage: 'HOG', hours: 400, minimumHoursPerChild: null, protectedFromReduction: true }],
        },
      ]);
      tx['nationalSubject']!['findMany']!.mockResolvedValue([{ code: 'MA', name: 'Matematik', parentCode: null }]);
      tx['subject']!['findMany']!.mockResolvedValue([{ id: MA, name: 'Matematik', nationalCode: 'MA', countsTowardTimplan: true }]);
      tx['studentGroup']!['findMany']!.mockResolvedValue([
        { id: C7A, name: '7A', kind: 'CLASS', gradeLevel: 7 },
        { id: C7B, name: '7B', kind: 'CLASS', gradeLevel: 7 },
      ]);
      tx['teachingRequirement']!['findMany']!.mockResolvedValue([
        { id: 'r7a', studentGroupId: C7A, subjectId: MA, lessonsPerWeek: 3, minutesPerLesson: 60, lessonLengths: [], recurrence: 'ALL_WEEKS', startDate: null, endDate: null },
        { id: 'r7b', studentGroupId: C7B, subjectId: MA, lessonsPerWeek: 4, minutesPerLesson: 60, lessonLengths: [], recurrence: 'ALL_WEEKS', startDate: null, endDate: null },
      ]);
    };

    it('an admin reads the Stadium view per class, carrying no pupil id, and drills into a class', async () => {
      givenTheSchool();
      const overview = await request(http())
        .get(`/api/v1/timplan-stages?academicYearId=${YEAR_ID}`)
        .set('x-test-user', admin())
        .expect(200);
      expect(overview.body).toMatchObject({ academicYearId: YEAR_ID, isActiveYear: true, pupils: null, publication: null });
      expect(overview.body.classes.map((entry: { studentGroupId: string; stage: string; pupils: number }) => [entry.studentGroupId, entry.stage, entry.pupils]).sort()).toEqual([
        [C7A, 'HOG', 1],
        [C7B, 'HOG', 1],
      ]);
      const text = JSON.stringify(overview.body);
      expect(text).not.toContain(ANNA);
      expect(text).not.toContain(BO);
      // Bo's year is read in two windows, cut where he moved.
      expect(harness.tx['studentEnrollment']!['findMany']!).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: { academicYearId: YEAR_ID, validTo: null } }));

      givenTheSchool();
      harness.tx['studentEnrollment']!['findMany']!.mockReset();
      harness.tx['studentEnrollment']!['findMany']!
        .mockResolvedValueOnce([{ studentId: BO, studentGroupId: C7B, gradeLevel: 7 }])
        .mockResolvedValueOnce([seg(BO, C7A, '2026-08-17', '2026-11-02'), seg(BO, C7B, '2026-11-02', null)]);
      const drill = await request(http())
        .get(`/api/v1/timplan-stages?academicYearId=${YEAR_ID}&studentGroupId=${C7B}`)
        .set('x-test-user', admin())
        .expect(200);
      expect(drill.body.pupils).toEqual([
        expect.objectContaining({
          pupilId: BO,
          homeGroupId: C7B,
          // Åk 7 recorded in full across the move (33 h of 7A's 3 × 60 and 128 h of
          // 7B's 4 × 60 over the mock's 43 lov-free weeks); åk 8 and 9 no plan carries.
          stages: [expect.objectContaining({ stage: 'HOG', versionCode: 'SFS2023:945/B1', recordedGrades: [7], unplannedGrades: [8, 9] })],
          verdicts: expect.arrayContaining([expect.objectContaining({ code: 'TIMPLAN_PUPIL_STAGE_PARTLY_UNRECORDED', message: expect.stringContaining('åk 8 och 9 har ingen timplan ännu') })]),
        }),
      ]);
      expect(drill.body.pupils[0].stages[0].cells).toEqual([expect.objectContaining({ code: 'MA', nationalHours: 400, plannedHours: 161, status: 'UNRECORDED' })]);
      expect(harness.tx['studentEnrollment']!['findMany']!).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: { academicYearId: YEAR_ID, validTo: null, studentGroupId: C7B } }));
    });

    it('answers a year that is not the active one with isActiveYear false', async () => {
      givenTheSchool(false);
      const response = await request(http()).get(`/api/v1/timplan-stages?academicYearId=${YEAR_ID}`).set('x-test-user', admin()).expect(200);
      expect(response.body).toMatchObject({ isActiveYear: false, classes: [], pupils: null });
    });

    it('an admin publishes the families’ statement — the current stage only — and withdraws it', async () => {
      givenTheSchool();
      harness.tx['timplanStatementPublication']!['create']!.mockResolvedValue({ id: PUBLICATION, publishedAt: new Date('2026-10-10T08:00:00.000Z') });
      const published = await request(http())
        .post('/api/v1/timplan-stages/statements')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID })
        .expect(201);
      expect(published.body).toMatchObject({ academicYearId: YEAR_ID, pupils: 2, rows: 2, publishedByUserId: '22222222-2222-4222-8222-222222222222' });
      const created = harness.tx['timplanStatement']!['createMany']!.mock.calls[0]![0] as { data: Record<string, unknown>[] };
      expect(created.data.map((row) => [row['studentId'], row['stage'], row['subjectCode'], row['publicationId'], row['schoolId']]).sort()).toEqual([
        [ANNA, 'HOG', 'MA', PUBLICATION, SCHOOL_ID],
        [BO, 'HOG', 'MA', PUBLICATION, SCHOOL_ID],
      ]);
      // Each row carries its publication's year and the school's day, for the card.
      expect(created.data.every((row) => row['academicYearId'] === YEAR_ID && row['asOfDate'] instanceof Date)).toBe(true);

      await request(http()).delete('/api/v1/timplan-stages/statements').set('x-test-user', admin()).expect(204);
      expect(harness.tx['timplanStatementPublication']!['deleteMany']!).toHaveBeenCalled();
    });

    it('refuses to publish for a year that is not active', async () => {
      givenTheSchool(false);
      const response = await request(http())
        .post('/api/v1/timplan-stages/statements')
        .set('x-test-user', admin())
        .send({ academicYearId: YEAR_ID })
        .expect(409);
      expect(response.body).toMatchObject({ code: 'TIMPLAN_STAGE_NOT_ACTIVE_YEAR' });
      expect(harness.tx['timplanStatement']!['createMany']!).not.toHaveBeenCalled();
    });

    it('a pupil reads their OWN card — whatever id is sent — and a guardian the child they name, never the publication row', async () => {
      const tx = harness.tx;
      tx['academicYear']!['findUnique']!.mockResolvedValue({ isActive: true });
      tx['timplanStatement']!['findMany']!.mockResolvedValue([]);
      const pupil = asUser({ role: 'STUDENT' as never, userId: ANNA });
      const own = await request(http()).get(`/api/v1/timplan-stages/card?studentId=${BO}`).set('x-test-user', pupil).expect(200);
      expect(own.body).toEqual({ statement: null });
      expect(tx['timplanStatement']!['findMany']!).toHaveBeenCalledWith(expect.objectContaining({ where: { studentId: ANNA } }));

      const guardian = asUser({ role: 'GUARDIAN' as never });
      await request(http()).get(`/api/v1/timplan-stages/card?studentId=${BO}`).set('x-test-user', guardian).expect(200);
      expect(tx['timplanStatement']!['findMany']!).toHaveBeenLastCalledWith(expect.objectContaining({ where: { studentId: BO } }));
      await request(http()).get('/api/v1/timplan-stages/card').set('x-test-user', guardian).expect(400);
      // The publication row names the publishing admin and counts the pupils: a family's card never reads it.
      expect(tx['timplanStatementPublication']!['findFirst']!).not.toHaveBeenCalled();
    });

    it('shows the card from the rows’ own year and day, and nothing once that year is no longer the active one', async () => {
      const tx = harness.tx;
      const row = {
        studentId: ANNA, academicYearId: YEAR_ID, asOfDate: new Date('2026-10-01T00:00:00.000Z'), stage: 'HOG', subjectCode: 'MA',
        versionCode: 'SFS2023:945/B1', distributionPublished: true, gradesFrom: 7, gradesTo: 9, nationalHours: 400, plannedHours: 403,
        outcomeHours: 120, projectedHours: 403, status: 'MET', projectedStatus: 'MET', complete: true, recordedFrom: new Date('2026-08-17T00:00:00.000Z'),
        plannedGrades: [8, 9], unrecordedGrades: [], unplannedGrades: [], backfilled: false, historyFrom: null,
      };
      tx['timplanStatement']!['findMany']!.mockResolvedValue([row]);
      tx['nationalSubject']!['findMany']!.mockResolvedValue([{ code: 'MA', name: 'Matematik' }]);
      tx['academicYear']!['findUnique']!.mockResolvedValue({ isActive: true });
      const pupil = asUser({ role: 'STUDENT' as never, userId: ANNA });
      const shown = await request(http()).get('/api/v1/timplan-stages/card').set('x-test-user', pupil).expect(200);
      expect(shown.body.statement).toMatchObject({ studentId: ANNA, academicYearId: YEAR_ID, asOfDate: '2026-10-01' });
      expect(shown.body.statement).not.toHaveProperty('publishedAt');
      expect(tx['academicYear']!['findUnique']!).toHaveBeenLastCalledWith({ where: { id: YEAR_ID }, select: { isActive: true } });

      tx['academicYear']!['findUnique']!.mockResolvedValue({ isActive: false });
      const hidden = await request(http()).get('/api/v1/timplan-stages/card').set('x-test-user', pupil).expect(200);
      expect(hidden.body).toEqual({ statement: null });
    });

    it.each([
      ['GET', `/api/v1/timplan-stages?academicYearId=${YEAR_ID}`],
      ['POST', '/api/v1/timplan-stages/statements'],
      ['DELETE', '/api/v1/timplan-stages/statements'],
    ] as const)('stops a pupil, a guardian and a teacher at the guard on %s %s', async (method, path) => {
      for (const role of ['STUDENT', 'GUARDIAN', 'TEACHER']) {
        const agent = request(http());
        const call = method === 'GET' ? agent.get(path) : method === 'POST' ? agent.post(path) : agent.delete(path);
        await call.set('x-test-user', asUser({ role: role as never })).send({ academicYearId: YEAR_ID }).expect(403);
      }
      expect(harness.tx['studentEnrollment']!['findMany']!).not.toHaveBeenCalled();
      expect(harness.tx['timplanStatementPublication']!['deleteMany']!).not.toHaveBeenCalled();
    });

    it('stops a teacher at the card', async () => {
      await request(http()).get(`/api/v1/timplan-stages/card?studentId=${ANNA}`).set('x-test-user', asUser({ role: 'TEACHER' as never })).expect(403);
      expect(harness.tx['timplanStatement']!['findMany']!).not.toHaveBeenCalled();
    });

    it('a class with pupils’ class history keeps its year: PATCH /student-groups answers 409', async () => {
      const tx = harness.tx;
      tx['studentGroup']!['findUnique']!.mockResolvedValue({ academicYearId: YEAR_ID, academicYear: { name: '2026/27' } });
      tx['studentEnrollment']!['count']!.mockResolvedValue(2);
      const response = await request(http())
        .patch(`/api/v1/student-groups/${C7A}`)
        .set('x-test-user', admin())
        .send({ academicYearId: GROUP_ID })
        .expect(409);
      expect(response.body).toMatchObject({ code: 'STUDENT_GROUP_HAS_ENROLMENT_HISTORY', params: { year: '2026/27' } });
      expect(tx['studentGroup']!['update']!).not.toHaveBeenCalled();
      for (const method of Object.values(tx['studentGroup']!)) method.mockReset();
      tx['studentEnrollment']!['count']!.mockReset();
    });
  });

  describe('year rollover', () => {
    /*
     * The four läsårsrullning routes over HTTP, against a small school held
     * as rows (test/utils/rollover-world.ts) rather than call-by-call stubs:
     * the rollover reads some twenty tables and plans from all of them. The
     * harness's PrismaService mock runs each withRls callback on the world's
     * transaction for the length of a test.
     */
    let prisma: PrismaMock;
    let originalWithRls: ((...args: unknown[]) => unknown) | undefined;

    beforeEach(() => {
      prisma = harness.app.get(PrismaService) as unknown as PrismaMock;
      originalWithRls = prisma.withRls.getMockImplementation();
    });
    afterEach(() => {
      prisma.withRls.mockImplementation(originalWithRls);
    });

    /** The default school, with year A moved to `startYear`/`startYear + 1`. */
    const givenSchool = (startYear: number) => {
      const rows = defaultRolloverRows();
      const shift = (startYear - 2026) * 364;
      const move = (value: unknown) =>
        value instanceof Date ? new Date(value.getTime() + shift * 86_400_000) : value;
      for (const table of ['academicYear', 'teachingRequirement', 'schoolBreak']) {
        for (const row of rows[table]!) {
          for (const key of ['startDate', 'endDate']) row[key] = move(row[key]);
        }
      }
      const world = givenRolloverWorld(rows);
      prisma.withRls.mockImplementation((_user: unknown, fn: (tx: unknown) => unknown) => fn(world.tx));
      const yearA = rows['academicYear']![0]!;
      const day = (key: string, days: number) =>
        new Date((yearA[key] as Date).getTime() + days * 86_400_000).toISOString().slice(0, 10);
      const options = {
        name: 'Nästa läsår',
        startDate: day('startDate', 364),
        endDate: day('endDate', 364),
      };
      return { world, rows, options };
    };
    const base = `/api/v1/academic-years/${IDS.yearA}`;

    /** Preview, then execute with the preview's hash, expecting `status`. */
    const roll = async (options: Record<string, unknown>, status: number) => {
      const preview = await request(http())
        .post(`${base}/rollover/preview`)
        .set('x-test-user', admin())
        .send(options)
        .expect(200);
      return request(http())
        .post(`${base}/rollover`)
        .set('x-test-user', admin())
        .send({ ...options, graduatingGradeLevel: 9, planHash: preview.body.planHash })
        .expect(status);
    };

    it('carries a split timplanspost into the new year with its lengths, and every uniform one without a list (admin round-trip)', async () => {
      const { world, options } = givenSchool(2020);
      const ma7 = world.rows['teachingRequirement']!.find(
        (row) => row['studentGroupId'] === IDS.g7a && row['subjectId'] === IDS.ma,
      )!;
      Object.assign(ma7, { lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [80, 40] });

      const yearB = (await roll(options, 201)).body.academicYear.id as string;

      const eightA = world.rows['studentGroup']!.find(
        (group) => group['academicYearId'] === yearB && group['name'] === '8A',
      )!['id'];
      const carried = world.rows['teachingRequirement']!.filter((row) => row['academicYearId'] === yearB);
      expect(carried.find((row) => row['studentGroupId'] === eightA && row['subjectId'] === IDS.ma)).toMatchObject({
        lessonsPerWeek: 2,
        minutesPerLesson: 80,
        lessonLengths: [80, 40],
      });
      expect(carried.filter((row) => 'lessonLengths' in row)).toHaveLength(1);
    });

    it('rolls a school its timplan places in the four forms into HT 2028 renumbered, without asking (admin round-trip)', async () => {
      // Year A as 2027/28, so the next year starts in August 2028 (SFS 2025:729).
      const { world, options } = givenSchool(2027);
      const yearB = (await roll(options, 201)).body.academicYear.id as string;
      expect(world.rows['academicYear']!.find((year) => year['id'] === yearB)).toMatchObject({ gradeNumbering: 'TIOARIG' });
      const names = world.rows['studentGroup']!
        .filter((group) => group['academicYearId'] === yearB)
        .map((group) => [group['name'], group['gradeLevel']]);
      expect(names).toEqual(expect.arrayContaining([['9A', 9], ['10A', 10]]));
    });

    it('asks a school whose year shows no school form, reads renumber2028 as a boolean only, and keeps the numbering when told (admin round-trip)', async () => {
      const { world, options } = givenSchool(2027);
      world.rows['academicYearTimplan']!.length = 0;
      const unasked = await request(http()).post(`${base}/rollover/preview`).set('x-test-user', admin()).send(options).expect(200);
      expect(unasked.body).toMatchObject({ blocking: true, reform2028: { renumbers: false, numbering: 'NIOARIG' } });
      expect(unasked.body.problems.map((problem: { code: string }) => problem.code)).toContain('ROLLOVER_2028_SCHOOL_FORM_UNKNOWN');
      const typo = await request(http())
        .post(`${base}/rollover/preview`)
        .set('x-test-user', admin())
        .send({ ...options, renumber2028: 'ja' })
        .expect(400);
      expect(JSON.stringify(typo.body)).toContain('renumber2028: true eller false.');

      const yearB = (await roll({ ...options, renumber2028: false }, 201)).body.academicYear.id as string;
      expect(world.rows['academicYear']!.find((year) => year['id'] === yearB)).toMatchObject({ gradeNumbering: 'NIOARIG' });
      const names = world.rows['studentGroup']!
        .filter((group) => group['academicYearId'] === yearB)
        .map((group) => group['name'])
        .sort();
      expect(names).toEqual(['8A', '9A', 'Ma8 grupp 1']);
    });

    it('previews and executes a rollover, then previews and executes the activation (admin round-trips)', async () => {
      // A year that ended long ago, so the activation is not too early.
      const { world, options } = givenSchool(2020);

      const preview = await request(http()).post(`${base}/rollover/preview`).set('x-test-user', admin()).send(options).expect(200);
      expect(preview.body).toMatchObject({ graduatingGradeLevel: 9, blocking: false });
      expect(preview.body.groups.map((group: { targetName: string | null }) => group.targetName)).toEqual(
        expect.arrayContaining(['8A', '9A', null]),
      );

      const created = await request(http())
        .post(`${base}/rollover`)
        .set('x-test-user', admin())
        .send({ ...options, graduatingGradeLevel: 9, planHash: preview.body.planHash })
        .expect(201);
      expect(created.body).toMatchObject({
        academicYear: { name: 'Nästa läsår', isActive: false, predecessorId: IDS.yearA, graduatingGradeLevel: 9 },
        counts: { groups: 3, members: 2 },
      });
      const yearB = created.body.academicYear.id as string;

      const activation = await request(http())
        .post(`/api/v1/academic-years/${yearB}/activation/preview`)
        .set('x-test-user', admin())
        .expect(200);
      expect(activation.body).toMatchObject({ graduates: { count: 1, studentIds: [IDS.p9a1] }, blocking: false });

      const done = await request(http())
        .post(`/api/v1/academic-years/${yearB}/activation`)
        .set('x-test-user', admin())
        .send({ planHash: activation.body.planHash })
        .expect(200);
      expect(done.body).toEqual({ year: { id: yearB, name: 'Nästa läsår', isActive: true }, moved: 3, graduated: 1, unplaced: 0 });
      expect(world.rows['user']!.find((user) => user['id'] === IDS.p9a1)!['studentGroupId']).toBeNull();
    });

    it('answers a rollover request without the staffing option with fa4a3d6’s planHash, over HTTP (the deploy keeps an open preview executable)', async () => {
      const world = givenRolloverWorld(rolloverRowsAtFa4a3d6());
      prisma.withRls.mockImplementation((_user: unknown, fn: (tx: unknown) => unknown) => fn(world.tx));
      const options = { name: '2027/28', startDate: '2027-08-16', endDate: '2028-06-09' };
      const preview = await request(http()).post(`${base}/rollover/preview`).set('x-test-user', admin()).send(options).expect(200);
      expect(preview.body.planHash).toBe('ad548651574bc2a534bab3564dded501c71d6cb1c549fb935de895e610a0a621');
      const created = await request(http())
        .post(`${base}/rollover`)
        .set('x-test-user', admin())
        .send({ ...options, graduatingGradeLevel: 9, planHash: preview.body.planHash })
        .expect(201);
      expect(created.body.planHash).toBe(preview.body.planHash);
      // Without the field: no staffing in the preview or the result, as before.
      expect(preview.body.staffing).toBeNull();
      expect(created.body.staffing).toBeNull();
    });

    it('carries tjänster and uppdrag when asked, over HTTP: the preview names them, the execute writes them (admin round-trip)', async () => {
      const world = givenRolloverWorld(staffingRows());
      prisma.withRls.mockImplementation((_user: unknown, fn: (tx: unknown) => unknown) => fn(world.tx));
      const options = { name: '2027/28', startDate: '2027-08-16', endDate: '2028-06-09', carryStaffing: true };
      const preview = await request(http()).post(`${base}/rollover/preview`).set('x-test-user', admin()).send(options).expect(200);
      expect(preview.body.blocking).toBe(false);
      expect(preview.body.staffing).toMatchObject({
        employments: { carried: 2, withReduction: [IDS.anna], withTargetOverride: [IDS.cecilia] },
        duties: { carried: 5, slots: 2, relabelled: [expect.objectContaining({ from: 'Mentor 7A', to: 'Mentor 8A' })] },
      });
      expect(preview.body.problems.map((problem: { code: string }) => problem.code)).toEqual(
        expect.arrayContaining(['STAFFING_MENTORSKAP_NOT_CARRIED', 'STAFFING_PER_YEAR_TERMS_CARRIED']),
      );
      expect(preview.body).not.toHaveProperty('writes');
      const created = await request(http())
        .post(`${base}/rollover`)
        .set('x-test-user', admin())
        .send({ ...options, graduatingGradeLevel: 9, planHash: preview.body.planHash })
        .expect(201);
      expect(created.body.staffing).toEqual({ employments: 2, duties: 5, dutySlots: 2 });
      const target = created.body.academicYear.id as string;
      expect(world.rows['teacherDuty']!.filter((row) => row['academicYearId'] === target)).toHaveLength(5);
    });

    it('409s a carry’s hash executed without the option: the option is inside the plan hash', async () => {
      const world = givenRolloverWorld(staffingRows());
      prisma.withRls.mockImplementation((_user: unknown, fn: (tx: unknown) => unknown) => fn(world.tx));
      const options = { name: '2027/28', startDate: '2027-08-16', endDate: '2028-06-09' };
      const preview = await request(http())
        .post(`${base}/rollover/preview`)
        .set('x-test-user', admin())
        .send({ ...options, carryStaffing: true })
        .expect(200);
      const stale = await request(http())
        .post(`${base}/rollover`)
        .set('x-test-user', admin())
        .send({ ...options, graduatingGradeLevel: 9, planHash: preview.body.planHash })
        .expect(409);
      expect(stale.body).toMatchObject({ code: 'ROLLOVER_PREVIEW_STALE' });
      expect(world.rows['academicYear']).toHaveLength(1);
    });

    describe('tjänster carried into a year rolled without them (staffing-rollover)', () => {
      /** 2026/27 with a full staff, rolled to 2027/28 without tjänster, as before Fas 5. */
      const givenRolledWithoutStaffing = async () => {
        const world = givenRolloverWorld(staffingRows());
        prisma.withRls.mockImplementation((_user: unknown, fn: (tx: unknown) => unknown) => fn(world.tx));
        const options = { name: '2027/28', startDate: '2027-08-16', endDate: '2028-06-09' };
        const preview = await request(http()).post(`${base}/rollover/preview`).set('x-test-user', admin()).send(options).expect(200);
        const created = await request(http())
          .post(`${base}/rollover`)
          .set('x-test-user', admin())
          .send({ ...options, graduatingGradeLevel: 9, planHash: preview.body.planHash })
          .expect(201);
        return { world, yearB: created.body.academicYear.id as string };
      };
      const carry = (yearId: string) => `/api/v1/academic-years/${yearId}/staffing-rollover`;
      const asTeacher = (userId: string) => asUser({ role: 'TEACHER' as never, userId });

      it('previews, carries, and a second preview finds everyone already there and carries nothing (admin round-trips)', async () => {
        const { world, yearB } = await givenRolledWithoutStaffing();
        const preview = await request(http()).post(`${carry(yearB)}/preview`).set('x-test-user', admin()).expect(200);
        expect(preview.body).toMatchObject({
          source: { id: IDS.yearA, name: '2026/27' },
          target: { id: yearB, name: '2027/28' },
          blocking: false,
          employments: { carried: 2 },
          duties: { carried: 5, slots: 2 },
        });
        const done = await request(http()).post(carry(yearB)).set('x-test-user', admin()).send({ planHash: preview.body.planHash }).expect(201);
        expect(done.body).toEqual({ targetYearId: yearB, counts: { employments: 2, duties: 5, dutySlots: 2 }, planHash: preview.body.planHash });
        expect(world.rows['teacherEmployment']!.filter((row) => row['academicYearId'] === yearB)).toHaveLength(2);

        const again = await request(http()).post(`${carry(yearB)}/preview`).set('x-test-user', admin()).expect(200);
        expect(again.body.employments.notCarried).toEqual(
          expect.arrayContaining([
            { userId: IDS.anna, reason: 'ALREADY_PRESENT' },
            { userId: IDS.cecilia, reason: 'ALREADY_PRESENT' },
          ]),
        );
        expect(again.body.duties.carried).toBe(0);
        const twice = await request(http()).post(carry(yearB)).set('x-test-user', admin()).send({ planHash: again.body.planHash }).expect(201);
        expect(twice.body.counts).toEqual({ employments: 0, duties: 0, dutySlots: 0 });
      });

      it('409s a stale preview and a year nobody rolled into, 400s a malformed hash, 404s an unknown year', async () => {
        const { world, yearB } = await givenRolledWithoutStaffing();
        const preview = await request(http()).post(`${carry(yearB)}/preview`).set('x-test-user', admin()).expect(200);
        world.rows['teacherDuty']!.find((row) => row['id'] === IDS.dutyAmne)!['minutesPerWeek'] = 55;
        const stale = await request(http()).post(carry(yearB)).set('x-test-user', admin()).send({ planHash: preview.body.planHash }).expect(409);
        expect(stale.body).toMatchObject({ code: 'STAFFING_ROLLOVER_PREVIEW_STALE' });
        expect(world.rows['teacherEmployment']!.filter((row) => row['academicYearId'] === yearB)).toHaveLength(0);

        const never = await request(http()).post(`${carry(IDS.yearA)}/preview`).set('x-test-user', admin()).expect(409);
        expect(never.body).toMatchObject({ code: 'STAFFING_ROLLOVER_NO_PREDECESSOR' });
        const malformed = await request(http()).post(carry(yearB)).set('x-test-user', admin()).send({ planHash: 'nej' }).expect(400);
        expect(JSON.stringify(malformed.body)).toContain('planHash: förhandsvisningens planHash, 64 hexadecimala tecken.');
        await request(http()).post(carry(yearB)).set('x-test-user', admin()).send({ planHash: 'a'.repeat(64), extra: 1 }).expect(400);
        await request(http()).post(`${carry(YEAR_ID)}/preview`).set('x-test-user', admin()).expect(404);
      });

      it('keeps HR data HR for a teacher: 403 on both carry routes and on a colleague’s uppdrag, only their own post and load row in either year', async () => {
        const { yearB } = await givenRolledWithoutStaffing();
        const preview = await request(http()).post(`${carry(yearB)}/preview`).set('x-test-user', admin()).expect(200);
        await request(http()).post(`${carry(yearB)}/preview`).set('x-test-user', asTeacher(IDS.anna)).expect(403);
        await request(http()).post(carry(yearB)).set('x-test-user', asTeacher(IDS.anna)).send({ planHash: preview.body.planHash }).expect(403);
        await request(http()).post(carry(yearB)).set('x-test-user', admin()).send({ planHash: preview.body.planHash }).expect(201);

        await request(http())
          .get(`/api/v1/teacher-duties?academicYearId=${yearB}&userId=${IDS.cecilia}`)
          .set('x-test-user', asTeacher(IDS.anna))
          .expect(403);
        const own = await request(http()).get(`/api/v1/teacher-duties?academicYearId=${yearB}`).set('x-test-user', asTeacher(IDS.anna)).expect(200);
        expect(own.body.map((row: { userId: string }) => row.userId)).toEqual([IDS.anna, IDS.anna]);
        const posts = await request(http()).get(`/api/v1/teacher-employments?academicYearId=${yearB}`).set('x-test-user', asTeacher(IDS.anna)).expect(200);
        expect(posts.body.map((row: { userId: string }) => row.userId)).toEqual([IDS.anna]);
        for (const year of [yearB, IDS.yearA]) {
          const load = await request(http()).get(`/api/v1/staffing/load?academicYearId=${year}`).set('x-test-user', asTeacher(IDS.anna)).expect(200);
          expect({ year, teachers: load.body.teachers.map((row: { userId: string }) => row.userId) }).toEqual({ year, teachers: [IDS.anna] });
          expect(load.body.unstaffedRequirements).toEqual([]);
        }
      });
    });

    it('400s carryStaffing that is not a boolean, naming it, before reading anything', async () => {
      givenSchool(2020);
      const response = await request(http())
        .post(`${base}/rollover/preview`)
        .set('x-test-user', admin())
        .send({ name: 'x', startDate: '2021-08-16', endDate: '2022-06-10', carryStaffing: 'ja' })
        .expect(400);
      expect(JSON.stringify(response.body)).toContain('carryStaffing: true eller false.');
      expect(prisma.withRls).not.toHaveBeenCalled();
    });

    it.each([
      ['a blank name', { name: '   ' }],
      ['a date that does not exist', { startDate: '2027-02-30' }],
      ['more than 500 groups', { groups: Array.from({ length: 501 }, () => ({ sourceGroupId: GROUP_ID })) }],
      ['an outcome that is not one', { groups: [{ sourceGroupId: GROUP_ID, outcome: 'GRADUATE' }] }],
    ])('400s %s before reading anything', async (_label, change) => {
      givenSchool(2020);
      const response = await request(http())
        .post(`${base}/rollover/preview`)
        .set('x-test-user', admin())
        .send({ name: 'x', startDate: '2021-08-16', endDate: '2022-06-10', ...change })
        .expect(400);
      expect(prisma.withRls).not.toHaveBeenCalled();
      expect(JSON.stringify(response.body)).toMatch(/name|startDate|groups/);
    });

    it('400s an execute without G or with a hash that is not one', async () => {
      const { options } = givenSchool(2020);
      await request(http()).post(`${base}/rollover`).set('x-test-user', admin()).send({ ...options, planHash: 'a'.repeat(64) }).expect(400);
      await request(http())
        .post(`${base}/rollover`)
        .set('x-test-user', admin())
        .send({ ...options, graduatingGradeLevel: 9, planHash: 'not-a-hash' })
        .expect(400);
      await request(http()).post(`${base}/activation`).set('x-test-user', admin()).send({ planHash: 'nope' }).expect(400);
    });

    it.each([
      ['a start before the source ends', (o: Record<string, string>) => ({ ...o, startDate: '2020-01-01' }), 'ROLLOVER_TARGET_DATES'],
      ['PROMOTE on a graduating group', (o: Record<string, string>) => ({ ...o, groups: [{ sourceGroupId: IDS.g9a, outcome: 'PROMOTE' }] }), 'PROMOTE_GRADUATING'],
      ['a name collision', (o: Record<string, string>) => ({ ...o, groups: [{ sourceGroupId: IDS.g9a, outcome: 'CARRY' }] }), 'ROLLOVER_NAME_COLLISION'],
      ['INTAKE on a group that is not the lowest', (o: Record<string, string>) => ({ ...o, groups: [{ sourceGroupId: IDS.g8a, outcome: 'INTAKE' }] }), 'INTAKE_NOT_LOWEST'],
      ['a lov with no dates and no proposal', (o: Record<string, string>) => ({ ...o, breaks: [{ sourceBreakId: IDS.vecka53 }] }), 'BREAK_NEEDS_DATES'],
    ])('400s %s, naming it', async (_label, change, code) => {
      // 2026/27 itself: the week-53 studiedag only has no proposal there.
      const { options } = givenSchool(2026);
      const response = await roll(change(options), 400);
      expect(response.body).toMatchObject({ code });
    });

    it('404s a year the caller cannot see', async () => {
      givenSchool(2020);
      await request(http())
        .post(`/api/v1/academic-years/${YEAR_ID}/rollover/preview`)
        .set('x-test-user', admin())
        .send({ name: 'x', startDate: '2021-08-16', endDate: '2022-06-10' })
        .expect(404);
      await request(http()).post(`/api/v1/academic-years/${YEAR_ID}/activation/preview`).set('x-test-user', admin()).expect(404);
    });

    it('409s a second rollover of a year, naming the successor', async () => {
      const { options } = givenSchool(2020);
      await roll(options, 201);
      const again = await request(http())
        .post(`${base}/rollover/preview`)
        .set('x-test-user', admin())
        .send({ ...options, name: 'Ett till' })
        .expect(409);
      expect(again.body).toMatchObject({ code: 'YEAR_HAS_SUCCESSOR' });
      expect(JSON.stringify(again.body)).toContain('har redan rullats vidare till Nästa läsår');
    });

    it('409s a stale preview, and writes nothing', async () => {
      const { world, options } = givenSchool(2020);
      const preview = await request(http()).post(`${base}/rollover/preview`).set('x-test-user', admin()).send(options).expect(200);
      world.rows['teachingRequirement']![0]!['lessonsPerWeek'] = 5;
      const before = world.rows['academicYear']!.length;
      const stale = await request(http())
        .post(`${base}/rollover`)
        .set('x-test-user', admin())
        .send({ ...options, graduatingGradeLevel: 9, planHash: preview.body.planHash })
        .expect(409);
      expect(stale.body).toMatchObject({ code: 'ROLLOVER_PREVIEW_STALE' });
      expect(world.rows['academicYear']).toHaveLength(before);
    });

    it('409s rolling a year whose pupils have not moved in, and activating one whose old year still runs', async () => {
      // A year that ends far in the future: always too early to activate its successor.
      const { options } = givenSchool(2098);
      const created = await roll(options, 201);
      const yearB = created.body.academicYear.id as string;

      const notYet = await request(http())
        .post(`/api/v1/academic-years/${yearB}/rollover/preview`)
        .set('x-test-user', admin())
        .send({ name: 'Året därpå', startDate: '2100-08-16', endDate: '2101-06-10' })
        .expect(409);
      expect(notYet.body).toMatchObject({ code: 'ROLLOVER_SOURCE_NOT_ACTIVATED' });

      const preview = await request(http())
        .post(`/api/v1/academic-years/${yearB}/activation/preview`)
        .set('x-test-user', admin())
        .expect(200);
      expect(preview.body.problems).toEqual([expect.objectContaining({ code: 'YEAR_ACTIVATION_TOO_EARLY' })]);
      const early = await request(http())
        .post(`/api/v1/academic-years/${yearB}/activation`)
        .set('x-test-user', admin())
        .send({ planHash: preview.body.planHash })
        .expect(409);
      expect(early.body).toMatchObject({ code: 'YEAR_ACTIVATION_TOO_EARLY' });
    });

    it('409s activating the old year again once its successor holds the pupils', async () => {
      const { options } = givenSchool(2020);
      const created = await roll(options, 201);
      const yearB = created.body.academicYear.id as string;
      const preview = await request(http()).post(`/api/v1/academic-years/${yearB}/activation/preview`).set('x-test-user', admin()).expect(200);
      await request(http()).post(`/api/v1/academic-years/${yearB}/activation`).set('x-test-user', admin()).send({ planHash: preview.body.planHash }).expect(200);

      const back = await request(http()).post(`${base}/activation/preview`).set('x-test-user', admin()).expect(200);
      const refused = await request(http())
        .post(`${base}/activation`)
        .set('x-test-user', admin())
        .send({ planHash: back.body.planHash })
        .expect(409);
      expect(refused.body).toMatchObject({ code: 'YEAR_IS_SUPERSEDED' });
      // And through the year form's own PATCH.
      const patched = await request(http()).patch(base).set('x-test-user', admin()).send({ isActive: true }).expect(409);
      expect(patched.body).toMatchObject({ code: 'YEAR_IS_SUPERSEDED' });
    });

    /** Preview and execute the activation of `yearId`. */
    const activate = async (yearId: string) => {
      const preview = await request(http()).post(`/api/v1/academic-years/${yearId}/activation/preview`).set('x-test-user', admin()).expect(200);
      return request(http())
        .post(`/api/v1/academic-years/${yearId}/activation`)
        .set('x-test-user', admin())
        .send({ planHash: preview.body.planHash })
        .expect(200);
    };

    it('409s an activation whose pupils changed class after the preview, moving nobody', async () => {
      const { world, options } = givenSchool(2020);
      const yearB = (await roll(options, 201)).body.academicYear.id as string;
      const preview = await request(http()).post(`/api/v1/academic-years/${yearB}/activation/preview`).set('x-test-user', admin()).expect(200);
      world.rows['user']!.find((user) => user['id'] === IDS.p7a2)!['studentGroupId'] = IDS.g8a;
      const stale = await request(http())
        .post(`/api/v1/academic-years/${yearB}/activation`)
        .set('x-test-user', admin())
        .send({ planHash: preview.body.planHash })
        .expect(409);
      expect(stale.body).toMatchObject({ code: 'ACTIVATION_PREVIEW_STALE' });
      expect(world.rows['user']!.find((user) => user['id'] === IDS.p7a1)!['studentGroupId']).toBe(IDS.g7a);
      expect(world.rows['academicYear']!.find((year) => year['id'] === yearB)!['isActive']).toBe(false);
    });

    it('409s a year two links back once a later year holds the pupils', async () => {
      const { options } = givenSchool(2020);
      const yearB = (await roll(options, 201)).body.academicYear.id as string;
      await activate(yearB);
      const created = await request(http())
        .post(`/api/v1/academic-years/${yearB}/rollover/preview`)
        .set('x-test-user', admin())
        .send({ name: 'Tredje läsåret', startDate: '2022-08-15', endDate: '2023-06-09', graduatingGradeLevel: 9 })
        .expect(200);
      const yearC = (
        await request(http())
          .post(`/api/v1/academic-years/${yearB}/rollover`)
          .set('x-test-user', admin())
          .send({ name: 'Tredje läsåret', startDate: '2022-08-15', endDate: '2023-06-09', graduatingGradeLevel: 9, planHash: created.body.planHash })
          .expect(201)
      ).body.academicYear.id as string;
      await activate(yearC);

      // A → B → C with everyone in C: A is superseded although B is empty.
      const patched = await request(http()).patch(base).set('x-test-user', admin()).send({ isActive: true }).expect(409);
      expect(patched.body).toMatchObject({ code: 'YEAR_IS_SUPERSEDED', params: { successor: 'Tredje läsåret' } });

    });

    it('409s rolling an active year whose straggler is still in last year’s class, naming it as such, until its own activation moves them', async () => {
      const { world, options } = givenSchool(2020);
      const yearB = (await roll(options, 201)).body.academicYear.id as string;
      await activate(yearB);
      // The pupil on leave at the activation returns, still in A's 7A.
      world.rows['user']!.find((user) => user['id'] === IDS.pGone)!['isActive'] = true;
      const next = { name: 'Tredje läsåret', startDate: '2022-08-15', endDate: '2023-06-09', graduatingGradeLevel: 9 };
      const straggling = await request(http())
        .post(`/api/v1/academic-years/${yearB}/rollover/preview`)
        .set('x-test-user', admin())
        .send(next)
        .expect(409);
      expect(straggling.body).toMatchObject({ code: 'ROLLOVER_SOURCE_HAS_STRAGGLERS', params: { year: 'Nästa läsår', pupils: 1 } });
      const preview = await request(http()).post(`/api/v1/academic-years/${yearB}/activation/preview`).set('x-test-user', admin()).expect(200);
      expect(preview.body.moves).toEqual([expect.objectContaining({ count: 1, studentIds: [IDS.pGone] })]);
      expect((await activate(yearB)).body).toMatchObject({ moved: 1 });
      await request(http()).post(`/api/v1/academic-years/${yearB}/rollover/preview`).set('x-test-user', admin()).send(next).expect(200);
    });

    it('generates, proposes rooms and judges a hand-placed lesson for a rolled year whose pupils have not moved in, on its projected rosters', async () => {
      const { world, options } = givenSchool(2098);
      const yearB = (await roll(options, 201)).body.academicYear.id as string;
      const started = await request(http())
        .post('/api/v1/optimization/jobs')
        .set('x-test-user', admin())
        .send({ academicYearId: yearB })
        .expect(202);
      // The job runs after the answer: wait for it to finish, on this world.
      const job = () => world.rows['optimizationJob']?.find((row) => row['id'] === started.body.jobId);
      for (let tick = 0; tick < 500 && !['SUCCEEDED', 'FAILED'].includes(job()?.['status'] as string); tick++) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(harness.http.post).toHaveBeenCalledTimes(1);
      // Finished: the stub answers with no lessons, which the job records as a
      // failed run and leaves the timetable alone. What it was sent is the point.
      expect(job()?.['status']).toBe('FAILED');
      const [, payload] = harness.http.post.mock.calls[0] as [string, AiEngineScheduleRequest];
      // B's 8A seats 7A's two active pupils, 9A 8A's one; Ma8 (p7a1 and p8a1,
      // carried) clashes with both, and the hall seats three.
      const sizes = payload.requirements.map((row) => row.studentGroupSize).sort();
      expect(sizes).toEqual(expect.arrayContaining([2, 1]));
      expect(sizes).not.toContain(0);
      expect(payload.groupConflicts).toHaveLength(2);
      expect(payload.groups.map((group) => group.lunchHeadcount).sort()).toEqual([1, 2]);
      await request(http())
        .post('/api/v1/optimization/rooms/proposal')
        .set('x-test-user', admin())
        .send({ academicYearId: yearB, walkers: 'BOTH' })
        .expect(200);
      // A lesson placed by hand for B's 8A at Ma8's hour: they will share
      // p7a1, so it is a pupil clash now, as it will be after the activation.
      const inB = (name: string) =>
        world.rows['studentGroup']!.find((group) => group['academicYearId'] === yearB && group['name'] === name)!['id'] as string;
      world.rows['masterLesson']!.push({
        id: 'f3000000-0000-4000-8000-0000000000e1',
        academicYearId: yearB,
        subjectId: IDS.ma,
        studentGroupId: inB('Ma8 grupp 1'),
        teacherId: null,
        coTeacherId: null,
        roomId: null,
        dayOfWeek: 1,
        startTime: wallClock('08:00'),
        endTime: wallClock('09:00'),
        isLocked: true,
        isGenerated: false,
        isParked: false,
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
        subject: { name: 'Matematik' },
        // What the judge calls the lesson by when a clash names it (lesson-judge.ts).
        studentGroup: { name: 'Ma8 grupp 1' },
        extraGroups: [],
        participants: [],
      });
      const lesson = await request(http())
        .post('/api/v1/master-lessons')
        .set('x-test-user', admin())
        .send({ academicYearId: yearB, subjectId: IDS.sv, studentGroupId: inB('8A'), dayOfWeek: 1, startTime: '08:00', endTime: '09:00' })
        .expect(409);
      expect(lesson.body).toMatchObject({ code: 'MASTER_LESSON_REFUSED', params: { reason: 'PUPILS', className: 'Ma8 grupp 1', subjectName: 'Matematik', day: 1, start: '08:00', end: '09:00' } });
      // The active year itself is never refused for it.
      await request(http())
        .post('/api/v1/optimization/rooms/proposal')
        .set('x-test-user', admin())
        .send({ academicYearId: IDS.yearA, walkers: 'BOTH' })
        .expect((response) => expect(response.body?.code).not.toBe('ROLLOVER_NOT_ACTIVATED'));
    });

    it('generates a split timplanspost as one engine entry with its lengths, and stamps each lesson at its own length (admin round-trip)', async () => {
      const { world } = givenSchool(2098);
      // 7A's Matematik as 1 × 80 + 1 × 40; every other row stays uniform.
      const ma7 = world.rows['teachingRequirement']!.find(
        (row) => row['studentGroupId'] === IDS.g7a && row['subjectId'] === IDS.ma,
      )!;
      Object.assign(ma7, { lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [80, 40] });
      const clock = (minutes: number): string =>
        `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00`;
      // The engine as it now answers: every lesson at the length it was sent.
      harness.http.post.mockImplementationOnce((_url: string, payload: AiEngineScheduleRequest) =>
        of({
          data: {
            requestId: payload.requestId,
            status: 'OPTIMAL',
            lessons: payload.requirements.flatMap((row, r) =>
              (row.lessonLengths ?? Array.from({ length: row.lessonsPerWeek }, () => row.minutesPerLesson)).map(
                (minutes, i) => ({
                  requirementId: row.id,
                  roomId: payload.rooms[0]?.id ?? null,
                  dayOfWeek: 1 + ((r + i) % 5),
                  startTime: clock(480 + 90 * r),
                  endTime: clock(480 + 90 * r + minutes),
                }),
              ),
            ),
            conflicts: null,
          },
        }),
      );

      const started = await request(http())
        .post('/api/v1/optimization/jobs')
        .set('x-test-user', admin())
        .send({ academicYearId: IDS.yearA })
        .expect(202);
      const job = () => world.rows['optimizationJob']?.find((row) => row['id'] === started.body.jobId);
      for (let tick = 0; tick < 500 && !['SUCCEEDED', 'FAILED'].includes(job()?.['status'] as string); tick++) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(job()?.['status']).toBe('SUCCEEDED');

      const [, payload] = harness.http.post.mock.calls[0] as [string, AiEngineScheduleRequest];
      const split = payload.requirements.filter((row) => row.lessonLengths !== undefined);
      expect(split).toEqual([expect.objectContaining({ lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [80, 40] })]);
      // Every other entry is the uniform one it always was: no list key.
      expect(payload.requirements.filter((row) => 'lessonLengths' in row)).toHaveLength(1);

      const stamped = world.rows['masterLesson']!
        .filter((row) => row['isGenerated'] && row['studentGroupId'] === IDS.g7a && row['subjectId'] === IDS.ma)
        .map((row) => ((row['endTime'] as Date).getTime() - (row['startTime'] as Date).getTime()) / 60_000)
        .sort((a, b) => b - a);
      expect(stamped).toEqual([80, 40]);
    });

    it('answers GET rosters with the projection before the activation and CURRENT after it, stores the projected lunch headcount, and keeps a room proposal’s basis across the activation (admin round-trips)', async () => {
      const { world, options } = givenSchool(2020);
      const yearB = (await roll(options, 201)).body.academicYear.id as string;
      const inB = (name: string) =>
        world.rows['studentGroup']!.find((group) => group['academicYearId'] === yearB && group['name'] === name)!['id'] as string;
      const rosters = `/api/v1/academic-years/${yearB}/rosters`;

      const projected = await request(http()).get(rosters).set('x-test-user', admin()).expect(200);
      expect(projected.body).toEqual({
        academicYearId: yearB,
        basis: 'PROJECTED',
        homeClasses: [
          { studentId: IDS.p7a1, studentGroupId: inB('8A') },
          { studentId: IDS.p7a2, studentGroupId: inB('8A') },
          { studentId: IDS.p8a1, studentGroupId: inB('9A') },
          { studentId: IDS.p9a1, studentGroupId: null },
        ],
        counts: { moved: 3, graduates: 1, unplaced: 0 },
        membershipsOutOfDate: { missing: 0, stale: 0 },
      });

      // A meal placed by hand for B's 8A seats its two coming pupils.
      world.rows['lunchSetting'] = [{ schoolId: IDS.school, lunchEnabled: true, lunchMinutes: 30 }];
      const meal = await request(http())
        .post('/api/v1/lunch-sittings')
        .set('x-test-user', admin())
        .send({ academicYearId: yearB, studentGroupId: inB('8A'), dayOfWeek: 1, startTime: '11:00' })
        .expect(201);
      expect(meal.body).toMatchObject({ headcount: 2 });

      const proposal = async () =>
        (
          await request(http())
            .post('/api/v1/optimization/rooms/proposal')
            .set('x-test-user', admin())
            .send({ academicYearId: yearB, walkers: 'BOTH' })
            .expect(200)
        ).body.basis as string;
      const spring = await proposal();

      await activate(yearB);
      const current = await request(http()).get(rosters).set('x-test-user', admin()).expect(200);
      expect(current.body).toEqual({
        academicYearId: yearB,
        basis: 'CURRENT',
        homeClasses: [],
        counts: { moved: 0, graduates: 0, unplaced: 0 },
        membershipsOutOfDate: { missing: 0, stale: 0 },
      });
      // What the projection said is what the activation did.
      for (const { studentId, studentGroupId } of projected.body.homeClasses as { studentId: string; studentGroupId: string | null }[]) {
        expect(world.rows['user']!.find((user) => user['id'] === studentId)!['studentGroupId']).toBe(studentGroupId);
      }
      // A proposal made in spring would apply now: the basis is the same.
      expect(await proposal()).toBe(spring);
      // And the active year A — superseded now — reads its own rows.
      await request(http()).get(`/api/v1/academic-years/${IDS.yearA}/rosters`).set('x-test-user', admin()).expect(200);
    });

    it('judges a PATCH that drags a rolled year’s lesson onto a pupil clash on the projected rosters, the same 409 before the activation as after it (admin round-trips)', async () => {
      const { world, options } = givenSchool(2020);
      const yearB = (await roll(options, 201)).body.academicYear.id as string;
      const inB = (name: string) =>
        world.rows['studentGroup']!.find((group) => group['academicYearId'] === yearB && group['name'] === name)!['id'] as string;
      const lesson = (id: string, academicYearId: string, studentGroupId: string, dayOfWeek: number, subjectId: string, name: string): Row => ({
        id,
        schoolId: IDS.school,
        // The school the PATCH joins, with its count of the lesson's year.
        school: { id: IDS.school, timezone: 'Europe/Stockholm' },
        academicYearId,
        subjectId,
        studentGroupId,
        teacherId: null,
        coTeacherId: null,
        roomId: null,
        dayOfWeek,
        startTime: wallClock('08:00'),
        endTime: wallClock('09:00'),
        isLocked: false,
        isGenerated: false,
        isParked: false,
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
        subject: { name },
        // What the judge calls the lesson by when a clash names it (lesson-judge.ts).
        studentGroup: { name: world.rows['studentGroup']!.find((group) => group['id'] === studentGroupId)!['name'] as string },
        extraGroups: [],
        participants: [],
      });
      const dragged = 'f3000000-0000-4000-8000-0000000000e2';
      world.rows['masterLesson']!.push(
        // Ma8 (carried with p7a1, who is coming to 8A) on Monday at 08:00.
        lesson('f3000000-0000-4000-8000-0000000000e1', yearB, inB('Ma8 grupp 1'), 1, IDS.ma, 'Matematik'),
        // 8A's svenska on Tuesday, dragged onto Monday below.
        lesson(dragged, yearB, inB('8A'), 2, IDS.sv, 'Svenska'),
      );
      const drag = (id: string, dayOfWeek: number) =>
        request(http()).patch(`/api/v1/master-lessons/${id}`).set('x-test-user', admin()).send({ dayOfWeek });

      // Before the activation: 8A's coming pupils meet Ma8's p7a1.
      const spring = await drag(dragged, 1).expect(409);
      expect(spring.body).toMatchObject({ code: 'MASTER_LESSON_REFUSED', params: { reason: 'PUPILS', className: 'Ma8 grupp 1', subjectName: 'Matematik', day: 1, start: '08:00', end: '09:00' } });
      // Where nobody is, it lands, and goes back.
      await drag(dragged, 4).expect(200);
      await drag(dragged, 2).expect(200);

      await activate(yearB);
      const autumn = await drag(dragged, 1).expect(409);
      expect(autumn.body.detail ?? autumn.body.message).toBe(spring.body.detail ?? spring.body.message);
    });

    it('409s a PATCH of a lesson in a year two steps ahead (R6), naming the predecessor', async () => {
      const { world, options } = givenSchool(2020);
      const yearB = (await roll(options, 201)).body.academicYear.id as string;
      const yearC = 'a0000000-0000-4000-8000-0000000000cc';
      world.rows['academicYear']!.push({
        id: yearC,
        schoolId: IDS.school,
        name: 'Tredje läsåret',
        startDate: new Date('2022-08-15T00:00:00Z'),
        endDate: new Date('2023-06-09T00:00:00Z'),
        isActive: false,
        predecessorId: yearB,
        graduatingGradeLevel: 9,
      });
      const b8a = world.rows['studentGroup']!.find((group) => group['academicYearId'] === yearB && group['name'] === '8A')!;
      const c9a = 'b0000000-0000-4000-8000-0000000000c9';
      world.rows['studentGroup']!.push({ id: c9a, academicYearId: yearC, name: '9A', kind: 'CLASS', gradeLevel: 9, predecessorId: b8a['id'] });
      const inC = 'f3000000-0000-4000-8000-0000000000e3';
      world.rows['masterLesson']!.push({
        id: inC,
        schoolId: IDS.school,
        school: { id: IDS.school, timezone: 'Europe/Stockholm' },
        academicYearId: yearC,
        subjectId: IDS.ma,
        studentGroupId: c9a,
        teacherId: null,
        coTeacherId: null,
        roomId: null,
        dayOfWeek: 1,
        startTime: wallClock('08:00'),
        endTime: wallClock('09:00'),
        isLocked: false,
        isGenerated: false,
        isParked: false,
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
        subject: { name: 'Matematik' },
        extraGroups: [],
        participants: [],
      });
      const refused = await request(http())
        .patch(`/api/v1/master-lessons/${inC}`)
        .set('x-test-user', admin())
        .send({ dayOfWeek: 2 })
        .expect(409);
      expect(refused.body).toMatchObject({ code: 'ROLLOVER_NOT_ACTIVATED', params: { year: 'Tredje läsåret', predecessor: 'Nästa läsår' } });
      expect(world.rows['masterLesson']!.find((row) => row['id'] === inC)!['dayOfWeek']).toBe(1);
    });

    it('409s every roster reader of a year whose predecessor is not activated (R6), naming the predecessor, and 404s GET rosters for a year RLS hides', async () => {
      const { world, options } = givenSchool(2020);
      const yearB = (await roll(options, 201)).body.academicYear.id as string;
      // C, inserted through PostgREST with B as its predecessor (the API
      // refuses to roll B while its pupils wait to move).
      const yearC = 'a0000000-0000-4000-8000-0000000000cc';
      world.rows['academicYear']!.push({
        id: yearC,
        schoolId: IDS.school,
        name: 'Tredje läsåret',
        startDate: new Date('2022-08-15T00:00:00Z'),
        endDate: new Date('2023-06-09T00:00:00Z'),
        isActive: false,
        predecessorId: yearB,
        graduatingGradeLevel: 9,
      });
      const b8a = world.rows['studentGroup']!.find((group) => group['academicYearId'] === yearB && group['name'] === '8A')!;
      world.rows['studentGroup']!.push({ id: 'b0000000-0000-4000-8000-0000000000c9', academicYearId: yearC, name: '9A', kind: 'CLASS', gradeLevel: 9, predecessorId: b8a['id'] });
      const refused = { code: 'ROLLOVER_NOT_ACTIVATED', params: { year: 'Tredje läsåret', predecessor: 'Nästa läsår' } };

      const job = await request(http()).post('/api/v1/optimization/jobs').set('x-test-user', admin()).send({ academicYearId: yearC }).expect(409);
      expect(job.body).toMatchObject(refused);
      const rooms = await request(http())
        .post('/api/v1/optimization/rooms/proposal')
        .set('x-test-user', admin())
        .send({ academicYearId: yearC, walkers: 'BOTH' })
        .expect(409);
      expect(rooms.body).toMatchObject(refused);
      const lesson = await request(http())
        .post('/api/v1/master-lessons')
        .set('x-test-user', admin())
        .send({ academicYearId: yearC, subjectId: IDS.ma, studentGroupId: 'b0000000-0000-4000-8000-0000000000c9', dayOfWeek: 1, startTime: '08:00', endTime: '09:00' })
        .expect(409);
      expect(lesson.body).toMatchObject(refused);
      const listed = await request(http()).get(`/api/v1/academic-years/${yearC}/rosters`).set('x-test-user', admin()).expect(409);
      expect(listed.body).toMatchObject(refused);
      // Not only the sites that refused before the projection: every reader
      // of C's class lists answers the same, the reports and the staffing
      // checks too (roster-readers.inventory.spec.ts names the routes).
      // A timplanspost of C's 9A, so the load report has a group to span.
      const c9aRequirement = { ...world.rows['teachingRequirement']![0]!, id: '00000000-0000-4000-8000-0000000000c1', academicYearId: yearC, studentGroupId: 'b0000000-0000-4000-8000-0000000000c9' };
      world.rows['teachingRequirement']!.push(c9aRequirement);
      const teacher = asUser({ role: 'TEACHER' as never });
      for (const [who, user] of [['admin', admin()], ['teacher', teacher]] as const) {
        const load = await request(http()).get(`/api/v1/staffing/load?academicYearId=${yearC}`).set('x-test-user', user).expect(409);
        expect([who, load.body]).toMatchObject([who, refused]);
        // Staffing Fas 3: the reconciliation's planned column is the load's reader.
        const delivered = await request(http()).get(`/api/v1/staffing/delivered?academicYearId=${yearC}`).set('x-test-user', user).expect(409);
        expect([who, delivered.body]).toMatchObject([who, refused]);
        const coverage = await request(http()).get(`/api/v1/timplan-coverage?academicYearId=${yearC}`).set('x-test-user', user).expect(409);
        expect([who, coverage.body]).toMatchObject([who, refused]);
      }
      world.rows['lunchSetting'] = [{ schoolId: IDS.school, lunchEnabled: true, lunchMinutes: 30 }];
      const meal = await request(http())
        .post('/api/v1/lunch-sittings')
        .set('x-test-user', admin())
        .send({ academicYearId: yearC, studentGroupId: 'b0000000-0000-4000-8000-0000000000c9', dayOfWeek: 1, startTime: '11:00' })
        .expect(409);
      expect(meal.body).toMatchObject(refused);
      const requirement = await request(http())
        .post('/api/v1/teaching-requirements')
        .set('x-test-user', admin())
        .send({ academicYearId: yearC, subjectId: IDS.ma, studentGroupId: 'b0000000-0000-4000-8000-0000000000c9', teacherId: IDS.anna, lessonsPerWeek: 2, minutesPerLesson: 60 })
        .expect(409);
      expect(requirement.body).toMatchObject(refused);
      // B itself, the active year's successor, is not refused.
      await request(http()).get(`/api/v1/academic-years/${yearB}/rosters`).set('x-test-user', admin()).expect(200);

      await request(http()).get(`/api/v1/academic-years/${YEAR_ID}/rosters`).set('x-test-user', admin()).expect(404);
    });

    it('409s the rolled year’s readers once the school has no active year (R6), naming the year to activate again', async () => {
      const { options } = givenSchool(2020);
      const yearB = (await roll(options, 201)).body.academicYear.id as string;
      // The year form has no guard against switching the active year off.
      await request(http()).patch(`/api/v1/academic-years/${IDS.yearA}`).set('x-test-user', admin()).send({ isActive: false }).expect(200);
      const refused = { code: 'ROLLOVER_NOT_ACTIVATED', params: { year: 'Nästa läsår', predecessor: '2026/27' } };
      const load = await request(http()).get(`/api/v1/staffing/load?academicYearId=${yearB}`).set('x-test-user', admin()).expect(409);
      expect(load.body).toMatchObject(refused);
      const listed = await request(http()).get(`/api/v1/academic-years/${yearB}/rosters`).set('x-test-user', admin()).expect(409);
      expect(listed.body).toMatchObject(refused);
      // A itself, with no predecessor (R2), still reads its own rows.
      const own = await request(http()).get(`/api/v1/academic-years/${IDS.yearA}/rosters`).set('x-test-user', admin()).expect(200);
      expect(own.body).toMatchObject({ basis: 'CURRENT', homeClasses: [] });
    });

    it('stops a student at the guard on GET rosters', async () => {
      await request(http())
        .get(`/api/v1/academic-years/${YEAR_ID}/rosters`)
        .set('x-test-user', asUser({ role: 'STUDENT' as never }))
        .expect(403);
    });

    it('409s PATCH {isActive: true} while pupils wait to move, and DELETE of a year that holds home classes', async () => {
      const { world, options } = givenSchool(2020);
      const created = await roll(options, 201);
      const yearB = created.body.academicYear.id as string;

      const patched = await request(http())
        .patch(`/api/v1/academic-years/${yearB}`)
        .set('x-test-user', admin())
        .send({ isActive: true })
        .expect(409);
      expect(patched.body).toMatchObject({ code: 'YEAR_ACTIVATION_HAS_MOVES', params: { pupils: 4 } });
      expect(world.rows['academicYear']!.find((year) => year['id'] === yearB)!['isActive']).toBe(false);

      const removed = await request(http()).delete(base).set('x-test-user', admin()).expect(409);
      expect(removed.body).toMatchObject({ code: 'YEAR_HAS_HOME_PUPILS' });
      expect(world.rows['academicYear']!.some((year) => year['id'] === IDS.yearA)).toBe(true);
    });

    it('carries timplan per årskurs by cohort, and the new year’s rows are read and replaced through GET/PUT timplans', async () => {
      const { world, rows, options } = givenSchool(2020);
      const decidedId = 'f2000000-0000-4000-8000-0000000000d1';
      rows['localTimplan']!.push({
        id: decidedId,
        name: 'Grundskola 2024',
        schoolForm: 'GRUNDSKOLA',
        status: 'DECIDED',
        decidedAt: new Date('2024-05-01T00:00:00Z'),
        createdAt: new Date('2024-04-01T00:00:00Z'),
        nationalVersion: GRUNDSKOLA_2024,
        entries: [],
      });

      const preview = await request(http()).post(`${base}/rollover/preview`).set('x-test-user', admin()).send(options).expect(200);
      expect(preview.body.timplans).toEqual([
        expect.objectContaining({ gradeLevel: 7, reason: 'DEFAULT', planName: 'Grundskola 2024', planStatus: 'DECIDED' }),
        expect.objectContaining({ gradeLevel: 8, reason: 'CARRIED', fromGradeLevel: 7, planStatus: 'DRAFT' }),
        expect.objectContaining({ gradeLevel: 9, reason: 'CARRIED', fromGradeLevel: 8, planStatus: 'DRAFT' }),
      ]);
      const created = await request(http())
        .post(`${base}/rollover`)
        .set('x-test-user', admin())
        .send({ ...options, graduatingGradeLevel: 9, planHash: preview.body.planHash })
        .expect(201);
      expect(created.body.counts).toMatchObject({ timplans: 3 });
      const successor = `/api/v1/academic-years/${created.body.academicYear.id}/timplans`;

      const read = await request(http()).get(successor).set('x-test-user', admin()).expect(200);
      expect(read.body).toEqual([
        { gradeLevel: 7, localTimplanId: decidedId, planName: 'Grundskola 2024', planStatus: 'DECIDED', planTioarig: false },
        { gradeLevel: 8, localTimplanId: IDS.draftPlan, planName: 'Utkast 2027', planStatus: 'DRAFT', planTioarig: false },
        { gradeLevel: 9, localTimplanId: IDS.draftPlan, planName: 'Utkast 2027', planStatus: 'DRAFT', planTioarig: false },
      ]);

      // The admin decides åk 8 should follow the decided plan after all, and drops åk 9.
      const replaced = await request(http())
        .put(successor)
        .set('x-test-user', admin())
        .send({
          timplans: [
            { gradeLevel: 7, localTimplanId: decidedId },
            { gradeLevel: 8, localTimplanId: decidedId },
            { gradeLevel: 9, localTimplanId: null },
          ],
        })
        .expect(200);
      expect(replaced.body.map((row: { gradeLevel: number; planName: string }) => [row.gradeLevel, row.planName])).toEqual([
        [7, 'Grundskola 2024'],
        [8, 'Grundskola 2024'],
      ]);
      const again = await request(http()).get(successor).set('x-test-user', admin()).expect(200);
      expect(again.body).toEqual(replaced.body);
      // The source year's mapping is the cohort's record and did not move.
      expect(world.rows['academicYearTimplan']!.filter((row) => row['academicYearId'] === IDS.yearA)).toHaveLength(3);
    });
  });

  describe('Bemanningsförslag (staffing proposal)', () => {
    /*
     * POST /optimization/staffing/proposal and /apply over HTTP, against the
     * rollover world's school with a staff worth staffing (staffingRows): Anna
     * active with a post, Bo inactive (his Sv 7A is vacated), Cecilia active
     * with a 700-minute target and no row, Teknik 7A open. The engine is the
     * harness's HttpService stub, answering as the real one would: kept rows
     * keep their lead, every open row goes to the first teacher with a target.
     */
    let prisma: PrismaMock;
    let originalWithRls: ((...args: unknown[]) => unknown) | undefined;
    beforeEach(() => {
      prisma = harness.app.get(PrismaService) as unknown as PrismaMock;
      originalWithRls = prisma.withRls.getMockImplementation();
    });
    afterEach(() => {
      prisma.withRls.mockImplementation(originalWithRls);
    });

    const PROPOSAL = '/api/v1/optimization/staffing/proposal';
    const APPLY = '/api/v1/optimization/staffing/apply';
    const r = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
    const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

    /** `released`: the posts the school has let the engine move (släppt för motorn); a staffed post that is not one is never moved. */
    const givenStaff = (policy: Row | null = null, released: string[] = []) => {
      const rows = staffingRows();
      if (released.length > 0) {
        rows['teachingRequirementRelease'] = released.map((requirementId) => ({
          requirementId,
          schoolId: IDS.school,
          releasedById: null,
          releasedAt: new Date('2026-11-19T08:00:00.000Z'),
        }));
      }
      if (policy) {
        rows['staffingPolicy'] = [
          {
            schoolId: IDS.school,
            fullTimeTeachingMinutesPerWeek: 600,
            fullTimeRegulatedHoursPerYear: 1360,
            fullTimeAnnualHours: 1767,
            workDaysPerYear: 194,
            qualificationMode: 'WARN',
            overAllocationMode: 'WARN',
            overAllocationTolerancePercent: 10,
            loadModel: 'MINUTES',
            unstaffedGeneration: 'ALLOW',
            ...policy,
          },
        ];
      }
      rows['scheduleChangeLog'] = [];
      const world = givenRolloverWorld(rows);
      // The posts' and the rows' locks, answered as Postgres would.
      const fallback = world.queryRaw;
      world.queryRaw = (sql, values) => {
        if (sql.includes('"TeacherEmployments"')) {
          const ids = values[0] as string[];
          return world.rows['teacherEmployment']!.filter((row) => ids.includes(row['id'] as string)).map((row) => ({ id: row['id'] }));
        }
        if (sql.includes('"TeachingRequirements"')) return (values[0] as string[]).map((id) => ({ id }));
        return fallback(sql, values);
      };
      prisma.withRls.mockImplementation((_user: unknown, fn: (tx: unknown) => unknown) => fn(world.tx));
      harness.http.post.mockImplementation((_url: string, payload: StaffRequest) => {
        // A normal teacher: a target above 0 and room under the limit — never the row's co-teacher.
        const pick = (row: StaffRequest['requirements'][number]) =>
          payload.teachers.find(
            (t) => (t.targetTenths ?? 0) > 0 && t.fixedTenths + row.chargeTenths <= t.limitTenths! && t.id !== row.coTeacherId,
          );
        const zero = { unstaffedRows: 0, unstaffedMinutes: 0, deviationTenths: 0, underBandTenths: 0, newClassTeachers: 0, continuityChanges: 0, currentChanges: 0, unqualifiedAssignments: 0 };
        return of({
          data: {
            requestId: payload.requestId,
            status: 'OPTIMAL',
            unstaffedProven: true,
            assignments: payload.requirements
              .filter((row) => !row.fixed && (row.currentTeacherId || pick(row)))
              .map((row) => ({ requirementId: row.id, teacherId: row.currentTeacherId ?? pick(row)!.id })),
            unstaffed: payload.requirements
              .filter((row) => !row.fixed && !row.currentTeacherId && !pick(row))
              .map((row) => ({ requirementId: row.id, reason: 'NO_CAPACITY_LEFT' })),
            conflicts: [],
            terms: { before: zero, after: zero },
          },
        });
      });
      return world;
    };
    const lead = (world: ReturnType<typeof givenRolloverWorld>, id: string) =>
      world.rows['teachingRequirement']!.find((row) => row['id'] === id)!['teacherId'];
    /** What the dialog's second confirmation sends: each change of the proposal that gives a teacher a subject or a årskurs they do not teach. */
    const confirmedOf = (assignments: Record<string, unknown>[]) =>
      assignments
        .filter((a) => a['newTeaching'] !== undefined)
        .map((a) => ({ requirementId: a['requirementId'], toTeacherId: a['toTeacherId'] }));
    const propose = (body: Record<string, unknown> = {}) =>
      request(http())
        .post(PROPOSAL)
        .set('x-test-user', admin())
        .send({ academicYearId: IDS.yearA, onlyUnstaffed: true, respectQualifications: false, ...body });

    afterEach(() => {
      harness.http.post.mockReset();
      harness.http.post.mockImplementation(() => of({ data: { status: 'OPTIMAL', lessons: [] } }));
    });

    it('proposes from anonymous ids and minutes only, applies, and undoes, each with a log row (admin round-trip)', async () => {
      const world = givenStaff();
      const proposal = await propose().expect(200);

      // What crossed: every string a fresh v4 uuid, no name, email or signature.
      expect(harness.http.post).toHaveBeenCalledTimes(1);
      const [url, payload] = harness.http.post.mock.calls[0] as [string, StaffRequest];
      expect(url).toMatch(/\/api\/v1\/staff$/);
      const text = JSON.stringify(payload);
      for (const word of ['Matematik', 'Svenska', 'Teknik', '7A', 'AN', 'CE', 'anna', 'cecilia']) expect(text).not.toContain(word);
      const strings = (value: unknown): string[] =>
        typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(strings) : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
      for (const value of strings(payload)) expect(value).toMatch(V4);
      // Anna and Cecilia — Cecilia has no row and is sent all the same.
      expect(payload.teachers).toHaveLength(2);

      expect(proposal.body).toMatchObject({
        status: 'OPTIMAL',
        counts: { vacated: 1, inconsistent: 1, openRequirements: 2, teachersSent: 2 },
        assignments: [
          { requirementId: r(2), fromTeacherId: IDS.bo, toTeacherId: IDS.cecilia },
          { requirementId: r(6), fromTeacherId: null, toTeacherId: IDS.cecilia },
        ],
      });
      expect(proposal.body.teachers.find((t: { userId: string }) => t.userId === IDS.cecilia)).toMatchObject({
        targetMinutesPerWeek: 700,
        before: { countedMinutesPerWeek: 0, status: 'UNDER' },
      });

      const changes = proposal.body.assignments.map((a: Record<string, unknown>) => ({
        requirementId: a['requirementId'],
        fromTeacherId: a['fromTeacherId'],
        toTeacherId: a['toTeacherId'],
      }));
      // Cecilia teaches nothing today: both changes give her a subject (and a year), and the proposal says so.
      for (const assignment of proposal.body.assignments) {
        expect(assignment.newTeaching).toMatchObject({ subject: true });
      }
      // The second confirmation: an apply without it is refused, nothing written, and what a client acts on survives the filter flat.
      const unconfirmed = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({ academicYearId: IDS.yearA, basisSha256: proposal.body.basisSha256, changes })
        .expect(409);
      expect(unconfirmed.body).toMatchObject({
        code: 'STAFF_NEW_TEACHING_UNCONFIRMED',
        params: { count: 2, requirementId: r(2), userId: IDS.cecilia, newSubject: 1 },
      });
      expect(Object.keys(unconfirmed.body.params).sort()).toEqual(['count', 'newSubject', 'newYears', 'requirementId', 'userId']);
      expect(unconfirmed.body.detail ?? unconfirmed.body.message).toMatch(/ett ämne eller en årskurs/);
      expect([lead(world, r(2)), lead(world, r(6))]).toEqual([IDS.bo, null]);
      expect(world.rows['scheduleChangeLog']).toHaveLength(0);
      // Confirmed for one of the two only: still refused, and for the other.
      const halfConfirmed = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({ academicYearId: IDS.yearA, basisSha256: proposal.body.basisSha256, confirmedNewTeaching: confirmedOf(proposal.body.assignments).slice(0, 1), changes })
        .expect(409);
      expect(halfConfirmed.body).toMatchObject({ code: 'STAFF_NEW_TEACHING_UNCONFIRMED', params: { count: 1, requirementId: r(6) } });
      // Confirmed for the row but for another teacher: not confirmed.
      await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({
          academicYearId: IDS.yearA,
          basisSha256: proposal.body.basisSha256,
          confirmedNewTeaching: confirmedOf(proposal.body.assignments).map((entry) => ({ ...entry, toTeacherId: IDS.anna })),
          changes,
        })
        .expect(409);
      const applied = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({ academicYearId: IDS.yearA, basisSha256: proposal.body.basisSha256, confirmedNewTeaching: confirmedOf(proposal.body.assignments), changes })
        .expect(200);
      expect(applied.body).toMatchObject({ updated: 2, warnings: [] });
      expect([lead(world, r(2)), lead(world, r(6))]).toEqual([IDS.cecilia, IDS.cecilia]);
      expect(world.rows['scheduleChangeLog']).toHaveLength(1);
      expect(world.rows['scheduleChangeLog']![0]).toMatchObject({ action: 'UPDATE', masterLessonId: null, after: { kind: 'STAFFING_PROPOSAL', undo: false } });

      const undone = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({
          academicYearId: IDS.yearA,
          basisSha256: applied.body.basisSha256,
          undo: true,
          changes: changes.map((c: Record<string, unknown>) => ({ requirementId: c['requirementId'], fromTeacherId: c['toTeacherId'], toTeacherId: c['fromTeacherId'] })),
        })
        .expect(200);
      expect([lead(world, r(2)), lead(world, r(6))]).toEqual([IDS.bo, null]);
      expect(undone.body.basisSha256).toBe(proposal.body.basisSha256);
      expect(world.rows['scheduleChangeLog']).toHaveLength(2);
    });

    describe('the week before and after the proposal (admin round-trip)', () => {
      const WEEK = '/api/v1/optimization/staffing/proposal/week';
      const CHECK = /\/api\/v1\/check-week$/;
      const tight = (year: number, percent: number) => ({ year, demandMinutes: percent * 20, capacityMinutes: 2000, percent, over: false });
      /** The engine's answer to a check of the week: its rows, nothing refused. */
      const weekAnswer = (years: ReturnType<typeof tight>[]) => ({
        requestId: 'check',
        verdict: years.length > 0 ? 'TIGHT' : 'OK',
        years,
        conflicts: null,
        skipped: ['LUNCH_STAGE'],
        elapsedMs: 5,
      });
      /** The staffing stub givenStaff installed, and the check beside it: `checks` answers /check-week in order (an Error is the engine failing). */
      const withChecks = (checks: (ReturnType<typeof weekAnswer> | Error)[]) => {
        const staff = harness.http.post.getMockImplementation()!;
        const asked: AiEngineScheduleRequest[] = [];
        harness.http.post.mockImplementation((url: string, payload: unknown) => {
          if (!CHECK.test(url)) return staff(url, payload);
          asked.push(payload as AiEngineScheduleRequest);
          const next = checks[asked.length - 1] ?? checks[checks.length - 1]!;
          return next instanceof Error ? throwError(() => next) : of({ data: next });
        });
        return asked;
      };
      const changesOf = (body: { assignments: Record<string, unknown>[] }) =>
        body.assignments.map((a) => ({ requirementId: a['requirementId'], fromTeacherId: a['fromTeacherId'], toTeacherId: a['toTeacherId'] }));
      const weekOf = (body: Record<string, unknown>) => request(http()).post(WEEK).set('x-test-user', admin()).send({ academicYearId: IDS.yearA, ...body });

      it('shows the week before and after, warns when the proposal makes it tighter, asks the engine only with what a Generera is sent, and applies with the digest that covers the week', async () => {
        const world = givenStaff();
        const asked = withChecks([weekAnswer([tight(7, 90), tight(8, 92)]), weekAnswer([tight(7, 97), tight(8, 92)])]);
        const proposal = await propose().expect(200);
        const changes = changesOf(proposal.body);

        const week = await weekOf({ basisSha256: proposal.body.basisSha256, changes }).expect(200);

        // The week as it stands, then with the proposal; both at the engine's check, and nothing written.
        expect(asked).toHaveLength(2);
        expect(world.rows['scheduleChangeLog']).toHaveLength(0);
        expect(week.body).toMatchObject({ status: 'DONE', worse: true, verdicts: { before: 'TIGHT', after: 'TIGHT' } });
        const [shown] = week.body.years;
        expect(shown).toMatchObject({ verdict: 'TIGHTER', before: { kind: 'LOAD', percent: 90 }, after: { kind: 'LOAD', percent: 97 } });
        // The proposal's changes were laid over the week: the two payloads differ in the leads and in nothing else, and no real id crossed.
        const [before, after] = asked as [AiEngineScheduleRequest, AiEngineScheduleRequest];
        expect({ ...after, requirements: [] }).toEqual({ ...before, requirements: [] });
        const differing = before.requirements.filter((row, index) => JSON.stringify(row) !== JSON.stringify(after.requirements[index]));
        expect(differing.length).toBeGreaterThan(0);
        for (const row of differing) {
          const twin = after.requirements.find((other) => other.id === row.id)!;
          expect({ ...twin, teacherId: row.teacherId, lessonTeacherIds: row.lessonTeacherIds }).toEqual(row);
        }
        expect(JSON.stringify(asked)).not.toContain(IDS.cecilia);
        // Both posts are in the week the engine is asked about (one of them was Bo's, who has left, the other nobody's), and the payload
        // already names Cecilia by an id of its own (the world gives her a reservation), so she is not new to the week.
        expect(week.body.overlay).toEqual({ given: 2, laidOver: 2, notLaidOver: 0, fromNobody: 1, newToTheWeek: 0 });
        expect(week.body.basisSha256).toMatch(/^[0-9a-f]{64}$/);
        expect(week.body.basisSha256).not.toBe(proposal.body.basisSha256);

        // Applied with the digest the week returned, said to cover the week: the same apply as ever.
        const applied = await request(http())
          .post(APPLY)
          .set('x-test-user', admin())
          .send({ academicYearId: IDS.yearA, basisSha256: week.body.basisSha256, coversWeek: true, confirmedNewTeaching: confirmedOf(proposal.body.assignments), changes })
          .expect(200);
        expect(applied.body).toMatchObject({ updated: 2 });
        expect([lead(world, r(2)), lead(world, r(6))]).toEqual([IDS.cecilia, IDS.cecilia]);
        expect(world.rows['scheduleChangeLog']).toHaveLength(1);
      });

      it('refuses an apply that carries the week\'s digest when the week has changed since, though the tjänstefördelning has not, writing nothing', async () => {
        const world = givenStaff();
        withChecks([weekAnswer([tight(7, 90)]), weekAnswer([tight(7, 91)])]);
        const proposal = await propose().expect(200);
        const changes = changesOf(proposal.body);
        const week = await weekOf({ basisSha256: proposal.body.basisSha256, changes }).expect(200);
        expect(week.body.basisSha256).toMatch(/^[0-9a-f]{64}$/);

        // Somebody shortens the school day by half an hour: the proposal's own basis does not read the frames, the week does.
        world.rows['frameTime']![0]!['endTime'] = new Date('1970-01-01T15:00:00.000Z');

        const refused = await request(http())
          .post(APPLY)
          .set('x-test-user', admin())
          .send({ academicYearId: IDS.yearA, basisSha256: week.body.basisSha256, coversWeek: true, confirmedNewTeaching: confirmedOf(proposal.body.assignments), changes })
          .expect(409);
        expect(refused.body).toMatchObject({ code: 'STAFF_PROPOSAL_STALE' });
        expect([lead(world, r(2)), lead(world, r(6))]).toEqual([IDS.bo, null]);
        expect(world.rows['scheduleChangeLog']).toHaveLength(0);
        // The proposal's own basis is judged as it always was: nobody has changed the tjänstefördelning.
        await request(http())
          .post(APPLY)
          .set('x-test-user', admin())
          .send({ academicYearId: IDS.yearA, basisSha256: proposal.body.basisSha256, confirmedNewTeaching: confirmedOf(proposal.body.assignments), changes })
          .expect(200);
      });

      it('goes on without the figure when the check cannot be made: 200, NOT_CHECKED, no digest, and the apply with the proposal\'s own basis is what it was', async () => {
        const world = givenStaff();
        const asked = withChecks([new Error('socket hang up')]);
        const proposal = await propose().expect(200);
        const changes = changesOf(proposal.body);

        const week = await weekOf({ basisSha256: proposal.body.basisSha256, changes }).expect(200);

        expect(asked).toHaveLength(1);
        expect(week.body).toMatchObject({ status: 'NOT_CHECKED', reason: 'ENGINE_ERROR', years: [], basisSha256: null, worse: false });
        await request(http())
          .post(APPLY)
          .set('x-test-user', admin())
          .send({ academicYearId: IDS.yearA, basisSha256: proposal.body.basisSha256, confirmedNewTeaching: confirmedOf(proposal.body.assignments), changes })
          .expect(200);
        expect([lead(world, r(2)), lead(world, r(6))]).toEqual([IDS.cecilia, IDS.cecilia]);
      });

      it('answers NO_CHANGES, asking the engine nothing, for an empty selection', async () => {
        givenStaff();
        const asked = withChecks([weekAnswer([])]);
        const proposal = await propose().expect(200);

        const week = await weekOf({ basisSha256: proposal.body.basisSha256, changes: [] }).expect(200);

        expect(week.body).toMatchObject({ status: 'NOT_CHECKED', reason: 'NO_CHANGES', basisSha256: null });
        expect(asked).toHaveLength(0);
      });

      it('is a 409 STAFF_PROPOSAL_STALE for a proposal that has gone old, before the engine is asked', async () => {
        const world = givenStaff();
        const asked = withChecks([weekAnswer([])]);
        const proposal = await propose().expect(200);
        world.rows['teachingRequirement']!.find((row) => row['id'] === r(1))!['lessonsPerWeek'] = 4;

        const week = await weekOf({ basisSha256: proposal.body.basisSha256, changes: changesOf(proposal.body) }).expect(409);

        expect(week.body).toMatchObject({ code: 'STAFF_PROPOSAL_STALE' });
        expect(asked).toHaveLength(0);
      });

      it('is a school administrator\'s: a teacher is refused at the guard, and a body that is no body at all is a 400', async () => {
        givenStaff();
        const asked = withChecks([weekAnswer([])]);
        await request(http())
          .post(WEEK)
          .set('x-test-user', asUser({ role: Role.TEACHER }))
          .send({ academicYearId: IDS.yearA, basisSha256: 'a'.repeat(64), changes: [] })
          .expect(403);
        await weekOf({ basisSha256: 'not-a-digest', changes: [] }).expect(400);
        expect(asked).toHaveLength(0);
      });
    });

    it('delade lektioner: an undo that would leave a förläggning nobody’s is a 409 naming the post and the förläggning, flat, and no person', async () => {
      const world = givenStaff();
      // r(6) shares one of its two lessons with Bo; its lead is nobody until the proposal gives it Cecilia.
      const post = world.rows['teachingRequirement']!.find((row) => row['id'] === r(6))!;
      Object.assign(post, {
        lessonsPerWeek: 2,
        minutesPerLesson: 60,
        lessonLengths: [],
        recurrence: 'ALL_WEEKS',
        shares: [{ teacherId: IDS.bo, lessons: 1, minutes: 60 }],
      });
      const proposal = await propose().expect(200);
      const changes = proposal.body.assignments.map((a: Record<string, unknown>) => ({
        requirementId: a['requirementId'],
        fromTeacherId: a['fromTeacherId'],
        toTeacherId: a['toTeacherId'],
      }));
      expect(changes).toContainEqual({ requirementId: r(6), fromTeacherId: null, toTeacherId: IDS.cecilia });
      const applied = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({ academicYearId: IDS.yearA, basisSha256: proposal.body.basisSha256, confirmedNewTeaching: confirmedOf(proposal.body.assignments), changes })
        .expect(200);
      // Somebody places Cecilia's lesson of r(6) before the undo.
      world.rows['teachingRequirementPlacement'] = [
        {
          id: 'pl-cecilia',
          schoolId: IDS.school,
          requirementId: r(6),
          teacherId: IDS.cecilia,
          dayOfWeek: 2,
          startTime: new Date('1970-01-01T10:00:00.000Z'),
          minutes: 60,
          recurrence: 'ODD_WEEKS',
        },
      ];

      const refused = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({
          academicYearId: IDS.yearA,
          basisSha256: applied.body.basisSha256,
          undo: true,
          changes: changes.map((c: Record<string, unknown>) => ({ requirementId: c['requirementId'], fromTeacherId: c['toTeacherId'], toTeacherId: c['fromTeacherId'] })),
        })
        .expect(409);

      // The body the web's proposal dialog reads (staffing-proposal-dialog.test.tsx copies it): flat params, the post by id.
      expect(refused.body).toMatchObject({
        code: 'REQUIREMENT_PLACEMENTS_DO_NOT_FIT',
        params: { reason: 'NO_TEACHER', day: 2, start: '10:00', end: '11:00', weeks: 'ODD_WEEKS', requirementId: r(6) },
      });
      expect(Object.keys(refused.body.params).sort()).toEqual(['day', 'end', 'reason', 'requirementId', 'start', 'weeks']);
      expect(refused.body.detail).toMatch(/^Förläggningen tisdag 10:00–11:00 måste ändras först\./);
      for (const person of [IDS.cecilia, IDS.bo]) expect(JSON.stringify(refused.body)).not.toContain(person);
      expect(world.rows['teachingRequirementPlacement']![0]!['teacherId']).toBe(IDS.cecilia);
    });

    it('409s STAFF_PROPOSAL_STALE after a PATCH changed the timplan, writing nothing', async () => {
      const world = givenStaff();
      const proposal = await propose().expect(200);
      await request(http())
        .patch(`/api/v1/teaching-requirements/${r(1)}`)
        .set('x-test-user', admin())
        .send({ lessonsPerWeek: 4 })
        .expect(200);
      const stale = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({ academicYearId: IDS.yearA, basisSha256: proposal.body.basisSha256, changes: [{ requirementId: r(6), fromTeacherId: null, toTeacherId: IDS.cecilia }] })
        .expect(409);
      expect(stale.body).toMatchObject({ code: 'STAFF_PROPOSAL_STALE' });
      expect(lead(world, r(6))).toBeNull();
      expect(world.rows['scheduleChangeLog']).toHaveLength(0);
    });

    it('409s a REFUSE with the teacher and the row named, and hands back a WARN with both', async () => {
      // Riktmärke 600: Anna (70.5 %) 425, already far over — so one more row grows her.
      givenStaff({ overAllocationMode: 'REFUSE' });
      const proposal = await propose().expect(200);
      const refused = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({ academicYearId: IDS.yearA, basisSha256: proposal.body.basisSha256, changes: [{ requirementId: r(6), fromTeacherId: null, toTeacherId: IDS.anna }] })
        .expect(409);
      expect(refused.body).toMatchObject({
        code: 'STAFF_TEACHER_OVER_TARGET',
        params: { role: 'TEACHER', target: 425, userId: IDS.anna, requirementId: r(6) },
      });
      expect(refused.body.detail).toMatch(/^Teknik för 7A: Läraren skulle få/);

      const world = givenStaff({ overAllocationMode: 'WARN' });
      const again = await propose().expect(200);
      const warned = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({
          academicYearId: IDS.yearA,
          basisSha256: again.body.basisSha256,
          // Anna teaches no Teknik today.
          confirmedNewTeaching: [{ requirementId: r(6), toTeacherId: IDS.anna }],
          changes: [{ requirementId: r(6), fromTeacherId: null, toTeacherId: IDS.anna }],
        })
        .expect(200);
      expect(warned.body.warnings).toEqual([
        expect.objectContaining({ code: 'STAFF_TEACHER_OVER_TARGET', userId: IDS.anna, requirementIds: [r(6)] }),
      ]);
      expect(lead(world, r(6))).toBe(IDS.anna);
    });

    it('undoes, under REFUSE, an apply that took a row from a teacher already over her target', async () => {
      // Riktmärke 600: Anna (70.5 %) 425, already far over. The apply hands her
      // Ma 7A to Cecilia; putting it back grows her from today's minutes, but
      // to no more than she had before the apply, so the undo is not refused.
      // Anna's Ma 7A is released: the school lets the engine move it.
      const world = givenStaff({ overAllocationMode: 'REFUSE' }, [r(1)]);
      const proposal = await propose().expect(200);
      const applied = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({
          academicYearId: IDS.yearA,
          basisSha256: proposal.body.basisSha256,
          confirmedNewTeaching: [{ requirementId: r(1), toTeacherId: IDS.cecilia }],
          changes: [{ requirementId: r(1), fromTeacherId: IDS.anna, toTeacherId: IDS.cecilia }],
        })
        .expect(200);
      expect(lead(world, r(1))).toBe(IDS.cecilia);
      const undone = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({
          academicYearId: IDS.yearA,
          basisSha256: applied.body.basisSha256,
          undo: true,
          changes: [{ requirementId: r(1), fromTeacherId: IDS.cecilia, toTeacherId: IDS.anna }],
        })
        .expect(200);
      expect(lead(world, r(1))).toBe(IDS.anna);
      expect(undone.body.basisSha256).toBe(proposal.body.basisSha256);
      expect(world.rows['scheduleChangeLog']).toHaveLength(2);
    });

    it('never moves a teacher the school chose: a staffed post is fixed whatever "bara obemannade" says, and free once the school has released it', async () => {
      // Anna leads Ma 7A (r(1)). "Bara obemannade" off used to hand every staffed row to the engine; now only the released ones.
      // With a riktmärke: a lead with no target keeps her rows fixed whatever is asked.
      givenStaff({});
      const notReleased = await propose({ onlyUnstaffed: false }).expect(200);
      expect(notReleased.body.counts).toMatchObject({ releasedRequirements: 0, keptRequirements: 0 });
      const [, sentNot] = harness.http.post.mock.calls[0] as [string, StaffRequest];
      expect(sentNot.requirements.filter((row) => row.currentTeacherId !== null && !row.fixed)).toEqual([]);

      harness.http.post.mockClear();
      givenStaff({}, [r(1)]);
      const released = await propose({ onlyUnstaffed: false }).expect(200);
      expect(released.body.counts).toMatchObject({ releasedRequirements: 1, keptRequirements: 1 });
      const [, sentReleased] = harness.http.post.mock.calls[0] as [string, StaffRequest];
      expect(sentReleased.requirements.filter((row) => row.currentTeacherId !== null && !row.fixed)).toHaveLength(1);
      // The same school asked "bara obemannade": a release does not override the narrower question.
      harness.http.post.mockClear();
      givenStaff({}, [r(1)]);
      const onlyOpen = await propose({ onlyUnstaffed: true }).expect(200);
      expect(onlyOpen.body.counts).toMatchObject({ releasedRequirements: 1, keptRequirements: 0 });
      // A release changes what the proposal read, so it changes the basis.
      expect(released.body.basisSha256).not.toBe(notReleased.body.basisSha256);
    });

    it('takes a post’s release back when somebody chooses its teacher by hand, so the next proposal leaves that teacher alone (admin round-trip)', async () => {
      const world = givenStaff({});
      const RELEASE = '/api/v1/staffing/engine-release';
      const releasedIds = async (): Promise<string[]> => {
        // The database stamps releasedAt; this world's createMany has no default to apply.
        for (const row of world.rows['teachingRequirementRelease'] ?? []) row['releasedAt'] ??= new Date('2026-11-20T08:00:00.000Z');
        const listed = await request(http()).get(`${RELEASE}?academicYearId=${IDS.yearA}`).set('x-test-user', admin()).expect(200);
        return listed.body.releases.map((release: { requirementId: string }) => release.requirementId);
      };
      // The school releases Anna's Ma 7A, and a proposal with "bara obemannade" off may now look at it.
      await request(http()).put(RELEASE).set('x-test-user', admin()).send({ academicYearId: IDS.yearA, requirementIds: [r(1)], released: true }).expect(200);
      expect(await releasedIds()).toEqual([r(1)]);
      expect((await propose({ onlyUnstaffed: false }).expect(200)).body.counts).toMatchObject({ releasedRequirements: 1, keptRequirements: 1 });

      // A save that sends the lead the post already has, with another field, leaves the release alone.
      await request(http())
        .patch(`/api/v1/teaching-requirements/${r(1)}`)
        .set('x-test-user', admin())
        .send({ teacherId: IDS.anna, lessonsPerWeek: 4 })
        .expect(200);
      expect(await releasedIds()).toEqual([r(1)]);

      // The school then chooses Cecilia for the post by hand: the release goes, in the PATCH's own transaction, with a log row.
      const patched = await request(http())
        .patch(`/api/v1/teaching-requirements/${r(1)}`)
        .set('x-test-user', admin())
        .send({ teacherId: IDS.cecilia })
        .expect(200);
      expect(patched.body).toMatchObject({ teacherId: IDS.cecilia });
      expect(lead(world, r(1))).toBe(IDS.cecilia);
      expect(await releasedIds()).toEqual([]);
      const logs = (world.rows['scheduleChangeLog'] ?? []).filter((row) => (row['after'] as { kind?: string } | null)?.kind === 'ENGINE_RELEASE');
      expect(logs.map((row) => row['after'])).toEqual([
        { kind: 'ENGINE_RELEASE', released: true, requirementIds: [r(1)] },
        { kind: 'ENGINE_RELEASE', released: false, requirementIds: [r(1)], because: 'TEACHER_CHANGED_BY_HAND' },
      ]);

      // The next proposal treats Cecilia's post as the school's choice: fixed, and nothing is released.
      const next = await propose({ onlyUnstaffed: false }).expect(200);
      expect(next.body.counts).toMatchObject({ releasedRequirements: 0, keptRequirements: 0 });
      expect(next.body.assignments.map((a: { requirementId: string }) => a.requirementId)).not.toContain(r(1));
    });

    it('409s STAFF_ROW_NOT_RELEASED for a change of a staffed post the school has not released, and writes nothing', async () => {
      const world = givenStaff();
      const proposal = await propose().expect(200);
      const refused = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({
          academicYearId: IDS.yearA,
          basisSha256: proposal.body.basisSha256,
          confirmedNewTeaching: [{ requirementId: r(1), toTeacherId: IDS.cecilia }],
          changes: [{ requirementId: r(1), fromTeacherId: IDS.anna, toTeacherId: IDS.cecilia }],
        })
        .expect(409);
      expect(refused.body).toMatchObject({ code: 'STAFF_ROW_NOT_RELEASED', params: { requirementId: r(1) } });
      expect(Object.keys(refused.body.params)).toEqual(['requirementId']);
      expect(lead(world, r(1))).toBe(IDS.anna);
      expect(world.rows['scheduleChangeLog']).toHaveLength(0);
    });

    it('409s a request that says undo and reverses no apply, as an apply: undo:true is no way round the release or the second confirmation (review of #363)', async () => {
      const world = givenStaff();
      const proposal = await propose().expect(200);
      // Anna's Ma 7A is staffed and not released: moved by hand with undo:true, it is refused as an apply refuses it.
      const notReleased = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({
          academicYearId: IDS.yearA,
          basisSha256: proposal.body.basisSha256,
          undo: true,
          changes: [{ requirementId: r(1), fromTeacherId: IDS.anna, toTeacherId: IDS.cecilia }],
        })
        .expect(409);
      expect(notReleased.body).toMatchObject({ code: 'STAFF_ROW_NOT_RELEASED', params: { requirementId: r(1) } });
      expect(lead(world, r(1))).toBe(IDS.anna);
      // The proposal's own changes give Cecilia a subject she does not teach: with undo:true and no confirmation, refused as an apply is.
      const unconfirmed = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({
          academicYearId: IDS.yearA,
          basisSha256: proposal.body.basisSha256,
          undo: true,
          changes: proposal.body.assignments.map((a: Record<string, unknown>) => ({
            requirementId: a['requirementId'],
            fromTeacherId: a['fromTeacherId'],
            toTeacherId: a['toTeacherId'],
          })),
        })
        .expect(409);
      expect(unconfirmed.body).toMatchObject({ code: 'STAFF_NEW_TEACHING_UNCONFIRMED', params: { count: 2 } });
      expect([lead(world, r(2)), lead(world, r(6))]).toEqual([IDS.bo, null]);
      expect(world.rows['scheduleChangeLog']).toHaveLength(0);
    });

    it('409s STAFF_PROPOSAL_STALE when a release was set after the proposal, writing nothing', async () => {
      const world = givenStaff();
      const proposal = await propose().expect(200);
      world.rows['teachingRequirementRelease'] = [
        { requirementId: r(1), schoolId: IDS.school, releasedById: null, releasedAt: new Date('2026-11-19T08:00:00.000Z') },
      ];
      const stale = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({
          academicYearId: IDS.yearA,
          basisSha256: proposal.body.basisSha256,
          confirmedNewTeaching: confirmedOf(proposal.body.assignments),
          changes: proposal.body.assignments.map((a: Record<string, unknown>) => ({
            requirementId: a['requirementId'],
            fromTeacherId: a['fromTeacherId'],
            toTeacherId: a['toTeacherId'],
          })),
        })
        .expect(409);
      expect(stale.body).toMatchObject({ code: 'STAFF_PROPOSAL_STALE' });
      expect(world.rows['scheduleChangeLog']).toHaveLength(0);
    });

    it('400s a co-teacher made lead, and 409s a change from a lead the row does not have', async () => {
      const world = givenStaff();
      world.rows['teachingRequirement']!.find((row) => row['id'] === r(6))!['coTeacherId'] = IDS.cecilia;
      const proposal = await propose().expect(200);
      await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({ academicYearId: IDS.yearA, basisSha256: proposal.body.basisSha256, changes: [{ requirementId: r(6), fromTeacherId: null, toTeacherId: IDS.cecilia }] })
        .expect(400);
      const wrongFrom = await request(http())
        .post(APPLY)
        .set('x-test-user', admin())
        .send({ academicYearId: IDS.yearA, basisSha256: proposal.body.basisSha256, changes: [{ requirementId: r(1), fromTeacherId: IDS.cecilia, toTeacherId: IDS.anna }] })
        .expect(409);
      expect(wrongFrom.body).toMatchObject({ code: 'STAFF_PROPOSAL_STALE' });
      expect(world.rows['scheduleChangeLog']).toHaveLength(0);
    });

    it('503s STAFF_ENGINE_UNAVAILABLE when the engine has no /staff yet, and forwards STAFF_MODEL_TOO_LARGE with its code', async () => {
      givenStaff();
      const missing = new AxiosError('missing');
      missing.response = { status: 404, data: { code: 'HTTP_ERROR', message: 'Not Found' } } as never;
      harness.http.post.mockImplementation(() => throwError(() => missing));
      const unavailable = await propose().expect(503);
      expect(unavailable.body).toMatchObject({ code: 'STAFF_ENGINE_UNAVAILABLE' });

      const large = new AxiosError('large');
      large.response = {
        status: 400,
        data: { code: 'INVALID_SCHEDULE_INPUT', message: 'too many', details: { code: 'STAFF_MODEL_TOO_LARGE', params: { variables: 1200000, limit: 1000000 } } },
      } as never;
      harness.http.post.mockImplementation(() => throwError(() => large));
      const refused = await propose().expect(400);
      expect(refused.body).toMatchObject({ code: 'STAFF_MODEL_TOO_LARGE', params: { variables: 1200000, limit: 1000000 } });
    });

    it('proposes for a rolled year not yet activated, with last year’s teachers sent', async () => {
      const world = givenStaff();
      const options = { name: '2027/28', startDate: '2027-08-16', endDate: '2028-06-09' };
      const preview = await request(http()).post(`/api/v1/academic-years/${IDS.yearA}/rollover/preview`).set('x-test-user', admin()).send(options).expect(200);
      const created = await request(http())
        .post(`/api/v1/academic-years/${IDS.yearA}/rollover`)
        .set('x-test-user', admin())
        .send({ ...options, graduatingGradeLevel: 9, planHash: preview.body.planHash })
        .expect(201);
      const yearB = created.body.academicYear.id as string;
      // B with a post for Anna that has a target (this world has no
      // riktmärke). A lead with no target keeps her rows fixed — the proposal
      // does not move what it cannot judge — and a fixed row carries no
      // last-year teacher, so without it nothing here would be asked.
      const annaA = world.rows['teacherEmployment']!.find((row) => row['userId'] === IDS.anna)!;
      world.rows['teacherEmployment']!.push({
        ...annaA,
        id: '9e000000-0000-4000-8000-0000000000b1',
        academicYearId: yearB,
        teachingTargetMinutesPerWeek: 900,
      });
      // The school has released B's posts that have a teacher, so "bara obemannade" off lets the engine look at them.
      world.rows['teachingRequirementRelease'] = world.rows['teachingRequirement']!
        .filter((row) => row['academicYearId'] === yearB && row['teacherId'] !== null)
        .map((row) => ({ requirementId: row['id'], schoolId: IDS.school, releasedById: null, releasedAt: new Date('2027-01-10T08:00:00.000Z') }));
      harness.http.post.mockClear();
      const proposal = await propose({ academicYearId: yearB, onlyUnstaffed: false }).expect(200);
      const [, payload] = harness.http.post.mock.calls[0] as [string, StaffRequest];
      // B's 8A Ma follows A's 7A Ma, which Anna taught.
      expect(payload.requirements.some((row) => row.lastYearTeacherIds.length > 0)).toBe(true);
      expect(proposal.body.status).toBe('OPTIMAL');
      expect(world.rows['teachingRequirement']!.filter((row) => row['academicYearId'] === yearB).length).toBeGreaterThan(0);
    });

    it.each([PROPOSAL, APPLY])('403s a TEACHER on %s before the engine or the database is touched', async (path) => {
      const world = givenStaff();
      const before = world.calls.length;
      await request(http())
        .post(path)
        .set('x-test-user', asUser({ role: 'TEACHER' as never }))
        .send({ academicYearId: IDS.yearA, onlyUnstaffed: true, respectQualifications: false, basisSha256: 'a'.repeat(64), changes: [{ requirementId: r(6), fromTeacherId: null, toTeacherId: IDS.anna }] })
        .expect(403);
      expect(harness.http.post).not.toHaveBeenCalled();
      expect(world.calls.length).toBe(before);
      expect(world.rows['scheduleChangeLog']).toHaveLength(0);
    });
  });

  describe('RBAC', () => {
    const adminOnly = [
      ['POST', '/api/v1/academic-years'],
      ['POST', '/api/v1/room-types'],
      ['GET', '/api/v1/room-types'],
      ['POST', '/api/v1/student-groups'],
      // Halvklasser: a class split, and its pupils placed.
      ['POST', `/api/v1/student-groups/${GROUP_ID}/halves`],
      ['PUT', `/api/v1/student-groups/${GROUP_ID}/halves/members`],
      ['POST', '/api/v1/teaching-requirements'],
      // Dela terminsvis i halvklass: a post replaced by four, halves and blocks.
      ['POST', `/api/v1/teaching-requirements/${SUBJECT_ID}/term-halves`],
      ['POST', '/api/v1/availability-constraints'],
      // Both verbs for ramtider. The GET is the one that would go missing in a
      // refactor: a decorator dropped from the class leaves the writes guarded
      // by their own bodies and the list wide open, and a list of frames tells
      // an outsider the shape of a school's day.
      ['POST', '/api/v1/frame-times'],
      ['GET', '/api/v1/frame-times'],
      ['POST', '/api/v1/lunch-servings'],
      ['GET', '/api/v1/lunch-servings'],
      ['POST', '/api/v1/rasts'],
      ['GET', '/api/v1/rasts'],
      ['POST', '/api/v1/lunch-sittings'],
      // The staffing settings and the unstaffed list are the admin's. The
      // module's other GETs admit TEACHER on purpose and are covered above.
      ['GET', '/api/v1/staffing-policy'],
      ['GET', '/api/v1/staffing/unstaffed'],
      ['GET', '/api/v1/staffing/suggest-teachers'],
      ['POST', '/api/v1/teacher-duties'],
      // Läsårsrullning: a whole year written at once, and every pupil moved.
      ['POST', `/api/v1/academic-years/${YEAR_ID}/rollover/preview`],
      ['POST', `/api/v1/academic-years/${YEAR_ID}/rollover`],
      ['POST', `/api/v1/academic-years/${YEAR_ID}/activation/preview`],
      ['POST', `/api/v1/academic-years/${YEAR_ID}/activation`],
      // Tjänster carried into a rolled year: every teacher's post, the admin's.
      ['POST', `/api/v1/academic-years/${YEAR_ID}/staffing-rollover/preview`],
      ['POST', `/api/v1/academic-years/${YEAR_ID}/staffing-rollover`],
      // Next year's class lists, pupil by pupil: the admin's.
      ['GET', `/api/v1/academic-years/${YEAR_ID}/rosters`],
    ] as const;

    it.each(adminOnly)('denies a teacher on %s %s', async (method, path) => {
      const agent = request(http());
      const call = method === 'GET' ? agent.get(path) : method === 'PUT' ? agent.put(path) : agent.post(path);

      await call
        .set('x-test-user', asUser({ role: 'TEACHER' as never }))
        .send({})
        .expect(403);
    });
  });
});
