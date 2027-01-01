/**
 * The adapter probe's checks for what a pupil reads of their own attendance
 * (GET /api/v1/attendance/mine), through the real service on the API's role and
 * real Postgres as CI runs it. In a school of its own (slug
 * <marker>-egen-narvaro), swept whole before and after:
 *
 *   en1  the pupil gets their own marks, the latest saved first, each with the
 *        lesson's day, times and subject, and nobody else's, nothing else of the
 *        mark, and no row in the read log;
 *   en2  after a change of class and of teaching group, every mark still has
 *        its lesson's day, times and subject, also the class's and the group's
 *        that were left;
 *   en3  the school's purge cutoff comes with the marks;
 *   en4  today's läsår by months: every mark, what it sums to and nobody
 *        else's, and no row in the read log;
 *   en5  an earlier läsår the pupil was in a class in, or has a mark in, is offered
 *        and answered; one they have nothing in, one that has not begun and another school's are
 *        one 404.
 *
 * Imported by prisma-adapter-probe.ts, which hands in its `check`.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import type { Client } from 'pg';
import { StudentAttendanceService } from '../../src/attendance/student-attendance.service';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import type { PrismaService } from '../../src/database/prisma.service';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

const slugOf = (marker: string): string => `${marker}-egen-narvaro`;

export async function sweepOwnAttendanceSchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [slugOf(marker)]);
}

export async function ownAttendanceChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  await sweepOwnAttendanceSchool(owner, marker);
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const id = async (sql: string, params: unknown[]): Promise<string> => (await one<{ id: string }>(sql, params)).id;
  const day = async (offset: number): Promise<string> =>
    (await one<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date + $1::int)::text AS d`, [offset])).d;

  const s = await id(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`, [
    `${marker} egen närvaro`,
    slugOf(marker),
  ]);
  const year = await id(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, 'probe egen närvaro', $2::date - 100, $2::date + 200, true, 'NIOARIG', now()) RETURNING id`,
    [s, await day(0)],
  );
  const group = (name: string, kind: 'CLASS' | 'TEACHING_GROUP') =>
    id(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "updatedAt") VALUES ($1, $2, $3, $4, now()) RETURNING id`, [s, year, name, kind]);
  const [oldClass, newClass] = [await group('7A', 'CLASS'), await group('7B', 'CLASS')];
  const [keptGroup, leftGroup] = [await group('Musikgrupp', 'TEACHING_GROUP'), await group('Slöjdgrupp', 'TEACHING_GROUP')];
  const subject = (name: string, code: string) =>
    id(`INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [s, name, code]);
  const [maths, art, music, craft] = [await subject('Matematik', 'MA'), await subject('Bild', 'BL'), await subject('Musik', 'MU'), await subject('Slöjd', 'SL')];
  const pupil = async (label: string) => {
    const authId = randomUUID();
    const userId = await id(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, $3, 'Probe', 'STUDENT', $4, true, $5, now()) RETURNING id`,
      [s, `${marker}-egen-narvaro-${label}@example.invalid`, label, authId, oldClass],
    );
    return { id: userId, authId };
  };
  const child = await pupil('Elev');
  const classmate = await pupil('Klasskamrat');
  for (const groupId of [keptGroup, leftGroup]) {
    await owner.query(`INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES ($1, $2, $3)`, [s, groupId, child.id]);
  }

  /** A lesson 08:00–08:45 on the school's clock, on a day of its own so that each is told from the others, and what the answer says of it. */
  const lesson = async (groupId: string, subjectId: string, subjectName: string, offset: number) => {
    const date = await day(offset);
    const lessonId = await id(
      `INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
       VALUES ($1, $2, $3, $4, ($4::date + time '08:00') AT TIME ZONE 'Europe/Stockholm', ($4::date + time '08:45') AT TIME ZONE 'Europe/Stockholm', now()) RETURNING id`,
      [s, subjectId, groupId, date],
    );
    return { id: lessonId, said: { date, start: '08:00', end: '08:45', subject: subjectName } };
  };
  /** A mark saved `hoursAgo`: the answer's order is the order of saving, so each is given its own. */
  const mark = async (lessonId: string, studentId: string, status: string, hoursAgo: number): Promise<void> => {
    await owner.query(
      `INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, note, "recordedAt", "updatedAt")
       VALUES ($1, $2, $3, $4, 'probe: lärarens anteckning', now() - make_interval(hours => $5::int), now())`,
      [s, lessonId, studentId, status, hoursAgo],
    );
  };
  const ofOldClass = await lesson(oldClass, maths, 'Matematik', -10);
  const ofLeftGroup = await lesson(leftGroup, craft, 'Slöjd', -5);
  const ofKeptGroup = await lesson(keptGroup, music, 'Musik', -4);
  const ofNewClass = await lesson(newClass, art, 'Bild', -2);
  await mark(ofOldClass.id, child.id, 'PRESENT', 40);
  await mark(ofLeftGroup.id, child.id, 'LATE', 30);
  await mark(ofKeptGroup.id, child.id, 'EXCUSED', 20);
  await mark(ofOldClass.id, classmate.id, 'ABSENT', 10);

  const service = new StudentAttendanceService(api);
  const as = (who: { id: string; authId: string }): AuthenticatedUser => ({
    schoolId: s,
    channel: 'WEB',
    authId: who.authId,
    userId: who.id,
    role: Role.STUDENT,
  });
  const logged = async (): Promise<number> =>
    (await one<{ n: number }>(`SELECT count(*)::int AS n FROM "PersonalDataAccess" WHERE "schoolId" = $1`, [s])).n;

  try {
    await check('(en1) a pupil gets their own marks and nobody else’s, latest first, and no row is written in the read log', async () => {
      const answer = await service.own(as(child));
      assert.deepEqual(answer, {
        purgedBefore: null,
        records: [
          { status: 'EXCUSED', lesson: ofKeptGroup.said },
          { status: 'LATE', lesson: ofLeftGroup.said },
          { status: 'PRESENT', lesson: ofOldClass.said },
        ],
      });
      assert.deepEqual((await service.own(as(classmate))).records, [{ status: 'ABSENT', lesson: ofOldClass.said }]);
      assert.equal(await logged(), 0);
    });

    await check('(en2) after a change of class and of teaching group, every mark still has its lesson’s day, times and subject', async () => {
      await owner.query(`UPDATE "Users" SET "studentGroupId" = $2 WHERE id = $1`, [child.id, newClass]);
      await owner.query(`DELETE FROM "StudentGroupMembers" WHERE "studentId" = $1 AND "studentGroupId" = $2`, [child.id, leftGroup]);
      await mark(ofNewClass.id, child.id, 'PRESENT', 1);
      assert.deepEqual((await service.own(as(child))).records, [
        { status: 'PRESENT', lesson: ofNewClass.said },
        { status: 'EXCUSED', lesson: ofKeptGroup.said },
        { status: 'LATE', lesson: ofLeftGroup.said },
        { status: 'PRESENT', lesson: ofOldClass.said },
      ]);
    });

    await check('(en3) the school’s purge cutoff comes with the marks', async () => {
      // A run that completed another kind says nothing about attendance.
      await owner.query(
        `INSERT INTO "GallringRuns" ("schoolId", "localDay", status, "startedAt", "finishedAt", cutoffs, complete)
         VALUES ($1, $2, 'DONE', now(), now(), '{"ABSENCE_REPORTS":"2025-01-01"}', '{"ABSENCE_REPORTS":true}')`,
        [s, await day(0)],
      );
      assert.equal((await service.own(as(child))).purgedBefore, null);
      await owner.query(
        `INSERT INTO "GallringRuns" ("schoolId", "localDay", status, "startedAt", "finishedAt", cutoffs, complete)
         VALUES ($1, $2, 'DONE', now(), now(), '{"ATTENDANCE":"2024-08-01"}', '{"ATTENDANCE":true}')`,
        [s, await day(0)],
      );
      assert.equal((await service.own(as(child))).purgedBefore, '2024-08-01');
      assert.equal(await logged(), 0);
    });

    const yearOf = (name: string, from: number, to: number, schoolId = s) =>
      id(
        `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "gradeNumbering", "updatedAt")
         VALUES ($1, $2, (now() AT TIME ZONE 'Europe/Stockholm')::date + $3::int, (now() AT TIME ZONE 'Europe/Stockholm')::date + $4::int, 'NIOARIG', now()) RETURNING id`,
        [schoolId, name, from, to],
      );

    await check('(en4) today’s läsår answers every mark of the pupil’s by months, with what it sums to, and writes no row in the read log', async () => {
      const answer = await service.year(as(child));
      const [from, to] = [await day(-100), await day(0)];
      assert.deepEqual(
        { ...answer, months: answer.months.flatMap((month) => month.days.flatMap((one) => one.lessons.map((each) => [one.date, each.mark, each.subject, each.start, each.cover]))) },
        {
          year: { id: year, name: 'probe egen närvaro', from, to },
          years: [{ id: year, name: 'probe egen närvaro' }],
          purgedBefore: '2024-08-01',
          marked: 4,
          attended: 3,
          // Newest first; a lesson they were at is counted and not listed.
          months: [
            [ofKeptGroup.said.date, 'EXCUSED', 'Musik', '08:00', null],
            [ofLeftGroup.said.date, 'LATE', 'Slöjd', '08:00', null],
          ],
        },
      );
      const sum = (of: (month: (typeof answer.months)[number]) => number) => answer.months.reduce((n, month) => n + of(month), 0);
      assert.deepEqual([sum((m) => m.lessons), sum((m) => m.unreported), sum((m) => m.sums!.excusedMinutes), sum((m) => m.sums!.lateCount)], [4, 0, 45, 1]);
      const mates = await service.year(as(classmate));
      assert.deepEqual([mates.marked, mates.attended, mates.months.length], [1, 0, 1]);
      assert.equal(await logged(), 0);
    });

    await check('(en5) an earlier läsår the pupil was in a class in or has a mark in is offered and answered, and any other is one 404', async () => {
      const earlier = await yearOf('probe förra', -400, -101);
      const notTheirs = await yearOf('probe långt före', -800, -401);
      const coming = await yearOf('probe nästa', 201, 500);
      const elsewhere = (await one<{ id: string }>(`SELECT id FROM "AcademicYears" WHERE "schoolId" <> $1 ORDER BY id LIMIT 1`, [s])).id;
      const earlierClass = await id(
        `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "updatedAt") VALUES ($1, $2, '6A', 'CLASS', now()) RETURNING id`,
        [s, earlier],
      );
      // The class history is the database's to write, as classes change; here it is laid as it would have stood.
      await owner.query(`SELECT set_config('session_replication_role', 'replica', false)`);
      for (const [theYear, theClass] of [[earlier, earlierClass], [coming, null]] as const) {
        await owner.query(
          `INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "validFrom", "validTo")
           SELECT $1, $2, y.id, $4, y."startDate", y."endDate" FROM "AcademicYears" y WHERE y.id = $3`,
          [s, child.id, theYear, theClass],
        );
      }
      await owner.query(`SELECT set_config('session_replication_role', 'origin', false)`);
      const then = await lesson(earlierClass, maths, 'Matematik', -150);
      await mark(then.id, child.id, 'ABSENT', 3000);

      assert.deepEqual((await service.year(as(child))).years, [
        { id: year, name: 'probe egen närvaro' },
        { id: earlier, name: 'probe förra' },
      ]);
      const answer = await service.year(as(child), earlier);
      assert.deepEqual(
        [answer.year, answer.marked, answer.attended, answer.months.map((month) => month.sums!.unexcusedMinutes)],
        [{ id: earlier, name: 'probe förra', from: await day(-400), to: await day(-101) }, 1, 0, [45]],
      );
      for (const other of [notTheirs, coming, elsewhere, randomUUID()]) {
        await assert.rejects(service.year(as(child), other), (error: unknown) => error instanceof NotFoundException);
      }
      // The classmate was not in a class that läsår: it is not theirs to ask for, until they have a mark in it.
      await assert.rejects(service.year(as(classmate), earlier), (error: unknown) => error instanceof NotFoundException);
      await mark(then.id, classmate.id, 'PRESENT', 3000);
      const mates = await service.year(as(classmate), earlier);
      assert.deepEqual([mates.years.map((each) => each.id), mates.year?.id, mates.marked, mates.attended], [[year, earlier], earlier, 1, 1]);
      assert.equal(await logged(), 0);
    });
  } finally {
    await sweepOwnAttendanceSchool(owner, marker);
  }
}
