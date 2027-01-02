/**
 * The adapter probe's checks for Elevens dag (GET /api/v1/attendance/pupils/:studentId), through the real services on the
 * API's role and real Postgres as CI runs it. In a school of its own (slug <marker>-elevens-dag, and a second one beside
 * it), swept whole before and after. The day is yesterday, so that its lessons have ended.
 *
 *   ed1  the lessons are the family week's of that day: the class's, a teaching group's, a cancelled one and a moved one,
 *        and besides them only the lesson of another class the pupil is marked on;
 *   ed2  each with its mark and note, whether a report covers it, and whether its register is missing;
 *   ed3  the read is logged as attendance and as absence reports;
 *   ed4  the register's own write by the office makes the reported absence authorised, keeps the note and touches no other
 *        pupil's mark;
 *   ed5  a pupil with no class has the lessons of their teaching group;
 *   ed6  the office of another school gets no pupil.
 *
 * Imported by prisma-adapter-probe.ts, which hands in its `check`.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { AttendanceService } from '../../src/attendance/attendance.service';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import type { PrismaService } from '../../src/database/prisma.service';
import { FamilyScheduleService } from '../../src/family/family-schedule.service';
import type { NotificationsService } from '../../src/notifications/notifications.service';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

const slugsOf = (marker: string): string[] => [`${marker}-elevens-dag`, `${marker}-elevens-dag-annan`];

export async function sweepPupilDaySchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = ANY($1::text[])`, [slugsOf(marker)]);
}

export async function pupilDayChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  await sweepPupilDaySchool(owner, marker);
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const id = async (sql: string, params: unknown[]): Promise<string> => (await one<{ id: string }>(sql, params)).id;
  const day = (await one<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date - 1)::text AS d`)).d;

  const [slug, otherSlug] = slugsOf(marker) as [string, string];
  const schoolOf = (name: string, of: string) =>
    id(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`, [name, of]);
  const s = await schoolOf(`${marker} elevens dag`, slug);
  const other = await schoolOf(`${marker} elevens dag annan`, otherSlug);
  const year = await id(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, 'probe elevens dag', $2::date - 100, $2::date + 200, true, 'NIOARIG', now()) RETURNING id`,
    [s, day],
  );
  const groupOf = (name: string, kind: 'CLASS' | 'TEACHING_GROUP') =>
    id(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, $4, 7, now()) RETURNING id`, [
      s,
      year,
      name,
      kind,
    ]);
  const home = await groupOf('7A', 'CLASS');
  const elsewhere = await groupOf('7B', 'CLASS');
  const teaching = await groupOf('Spanska 7', 'TEACHING_GROUP');
  const person = async (schoolId: string, role: 'STUDENT' | 'TEACHER' | 'SCHOOL_ADMIN', label: string, classId: string | null = null) => {
    const authId = randomUUID();
    const userId = await id(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, $3, 'Probe', $4, $5, $6, true, $7, now()) RETURNING id`,
      [schoolId, `${marker}-elevens-dag-${label}@example.invalid`, label, role, role === 'SCHOOL_ADMIN' ? 'EXPEDITION' : null, authId, classId],
    );
    return { id: userId, authId };
  };
  const pupil = await person(s, 'STUDENT', 'Elev', home);
  const mate = await person(s, 'STUDENT', 'Kamrat', home);
  const classless = await person(s, 'STUDENT', 'Utanklass');
  const teacher = await person(s, 'TEACHER', 'Larare');
  const clerk = await person(s, 'SCHOOL_ADMIN', 'Expedition');
  const stranger = await person(other, 'SCHOOL_ADMIN', 'Annan');
  for (const member of [pupil, classless]) {
    await owner.query(`INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES ($1, $2, $3)`, [s, teaching, member.id]);
  }
  // The class history is the database's to write, from the day a pupil was put in the class; here it is laid from the year's start.
  await owner.query(`SELECT set_config('session_replication_role', 'replica', false)`);
  await owner.query(`UPDATE "StudentEnrollments" e SET "validFrom" = y."startDate" FROM "AcademicYears" y WHERE e."academicYearId" = y.id AND e."schoolId" = $1`, [s]);
  await owner.query(`SELECT set_config('session_replication_role', 'origin', false)`);

  const subject = (name: string) => id(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`, [s, name]);
  const [maths, swedish, spanish, craft] = [await subject('Matematik'), await subject('Svenska'), await subject('Spanska'), await subject('Slöjd')];
  const lesson = async (groupId: string, subjectId: string, from: string, to: string, status = 'SCHEDULED', movedFrom: string | null = null): Promise<string> => {
    const lessonId = await id(
      `INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "movedFromDate", "movedFromStartsAt", "movedFromEndsAt", "updatedAt")
       VALUES ($1, $2, $3, $4::date, ($4::date + $5::time) AT TIME ZONE 'Europe/Stockholm', ($4::date + $6::time) AT TIME ZONE 'Europe/Stockholm', $7,
               CASE WHEN $8::time IS NULL THEN NULL ELSE $4::date END,
               ($4::date + $8::time) AT TIME ZONE 'Europe/Stockholm',
               ($4::date + $8::time + interval '40 minutes') AT TIME ZONE 'Europe/Stockholm', now())
       RETURNING id`,
      [s, subjectId, groupId, day, from, to, status, movedFrom],
    );
    await owner.query(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId") VALUES ($1, $2, $3)`, [s, lessonId, teacher.id]);
    return lessonId;
  };
  const reported = await lesson(home, maths, '08:10', '08:50');
  const unregistered = await lesson(home, swedish, '09:10', '09:50');
  const cancelled = await lesson(teaching, spanish, '10:10', '10:50', 'CANCELLED');
  const moved = await lesson(home, maths, '13:10', '13:50', 'SCHEDULED', '14:10');
  const left = await lesson(elsewhere, craft, '15:10', '15:50');

  const mark = (lessonId: string, studentId: string, status: string, note: string | null = null) =>
    owner.query(
      `INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, note, "recordedById", "recordedAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, now(), now())`,
      [s, lessonId, studentId, status, note, teacher.id],
    );
  await mark(reported, pupil.id, 'ABSENT', 'kom inte');
  await mark(reported, mate.id, 'PRESENT');
  await mark(left, pupil.id, 'PRESENT');
  await owner.query(
    `INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date, "startTime", "endTime", type) VALUES ($1, $2, $3, $4, '08:00', '09:00', 'SICK')`,
    [s, pupil.id, clerk.id, day],
  );

  const as = (who: { id: string; authId: string }, schoolId: string): AuthenticatedUser => ({
    schoolId,
    channel: 'WEB',
    authId: who.authId,
    userId: who.id,
    role: Role.SCHOOL_ADMIN,
    adminProfile: 'EXPEDITION',
  });
  const office = as(clerk, s);
  const notifications = { notifyUsers: async () => 0, guardiansOf: async () => [], guardiansToTellOfAbsence: async () => new Map<string, string[]>() } as unknown as NotificationsService;
  const register = new AttendanceService(api, notifications);
  const family = new FamilyScheduleService(api);
  const marksOf = async () =>
    (
      await owner.query<{ studentId: string; status: string; note: string | null }>(
        `SELECT "studentId", status::text AS status, note FROM "AttendanceRecords" WHERE "calendarLessonId" = $1 ORDER BY status`,
        [reported],
      )
    ).rows;

  try {
    await check('(ed1) the lessons of a pupil’s day are the family week’s of that day, and besides them the one of another class they are marked on', async () => {
      const week = await family.week({ studentId: pupil.id, week: day }, office);
      const planned = week.lessons.filter((row) => row.date === day);
      assert.deepEqual(planned.map((row) => row.id), [reported, unregistered, cancelled, moved]);
      assert.equal(planned.find((row) => row.id === moved)?.movedFrom?.start, '14:10');
      const answer = await register.pupilDay(pupil.id, day, office);
      assert.deepEqual(answer.lessons.map((row) => row.lessonId), [reported, unregistered, cancelled, moved, left]);
    });

    await check('(ed2) each lesson with its mark and note, whether the report covers it and whether its register is missing', async () => {
      const answer = await register.pupilDay(pupil.id, day, office);
      assert.deepEqual(
        answer.lessons.map((row) => [row.subject, row.cancelled, row.status, row.note, row.covered, row.registerMissing]),
        [
          ['Matematik', false, 'ABSENT', 'kom inte', true, false],
          ['Svenska', false, null, null, false, true],
          ['Spanska', true, null, null, false, false],
          ['Matematik', false, null, null, false, true],
          ['Slöjd', false, 'PRESENT', null, false, false],
        ],
      );
    });

    await check('(ed3) the read is logged as the pupil’s attendance and absence reports', async () => {
      const recorded = await owner.query<{ kind: string; ids: string[] }>(
        `SELECT DISTINCT kind::text AS kind, ARRAY(SELECT x::text FROM unnest("subjectIds") x) AS ids FROM "PersonalDataAccess"
          WHERE "schoolId" = $1 AND "actorId" = $2 AND kind IN ('ATTENDANCE', 'ABSENCE_REPORTS') ORDER BY kind`,
        [s, clerk.id],
      );
      assert.deepEqual(recorded.rows.map((row) => [row.kind, row.ids]).sort(), [
        ['ABSENCE_REPORTS', [pupil.id]],
        ['ATTENDANCE', [pupil.id]],
      ]);
    });

    await check('(ed4) the register’s write by the office makes the reported absence authorised, keeps the note and touches no other pupil’s mark', async () => {
      await register.reportAttendance({ calendarLessonId: reported, records: [{ studentId: pupil.id, status: 'EXCUSED', note: 'kom inte' }] } as never, office);
      assert.deepEqual((await marksOf()).sort((a, b) => a.status.localeCompare(b.status)), [
        { studentId: pupil.id, status: 'EXCUSED', note: 'kom inte' },
        { studentId: mate.id, status: 'PRESENT', note: null },
      ]);
      const [first] = (await register.pupilDay(pupil.id, day, office)).lessons;
      assert.deepEqual([first?.status, first?.note], ['EXCUSED', 'kom inte']);
    });

    await check('(ed5) a pupil with no class has the lessons of their teaching group', async () => {
      const answer = await register.pupilDay(classless.id, day, office);
      assert.deepEqual(answer.lessons.map((row) => [row.lessonId, row.cancelled]), [[cancelled, true]]);
    });

    await check('(ed6) the office of another school gets no pupil', async () => {
      await assert.rejects(
        register.pupilDay(pupil.id, day, as(stranger, other)),
        (error: unknown) => (error as { getStatus?: () => number }).getStatus?.() === 404,
      );
    });
  } finally {
    await sweepPupilDaySchool(owner, marker);
  }
}
