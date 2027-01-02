/**
 * The adapter probe's checks for Ring hem (GET /api/v1/call-home/...), through
 * the real services on the API's role and real Postgres as CI runs it. In a
 * school of its own (slug <marker>-ringa-hem), swept whole before and after:
 *
 *   rh1  the mentor is given the guardians' numbers, never a guardian with a
 *        protected identity, and the mentee list has names and no number;
 *   rh2  a teacher who has the pupil on a lesson today is given them, whether
 *        their own or as a substitute; one who has another class is refused;
 *   rh3  a cancelled lesson of today and a lesson of yesterday open nothing;
 *   rh4  a pupil moved to another lesson for the day is the teacher's of the
 *        lesson they were moved to, not of the one they left;
 *   rh5  a pupil of age: their own number and no guardian; a pupil with a
 *        protected identity: nothing, to the mentor too;
 *   rh6  each number given out is in the läslogg, and a refusal or an empty
 *        answer is not;
 *   rh7  the administrator's pupil page sets out the guardian's number, not a
 *        marked guardian's.
 *
 * Imported by prisma-adapter-probe.ts, which hands in its `check`.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CallHomeService } from '../../src/call-home/call-home.service';
import type { PrismaService } from '../../src/database/prisma.service';
import { PupilOnboardingService } from '../../src/users/pupil-onboarding.service';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

const slugOf = (marker: string): string => `${marker}-ringa-hem`;

const codeOf = (error: unknown): unknown => (error as { getResponse?: () => { code?: unknown } }).getResponse?.().code;

export async function sweepCallHomeSchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [slugOf(marker)]);
}

export async function callHomeChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  await sweepCallHomeSchool(owner, marker);
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const id = async (sql: string, params: unknown[]): Promise<string> => (await one<{ id: string }>(sql, params)).id;

  const today = (await one<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date)::text AS d`)).d;
  const yesterday = (await one<{ d: string }>(`SELECT ($1::date - 1)::text AS d`, [today])).d;

  const s = await id(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`, [
    `${marker} ringa hem`,
    slugOf(marker),
  ]);
  const year = await id(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, 'probe ringa hem', $2::date - 100, $2::date + 200, true, 'NIOARIG', now()) RETURNING id`,
    [s, today],
  );
  const groupOf = (name: string) =>
    id(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 7, now()) RETURNING id`, [s, year, name]);
  const classA = await groupOf('7A');
  const classB = await groupOf('7B');
  const subject = await id(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, 'Matematik', now()) RETURNING id`, [s]);

  const person = async (role: 'STUDENT' | 'GUARDIAN' | 'TEACHER' | 'SCHOOL_ADMIN', label: string, phone: string | null = null, classId: string | null = null) => {
    const authId = randomUUID();
    const userId = await id(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "studentGroupId", phone, "updatedAt")
       VALUES ($1, $2, $3, 'Probe', $4, $5, $6, true, $7, $8, now()) RETURNING id`,
      [s, `${marker}-ringa-hem-${label}@example.invalid`, label, role, role === 'SCHOOL_ADMIN' ? 'EXPEDITION' : null, authId, classId, phone],
    );
    return { id: userId, authId, role };
  };
  const mentor = await person('TEACHER', 'Mentor');
  const teacher = await person('TEACHER', 'Lärare');
  const cover = await person('TEACHER', 'Vikarie');
  const parallel = await person('TEACHER', 'Parallell');
  const other = await person('TEACHER', 'Annan');
  const clerk = await person('SCHOOL_ADMIN', 'Expedition');
  const pupil = await person('STUDENT', 'Elev', '070-100 00 00', classA);
  const grown = await person('STUDENT', 'Myndig', '070-200 00 00', classA);
  const marked = await person('STUDENT', 'Skyddad', '070-300 00 00', classA);
  const guardian = await person('GUARDIAN', 'Förälder', '070-400 00 00');
  const hidden = await person('GUARDIAN', 'Dold', '070-500 00 00');
  for (const child of [pupil, grown, marked]) {
    await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [s, guardian.id, child.id]);
  }
  await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [s, hidden.id, pupil.id]);
  await owner.query(`INSERT INTO "PersonProtections" ("userId", "schoolId", source) VALUES ($1, $3, 'MANUAL'), ($2, $3, 'MANUAL')`, [marked.id, hidden.id, s]);
  await owner.query(`INSERT INTO "PupilAdultDates" ("userId", "schoolId", "adultFrom") VALUES ($1, $2, $3)`, [grown.id, s, yesterday]);
  await owner.query(
    `INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt")
     VALUES ($1, $2, $3, 'MENTORSKAP', 'Mentor 7A', 60, $4, now())`,
    [s, mentor.id, year, classA],
  );
  // The class history begins today for pupils made today: it is laid from the year's start, as the other probes lay it.
  await owner.query(`SELECT set_config('session_replication_role', 'replica', false)`);
  await owner.query(`UPDATE "StudentEnrollments" e SET "validFrom" = y."startDate" FROM "AcademicYears" y WHERE e."academicYearId" = y.id AND e."schoolId" = $1`, [s]);
  await owner.query(`SELECT set_config('session_replication_role', 'origin', false)`);

  const lesson = async (groupId: string, date: string, from: string, status: string, teachers: Array<[{ id: string }, 'LEAD' | 'SUBSTITUTE']>) => {
    const lessonId = await id(
      `INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
       VALUES ($1, $2, $3, $4::date, ($4::date + $5::time) AT TIME ZONE 'Europe/Stockholm',
               ($4::date + $5::time + interval '40 minutes') AT TIME ZONE 'Europe/Stockholm', $6::"LessonStatus", now()) RETURNING id`,
      [s, subject, groupId, date, from, status],
    );
    for (const [who, role] of teachers) {
      await owner.query(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, $4)`, [s, lessonId, who.id, role]);
    }
    return lessonId;
  };
  const own = await lesson(classA, today, '08:00', 'SCHEDULED', [
    [teacher, 'LEAD'],
    [cover, 'SUBSTITUTE'],
  ]);
  const beside = await lesson(classB, today, '08:00', 'SCHEDULED', [[parallel, 'LEAD']]);
  await lesson(classA, today, '10:00', 'CANCELLED', [[other, 'LEAD']]);
  await lesson(classA, yesterday, '08:00', 'SCHEDULED', [[other, 'LEAD']]);

  const callHome = new CallHomeService(api);
  const as = (who: { id: string; authId: string; role: string }): AuthenticatedUser => ({
    schoolId: s,
    channel: 'WEB',
    authId: who.authId,
    userId: who.id,
    role: who.role === 'SCHOOL_ADMIN' ? Role.SCHOOL_ADMIN : Role.TEACHER,
    ...(who.role === 'SCHOOL_ADMIN' ? { adminProfile: 'EXPEDITION' as const } : {}),
  });
  const NOT_THEIRS = (error: unknown) => codeOf(error) === 'CALL_HOME_NOT_YOURS';
  const numbers = async (who: { id: string; authId: string; role: string }, child: { id: string }) => {
    const answer = await callHome.contacts(child.id, as(who));
    return [answer.ofAge, answer.pupilPhone, answer.guardians.map((row) => row.phone)];
  };
  const GIVEN = [false, null, ['070-400 00 00']];
  /** The kinds the log holds about a reader's reads of the guardian, by kind. */
  const logged = async (reader: { id: string }, subjectId: string): Promise<string[]> =>
    (
      await owner.query<{ kind: string }>(
        `SELECT DISTINCT kind::text AS kind FROM "PersonalDataAccess" WHERE "schoolId" = $1 AND "actorId" = $2 AND $3::uuid = ANY ("subjectIds") ORDER BY 1`,
        [s, reader.id, subjectId],
      )
    ).rows.map((row) => row.kind);

  try {
    await check('(rh1) the mentor is given the guardian’s number and no marked guardian’s, and a list of mentees with no number', async () => {
      assert.deepEqual(await numbers(mentor, pupil), GIVEN);
      const list = await callHome.mentees(as(mentor));
      assert.deepEqual(
        list.pupils.map((row) => [row.firstName, row.className, Object.keys(row).sort().join(',')]),
        [
          ['Elev', '7A', 'className,firstName,id,lastName'],
          ['Myndig', '7A', 'className,firstName,id,lastName'],
          ['Skyddad', '7A', 'className,firstName,id,lastName'],
        ],
      );
      assert.deepEqual((await callHome.mentees(as(teacher))).pupils, []);
    });

    await check('(rh2) the teacher of today’s lesson and the substitute on it are given the number; the teacher of another class is refused', async () => {
      assert.deepEqual(await numbers(teacher, pupil), GIVEN);
      assert.deepEqual(await numbers(cover, pupil), GIVEN);
      await assert.rejects(callHome.contacts(pupil.id, as(parallel)), NOT_THEIRS);
    });

    await check('(rh3) a cancelled lesson of today and a lesson of yesterday open nothing', async () => {
      await assert.rejects(callHome.contacts(pupil.id, as(other)), NOT_THEIRS);
    });

    await check('(rh5) a pupil of age: their own number and no guardian; a protected pupil: nothing, to the mentor too', async () => {
      assert.deepEqual(await numbers(mentor, grown), [true, '070-200 00 00', []]);
      assert.deepEqual(await numbers(mentor, marked), [false, null, []]);
    });

    await check('(rh6) each number given out is in the läslogg, and a refusal or an empty answer is not', async () => {
      assert.deepEqual(await logged(mentor, guardian.id), ['GUARDIANS', 'PEOPLE']);
      assert.deepEqual(await logged(teacher, guardian.id), ['GUARDIANS', 'PEOPLE']);
      assert.deepEqual(await logged(mentor, grown.id), ['PEOPLE', 'ROSTER']);
      assert.deepEqual(await logged(mentor, hidden.id), []);
      assert.deepEqual(await logged(parallel, guardian.id), []);
      assert.deepEqual(await logged(other, guardian.id), []);
      // The mentee list names the protected pupil as a class list does; no number was given out about them.
      assert.deepEqual(await logged(mentor, marked.id), ['ROSTER']);
    });

    await check('(rh7) the administrator’s pupil page sets out the guardian’s number and not a marked guardian’s', async () => {
      const page = await new PupilOnboardingService(api).read(pupil.id, as(clerk));
      assert.deepEqual(
        page.guardians.map((row) => [row.firstName, row.phone, row.protectedIdentity === true]).sort(),
        [
          ['Dold', null, true],
          ['Förälder', '070-400 00 00', false],
        ],
      );
    });

    await check('(rh4) a pupil moved to another lesson for the day is that lesson’s teacher’s, not the one’s they left', async () => {
      const move = await id(
        `INSERT INTO "LessonPupilMoves" ("schoolId", "studentId", "fromLessonId", "toLessonId", "movedById") VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [s, pupil.id, own, beside, clerk.id],
      );
      await owner.query(`INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId", "moveId") VALUES ($1, $2, $3, $4)`, [s, beside, pupil.id, move]);
      assert.deepEqual(await numbers(parallel, pupil), GIVEN);
      await assert.rejects(callHome.contacts(pupil.id, as(teacher)), NOT_THEIRS);
      // The mentor reaches them wherever they sit.
      assert.deepEqual(await numbers(mentor, pupil), GIVEN);
    });
  } finally {
    await sweepCallHomeSchool(owner, marker);
  }
}
