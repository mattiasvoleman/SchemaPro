/**
 * The adapter probe's checks for Elevens lektion för dagen (20270122091000),
 * through the real services on the API's role and real Postgres as CI runs it.
 * In a school of its own (slug <marker>-flytt), swept whole before and after:
 *
 *   lm-a  who may move a pupil and to where: a teacher of the lesson, the
 *         pupil's mentor and an administrator with Drift may, a colleague who
 *         teaches neither and a läsare may not (403, the database's door and
 *         the gateway answer the same); a lesson that does not overlap, a
 *         cancelled one and one an activity has replaced are refused with a
 *         named reason (409), and so is a lesson where the pupil already has
 *         another; a target room over capacity is a warning, not a refusal;
 *   lm-b  the move itself: the pupil's mark on the lesson they left is set
 *         aside (UNKNOWN) and kept, the roster of the source lacks them and
 *         the target's has them, a register save names the pupil on the
 *         source as moved away and writes nothing for them, and a move back
 *         to where they started is the undo;
 *   lm-c  a mark on the lesson they were moved to stops Ångra (409), and
 *         when it is taken away Ångra puts the set-aside mark back;
 *   lm-d  the family follows: the guardian's week has the target lesson,
 *         marked as moved here, and not the source; the pupil's own read of
 *         their lessons names the target; the calendar feed's function gives
 *         the same; the pupil's guardian is told only when the school said so;
 *   lm-e  a lesson that is cancelled takes the move with it (the arrival with
 *         it), and a deleted move takes its arrival;
 *   lm-g  the delivered time's audience statement (audienceStatement) names the
 *         pupils moved off a lesson as a column of the row, and not otherwise;
 *   lm-f  a move and a register save of the same pupil's lesson, started
 *         together eight times, always meet in one order: the move stands and
 *         the pupil's mark on the source is never anything but UNKNOWN or
 *         absent, whichever was first;
 *   lm-h  a lesson that ended this morning is still today's: the teacher of
 *         the target alone cannot move a pupil off it (409, and the door says
 *         LM416 itself when asked past the gateway), the colleague's mark
 *         stands with its author, and a move made while the source ran is not
 *         the target teacher's to undo once the source has ended (the review of
 *         #281, MEDEL-1); the source's teacher and an administrator can, and the
 *         mark comes back with its author and time (round 2, MEDEL-1);
 *   lm-i  a pupil moved here, then named by the lesson (the arrival becomes the
 *         lesson's own row) and moved on, stands on one lesson: the move on goes
 *         from the lesson that names them, and the first move stays (g551 L-4);
 *   lm-j  the same when the lesson takes the arrival over while the move on
 *         waits for the lessons' lock: LESSON_MOVE_CHANGED, nothing written;
 *   lm-k  the moves of a pupil are a path: Ångra of the first move while the pupil
 *         has been moved on from the lesson it put them on is refused (it left
 *         them on the lesson they started on and on the one they were sent to),
 *         and the last move is Ångra'd first (g562);
 *   lm-l  a move does not go to a lesson the pupil was moved off (it left them on
 *         no lesson at all), nor from one they were moved off (g562);
 *   lm-o  a mark on a lesson that has named the pupil since they were moved there does not hold Ångra of that move: they stay on the lesson, and so does the mark (g562 L-1);
 *   lm-p  the gateway reads such a lesson as the door does: it is where the move on starts, the teacher of the first source alone is refused, the pupil is not marked as arrived,
 *         and the lessons they were moved off are refused in the list by name (g562 L-2, L-3);
 *   lm-q  a lesson that is over and has named the pupil is still where the move that put them there is corrected from, by those who may save its register and only while it
 *         holds no mark of theirs: no register is written by the correction (g562 L-4);
 *   lm-r  the door itself, past the gateway's own refusals, closes a lesson that is over to a new move for everybody the move that put the pupil there did not reach, and for the teacher
 *         of the target alone; a mark of the pupil's on it holds the correction, a set-aside one (UNKNOWN) and another pupil's do not (g627: what lm-q's refusals hide, since the
 *         gateway answers them from its own clock);
 *   lm-s  Ångra of a move onto a lesson is held by the pupil's own mark of a kind that says something there, not by a set-aside one (UNKNOWN) or another pupil's (g627: the guard
 *         lm-o changed, the half of it lm-c and lm-o do not reach);
 *   lm-t  a mark does not hold Ångra either when they stay on the lesson through their class (it joined the lesson, or a teaching group of theirs did) while the row is still the move's: Ångra goes
 *         through, and the mark stays (g562 L-1, the edge);
 *   lm-u  a mark that has been cleared (UNKNOWN, which is how "Rensa markering" saves it) is no mark on the lesson they were moved to: Ångra goes through, also when the pupil
 *         leaves it (g628: the clause `status <> 'UNKNOWN'` of the refusal was not held by any check);
 *   lm-n  one pupil's move does not stop another's: a lesson a pupil was moved off is
 *         open to the others, and a move away from a lesson does not hold Ångra of
 *         another pupil's move onto it (g562).
 *
 * Imported by prisma-adapter-probe.ts, which hands in its `check`.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException, HttpException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { Client } from 'pg';
import { AttendanceService } from '../../src/attendance/attendance.service';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import type { PrismaService } from '../../src/database/prisma.service';
import { sqlStateOf } from '../../src/cover/cover-errors';
import { FamilyScheduleService } from '../../src/family/family-schedule.service';
import { LessonMovesService } from '../../src/lesson-moves/lesson-moves.service';
import { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { audienceStatement } from '../../src/timplan/timplan-delivered.sql';
import type { RealtimeService } from '../../src/realtime/realtime.service';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

export function lessonMovesSlug(marker: string): string {
  return `${marker}-flytt`;
}

export async function sweepLessonMovesSchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [lessonMovesSlug(marker)]);
}

/** The code a coded 4xx of the gateway carries. */
const codeOf = (error: unknown): string | undefined => {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === 'object' && body !== null ? (body as { code?: string }).code : undefined;
};
const refusedWith = (status: 403 | 409, code: string) => (error: unknown) => {
  assert.ok(error instanceof (status === 403 ? ForbiddenException : ConflictException), `not a ${status}: ${String(error)}`);
  assert.equal(codeOf(error), code);
  return true;
};

export async function lessonMoveChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  await sweepLessonMovesSchool(owner, marker);
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const today = (await one<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date)::text AS d`)).d;
  // The dashboard's window starts at midnight UTC of a day; a mark made just after midnight in Stockholm was made the
  // evening before in UTC, so the window starts the day before.
  const sinceDay = (await one<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date - 1)::text AS d`)).d;

  const s = (
    await one<{ id: string }>(
      `INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`,
      [`${marker} flytt`, lessonMovesSlug(marker)],
    )
  ).id;
  try {
    const year = await one<{ id: string }>(
      `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
       VALUES ($1, 'probe flytt', $2::date - 30, $2::date + 300, true, 'NIOARIG', now()) RETURNING id`,
      [s, today],
    );
    const group = async (name: string, kind = 'CLASS') =>
      (
        await one<{ id: string }>(
          `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "updatedAt") VALUES ($1, $2, $3, $4, now()) RETURNING id`,
          [s, year.id, name, kind],
        )
      ).id;
    const k7a = await group('FL7A');
    const k7b = await group('FL7B');
    const spec = await group('FL Spec', 'TEACHING_GROUP');
    const subject = async (name: string, code: string) =>
      (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [s, name, code])).id;
    const sv = await subject('Svenska', 'FLSV');
    const en = await subject('Engelska', 'FLEN');
    const ma = await subject('Matte', 'FLMA');
    const room = (await one<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, capacity, "updatedAt") VALUES ($1, 'Sal 1', 1, now()) RETURNING id`, [s])).id;

    const person = async (role: string, label: string, groupId: string | null = null, adminProfile: string | null = null): Promise<AuthenticatedUser> => {
      const authId = randomUUID();
      const row = await one<{ id: string }>(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "adminProfile", "updatedAt")
         VALUES ($1, $2, $3, 'Probe', $4, $5, true, $6, $7::"AdminProfile", now()) RETURNING id`,
        [s, `${marker}-flytt-${label}@example.invalid`, label, role, authId, groupId, adminProfile],
      );
      return {
        authId,
        role: role as Role,
        userId: row.id,
        schoolId: s,
        channel: 'WEB',
        ...(role === 'SCHOOL_ADMIN' ? { adminProfile: adminProfile as never, hrRead: false } : {}),
      };
    };
    const admin = await person('SCHOOL_ADMIN', 'Admin', null, 'FULL');
    const reader = await person('SCHOOL_ADMIN', 'Läsare', null, 'LASARE');
    const anna = await person('TEACHER', 'Anna');
    const bertil = await person('TEACHER', 'Bertil');
    const cecilia = await person('TEACHER', 'Cecilia');
    const dag = await person('TEACHER', 'Dag');
    const erik = await person('TEACHER', 'Erik');
    const p1 = await person('STUDENT', 'Alva', k7a);
    const p2 = await person('STUDENT', 'Bo', k7a);
    const p3 = await person('STUDENT', 'Cia', k7b);
    const guardian = await person('GUARDIAN', 'Sara');
    await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [s, guardian.userId, p1.userId]);
    await owner.query(`INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES ($1, $2, $3)`, [s, spec, p2.userId]);
    // Cecilia mentors 7A; she teaches nothing that day.
    await owner.query(
      `INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt")
       VALUES ($1, $2, $3, 'MENTORSKAP', 'Mentor 7A', 60, $4, now())`,
      [s, cecilia.userId, year.id, k7a],
    );

    // Next week's Monday, after the pupils' class history begins (today, when they were made).
    const monday = (await one<{ d: string }>(`SELECT (date_trunc('week', $1::date + 7))::date::text AS d`, [today])).d;
    const lesson = async (groupId: string, subjectId: string, from: string, to: string, extra: { status?: string; cause?: string; roomId?: string } = {}) =>
      (
        await one<{ id: string }>(
          `INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", status, "cancelCause", "updatedAt")
           VALUES ($1, $2, $3, $4, $5::date, ($5::date + $6::time) AT TIME ZONE 'Europe/Stockholm', ($5::date + $7::time) AT TIME ZONE 'Europe/Stockholm',
                   $8::"LessonStatus", $9::"LessonCancelCause", now()) RETURNING id`,
          [s, subjectId, groupId, extra.roomId ?? null, monday, from, to, extra.status ?? 'SCHEDULED', extra.cause ?? null],
        )
      ).id;
    const S = await lesson(k7a, sv, '08:00', '08:45');
    const E = await lesson(k7b, en, '08:00', '08:45', { roomId: room });
    const N = await lesson(k7b, ma, '09:00', '09:45');
    const X = await lesson(k7b, ma, '08:15', '09:00', { status: 'CANCELLED', cause: 'MANUAL' });
    const V = await lesson(k7b, en, '08:15', '09:00', { status: 'CANCELLED', cause: 'EVENT' });
    const T = await lesson(spec, ma, '08:30', '09:15');
    const teach = async (lessonId: string, teacher: AuthenticatedUser) =>
      owner.query(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, 'LEAD')`, [s, lessonId, teacher.userId]);
    await teach(S, anna);
    await teach(E, bertil);
    await teach(T, dag);
    void N;

    const realtime = { notifyLessonsChanged: async () => undefined } as unknown as RealtimeService;
    const notifications = new NotificationsService(api, new NotificationDeliveryService(api));
    const moves = new LessonMovesService(api, realtime, notifications);
    const attendance = new AttendanceService(api, notifications);
    const markOf = async (lessonId: string, pupil: AuthenticatedUser) =>
      (await owner.query<{ status: string }>(`SELECT status::text FROM "AttendanceRecords" WHERE "calendarLessonId" = $1 AND "studentId" = $2`, [lessonId, pupil.userId])).rows[0]?.status ?? null;
    const moveRows = async () =>
      (await owner.query<{ id: string; fromLessonId: string; toLessonId: string; studentId: string; movedById: string | null; displacedMark: unknown }>(
        `SELECT id, "fromLessonId", "toLessonId", "studentId", "movedById", "displacedMark" FROM "LessonPupilMoves" WHERE "schoolId" = $1 ORDER BY "createdAt"`,
        [s],
      )).rows;
    const rosterOf = async (lessonId: string, as: AuthenticatedUser) => (await attendance.lessonRoster(lessonId, as)).students.map((row) => row.id).sort();

    await check('(lm-a) a teacher of the lesson, the mentor and Drift may move; a colleague and a läsare may not; the parallel rules refuse by name; a full room is a warning', async () => {
      const c1 = await moves.candidates(S, p1.userId!, anna);
      const byId = new Map(c1.candidates.map((row) => [row.id, row]));
      assert.ok(!byId.has(N), 'a lesson that does not overlap is offered');
      assert.equal(byId.get(E)?.refusal, null);
      assert.deepEqual(byId.get(E)?.warnings.map((w) => w.code), ['TARGET_ROOM_OVER_CAPACITY']);
      assert.equal(byId.get(X)?.refusal?.code, 'LESSON_MOVE_LESSON_NOT_HELD');
      assert.equal(byId.get(V)?.refusal?.code, 'LESSON_MOVE_REPLACED_BY_ACTIVITY');
      assert.equal(byId.get(T)?.refusal, null);
      // Bo is on Spec's lesson that overlaps Engelska: not a lesson to go to, and Spec's own is where they are.
      const c2 = await moves.candidates(S, p2.userId!, anna);
      const byId2 = new Map(c2.candidates.map((row) => [row.id, row]));
      assert.equal(byId2.get(E)?.refusal?.code, 'LESSON_MOVE_PUPIL_DOUBLE_BOOKED');
      assert.equal(byId2.get(T)?.refusal?.code, 'LESSON_MOVE_ALREADY_ON_TARGET');

      await assert.rejects(moves.move(p1.userId!, S, N, anna), refusedWith(409, 'LESSON_MOVE_NOT_PARALLEL'));
      await assert.rejects(moves.move(p1.userId!, S, X, anna), refusedWith(409, 'LESSON_MOVE_LESSON_NOT_HELD'));
      await assert.rejects(moves.move(p1.userId!, S, V, anna), refusedWith(409, 'LESSON_MOVE_REPLACED_BY_ACTIVITY'));
      await assert.rejects(moves.move(p2.userId!, S, E, anna), refusedWith(409, 'LESSON_MOVE_PUPIL_DOUBLE_BOOKED'));
      await assert.rejects(moves.move(p1.userId!, S, E, erik), refusedWith(403, 'LESSON_MOVE_NOT_ALLOWED'));
      await assert.rejects(moves.move(p1.userId!, S, E, reader), refusedWith(403, 'LESSON_MOVE_NOT_ALLOWED'));
      assert.deepEqual(await moveRows(), []);

      // The mentor moves their mentee, without teaching either lesson; the administrator with Drift moves another.
      const byMentor = await moves.move(p2.userId!, S, T, cecilia).catch((error) => error);
      assert.ok(byMentor instanceof Error, 'Bo is already on Spec’s lesson; a move there is refused');
      const asMentor = await moves.move(p1.userId!, S, T, cecilia);
      assert.equal(asMentor.moved, true);
      assert.ok(asMentor.moveId);
      await moves.undo(asMentor.moveId!, cecilia);
      const asAdmin = await moves.move(p1.userId!, S, T, admin);
      assert.equal(asAdmin.moved, true);
      await moves.undo(asAdmin.moveId!, admin);
      assert.deepEqual(await moveRows(), []);
    });

    await check('(lm-b) the move sets the mark aside, the registers follow, a register save names the pupil as moved away, a move back is the undo', async () => {
      await owner.query(
        `INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "recordedAt", "updatedAt") VALUES ($1, $2, $3, 'PRESENT', now(), now())`,
        [s, S, p1.userId],
      );
      const result = await moves.move(p1.userId!, S, E, anna);
      assert.equal(result.moved, true);
      assert.deepEqual(result.warnings.map((w) => w.code), ['TARGET_ROOM_OVER_CAPACITY']);
      const rows = await moveRows();
      assert.equal(rows.length, 1);
      assert.deepEqual([rows[0]!.studentId, rows[0]!.fromLessonId, rows[0]!.toLessonId, rows[0]!.movedById], [p1.userId, S, E, anna.userId]);
      assert.ok(rows[0]!.displacedMark, 'the set-aside mark is kept');
      assert.equal(await markOf(S, p1), 'UNKNOWN');
      const arrival = await one<{ moveId: string }>(`SELECT "moveId" FROM "CalendarLessonStudents" WHERE "calendarLessonId" = $1 AND "studentId" = $2`, [E, p1.userId]);
      assert.equal(arrival.moveId, rows[0]!.id);

      // The set-aside mark is a mark for nobody in the figures a principal reads (the review of #281, MEDEL-4): the
      // dashboard's attendance and the class report count the pupil's mark once, and here not at all, since it is UNKNOWN.
      assert.deepEqual(await attendance.summary(sinceDay, admin), { recorded: 0, present: 0 }, 'the dashboard counts the set-aside mark');
      assert.deepEqual((await attendance.groupRecords(k7a, monday, monday, admin)).records, [], 'the class report lists the set-aside mark');

      assert.deepEqual(await rosterOf(S, anna), [p2.userId].sort());
      assert.deepEqual(await rosterOf(E, bertil), [p1.userId, p3.userId].sort());

      // Anna's register, saved from a page opened before the move, still names Alva: dropped and counted, nothing written for her.
      const saved = await attendance.reportAttendance(
        {
          calendarLessonId: S,
          records: [
            { studentId: p1.userId!, status: 'ABSENT' },
            { studentId: p2.userId!, status: 'PRESENT' },
          ],
        } as never,
        anna,
      );
      assert.equal(saved.movedAway, 1);
      assert.equal(await markOf(S, p1), 'UNKNOWN');
      assert.equal(await markOf(S, p2), 'PRESENT');

      // Sending the pupil on from the lesson they were moved to keeps where they started; sending them back undoes.
      const back = await moves.move(p1.userId!, E, S, anna);
      assert.equal(back.moved, false);
      assert.deepEqual(await moveRows(), []);
      assert.equal(await markOf(S, p1), 'PRESENT', 'the set-aside mark is back');
      assert.deepEqual(await rosterOf(S, anna), [p1.userId, p2.userId].sort());
      // Alva's mark is back, and Bo's was saved above: two marks, both present.
      assert.deepEqual(await attendance.summary(sinceDay, admin), { recorded: 2, present: 2 }, 'the dashboard misses the mark that is back');
      assert.deepEqual(
        (await attendance.groupRecords(k7a, monday, monday, admin)).records.map((row) => [row.studentId, row.status]).sort(),
        [[p1.userId, 'PRESENT'], [p2.userId, 'PRESENT']].sort(),
      );
    });

    await check('(lm-c) a mark on the lesson they were moved to stops Ångra; taken away, Ångra puts the set-aside mark back', async () => {
      const moved = await moves.move(p1.userId!, S, E, anna);
      assert.equal(await markOf(S, p1), 'UNKNOWN');
      await attendance.reportAttendance({ calendarLessonId: E, records: [{ studentId: p1.userId!, status: 'LATE' }] } as never, bertil);
      assert.equal(await markOf(E, p1), 'LATE');
      await assert.rejects(moves.undo(moved.moveId!, anna), refusedWith(409, 'LESSON_MOVE_HAS_ATTENDANCE'));
      assert.equal((await moveRows()).length, 1);
      await owner.query(`DELETE FROM "AttendanceRecords" WHERE "calendarLessonId" = $1 AND "studentId" = $2`, [E, p1.userId]);
      await moves.undo(moved.moveId!, anna);
      assert.deepEqual(await moveRows(), []);
      assert.equal(await markOf(S, p1), 'PRESENT');
    });

    await check('(lm-d) the guardian’s week and the pupil’s own read follow the move; the calendar feed too; the guardian is told only when the school said so', async () => {
      const family = new FamilyScheduleService(api);
      const noticeCount = async (userId: string) =>
        (await one<{ n: number }>(`SELECT count(*)::int AS n FROM "Notifications" WHERE "userId" = $1 AND "type"::text = 'LESSON_PUPIL_MOVED'`, [userId])).n;
      const [guardianBefore, bertilBefore, annaBefore] = [await noticeCount(guardian.userId!), await noticeCount(bertil.userId!), await noticeCount(anna.userId!)];
      const moved = await moves.move(p1.userId!, S, E, anna);
      const week = await family.week({ studentId: p1.userId!, week: monday }, guardian);
      const byId = new Map(week.lessons.map((entry) => [entry.id, entry]));
      assert.ok(byId.has(E), 'the lesson the child was moved to is not in their week');
      assert.equal(byId.get(E)?.movedHere, true);
      assert.ok(!byId.has(S), 'the lesson the child left is in their week');
      assert.ok(!JSON.stringify(week).includes(admin.userId!) && !JSON.stringify(week).includes('Anna'), 'the family read who moved the child');

      const own = await api.withRls(p1, (tx) =>
        (tx as unknown as PrismaClient).calendarLessonStudent.findMany({ where: { studentId: p1.userId! }, select: { calendarLessonId: true } }),
      );
      assert.deepEqual(own.map((row) => row.calendarLessonId), [E]);
      const readOwnMove = await api.withRls(p1, (tx) => (tx as unknown as PrismaClient).lessonPupilMove.findMany({ select: { toLessonId: true } }));
      assert.deepEqual(readOwnMove.map((row) => row.toLessonId), [E]);
      const othersMove = await api.withRls(p3, (tx) => (tx as unknown as PrismaClient).lessonPupilMove.findMany({ select: { toLessonId: true } }));
      assert.deepEqual(othersMove, [], 'a classmate reads another pupil’s move');

      const feed = (await one<{ lessons: Array<{ id: string }> }>(
        `SELECT app.calendar_feed_pupil_lessons($1::uuid, $2::uuid, $3::date, $3::date, 'Europe/Stockholm', 'NONE'::"TeacherDisplay") AS lessons`,
        [s, p1.userId, monday],
      )).lessons;
      const feedIds = JSON.stringify(feed);
      assert.ok(feedIds.includes(E) && !feedIds.includes(S), 'the feed names the lesson the child left or misses the one they went to');

      // Off until the school says so: the guardian has no notice; the teacher of the other lesson has one.
      assert.equal(await noticeCount(guardian.userId!), guardianBefore, 'the guardian was told with the school’s choice off');
      assert.equal(await noticeCount(bertil.userId!), bertilBefore + 1);
      assert.equal(await noticeCount(anna.userId!), annaBefore, 'the one who moved the pupil is told too');
      await moves.undo(moved.moveId!, anna);
      await owner.query(
        `INSERT INTO "SchoolDaySettings" ("schoolId", "guardianNoticeOnMove", "updatedAt") VALUES ($1, true, now())
         ON CONFLICT ("schoolId") DO UPDATE SET "guardianNoticeOnMove" = true, "updatedAt" = now()`,
        [s],
      );
      const again = await moves.move(p1.userId!, S, E, anna);
      assert.equal(await noticeCount(guardian.userId!), guardianBefore + 1);
      const meta = JSON.stringify((await one<{ meta: unknown }>(`SELECT meta FROM "Notifications" WHERE "userId" = $1 AND "type"::text = 'LESSON_PUPIL_MOVED' ORDER BY "createdAt" DESC LIMIT 1`, [guardian.userId])).meta);
      assert.ok(!meta.includes('Alva') && !meta.includes('Anna'), 'the guardian’s notice names the pupil or the mover');
      await moves.undo(again.moveId!, anna);
      await owner.query(`UPDATE "SchoolDaySettings" SET "guardianNoticeOnMove" = false WHERE "schoolId" = $1`, [s]);
    });

    await check('(lm-e) a lesson that is cancelled takes the move with it, and a deleted move takes the arrival', async () => {
      await moves.move(p1.userId!, S, E, anna);
      assert.equal((await moveRows()).length, 1);
      await owner.query(`UPDATE "CalendarLessons" SET status = 'CANCELLED', "cancelCause" = 'MANUAL', "updatedAt" = now() WHERE id = $1`, [E]);
      assert.deepEqual(await moveRows(), []);
      assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM "CalendarLessonStudents" WHERE "calendarLessonId" = $1`, [E])).n, 0);
      assert.deepEqual(await rosterOf(S, anna), [p1.userId, p2.userId].sort());
      await owner.query(`UPDATE "CalendarLessons" SET status = 'SCHEDULED', "cancelCause" = NULL, "updatedAt" = now() WHERE id = $1`, [E]);

      await moves.move(p1.userId!, S, E, anna);
      await owner.query(`DELETE FROM "LessonPupilMoves" WHERE "schoolId" = $1`, [s]);
      assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM "CalendarLessonStudents" WHERE "calendarLessonId" = $1`, [E])).n, 0);
      assert.deepEqual(await rosterOf(S, anna), [p1.userId, p2.userId].sort());
    });

    await check('(lm-g) the delivered time’s audience names the pupils moved off a lesson, and a school with no move has none', async () => {
      const window = { schoolId: s, academicYearId: year.id, yearStart: today, yearEnd: monday, asOf: new Date() };
      type Row = { studentGroupId: string; movedOffIds: string[]; lessons: number };
      const read = () => api.withRls(admin, (tx) => (tx as unknown as PrismaClient).$queryRaw<Row[]>(audienceStatement(window)));
      const before = await read();
      assert.ok(before.length > 0, 'the audience has no rows for the days of the probe');
      assert.ok(before.every((row) => row.movedOffIds.length === 0), 'a pupil is moved off before anyone moved');
      const moved = await moves.move(p1.userId!, S, E, anna);
      const during = await read();
      const sevenA = during.filter((row) => row.studentGroupId === k7a && row.movedOffIds.includes(p1.userId!));
      assert.equal(sevenA.reduce((sum, row) => sum + row.lessons, 0), 1, 'the lesson Alva was moved off is not the one row that names her');
      assert.ok(during.filter((row) => row.studentGroupId === k7b).every((row) => row.movedOffIds.length === 0), 'the lesson she went to names her as moved off');
      await moves.undo(moved.moveId!, anna);
      assert.ok((await read()).every((row) => row.movedOffIds.length === 0));
    });

    await check('(lm-h) a lesson that ended this morning is still today’s, and the teacher of the target alone cannot move a pupil off it; Ångra of such a move is refused too', async () => {
      // Two lessons today that overlap and are over: the pupil's (Anna) ended two hours ago, the parallel one (Bertil) an hour ago.
      const now = async (groupId: string, subjectId: string, from: string, to: string) =>
        (
          await one<{ id: string }>(
            `INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
             VALUES ($1, $2, $3, (now() AT TIME ZONE 'Europe/Stockholm')::date, now() + $4::interval, now() + $5::interval, 'SCHEDULED', now()) RETURNING id`,
            [s, subjectId, groupId, from, to],
          )
        ).id;
      const S2 = await now(k7a, sv, '-3 hours', '-2 hours');
      const E2 = await now(k7b, en, '-150 minutes', '-1 hour');
      await teach(S2, anna);
      await teach(E2, bertil);
      const note = 'skolkade enligt Anna';
      await owner.query(
        `INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, note, "recordedAt", "recordedById", "updatedAt")
         VALUES ($1, $2, $3, 'ABSENT', $4, now() - interval '2 hours', $5, now())`,
        [s, S2, p1.userId, note, anna.userId],
      );
      const mark = async () =>
        one<{ status: string; note: string | null; recordedById: string | null }>(
          `SELECT status::text, note, "recordedById" FROM "AttendanceRecords" WHERE "calendarLessonId" = $1 AND "studentId" = $2`,
          [S2, p1.userId],
        );
      const standing = { status: 'ABSENT', note, recordedById: anna.userId };

      // Bertil teaches the target only: Anna's register is not his to change, and a move would have written over it.
      await assert.rejects(moves.move(p1.userId!, S2, E2, bertil), refusedWith(409, 'LESSON_MOVE_LESSON_OVER'));
      assert.deepEqual(await moveRows(), []);
      assert.deepEqual(await mark(), standing, 'the colleague’s mark was written over');
      const candidates = await moves.candidates(S2, p1.userId!, anna);
      assert.ok(candidates.candidates.length > 0 && candidates.candidates.every((row) => row.refusal?.code === 'LESSON_MOVE_LESSON_OVER'), 'the list offers a lesson to a pupil whose lesson is over');

      // Past the gateway, to the door itself: the same refusal, with its own SQLSTATE.
      const door = api.withRls(bertil, (tx) =>
        (tx as unknown as PrismaClient).$queryRaw(Prisma.sql`SELECT app.lesson_pupil_move(${p1.userId}::uuid, ${S2}::uuid, ${E2}::uuid) AS id`),
      );
      await assert.rejects(door, (error: unknown) => sqlStateOf(error) === 'LM416', 'the door let a pupil go off a lesson that is over');
      assert.deepEqual(await moveRows(), []);
      assert.deepEqual(await mark(), standing, 'the colleague’s mark was written over by the door');

      // A move made while the source ran and Ångra after it ended: the register is the source teacher's by then.
      const S3 = await lesson(k7a, sv, '12:00', '12:45');
      const E3 = await lesson(k7b, en, '12:00', '12:45');
      await teach(S3, anna);
      await teach(E3, bertil);
      // Anna's own mark on Alva in S3, which the move sets aside and Ångra must put back with her as its author.
      await owner.query(
        `INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, note, "recordedAt", "recordedById", "updatedAt")
         VALUES ($1, $2, $3, 'ABSENT', 'skolkade enligt Anna', now() - interval '2 hours', $4, now())`,
        [s, S3, p1.userId, anna.userId],
      );
      const made = await moves.move(p1.userId!, S3, E3, bertil);
      assert.equal(made.moved, true);
      const madeForBo = await moves.move(p2.userId!, S3, E3, bertil).catch((error) => error);
      assert.ok(madeForBo && (madeForBo as { moved?: boolean }).moved === true, 'Bo could not be moved to the lesson of 7B');
      await owner.query(
        `UPDATE "CalendarLessons" SET date = (now() AT TIME ZONE 'Europe/Stockholm')::date,
                "startsAt" = CASE id WHEN $1 THEN now() - interval '3 hours' ELSE now() - interval '150 minutes' END,
                "endsAt" = CASE id WHEN $1 THEN now() - interval '2 hours' ELSE now() + interval '30 minutes' END,
                "updatedAt" = now()
          WHERE id IN ($1, $2)`,
        [S3, E3],
      );
      assert.equal((await moveRows()).length, 2, 'the moves fell with the move of the lessons');
      await assert.rejects(moves.undo(made.moveId!, bertil), refusedWith(409, 'LESSON_MOVE_LESSON_OVER'));
      await assert.rejects(moves.move(p1.userId!, E3, S3, bertil), refusedWith(409, 'LESSON_MOVE_LESSON_OVER'));
      assert.equal((await moveRows()).length, 2, 'the moves stand');
      assert.equal(await markOf(S3, p1), 'UNKNOWN', 'the colleague’s mark was written over');

      // The source's teacher undoes it: Alva is back, and her mark with its author and its time, not Anna's of this minute.
      await moves.undo(made.moveId!, anna);
      const back = await one<{ status: string; note: string | null; recordedById: string | null; old: boolean }>(
        `SELECT status::text, note, "recordedById", ("recordedAt" < now() - interval '90 minutes') AS old FROM "AttendanceRecords" WHERE "calendarLessonId" = $1 AND "studentId" = $2`,
        [S3, p1.userId],
      );
      assert.deepEqual(back, { status: 'ABSENT', note: 'skolkade enligt Anna', recordedById: anna.userId, old: true });
      assert.deepEqual((await moveRows()).map((row) => row.studentId), [p2.userId]);
      // A first move off a lesson that is over is for nobody: not Anna, who teaches it, and not the administrator (Alva is on it again).
      await assert.rejects(moves.move(p1.userId!, S3, E3, anna), refusedWith(409, 'LESSON_MOVE_LESSON_OVER'));
      await assert.rejects(moves.move(p1.userId!, S3, E3, admin), refusedWith(409, 'LESSON_MOVE_LESSON_OVER'));
      assert.deepEqual((await moveRows()).map((row) => row.studentId), [p2.userId], 'a first move was made off a lesson that is over');
      // An administrator with Drift undoes the other one by sending Bo back (a move back is Ångra).
      const sentBack = await moves.move(p2.userId!, E3, S3, admin);
      assert.equal(sentBack.moved, false);
      assert.deepEqual(await moveRows(), []);
      assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM "CalendarLessonStudents" WHERE "calendarLessonId" = $1`, [E3])).n, 0, 'an arrival is left on the target');
      await owner.query(`DELETE FROM "CalendarLessons" WHERE id = ANY($1::uuid[])`, [[S2, E2, S3, E3]]);
      assert.deepEqual(await moveRows(), []);
    });

    await check('(lm-f) a move and a register save started together always meet in one order', async () => {
      for (let round = 0; round < 8; round++) {
        await owner.query(`DELETE FROM "AttendanceRecords" WHERE "calendarLessonId" = $1 AND "studentId" = $2`, [S, p1.userId]);
        const [moved, saved] = await Promise.allSettled([
          moves.move(p1.userId!, S, E, anna),
          attendance.reportAttendance({ calendarLessonId: S, records: [{ studentId: p1.userId!, status: 'PRESENT' }] } as never, anna),
        ]);
        assert.equal(moved.status, 'fulfilled', `round ${round}: the move was refused: ${moved.status === 'rejected' ? String(moved.reason) : ''}`);
        assert.equal(saved.status, 'fulfilled', `round ${round}: the save was refused: ${saved.status === 'rejected' ? String(saved.reason) : ''}`);
        assert.equal((await moveRows()).length, 1, `round ${round}: the move does not stand`);
        const mark = await markOf(S, p1);
        assert.ok(mark === null || mark === 'UNKNOWN', `round ${round}: the pupil is moved away and the lesson holds the mark ${mark}`);
        await moves.undo((await moveRows())[0]!.id, anna);
      }
    });

    // Two moves of the same pupil off the same lesson, queued behind a holder of the lesson's row and let go together (g562): the lessons' lock (FOR NO KEY UPDATE) is what makes the second see the first.
    // With a lock that two can hold (FOR SHARE) both pass the check and the second meets the unique key: a unique violation, not a refusal.
    await check('(lm-m) two moves of one pupil off one lesson, started together, are one move and one LESSON_MOVE_EXISTS: the lessons are locked against each other', async () => {
      await owner.query(`DELETE FROM "LessonPupilMoves" WHERE "schoolId" = $1`, [s]);
      await owner.query(`DELETE FROM "CalendarLessonStudents" WHERE "schoolId" = $1 AND "calendarLessonId" = ANY($2::uuid[])`, [s, [S, E, T]]);
      const queued = async (n: number, what: string): Promise<void> => {
        for (let waited = 0; ; waited += 25) {
          const waiting = await one<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`);
          if (waiting.n >= n) return;
          if (waited >= 5000) assert.fail(`${what} never queued behind the lock (${waiting.n} of ${n} waiting)`);
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      };
      await owner.query('BEGIN');
      let first: Promise<unknown> | undefined;
      let second: Promise<unknown> | undefined;
      try {
        await owner.query(`SELECT id FROM "CalendarLessons" WHERE id = $1 FOR UPDATE`, [S]);
        first = moves.move(p1.userId!, S, E, anna).then(() => 'moved', (error: unknown) => error);
        await queued(1, 'the first move');
        second = moves.move(p1.userId!, S, T, admin).then(() => 'moved', (error: unknown) => error);
        await queued(2, 'the second move');
        await owner.query('COMMIT');
      } catch (error) {
        await owner.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
      const outcomes = await Promise.all([first, second]);
      const made = outcomes.filter((outcome) => outcome === 'moved');
      const refused = outcomes.filter((outcome) => outcome !== 'moved');
      assert.equal(made.length, 1, `one of the two moved the pupil: ${JSON.stringify(outcomes.map(String))}`);
      refusedWith(409, 'LESSON_MOVE_EXISTS')(refused[0]);
      assert.equal((await moveRows()).length, 1, 'one move, not two');
      await moves.undo((await moveRows())[0]!.id, admin);
      await owner.query(`DELETE FROM "CalendarLessonStudents" WHERE "schoolId" = $1 AND "studentId" = $2 AND "calendarLessonId" = ANY($3::uuid[])`, [s, p1.userId, [E, T]]);
    });

    // A pupil moved here, then named by the lesson (an edit of who attends: the arrival becomes a copy of the lesson's own, rewriteAudience), then moved on (g551 L-4).
    await check('(lm-i) a pupil moved here, named by the lesson and moved on stands on one lesson: the lesson that names them is a lesson they are moved off', async () => {
      const first = await moves.move(p1.userId!, S, E, anna);
      assert.equal(first.moved, true);
      // What a lesson that begins to name the pupil does to the arrival: the move stays, the row is the lesson's now (moveId NULL).
      await owner.query(`UPDATE "CalendarLessonStudents" SET "moveId" = NULL WHERE "calendarLessonId" = $1 AND "studentId" = $2`, [E, p1.userId]);
      const onward = await moves.move(p1.userId!, E, T, admin);
      assert.equal(onward.moved, true);
      const rows = (
        await owner.query<{ calendarLessonId: string; moveId: string | null }>(
          `SELECT "calendarLessonId", "moveId" FROM "CalendarLessonStudents" WHERE "schoolId" = $1 AND "studentId" = $2 AND "calendarLessonId" = ANY($3::uuid[])`,
          [s, p1.userId, [S, E, T]],
        )
      ).rows;
      const movedOff = new Set((await moveRows()).filter((row) => row.studentId === p1.userId).map((row) => row.fromLessonId));
      const standing = rows.map((row) => row.calendarLessonId).filter((lessonId) => !movedOff.has(lessonId));
      assert.deepEqual(standing, [T], `the pupil stands on ${JSON.stringify(standing)} (the lessons that name them and they are not moved off): ${JSON.stringify({ rows, movedOff: [...movedOff] })}`);
      assert.deepEqual((await moveRows()).map((row) => [row.fromLessonId, row.toLessonId]), [[S, E], [E, T]], 'the first move stays and the second goes on from the lesson that names the pupil');
      // Ångra of the second puts them back on the lesson that names them, and of the first leaves them there: the lesson still names them, and so is the start.
      await moves.undo((await moveRows())[1]!.id, admin);
      assert.deepEqual((await moveRows()).map((row) => [row.fromLessonId, row.toLessonId]), [[S, E]]);
      await moves.undo((await moveRows())[0]!.id, admin);
      assert.deepEqual(await moveRows(), []);
      await owner.query(`DELETE FROM "CalendarLessonStudents" WHERE "schoolId" = $1 AND "studentId" = $2 AND "calendarLessonId" = ANY($3::uuid[])`, [s, p1.userId, [E, T]]);
    });

    // The same, when the lesson takes the arrival over WHILE the move on waits for the lessons' lock (g551 L-4): the door read the move before it waited, and must read it again.
    await check('(lm-j) a lesson that takes the arrival over while the move on waits for the lock answers LESSON_MOVE_CHANGED and leaves the first move and the row as they were', async () => {
      const first = await moves.move(p1.userId!, S, E, anna);
      assert.equal(first.moved, true);
      await owner.query('BEGIN');
      let onward: Promise<unknown> | undefined;
      try {
        // A holder of the target's row (a register save, say): the move on queues behind it, after it has read the move that put the pupil on E. The only backend that can wait
        // for a lock here is the move (the holder is idle in its transaction), and the statement shown for it is the last one parsed, not the one waiting, so it is not asked.
        await owner.query(`SELECT id FROM "CalendarLessons" WHERE id = $1 FOR UPDATE`, [E]);
        onward = moves.move(p1.userId!, E, T, admin).then(
          () => null,
          (error: unknown) => error,
        );
        for (let waited = 0; ; waited += 25) {
          const queued = await one<{ n: number }>(
            `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`,
          );
          if (queued.n > 0) break;
          if (waited >= 5000) {
            const seen = await owner.query(`SELECT pid, state, wait_event_type, wait_event, left(query, 160) AS query FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`);
            assert.fail(`the move on never queued behind the lock: ${JSON.stringify(seen.rows)}`);
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        // The lesson takes the arrival over (rewriteAudience), in the transaction that holds the lock: both are seen when the lock is let go.
        await owner.query(`UPDATE "CalendarLessonStudents" SET "moveId" = NULL WHERE "calendarLessonId" = $1 AND "studentId" = $2`, [E, p1.userId]);
        await owner.query('COMMIT');
      } catch (error) {
        await owner.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
      const outcome = await onward;
      refusedWith(409, 'LESSON_MOVE_CHANGED')(outcome);
      assert.deepEqual((await moveRows()).map((row) => [row.fromLessonId, row.toLessonId]), [[S, E]], 'the first move stands and no second was made');
      const rows = (await owner.query<{ calendarLessonId: string; moveId: string | null }>(
        `SELECT "calendarLessonId", "moveId" FROM "CalendarLessonStudents" WHERE "schoolId" = $1 AND "studentId" = $2 AND "calendarLessonId" = ANY($3::uuid[])`,
        [s, p1.userId, [E, T]],
      )).rows;
      assert.deepEqual(rows, [{ calendarLessonId: E, moveId: null }], 'the lesson keeps its row, and no arrival was made on the lesson the pupil was to go on to');
      await moves.undo((await moveRows())[0]!.id, admin);
      await owner.query(`DELETE FROM "CalendarLessonStudents" WHERE "schoolId" = $1 AND "studentId" = $2 AND "calendarLessonId" = ANY($3::uuid[])`, [s, p1.userId, [E, T]]);
    });

    // The moves of a pupil are a path (g562): moved here, named by the lesson, moved on. Ångra of the FIRST move while the second stands left the pupil on the lesson they started on
    // and on the one they were sent to; the last move is Ångra'd first.
    const standingOn = async (lessons: string[]): Promise<string[]> => {
      const rows = (await owner.query<{ calendarLessonId: string }>(
        `SELECT "calendarLessonId" FROM "CalendarLessonStudents" WHERE "schoolId" = $1 AND "studentId" = $2 AND "calendarLessonId" = ANY($3::uuid[])`,
        [s, p1.userId, lessons],
      )).rows.map((row) => row.calendarLessonId);
      const movedOff = new Set((await moveRows()).filter((row) => row.studentId === p1.userId).map((row) => row.fromLessonId));
      // Their own lesson counts as a row only while nobody moved them off it.
      return [...new Set([...(lessons.includes(S) ? [S] : []), ...rows])].filter((lessonId) => !movedOff.has(lessonId));
    };
    await check('(lm-k) a move the pupil has been moved on from is not Ångra\'d from under the move on: the last move first', async () => {
      // Whatever an earlier check left, so that this one fails for its own reason.
      await owner.query(`DELETE FROM "LessonPupilMoves" WHERE "schoolId" = $1`, [s]);
      await owner.query(`DELETE FROM "CalendarLessonStudents" WHERE "schoolId" = $1 AND "calendarLessonId" = ANY($2::uuid[])`, [s, [S, E, T]]);
      const first = await moves.move(p1.userId!, S, E, anna);
      assert.equal(first.moved, true);
      await owner.query(`UPDATE "CalendarLessonStudents" SET "moveId" = NULL WHERE "calendarLessonId" = $1 AND "studentId" = $2`, [E, p1.userId]);
      await moves.move(p1.userId!, E, T, admin);
      const before = (await moveRows()).map((row) => [row.fromLessonId, row.toLessonId]);
      assert.deepEqual(before, [[S, E], [E, T]]);
      // The first while the second stands: the pupil would stand on S (theirs again) and on T (sent there).
      await assert.rejects(moves.undo((await moveRows())[0]!.id, admin), refusedWith(409, 'LESSON_MOVE_EXISTS'));
      assert.deepEqual((await moveRows()).map((row) => [row.fromLessonId, row.toLessonId]), before, 'nothing was taken away');
      assert.deepEqual(await standingOn([S, E, T]), [T], 'the pupil stands on the one lesson they were sent to');
      // The last one, then the first.
      await moves.undo((await moveRows())[1]!.id, admin);
      assert.deepEqual(await standingOn([S, E, T]), [E]);
      await moves.undo((await moveRows())[0]!.id, admin);
      assert.deepEqual(await moveRows(), []);
      await owner.query(`DELETE FROM "CalendarLessonStudents" WHERE "schoolId" = $1 AND "studentId" = $2 AND "calendarLessonId" = ANY($3::uuid[])`, [s, p1.userId, [E, T]]);
      // The lesson stopped naming the pupil before the first is Ångra'd: the row is the move's again, and the move on stands from it: the same refusal.
      const again = await moves.move(p1.userId!, S, E, anna);
      assert.equal(again.moved, true);
      await owner.query(`UPDATE "CalendarLessonStudents" SET "moveId" = NULL WHERE "calendarLessonId" = $1 AND "studentId" = $2`, [E, p1.userId]);
      await moves.move(p1.userId!, E, T, admin);
      await owner.query(`UPDATE "CalendarLessonStudents" n SET "moveId" = m."id" FROM "LessonPupilMoves" m WHERE n."calendarLessonId" = $1 AND n."studentId" = $2 AND m."toLessonId" = n."calendarLessonId" AND m."studentId" = n."studentId"`, [E, p1.userId]);
      await assert.rejects(moves.undo((await moveRows())[0]!.id, admin), refusedWith(409, 'LESSON_MOVE_EXISTS'));
      // ... and a move from E, which the pupil was moved off, is refused too (they were not there to be moved).
      await assert.rejects(moves.move(p1.userId!, E, S, admin), refusedWith(409, 'LESSON_MOVE_EXISTS'));
      assert.deepEqual((await moveRows()).map((row) => [row.fromLessonId, row.toLessonId]), [[S, E], [E, T]]);
      await moves.undo((await moveRows())[1]!.id, admin);
      await moves.undo((await moveRows())[0]!.id, admin);
      assert.deepEqual(await moveRows(), []);
      await owner.query(`DELETE FROM "CalendarLessonStudents" WHERE "schoolId" = $1 AND "studentId" = $2 AND "calendarLessonId" = ANY($3::uuid[])`, [s, p1.userId, [E, T]]);
    });

    await check('(lm-l) a pupil is not moved back onto a lesson they were moved off: Ångra is the way back', async () => {
      // Whatever an earlier check left, so that this one fails for its own reason.
      await owner.query(`DELETE FROM "LessonPupilMoves" WHERE "schoolId" = $1`, [s]);
      await owner.query(`DELETE FROM "CalendarLessonStudents" WHERE "schoolId" = $1 AND "calendarLessonId" = ANY($2::uuid[])`, [s, [S, E, T]]);
      await moves.move(p1.userId!, S, E, anna);
      await owner.query(`UPDATE "CalendarLessonStudents" SET "moveId" = NULL WHERE "calendarLessonId" = $1 AND "studentId" = $2`, [E, p1.userId]);
      await moves.move(p1.userId!, E, T, admin);
      const before = (await moveRows()).map((row) => [row.fromLessonId, row.toLessonId]);
      // From the lesson they were sent to, onto the one they started on: moved off S and onto S, on no lesson at all.
      await assert.rejects(moves.move(p1.userId!, T, S, admin), refusedWith(409, 'LESSON_MOVE_EXISTS'));
      assert.deepEqual((await moveRows()).map((row) => [row.fromLessonId, row.toLessonId]), before);
      assert.deepEqual(await standingOn([S, E, T]), [T]);
      await moves.undo((await moveRows())[1]!.id, admin);
      // Back on the lesson that names them: onto S is refused (the gateway calls it back to the start, the door has no move to undo from the lesson that took the arrival over).
      await assert.rejects(moves.move(p1.userId!, E, S, admin), refusedWith(409, 'LESSON_MOVE_EXISTS'));
      assert.deepEqual((await moveRows()).map((row) => [row.fromLessonId, row.toLessonId]), [[S, E]]);
      assert.deepEqual(await standingOn([S, E, T]), [E]);
      await moves.undo((await moveRows())[0]!.id, admin);
      await owner.query(`DELETE FROM "CalendarLessonStudents" WHERE "schoolId" = $1 AND "studentId" = $2 AND "calendarLessonId" = ANY($3::uuid[])`, [s, p1.userId, [E, T]]);
    });

    const clearP1 = async (lessons: string[]) => {
      await owner.query(`DELETE FROM "LessonPupilMoves" WHERE "schoolId" = $1`, [s]);
      await owner.query(`DELETE FROM "CalendarLessonStudents" WHERE "schoolId" = $1 AND "calendarLessonId" = ANY($2::uuid[])`, [s, lessons]);
      await owner.query(`DELETE FROM "AttendanceRecords" WHERE "schoolId" = $1 AND "calendarLessonId" = ANY($2::uuid[])`, [s, [S, ...lessons]]);
    };
    // What a lesson that begins to name the pupil does to the arrival (rewriteAudience): the row is the lesson's own from then on.
    const named = (lessonId: string) => owner.query(`UPDATE "CalendarLessonStudents" SET "moveId" = NULL WHERE "calendarLessonId" = $1 AND "studentId" = $2`, [lessonId, p1.userId]);
    const mark = (lessonId: string, by: AuthenticatedUser, status = 'PRESENT') =>
      owner.query(
        `INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "recordedAt", "recordedById", "updatedAt") VALUES ($1, $2, $3, $4::"AttendanceStatus", now(), $5, now())`,
        [s, lessonId, p1.userId, status, by.userId],
      );

    await check('(lm-o) a mark on a lesson that has named the pupil since does not hold Ångra of the move that put them there: they stay on it, and the mark stays', async () => {
      await clearP1([E, T]);
      const first = await moves.move(p1.userId!, S, E, anna);
      await named(E);
      await mark(E, bertil);
      await moves.undo(first.moveId!, admin);
      assert.deepEqual(await moveRows(), []);
      assert.equal(await markOf(E, p1), 'PRESENT', 'the mark of a lesson the pupil stays on stands');
      assert.ok((await standingOn([S, E, T])).includes(E));
      // The same mark does hold it while the row is the move's: the pupil would leave it behind.
      await clearP1([E, T]);
      const again = await moves.move(p1.userId!, S, E, anna);
      await mark(E, bertil);
      await assert.rejects(moves.undo(again.moveId!, admin), refusedWith(409, 'LESSON_MOVE_HAS_ATTENDANCE'));
      await clearP1([E, T]);
    });

    await check('(lm-p) the gateway reads a lesson that has taken the arrival over as the door does: the move on starts there, and the lesson the pupil was moved off is refused by name', async () => {
      await clearP1([E, T]);
      await moves.move(p1.userId!, S, E, anna);
      await named(E);
      assert.equal((await moves.pupils(E, admin)).students.find((row) => row.id === p1.userId)?.arrived, false);
      // Anna teaches the first source alone: the pupil stands on Bertil's lesson, so a move on is not hers, in the list or in the move.
      await assert.rejects(moves.candidates(E, p1.userId!, anna), refusedWith(403, 'LESSON_MOVE_NOT_ALLOWED'));
      await assert.rejects(moves.move(p1.userId!, E, T, anna), refusedWith(403, 'LESSON_MOVE_NOT_ALLOWED'));
      const list = await moves.candidates(E, p1.userId!, bertil);
      assert.equal(list.from.id, E);
      assert.equal(list.candidates.find((row) => row.id === S)?.refusal?.code, 'LESSON_MOVE_EXISTS');
      await moves.move(p1.userId!, E, T, bertil);
      const fromT = await moves.candidates(T, p1.userId!, admin);
      assert.equal(fromT.from.id, E);
      assert.equal(fromT.candidates.find((row) => row.id === S)?.refusal?.code, 'LESSON_MOVE_EXISTS', 'S, which the pupil was moved off, is not offered from T');
      await clearP1([E, T]);
    });

    await check('(lm-q) a lesson that is over and has named the pupil is where the move that put them there is corrected from, by those who may save its register, with no register written', async () => {
      const at = (groupId: string, subjectId: string, from: string, to: string) => lesson(groupId, subjectId, from, to);
      const S4 = await at(k7a, sv, '13:00', '13:45');
      const E4 = await at(k7b, en, '13:00', '13:45');
      const T4 = await at(spec, ma, '13:15', '14:00');
      await teach(S4, anna);
      await teach(E4, bertil);
      await teach(T4, dag);
      await mark(S4, anna, 'ABSENT');
      await moves.move(p1.userId!, S4, E4, anna);
      await owner.query(`UPDATE "CalendarLessonStudents" SET "moveId" = NULL WHERE "calendarLessonId" = $1 AND "studentId" = $2`, [E4, p1.userId]);
      // All three of today and over (E4 an hour ago).
      await owner.query(
        `UPDATE "CalendarLessons" SET date = (now() AT TIME ZONE 'Europe/Stockholm')::date, "startsAt" = now() - interval '150 minutes', "endsAt" = now() - interval '1 hour', "updatedAt" = now() WHERE id = ANY($1::uuid[])`,
        [[S4, E4, T4]],
      );
      // The teacher of the target alone may not (the door: not one who may save E4's register, and the lesson is over).
      await assert.rejects(moves.move(p1.userId!, E4, T4, dag), refusedWith(409, 'LESSON_MOVE_LESSON_OVER'));
      // A mark of theirs on E4 stays what it says: the correction would write over it, so it is refused.
      await mark(E4, bertil);
      await assert.rejects(moves.move(p1.userId!, E4, T4, admin), refusedWith(409, 'LESSON_MOVE_HAS_ATTENDANCE'));
      await owner.query(`DELETE FROM "AttendanceRecords" WHERE "calendarLessonId" = $1 AND "studentId" = $2`, [E4, p1.userId]);
      const corrected = await moves.move(p1.userId!, E4, T4, bertil);
      assert.equal(corrected.moved, true);
      assert.deepEqual((await moveRows()).map((row) => [row.fromLessonId, row.toLessonId]), [[S4, E4], [E4, T4]]);
      assert.equal(await markOf(S4, p1), 'UNKNOWN', 'the mark the first move set aside is not touched');
      assert.equal(await markOf(E4, p1), null);
      // A lesson that is over and was not reached by a move stays closed to everybody, the administrator too.
      await assert.rejects(moves.move(p3.userId!, E4, T4, admin), refusedWith(409, 'LESSON_MOVE_LESSON_OVER'));
      await owner.query(`DELETE FROM "CalendarLessons" WHERE id = ANY($1::uuid[])`, [[S4, E4, T4]]);
      assert.deepEqual(await moveRows(), []);
    });

    await check('(lm-r) the door itself, past the gateway: a lesson that is over is closed to a new move unless a move put this pupil there, for the target\'s teacher alone too; a mark holds the correction, a set-aside one and another pupil\'s do not', async () => {
      const S5 = await lesson(k7a, sv, '14:00', '14:45');
      const E5 = await lesson(k7b, en, '14:00', '14:45');
      const T5 = await lesson(spec, ma, '14:15', '15:00');
      await teach(S5, anna);
      await teach(E5, bertil);
      await teach(T5, dag);
      const mark5 = (lessonId: string, pupil: AuthenticatedUser, status: string, by: AuthenticatedUser) =>
        owner.query(
          `INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "recordedAt", "recordedById", "updatedAt") VALUES ($1, $2, $3, $4::"AttendanceStatus", now(), $5, now())
           ON CONFLICT ("calendarLessonId", "studentId") DO UPDATE SET status = EXCLUDED.status`,
          [s, lessonId, pupil.userId, status, by.userId],
        );
      // Straight to the door, as the API role with the caller's claims: the SQLSTATE of the answer, or 'ok'.
      const door = (by: AuthenticatedUser, pupil: AuthenticatedUser, from: string, to: string) =>
        api
          .withRls(by, (tx) => (tx as unknown as PrismaClient).$queryRaw(Prisma.sql`SELECT app.lesson_pupil_move(${pupil.userId}::uuid, ${from}::uuid, ${to}::uuid) AS id`))
          .then(
            () => 'ok',
            (error: unknown) => sqlStateOf(error) ?? String(error),
          );
      await moves.move(p1.userId!, S5, E5, anna);
      await owner.query(`UPDATE "CalendarLessonStudents" SET "moveId" = NULL WHERE "calendarLessonId" = $1 AND "studentId" = $2`, [E5, p1.userId]);
      await owner.query(
        `UPDATE "CalendarLessons" SET date = (now() AT TIME ZONE 'Europe/Stockholm')::date, "startsAt" = now() - interval '150 minutes', "endsAt" = now() - interval '1 hour', "updatedAt" = now() WHERE id = ANY($1::uuid[])`,
        [[S5, E5, T5]],
      );
      const standing = JSON.stringify((await moveRows()).map((row) => [row.fromLessonId, row.toLessonId]));
      // Cia stands on E5 by her class and no move put her there: closed, whoever asks and whatever the lesson holds of other pupils (Alva was moved there, which is no leave for Cia).
      await mark5(E5, p3, 'PRESENT', bertil);
      assert.equal(await door(bertil, p3, E5, T5), 'LM416', 'a lesson no move reached was opened to the teacher of the lesson because another pupil was moved there');
      assert.equal(await door(admin, p3, E5, T5), 'LM416');
      // The target\'s teacher alone does not correct the lesson of a colleague.
      assert.equal(await door(dag, p1, E5, T5), 'LM416', 'the teacher of the target alone moved the pupil off a lesson that is over');
      // The pupil\'s mentor may move them while the lesson runs and may not correct it afterwards: it is the register of those who teach it.
      assert.equal(await door(cecilia, p1, E5, T5), 'LM416', 'a mentor corrected a lesson that is over');
      // A mark of Alva\'s on E5 holds the correction: it would stay on a lesson she is no longer on, and nobody wrote it for this.
      await mark5(E5, p1, 'PRESENT', bertil);
      assert.equal(await door(bertil, p1, E5, T5), 'LM415');
      // A set-aside mark (UNKNOWN) is no mark, and Cia\'s mark on the same lesson is nobody\'s of Alva\'s: the correction goes through, and writes no register.
      await mark5(E5, p1, 'UNKNOWN', bertil);
      const cia = await markOf(E5, p3);
      assert.equal(await door(bertil, p1, E5, T5), 'ok');
      assert.equal(await markOf(E5, p3), cia, 'Cia\'s mark was written');
      assert.equal(await markOf(E5, p1), 'UNKNOWN');
      assert.equal(JSON.stringify((await moveRows()).map((row) => [row.fromLessonId, row.toLessonId])), JSON.stringify([...JSON.parse(standing), [E5, T5]]));
      await owner.query(`DELETE FROM "CalendarLessons" WHERE id = ANY($1::uuid[])`, [[S5, E5, T5]]);
      assert.deepEqual(await moveRows(), []);
    });

    await check('(lm-s) Ångra of a move onto a lesson is held by the pupil\'s own mark there, and not by a set-aside one (UNKNOWN) or by another pupil\'s', async () => {
      await clearP1([E, T]);
      const moved = await moves.move(p1.userId!, S, E, anna);
      // Cia stands on E by her class and has a mark there; Alva has a set-aside one: neither is a mark Alva left behind.
      await mark(E, bertil, 'UNKNOWN');
      await owner.query(
        `INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "recordedAt", "recordedById", "updatedAt") VALUES ($1, $2, $3, 'PRESENT', now(), $4, now())`,
        [s, E, p3.userId, bertil.userId],
      );
      await moves.undo(moved.moveId!, anna);
      assert.deepEqual(await moveRows(), []);
      assert.equal(await markOf(E, p3), 'PRESENT', 'Cia\'s mark is hers and stands');
      await owner.query(`DELETE FROM "AttendanceRecords" WHERE "schoolId" = $1 AND "calendarLessonId" = $2`, [s, E]);
      await clearP1([E, T]);
    });

    await check('(lm-t) a mark on a lesson the pupil stays on through their class does not hold Ångra either, though the row is the move\'s', async () => {
      await clearP1([E, T]);
      const first = await moves.move(p1.userId!, S, E, anna);
      // The pupil's class joins the lesson they were moved to: they are on it by their class, and Ångra leaves them there.
      await owner.query(`INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId") VALUES ($1, $2, $3)`, [s, E, k7a]);
      try {
        await mark(E, bertil);
        await moves.undo(first.moveId!, admin);
        assert.deepEqual(await moveRows(), []);
        assert.equal(await markOf(E, p1), 'PRESENT');
      } finally {
        await owner.query(`DELETE FROM "CalendarLessonGroups" WHERE "calendarLessonId" = $1 AND "studentGroupId" = $2`, [E, k7a]);
        await clearP1([E, T]);
      }
      // Without it the pupil leaves the lesson, and the mark holds Ångra as before.
      const again = await moves.move(p1.userId!, S, E, anna);
      await mark(E, bertil);
      await assert.rejects(moves.undo(again.moveId!, admin), refusedWith(409, 'LESSON_MOVE_HAS_ATTENDANCE'));
      assert.deepEqual((await moveRows()).length, 1, 'nothing of the refused Ångra stays');
      await clearP1([E, T]);
    });

    await check('(lm-u) a cleared mark (UNKNOWN) on the lesson they were moved to does not hold Ångra: the pupil leaves it, and the mark they had on the lesson they left is put back', async () => {
      await clearP1([E, T]);
      const first = await moves.move(p1.userId!, S, E, anna);
      await mark(E, bertil);
      await owner.query(`UPDATE "AttendanceRecords" SET "status" = 'UNKNOWN' WHERE "calendarLessonId" = $1 AND "studentId" = $2`, [E, p1.userId]);
      assert.equal(await markOf(E, p1), 'UNKNOWN');
      await moves.undo(first.moveId!, admin);
      assert.deepEqual(await moveRows(), []);
      await clearP1([E, T]);
    });

    await check('(lm-n) one pupil\'s move does not stop another\'s: a lesson a pupil was moved off is open to the others, and a move away from a lesson does not hold Ångra of another pupil\'s move onto it', async () => {
      await owner.query(`DELETE FROM "LessonPupilMoves" WHERE "schoolId" = $1`, [s]);
      await owner.query(`DELETE FROM "CalendarLessonStudents" WHERE "schoolId" = $1 AND "calendarLessonId" = ANY($2::uuid[])`, [s, [S, E, T]]);
      // Alva off S onto E; Cia (of the class that has E) off E onto S, the lesson Alva was moved off.
      const alva = await moves.move(p1.userId!, S, E, anna);
      assert.equal(alva.moved, true);
      const cia = await moves.move(p3.userId!, E, S, admin);
      assert.equal(cia.moved, true, 'a lesson one pupil was moved off is open to another pupil');
      // Cia was moved off E, the lesson Alva's move put them on: that is no move on from it by Alva, and Alva\'s move is Ångra\'d.
      await moves.undo(alva.moveId!, admin);
      assert.deepEqual((await moveRows()).map((row) => [row.studentId, row.fromLessonId, row.toLessonId]), [[p3.userId, E, S]]);
      await moves.undo(cia.moveId!, admin);
      assert.deepEqual(await moveRows(), []);
    });
  } finally {
    await sweepLessonMovesSchool(owner, marker);
  }
}
