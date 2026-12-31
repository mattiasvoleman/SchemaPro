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
 *   fv5  a pupil of age is told so, and nothing is recorded;
 *   P5-P12  in a second school (<marker>-franvaro-vh-regler), which unmarked
 *        lessons are read as the pupil's when the groups they were in have to
 *        be worked out.
 *
 * What the database function itself lets through is sections 660o and 661o of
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
const rulesSlugOf = (marker: string): string => `${slugOf(marker)}-regler`;

export async function sweepGuardianAttendanceSchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = ANY ($1::text[])`, [[slugOf(marker), rulesSlugOf(marker)]]);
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

    await guardianAttendanceRuleChecks(owner, api, marker, check);
  } finally {
    await sweepGuardianAttendanceSchool(owner, marker);
  }
}

/**
 * The lessons nobody marked, where only the rules say whose they were: the cases P5 to P12, each a pupil with a class of their own, asked through
 * the service. A lesson is named by its label; "label" alone is one read as not reported, "label:ABSENT" one that carries its mark (absent, since
 * the service lists no lesson the child was simply at).
 */
async function guardianAttendanceRuleChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const id = async (sql: string, params: unknown[]): Promise<string> => (await one<{ id: string }>(sql, params)).id;
  const day = async (offset: number): Promise<string> =>
    (await one<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date + $1::int)::text AS d`, [offset])).d;

  const s = await id(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`, [
    `${marker} frånvaro regler`,
    rulesSlugOf(marker),
  ]);
  const year = await id(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, 'probe regler', $2::date - 200, $2::date + 100, true, 'NIOARIG', now()) RETURNING id`,
    [s, await day(0)],
  );
  const subjectOf = (name: string, code: string) => id(`INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [s, name, code]);
  const [maths, swedish] = [await subjectOf('Matematik', 'MA'), await subjectOf('Svenska', 'SV')];
  const person = async (role: string, label: string) => {
    const authId = randomUUID();
    const userId = await id(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
       VALUES ($1, $2, $3, 'Probe', $4, $5, true, now()) RETURNING id`,
      [s, `${marker}-franvaro-vh-regler-${label}@example.invalid`, label, role, authId],
    );
    return { id: userId, authId };
  };
  const teacher = await person('TEACHER', 'Lärare');
  const guardian = await person('GUARDIAN', 'Förälder');
  await owner.query(`INSERT INTO "GuardianAttendanceSettings" ("schoolId", shares, "updatedAt") VALUES ($1, true, now())`, [s]);

  const group = (name: string, kind: 'CLASS' | 'TEACHING_GROUP' = 'TEACHING_GROUP', replaces: string | null = null) =>
    id(
      `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "replacesSubjectId", "updatedAt")
       VALUES ($1, $2, $3, $4::"StudentGroupKind", $5, now()) RETURNING id`,
      [s, year, name, kind, replaces],
    );
  /** A pupil in a class of their own for the last hundred days. The history is the database's to write: its triggers stand aside. */
  const pupil = async (label: string) => {
    const made = await person('STUDENT', label);
    const klass = await group(`klass ${label}`, 'CLASS');
    await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [s, guardian.id, made.id]);
    await owner.query('BEGIN');
    await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query(
      `INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "validFrom", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, now())`,
      [s, made.id, year, klass, await day(-100)],
    );
    await owner.query('COMMIT');
    return { id: made.id, klass, lessons: new Map<string, string>() };
  };
  type Pupil = Awaited<ReturnType<typeof pupil>>;
  const memberSince = (p: Pupil, g: string, daysAgo: number) =>
    owner.query(
      `INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId", "createdAt") VALUES ($1, $2, $3, now() - make_interval(days => $4))`,
      [s, g, p.id, daysAgo],
    );
  const lesson = async (
    p: Pupil,
    label: string,
    g: string,
    offset: number,
    time: string,
    with_: { subject?: string; marked?: boolean; extra?: string; named?: boolean } = {},
  ): Promise<string> => {
    const date = await day(offset);
    const made = await id(
      `INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
       VALUES ($1, $2, $3, $4, ($4::date + $5::time) AT TIME ZONE 'Europe/Stockholm', ($4::date + $5::time + interval '40 minutes') AT TIME ZONE 'Europe/Stockholm', now())
       RETURNING id`,
      [s, with_.subject ?? maths, g, date, time],
    );
    await owner.query(`INSERT INTO "CalendarLessonTeachers" ("calendarLessonId", "teacherId", "schoolId") VALUES ($1, $2, $3)`, [made, teacher.id, s]);
    if (with_.extra) await owner.query(`INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId") VALUES ($1, $2, $3)`, [s, made, with_.extra]);
    if (with_.named) await owner.query(`INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId") VALUES ($1, $2, $3)`, [s, made, p.id]);
    if (with_.marked)
      await owner.query(`INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES ($1, $2, $3, 'ABSENT', now())`, [s, made, p.id]);
    p.lessons.set(`${date} ${time}`, label);
    return made;
  };

  const asGuardian: AuthenticatedUser = { schoolId: s, channel: 'WEB', authId: guardian.authId, userId: guardian.id, role: Role.GUARDIAN };
  const service = new GuardianAttendanceService(api);
  const reads = async (p: Pupil): Promise<string[]> => {
    const answer = await service.child(p.id, asGuardian);
    assert.equal(answer.state, 'SHARED');
    if (answer.state !== 'SHARED') return [];
    return answer.months
      .flatMap((m) => m.days)
      .flatMap((d) => d.lessons.map((l) => `${p.lessons.get(`${d.date} ${l.start}`) ?? `${d.date} ${l.start}`}${l.mark === 'NOT_REPORTED' ? '' : `:${l.mark}`}`))
      .sort();
  };

  await check('(P5) joined a replacing group: the class’s lessons before are listed up to the last mark on one, none after the member row’s day', async () => {
    const p = await pupil('P5');
    const sva = await group('P5 SvA', 'TEACHING_GROUP', swedish);
    await memberSince(p, sva, 20);
    await lesson(p, 'k-mark', p.klass, -50, '08:00', { subject: swedish, marked: true });
    await lesson(p, 'k-mellan', p.klass, -40, '08:00', { subject: swedish });
    await lesson(p, 'k-mark-2', p.klass, -30, '08:00', { subject: swedish, marked: true });
    await lesson(p, 'k-sist', p.klass, -25, '08:00', { subject: swedish });
    await lesson(p, 'k-efter', p.klass, -10, '08:00', { subject: swedish });
    await lesson(p, 'sva', sva, -8, '08:00', { subject: swedish });
    assert.deepEqual(await reads(p), ['k-mark-2:ABSENT', 'k-mark:ABSENT', 'k-mellan', 'sva']);
  });

  await check('(P6) left a replacing group: its lessons between the first mark and the last, the class’s only once the class’s marks say so', async () => {
    const p = await pupil('P6');
    const sva = await group('P6 SvA', 'TEACHING_GROUP', swedish);
    await lesson(p, 'sva-first', sva, -60, '08:00', { subject: swedish, marked: true });
    await lesson(p, 'sva-mellan', sva, -50, '08:00', { subject: swedish });
    await lesson(p, 'sva-last', sva, -45, '08:00', { subject: swedish, marked: true });
    await lesson(p, 'sva-efter', sva, -20, '08:00', { subject: swedish });
    await lesson(p, 'k-i-sva', p.klass, -40, '09:00', { subject: swedish });
    await lesson(p, 'k-mark', p.klass, -35, '09:00', { subject: swedish, marked: true });
    await lesson(p, 'k-mellan', p.klass, -30, '09:00', { subject: swedish });
    await lesson(p, 'k-mark-2', p.klass, -25, '09:00', { subject: swedish, marked: true });
    await lesson(p, 'k-nu', p.klass, -10, '09:00', { subject: swedish });
    assert.deepEqual(await reads(p), ['k-mark-2:ABSENT', 'k-mark:ABSENT', 'k-mellan', 'k-nu', 'sva-first:ABSENT', 'sva-last:ABSENT', 'sva-mellan']);
  });

  await check('(P7) moved from one teaching group to another: the old one between its marks, the new one from its row’s day', async () => {
    const p = await pupil('P7');
    const [was, is] = [await group('P7 franska'), await group('P7 franska 2')];
    await memberSince(p, is, 30);
    await lesson(p, 'was-first', was, -60, '08:00', { marked: true });
    await lesson(p, 'was-mellan', was, -50, '08:00');
    await lesson(p, 'was-last', was, -35, '08:00', { marked: true });
    await lesson(p, 'was-efter', was, -20, '08:00');
    await lesson(p, 'is-fore', is, -50, '09:00');
    // The class beside the new group on one lesson: a mark there does not say the pupil was in the group then.
    await lesson(p, 'samlast', p.klass, -40, '10:00', { extra: is, marked: true });
    await lesson(p, 'is-nu', is, -20, '09:00');
    assert.deepEqual(await reads(p), ['is-nu', 'samlast:ABSENT', 'was-first:ABSENT', 'was-last:ABSENT', 'was-mellan']);
  });

  await check('(P8) switched off and on again: nothing in between, of the class’s or the group’s', async () => {
    const p = await pupil('P8');
    const french = await group('P8 franska');
    await memberSince(p, french, 90);
    await owner.query(
      `INSERT INTO "UserDeactivations" ("schoolId", "userId", "startsAt", "endsAt") VALUES ($1, $2, now() - interval '60 days', now() - interval '20 days')`,
      [s, p.id],
    );
    await lesson(p, 'k-fore', p.klass, -70, '08:00');
    await lesson(p, 'k-borta', p.klass, -40, '08:00');
    await lesson(p, 'k-efter', p.klass, -10, '08:00');
    await lesson(p, 'f-fore', french, -70, '09:00');
    await lesson(p, 'f-borta', french, -40, '09:00');
    await lesson(p, 'f-efter', french, -10, '09:00');
    assert.deepEqual(await reads(p), ['f-efter', 'f-fore', 'k-efter', 'k-fore']);
  });

  await check('(P9) a visit for one lesson to the group joined later proves nothing about the weeks in between', async () => {
    const p = await pupil('P9');
    const [was, is] = [await group('P9 franska'), await group('P9 franska 2')];
    await memberSince(p, is, 20);
    await lesson(p, 'was-first', was, -80, '08:00', { marked: true });
    await lesson(p, 'was-mellan', was, -40, '08:00');
    await lesson(p, 'was-last', was, -30, '08:00', { marked: true });
    const from = await lesson(p, 'flyttad-fran', was, -55, '08:00');
    // A move is between lessons that overlap.
    const to = await lesson(p, 'flyttad-till', is, -55, '08:10', { marked: true });
    const move = await id(`INSERT INTO "LessonPupilMoves" ("schoolId", "studentId", "fromLessonId", "toLessonId") VALUES ($1, $2, $3, $4) RETURNING id`, [s, p.id, from, to]);
    await owner.query(`INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId", "moveId") VALUES ($1, $2, $3, $4)`, [s, to, p.id, move]);
    await lesson(p, 'is-fore', is, -40, '09:00');
    await lesson(p, 'is-nu', is, -10, '09:00');
    assert.deepEqual(await reads(p), ['flyttad-till:ABSENT', 'is-nu', 'was-first:ABSENT', 'was-last:ABSENT', 'was-mellan']);
  });

  await check('(P10) a lesson shared with the class, marked before the pupil joined the group, proves nothing about the group', async () => {
    const p = await pupil('P10');
    const french = await group('P10 franska');
    await memberSince(p, french, 15);
    await lesson(p, 'samlast', p.klass, -50, '08:00', { extra: french, marked: true });
    await lesson(p, 'f-fore', french, -30, '09:00');
    await lesson(p, 'f-nu', french, -5, '09:00');
    assert.deepEqual(await reads(p), ['f-nu', 'samlast:ABSENT']);
  });

  await check('(P11) a lesson that a group the pupil left shared with one that was never theirs proves neither of them', async () => {
    const p = await pupil('P11');
    const [was, other] = [await group('P11 franska'), await group('P11 spanska')];
    await lesson(p, 'samlast-1', was, -40, '08:00', { extra: other, marked: true });
    await lesson(p, 'andras', other, -35, '08:00');
    await lesson(p, 'lamnad', was, -33, '08:00');
    await lesson(p, 'samlast-2', was, -30, '08:00', { extra: other, marked: true });
    assert.deepEqual(await reads(p), ['samlast-1:ABSENT', 'samlast-2:ABSENT']);
  });

  await check('(P12) moved between two groups that share lessons: a shared mark does not take the new one back to before the pupil joined', async () => {
    const p = await pupil('P12');
    const [was, is] = [await group('P12 franska'), await group('P12 franska 2')];
    await memberSince(p, is, 5);
    await lesson(p, 'was-first', was, -50, '08:00', { marked: true });
    await lesson(p, 'samlast', was, -40, '08:00', { extra: is, marked: true });
    await lesson(p, 'is-fore', is, -30, '09:00');
    await lesson(p, 'is-nu', is, -3, '09:00');
    assert.deepEqual(await reads(p), ['is-nu', 'samlast:ABSENT', 'was-first:ABSENT']);
  });
}
