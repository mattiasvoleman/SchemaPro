/**
 * The adapter probe's checks for a pupil of age who reports their own absence
 * (POST, GET and DELETE /api/v1/absence-reports), through the real services on
 * the API's role and real Postgres as CI runs it. In a school of its own (slug
 * <marker>-egen-anmalan), swept whole before and after:
 *
 *   ea1  a pupil of age reports a whole day and part of a day of their own;
 *   ea2  several days are a row per school day: the lov is skipped, and so is a
 *        prao for the årskurs the pupil's own enrollment says, and a day
 *        already reported is named;
 *   ea3  they read every report about them and take back their own, a
 *        guardian's and one whose reporter is removed, never the school's own
 *        or a granted leave;
 *   ea4  a day that has passed is refused;
 *   ea5  a classmate's reports are neither written, read nor taken back;
 *   ea6  a pupil who is not of age writes nothing;
 *   ea7  the guardian of the pupil of age reads none of their reports, reports
 *        nothing and takes nothing back, and reports for a child not of age;
 *   ea8  the school writes a report, is told of a saved absent mark, and the
 *        guardian reads the report as not theirs to take back;
 *   ea9  the school takes a day of a granted leave off, and writes nothing else;
 *   ea10 Sök with only: 'PUPILS' finds the pupil behind twenty-five adults of
 *        one surname, and answers and logs no adult;
 *   ea11 the school is told of the siblings of the pupil a call is about, with
 *        the guardians each shares, never one of age, one with a protected
 *        identity or one known through such a guardian alone, and Sök with
 *        only: 'PUPILS' says who is of age.
 *
 * Imported by prisma-adapter-probe.ts, which hands in its `check`.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import type { PrismaService } from '../../src/database/prisma.service';
import { FamilyReadsService } from '../../src/family/family-reads.service';
import { FamilyService } from '../../src/family/family.service';
import { SearchService } from '../../src/search/search.service';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

const slugOf = (marker: string): string => `${marker}-egen-anmalan`;

const codeOf = (error: unknown): unknown => (error as { getResponse?: () => { code?: unknown } }).getResponse?.().code;

export async function sweepOwnAbsenceSchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [slugOf(marker)]);
}

export async function ownAbsenceChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  await sweepOwnAbsenceSchool(owner, marker);
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const id = async (sql: string, params: unknown[]): Promise<string> => (await one<{ id: string }>(sql, params)).id;

  const today = (await one<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date)::text AS d`)).d;
  const plus = async (date: string, days: number): Promise<string> => (await one<{ d: string }>(`SELECT ($1::date + $2::int)::text AS d`, [date, days])).d;
  // The Monday of the week two weeks on: a whole week ahead of today, whatever weekday the probe runs.
  const monday = (await one<{ d: string }>(`SELECT date_trunc('week', $1::date + 14)::date::text AS d`, [today])).d;
  const [tuesday, wednesday, thursday, friday, nextMonday] = [
    await plus(monday, 1),
    await plus(monday, 2),
    await plus(monday, 3),
    await plus(monday, 4),
    await plus(monday, 7),
  ];

  const s = await id(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`, [
    `${marker} egen anmälan`,
    slugOf(marker),
  ]);
  const year = await id(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, 'probe egen anmälan', $2::date - 100, $2::date + 200, true, 'NIOARIG', now()) RETURNING id`,
    [s, today],
  );
  await owner.query(
    `INSERT INTO "SchoolBreaks" ("schoolId", "academicYearId", name, "startDate", "endDate", "updatedAt") VALUES ($1, $2, 'probe lov', $3, $4, now())`,
    [s, year, wednesday, thursday],
  );
  // A prao on the Friday for årskurs 9 alone: it takes the day from the pupil only if their own enrollment says 9.
  await owner.query(
    `INSERT INTO "SchoolBreaks" ("schoolId", "academicYearId", name, "startDate", "endDate", "minGradeLevel", "maxGradeLevel", "updatedAt")
     VALUES ($1, $2, 'probe prao', $3, $3, 9, 9, now())`,
    [s, year, friday],
  );
  const home = await id(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES ($1, $2, '9C', 9, now()) RETURNING id`, [s, year]);
  const person = async <R extends 'STUDENT' | 'GUARDIAN' | 'TEACHER'>(role: R, label: string) => {
    const authId = randomUUID();
    const userId = await id(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, $3, 'Probe', $4, $5, true, $6, now()) RETURNING id`,
      [s, `${marker}-egen-anmalan-${label}@example.invalid`, label, role, authId, role === 'STUDENT' ? home : null],
    );
    return { id: userId, authId, role };
  };
  const grown = await person('STUDENT', 'Myndig');
  const classmate = await person('STUDENT', 'Klasskamrat');
  const young = await person('STUDENT', 'Omyndig');
  const guardian = await person('GUARDIAN', 'Förälder');
  const gone = await person('GUARDIAN', 'Borttagen');
  const teacher = await person('TEACHER', 'Lärare');
  await owner.query(`INSERT INTO "PupilAdultDates" ("userId", "schoolId", "adultFrom") VALUES ($1, $2, $3), ($4, $2, $3)`, [
    grown.id,
    s,
    await plus(today, -1),
    classmate.id,
  ]);
  await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3), ($1, $2, $4)`, [s, guardian.id, grown.id, young.id]);
  /** A report already there, written by the owner: nothing here asks which of these a role may still write. */
  const stored = (studentId: string, reportedById: string, date: string, grantedLeave = false): Promise<string> =>
    id(`INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date, type, "grantedLeave") VALUES ($1, $2, $3, $4, 'OTHER', $5) RETURNING id`, [
      s,
      studentId,
      reportedById,
      date,
      grantedLeave,
    ]);
  const [schoolsDay, leaveDay, goneDay, keptDay] = [await plus(monday, 8), await plus(monday, 9), await plus(monday, 10), await plus(monday, 11)];
  const byGuardian = await stored(grown.id, guardian.id, nextMonday);
  const bySchool = await stored(grown.id, teacher.id, schoolsDay);
  const granted = await stored(grown.id, guardian.id, leaveDay, true);
  const orphaned = await stored(grown.id, gone.id, goneDay);
  await owner.query(`DELETE FROM "Users" WHERE id = $1`, [gone.id]);
  const ofClassmate = await stored(classmate.id, classmate.id, nextMonday);

  const service = new FamilyService(api);
  const reads = new FamilyReadsService(api);
  const as = (who: { id: string; authId: string; role: 'STUDENT' | 'GUARDIAN' }): AuthenticatedUser => ({
    schoolId: s,
    channel: 'WEB',
    authId: who.authId,
    userId: who.id,
    role: who.role === 'STUDENT' ? Role.STUDENT : Role.GUARDIAN,
  });
  /** A pupil's rows as they lie, by day and time. */
  const rowsOf = async (studentId: string): Promise<Array<{ date: string; start: string | null; end: string | null; own: boolean | null; type: string }>> =>
    (
      await owner.query<{ date: string; start: string | null; end: string | null; own: boolean | null; type: string }>(
        `SELECT date::text AS date, left("startTime"::text, 5) AS start, left("endTime"::text, 5) AS "end", "reportedById" = "studentId" AS own, type::text AS type
         FROM "AbsenceReports" WHERE "studentId" = $1 ORDER BY date, "startTime" NULLS FIRST`,
        [studentId],
      )
    ).rows;

  try {
    await check('(ea1) a pupil of age reports a whole day and part of a day of their own', async () => {
      await service.createAbsenceReport({ studentId: grown.id, date: monday, type: 'SICK' } as never, as(grown));
      await service.createAbsenceReport({ studentId: grown.id, date: tuesday, startTime: '08:00', endTime: '10:00', type: 'APPOINTMENT' } as never, as(grown));
      assert.deepEqual(await rowsOf(grown.id), [
        { date: monday, start: null, end: null, own: true, type: 'SICK' },
        { date: tuesday, start: '08:00', end: '10:00', own: true, type: 'APPOINTMENT' },
        { date: nextMonday, start: null, end: null, own: false, type: 'OTHER' },
        { date: schoolsDay, start: null, end: null, own: false, type: 'OTHER' },
        { date: leaveDay, start: null, end: null, own: false, type: 'OTHER' },
        { date: goneDay, start: null, end: null, own: null, type: 'OTHER' },
      ]);
    });

    await check('(ea2) several days are a row per school day: the lov and the pupil’s årskurs’s prao are skipped and a day already reported is named', async () => {
      const answer = (await service.createAbsenceReport({ studentId: grown.id, date: monday, endDate: friday, type: 'SICK' } as never, as(grown))) as {
        dates?: string[];
        alreadyReported?: string[];
      };
      assert.deepEqual([answer.dates, answer.alreadyReported], [[tuesday], [monday]]);
      assert.deepEqual(
        (await rowsOf(grown.id)).filter((row) => row.start === null && row.own === true).map((row) => row.date),
        [monday, tuesday],
      );
    });

    await check('(ea3) they read every report about them and take back their own, a guardian’s and one with no reporter, not the school’s or a granted leave', async () => {
      const listed = await reads.absenceReports({} as never, as(grown));
      assert.deepEqual(
        listed.map((row) => [row.date, row.startTime === null ? null : row.startTime.slice(0, 5), row.studentId === grown.id, row.removable]).sort(),
        [
          [monday, null, true, true],
          [tuesday, null, true, true],
          [tuesday, '08:00', true, true],
          [nextMonday, null, true, true],
          [schoolsDay, null, true, false],
          [leaveDay, null, true, false],
          [goneDay, null, true, true],
        ].sort(),
      );
      for (const kept of [bySchool, granted]) {
        await assert.rejects(service.removeAbsenceReport(kept, as(grown)), (error: unknown) => codeOf(error) === 'ABSENCE_ONLY_REPORTER');
      }
      const mine = listed.find((row) => row.date === monday)!;
      for (const taken of [mine.id, byGuardian, orphaned]) await service.removeAbsenceReport(taken, as(grown));
      assert.deepEqual(
        (await rowsOf(grown.id)).map((row) => row.date),
        [tuesday, tuesday, schoolsDay, leaveDay],
      );
    });

    await check('(ea4) a day that has passed is refused', async () => {
      await assert.rejects(
        service.createAbsenceReport({ studentId: grown.id, date: await plus(today, -1), type: 'SICK' } as never, as(grown)),
        (error: unknown) => codeOf(error) === 'ABSENCE_REPORT_PAST',
      );
    });

    await check('(ea5) a classmate’s reports are neither written, read nor taken back', async () => {
      await assert.rejects(
        service.createAbsenceReport({ studentId: classmate.id, date: tuesday, type: 'SICK' } as never, as(grown)),
        (error: unknown) => codeOf(error) === 'FAMILY_STUDENT_ONLY_SELF',
      );
      assert.deepEqual((await reads.absenceReports({ studentId: classmate.id } as never, as(grown))).length, 0);
      await assert.rejects(service.removeAbsenceReport(ofClassmate, as(grown)), (error: unknown) => codeOf(error) === 'ABSENCE_REPORT_NOT_FOUND');
      assert.equal((await rowsOf(classmate.id)).length, 1);
    });

    await check('(ea6) a pupil who is not of age writes nothing, one day or several', async () => {
      for (const dto of [
        { studentId: young.id, date: monday, type: 'SICK' },
        { studentId: young.id, date: monday, endDate: friday, type: 'SICK' },
      ]) {
        await assert.rejects(service.createAbsenceReport(dto as never, as(young)), (error: unknown) => codeOf(error) === 'FAMILY_PUPIL_NOT_OF_AGE');
      }
      assert.deepEqual(await rowsOf(young.id), []);
    });

    await check('(ea7) the guardian of a pupil of age reads none of their reports, reports nothing and takes nothing back', async () => {
      const theirs = await stored(grown.id, guardian.id, keptDay);
      assert.deepEqual(await reads.absenceReports({ studentId: grown.id } as never, as(guardian)), []);
      await assert.rejects(
        service.createAbsenceReport({ studentId: grown.id, date: keptDay, type: 'SICK' } as never, as(guardian)),
        (error: unknown) => codeOf(error) === 'ABSENCE_PUPIL_IS_OF_AGE',
      );
      await assert.rejects(service.removeAbsenceReport(theirs, as(guardian)), (error: unknown) => codeOf(error) === 'ABSENCE_REPORT_NOT_FOUND');
      assert.ok((await rowsOf(grown.id)).some((row) => row.date === keptDay));
      // The child who is not of age is theirs as before.
      await service.createAbsenceReport({ studentId: young.id, date: monday, type: 'SICK' } as never, as(guardian));
      assert.deepEqual((await reads.absenceReports({ studentId: young.id } as never, as(guardian))).map((row) => [row.date, row.removable]), [[monday, true]]);
    });

    await check('(ea8) the school writes a report while the guardian is on the line: told of a saved absent mark, and the guardian reads it as not theirs to take back', async () => {
      const adminAuth = randomUUID();
      const adminId = await id(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
         VALUES ($1, $2, 'Expedition', 'Probe', 'SCHOOL_ADMIN', 'EXPEDITION', $3, true, now()) RETURNING id`,
        [s, `${marker}-egen-anmalan-expedition@example.invalid`, adminAuth],
      );
      const office: AuthenticatedUser = { schoolId: s, channel: 'WEB', authId: adminAuth, userId: adminId, role: Role.SCHOOL_ADMIN, adminProfile: 'EXPEDITION' };
      const subject = await id(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, 'probe ämne', now()) RETURNING id`, [s]);
      // A lesson of the reported day whose register is already saved, the pupil marked absent.
      const day = await plus(monday, 14);
      const lesson = await id(
        `INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
         VALUES ($1, $2, $3, $4::date, $4::date + time '08:00', $4::date + time '09:00', now()) RETURNING id`,
        [s, subject, home, day],
      );
      await owner.query(
        `INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "recordedById", "updatedAt") VALUES ($1, $2, $3, 'ABSENT', $4, now())`,
        [s, lesson, young.id, teacher.id],
      );
      await owner.query(`INSERT INTO "PersonProtections" ("userId", "schoolId", source) VALUES ($1, $2, 'MANUAL')`, [young.id, s]);

      const written = (await service.createAbsenceReport({ studentId: young.id, date: day, type: 'SICK' } as never, office)) as { id: string; registeredAbsent?: number };
      assert.equal(written.registeredAbsent, 1);

      const [own] = await reads.absenceReports({ date: day } as never, office);
      assert.deepEqual(own?.pupil, { firstName: 'Omyndig', lastName: 'Probe', className: '9C', protectedIdentity: true });
      assert.deepEqual(own?.reporter, { kind: 'SCHOOL', name: 'Expedition Probe' });

      const theirs = (await reads.absenceReports({ date: day } as never, as(guardian)))[0];
      assert.deepEqual([theirs?.removable, theirs?.byOther, theirs?.pupil, theirs?.reporter], [false, true, undefined, undefined]);
      await assert.rejects(service.removeAbsenceReport(written.id, as(guardian)), (error: unknown) => codeOf(error) === 'ABSENCE_ONLY_REPORTER');
    });

    /** An administrator of the probe's school, as the office is signed in. */
    const officeOf = async (label: string): Promise<AuthenticatedUser> => {
      const authId = randomUUID();
      const userId = await id(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
         VALUES ($1, $2, 'Expedition', $3, 'SCHOOL_ADMIN', 'EXPEDITION', $4, true, now()) RETURNING id`,
        [s, `${marker}-egen-anmalan-${label}@example.invalid`, label, authId],
      );
      return { schoolId: s, channel: 'WEB', authId, userId, role: Role.SCHOOL_ADMIN, adminProfile: 'EXPEDITION' };
    };

    await check('(ea9) the school takes a day of a granted leave off, and writes nothing else', async () => {
      const office = await officeOf('ledighet');
      const day = await plus(monday, 22);
      const leave = await stored(young.id, guardian.id, day, true);
      const [listed] = (await reads.absenceReports({ date: day } as never, office)).filter((row) => row.id === leave);
      assert.deepEqual([listed?.removable, listed?.reporter?.kind], [true, 'LEAVE']);
      await service.removeAbsenceReport(leave, office);
      assert.deepEqual((await owner.query(`SELECT id FROM "AbsenceReports" WHERE "studentId" = $1 AND date = $2`, [young.id, day])).rows, []);
    });

    await check("(ea10) Sök with only: 'PUPILS' finds the pupil behind twenty-five adults of one surname, and answers and logs no adult", async () => {
      const office = await officeOf('sok');
      await owner.query(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
         SELECT $1, $2 || n || '@example.invalid', 'Anna', 'Testsson', 'GUARDIAN', gen_random_uuid(), true, now() FROM generate_series(1, 25) n`,
        [s, `${marker}-egen-anmalan-testsson-`],
      );
      const pupil = await person('STUDENT', 'Zelda');
      await owner.query(`UPDATE "Users" SET "lastName" = 'Testsson' WHERE id = $1`, [pupil.id]);
      const search = new SearchService(api);

      const everybody = await search.search('Testsson', office);
      assert.deepEqual([everybody.people.length, everybody.people.some((hit) => hit.id === pupil.id), everybody.more], [20, false, true]);
      const pupils = await search.search('Testsson', office, 'PUPILS');
      assert.deepEqual([pupils.people.map((hit) => hit.id), pupils.groups, pupils.rooms, pupils.more], [[pupil.id], [], [], false]);
      const recorded = await owner.query<{ n: number }>(
        `SELECT cardinality("subjectIds")::int AS n FROM "PersonalDataAccess" WHERE "schoolId" = $1 AND "actorId" = $2 AND kind = 'PEOPLE' ORDER BY n`,
        [s, office.userId],
      );
      assert.deepEqual(recorded.rows.map((row) => row.n), [1, 20]);
    });

    await check('(ea11) the school is told of the siblings of the pupil a call is about, never one of age or one with a protected identity', async () => {
      const sibling = await person('STUDENT', 'Syskon');
      const hidden = await person('STUDENT', 'Skyddat');
      await owner.query(`INSERT INTO "PersonProtections" ("userId", "schoolId", source) VALUES ($1, $2, 'MANUAL')`, [hidden.id, s]);
      // classmate is of age too: linked here, they are as little a suggestion as grown, who was linked from the start.
      await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3), ($1, $2, $4), ($1, $2, $5)`, [
        s,
        guardian.id,
        sibling.id,
        hidden.id,
        classmate.id,
      ]);
      // A guardian with a protected identity: young and the sibling share them, and one pupil shares nobody else with young.
      const secret = await person('GUARDIAN', 'Dold');
      const throughThem = await person('STUDENT', 'Halvsyskon');
      await owner.query(`INSERT INTO "PersonProtections" ("userId", "schoolId", source) VALUES ($1, $2, 'MANUAL')`, [secret.id, s]);
      await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3), ($1, $2, $4), ($1, $2, $5)`, [
        s,
        secret.id,
        young.id,
        sibling.id,
        throughThem.id,
      ]);
      const office = await officeOf('expedition-syskon');

      assert.deepEqual(await reads.siblings({ studentId: young.id }, office), {
        siblings: [{ id: sibling.id, firstName: 'Syskon', lastName: 'Probe', className: '9C', guardians: ['Förälder Probe'] }],
      });
      assert.deepEqual(await reads.siblings({ studentId: grown.id }, office), { siblings: [] });
      // young has a protected identity since ea8.
      assert.deepEqual(await reads.siblings({ studentId: sibling.id }, office), { siblings: [] });
      const recorded = await owner.query<{ ids: string[] }>(
        `SELECT ARRAY(SELECT x::text FROM unnest("subjectIds") x ORDER BY x) AS ids FROM "PersonalDataAccess"
          WHERE "schoolId" = $1 AND "actorId" = $2 AND kind = 'GUARDIANS'`,
        [s, office.userId],
      );
      assert.deepEqual(recorded.rows.map((row) => row.ids), [[young.id, sibling.id, guardian.id].sort()]);
      // The day of age is read as the office reads it, through the row policies.
      const search = new SearchService(api);
      // 'Myndig' is also inside 'Omyndig', so the search finds both: only the one who is of age is marked.
      const named = new Map((await search.search('Myndig', office, 'PUPILS')).people.map((hit) => [hit.id, hit.ofAge]));
      assert.deepEqual([named.size, named.get(grown.id), named.get(young.id)], [2, true, undefined]);
      assert.deepEqual((await search.search('Syskon Probe', office, 'PUPILS')).people.filter((hit) => hit.id === sibling.id).map((hit) => hit.ofAge), [undefined]);
    });
  } finally {
    await sweepOwnAbsenceSchool(owner, marker);
  }
}
