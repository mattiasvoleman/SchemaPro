/**
 * The adapter probe's checks for what a guardian reads of a child's attendance
 * (20270424090000), through the real service on the API's role and real
 * Postgres as CI runs it. In a school of its own (slug <marker>-franvaro-vh),
 * swept whole before and after:
 *
 *   fv1  with no choice of the school's a guardian is told it is not shown, and
 *        nothing is recorded as read; the school's card counts the last week's
 *        lessons without a register;
 *   fv2  an administrator who does not decide cannot turn it on; one who does
 *        can, and the database says who and when;
 *   fv3  the guardian then reads the läsår's lessons with their marks, the
 *        unreported one and the report's cover, and the read is recorded as
 *        ATTENDANCE of the child;
 *   fv4  a child that is not the guardian's is a 404;
 *   fv5  a pupil of age is told so, and nothing is recorded.
 *
 * What the database function itself lets through is section 660o of
 * rls-owner-checks.sql. Imported by prisma-adapter-probe.ts, which hands in its
 * `check`.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import type { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import type { PrismaService } from '../../src/database/prisma.service';
import { GuardianAttendanceService } from '../../src/guardian-attendance/guardian-attendance.service';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

const slugOf = (marker: string): string => `${marker}-franvaro-vh`;

export async function sweepGuardianAttendanceSchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [slugOf(marker)]);
}

export async function guardianAttendanceChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  await sweepGuardianAttendanceSchool(owner, marker);
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const day = async (offset: number): Promise<string> =>
    (await one<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date + $1::int)::text AS d`, [offset])).d;
  const [today, yesterday, before] = [await day(0), await day(-1), await day(-2)];

  const school = await one<{ id: string }>(
    `INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`,
    [`${marker} frånvaro`, slugOf(marker)],
  );
  const s = school.id;
  const year = await one<{ id: string }>(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, 'probe frånvaro', $2::date - 100, $2::date + 200, true, 'NIOARIG', now()) RETURNING id`,
    [s, today],
  );
  const home = await one<{ id: string }>(
    `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'F7', now()) RETURNING id`,
    [s, year.id],
  );
  const subject = await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES ($1, 'Bild', 'BL', now()) RETURNING id`, [s]);
  const person = async (role: string, label: string, adminProfile: string | null = null) => {
    const authId = randomUUID();
    const row = await one<{ id: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, $3, 'Probe', $4, $5, $6, true, $7, now()) RETURNING id`,
      [s, `${marker}-franvaro-vh-${label}@example.invalid`, label, role, adminProfile, authId, role === 'STUDENT' ? home.id : null],
    );
    return { id: row.id, authId };
  };
  const admin = await person('SCHOOL_ADMIN', 'Rektor', 'FULL');
  const planner = await person('SCHOOL_ADMIN', 'Schema', 'SCHEMALAGGARE');
  const teacher = await person('TEACHER', 'Lärare');
  const child = await person('STUDENT', 'Barn');
  const grown = await person('STUDENT', 'Myndig');
  const stranger = await person('STUDENT', 'Annan');
  const guardian = await person('GUARDIAN', 'Förälder');
  await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3), ($1, $2, $4)`, [s, guardian.id, child.id, grown.id]);
  await owner.query(`INSERT INTO "PupilAdultDates" ("userId", "schoolId", "adultFrom") VALUES ($1, $2, $3)`, [grown.id, s, yesterday]);

  // 07:10 on a day that has passed, with the pupil named on it: theirs whatever the class history says of that day.
  const lessonOn = async (date: string): Promise<string> => {
    const lesson = await one<{ id: string }>(
      `INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
       VALUES ($1, $2, $3, $4, ($4::date + time '07:10') AT TIME ZONE 'Europe/Stockholm', ($4::date + time '07:50') AT TIME ZONE 'Europe/Stockholm', now())
       RETURNING id`,
      [s, subject.id, home.id, date],
    );
    await owner.query(`INSERT INTO "CalendarLessonTeachers" ("calendarLessonId", "teacherId", "schoolId") VALUES ($1, $2, $3)`, [lesson.id, teacher.id, s]);
    await owner.query(`INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId") VALUES ($1, $2, $3)`, [s, lesson.id, child.id]);
    return lesson.id;
  };
  await lessonOn(before);
  const marked = await lessonOn(yesterday);
  await owner.query(
    `INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, note, "updatedAt") VALUES ($1, $2, $3, 'ABSENT', 'probe: lärarens anteckning', now())`,
    [s, marked, child.id],
  );
  await owner.query(`INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date, note) VALUES ($1, $2, $3, $4, 'probe')`, [s, child.id, guardian.id, yesterday]);

  const base = { schoolId: s, channel: 'WEB' as const };
  const asAdmin: AuthenticatedUser = { ...base, authId: admin.authId, userId: admin.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL' };
  const asPlanner: AuthenticatedUser = { ...base, authId: planner.authId, userId: planner.id, role: Role.SCHOOL_ADMIN, adminProfile: 'SCHEMALAGGARE' };
  const asGuardian: AuthenticatedUser = { ...base, authId: guardian.authId, userId: guardian.id, role: Role.GUARDIAN };
  const service = new GuardianAttendanceService(api);
  const reads = async (): Promise<string[]> =>
    (
      await owner.query<{ row: string }>(
        `SELECT kind::text || ' ' || array_to_string("subjectIds", ',') AS row FROM "PersonalDataAccess" WHERE "schoolId" = $1 AND "actorId" = $2`,
        [s, guardian.id],
      )
    ).rows.map((r) => r.row);

  try {
    await check('(fv1) off, a guardian is told so and nothing is recorded; the card counts the lessons without a register', async () => {
      assert.deepEqual(await service.child(child.id, asGuardian), { state: 'NOT_SHARED' });
      assert.deepEqual(await reads(), []);
      const card = await service.settings(asAdmin);
      assert.equal(card.shares, false);
      assert.equal(card.updatedAt, null);
      assert.equal(card.lastWeek.to, yesterday);
      assert.equal(card.lastWeek.unreportedLessons, 1, 'the lesson of two days ago has no register');
    });

    await check('(fv2) only an administrator who decides turns it on, and the database says who', async () => {
      await assert.rejects(service.saveSettings(true, asPlanner));
      assert.equal((await service.settings(asPlanner)).shares, false);
      const card = await service.saveSettings(true, asAdmin);
      assert.equal(card.shares, true);
      assert.notEqual(card.updatedAt, null);
      const row = await one<{ by: string }>(`SELECT "updatedById" AS by FROM "GuardianAttendanceSettings" WHERE "schoolId" = $1`, [s]);
      assert.equal(row.by, admin.id);
    });

    await check('(fv3) the guardian reads the lessons with their marks, and the read is recorded of the child', async () => {
      const answer = await service.child(child.id, asGuardian);
      assert.equal(answer.state, 'SHARED');
      if (answer.state !== 'SHARED') return;
      assert.equal(answer.yearName, 'probe frånvaro');
      assert.equal(answer.today, today);
      assert.equal(answer.cutByRetention, false);
      const lessons = answer.months.flatMap((m) => m.days).flatMap((d) => d.lessons.map((l) => `${d.date} ${l.start} ${l.subject} ${l.mark} ${l.cover ?? '-'}`));
      assert.deepEqual(lessons, [`${yesterday} 07:10 Bild ABSENT REPORTED`, `${before} 07:10 Bild NOT_REPORTED -`]);
      assert.ok(!JSON.stringify(answer).includes('anteckning'), 'the teacher’s note reached the guardian');
      assert.deepEqual(await reads(), [`ATTENDANCE ${child.id}`]);
    });

    await check('(fv4) a child that is not the guardian’s is a 404', async () => {
      await assert.rejects(service.child(stranger.id, asGuardian), NotFoundException);
    });

    await check('(fv5) a pupil of age is told so, and nothing is recorded', async () => {
      assert.deepEqual(await service.child(grown.id, asGuardian), { state: 'OF_AGE' });
      assert.deepEqual(await reads(), [`ATTENDANCE ${child.id}`]);
    });
  } finally {
    await sweepGuardianAttendanceSchool(owner, marker);
  }
}
