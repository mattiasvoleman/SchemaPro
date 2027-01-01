/**
 * The adapter probe's checks for Klasslärarens schema (20270128090000), through
 * the real services on the API's role and real Postgres as CI runs it — the part
 * the unit specs and the e2e cannot see, since both run on the Prisma mock: that
 * the database's own refusals (CT403, CT409, CT422, 23505) arrive through
 * @prisma/adapter-pg as the codes the gateway maps, that the frame's arguments
 * are typed as Postgres wants them, that a draft is carried out by the editor's
 * own services and nothing else, and that two writers never overwrite each other.
 * In a school of its own (slug <marker>-klasslarare), swept whole before and after.
 *
 * The school lives a week ahead (found from today, so the dates are always in
 * front of it and the probe never ages):
 *
 *   4A     Mon 08:30-09:30 Matematik (Karin, Sal 1)   Thu 09:00-10:00 Svenska (Karin, Sal 1)
 *          Wed 09:00-10:00 Engelska (Karin, Sal 1)    the dated lessons of the Monday and the Thursday
 *   4B     Tue 10:00-10:30 Matematik (Lars, Sal 2)    its dated lesson on the Tuesday
 *   Open   Monday to Thursday 08:00-12:00 for every class
 *   Karin  is klasslärare of 4A, appointed by Sara (schemaläggare); Lars is no one's
 *
 *   kl-a  the week: every lesson Karin may change has no reason, the one with a
 *         colleague is named, the versions are the database's and the rooms know
 *         which are theirs to choose;
 *   kl-b  a draft is born a draft at revision 1 in Karin's name; a second for the
 *         same lesson is 409 with the first; one written against a lesson that has
 *         changed is 409 with the lesson as it is; a lesson of another class is
 *         refused with its reason, and a class Karin is not klasslärare of with
 *         the appointment's;
 *   kl-c  a draft edited at its revision moves to the next; a second writer at the
 *         old one gets the draft as it stands; so does a discard;
 *   kl-d  the live check names a clash by what clashes (a room another class has),
 *         and says nothing of who teaches it;
 *   kl-e  the schemaläggare publishes: the room changes through the day operations
 *         and the draft is a record, in Sara's name;
 *   kl-f  the school's option: refused while off, and then Karin publishes their
 *         own class, which is carried out as Sara;
 *   kl-g  a lesson of the grundschema moved, and a long one split in two (the
 *         second part a lesson of its own), through the editor's own services;
 *   kl-h  a clash found at publication stops the draft and leaves the lesson;
 *   kl-i  an appointment whose administrator is deactivated, or has become the
 *         expedition, lapses with a code, and mends;
 *   kl-j  two writers of the same lesson at once: one draft, one 409;
 *   kl-k  through the API's role, only the class's drafts;
 *   kl-l  two who publish the same split at once carry it out once, six rounds;
 *   kl-l2 a draft that is published and then named again is GONE in the answer (not left out of it, which made kl-l's second caller read `outcomes[0]` of an
 *         empty list when it came after the first): in a row, and with an id that never was beside it;
 *   kl-m  a date's lesson moved: a change after the check is met under the lock, the row lock and the school's
 *         publication lock are waited for;
 *   kl-n  the board's rules (ramtid, the class's meal, a closure on årskurser) for the template and for a date,
 *         and a date held to the pupils of a teaching group and to the ombyte before and after;
 *   kl-o  a change of the template says what it takes out of the calendar, meets a lesson moved for its date, and
 *         shows a draft school's grundschema to nobody who may not read it;
 *   kl-p  a läsår that has ended, a date outside the läsår, the klasslärare's words added to the lesson's note;
 *   kl-q  a room changed for one date and published is not written back by a later change of the template: it is a
 *         clash (EXCEPTION) until the room is put back, and then the change goes through;
 *   kl-r  a room the school shares (Delade salar, G3) holds two classes whose pupils fit it and refuses three, and the
 *         klasslärare's verdict says what the editor's own check (the one the swaps of G1 are applied through) says,
 *         for a lesson of the template and for one date, and what the gate of a room change on one date says;
 *   kl-s  a lesson an exam week (G4, through the schedule activities of D3) has cancelled, and the replacement lesson
 *         it laid, meet the klasslärare as named reasons and never as an error, for a draft written before and one
 *         written after; a change of the template goes on over the cancelled lesson and leaves it be, and taking the exam week away
 *         carries that lesson to the template's new hour instead of deleting it;
 *   kl-t  a lesson Generera wrote from a förläggning is no draft of the template's to move: refused with its reason in the list, the
 *         check, the draft and the publication, whether the draft was written before or after it was placed.
 *
 *   kl-l3 a second publisher that comes after the first has taken the draft's row, and before it has written, carries nothing out: GONE, one carrying out, two lessons and
 *         not three (g589's, H-1 of the review of #590);
 *   kl-l4 two who publish one draft at once, the second KL_STEP_MS x (round mod 40) behind (0 to 78 ms), for each of the five kinds, KL_ROUNDS rounds each (6 here, 240 in the
 *         review): exactly one PUBLISHED and one GONE, the draft published once, the lesson changed once (a split is two lessons and never three);
 *   kl-l5 a publication that fails after each step, for each kind (after the lock, after the judging, after the lesson is written, at the mark, and a COMMIT whose answer is
 *         lost): the lesson and the draft always agree, everything rolled back leaves the draft untouched (the same revision) and no notice behind;
 *   kl-l6 a publication beside a save, a discard, a new draft, a hand edit of the same lesson, a cancellation or a change of room
 *         of it and a mass edit, in both start orders and at four lags, meets no deadlock (40P01, P2034, WRITE_CONFLICT);
 *   kl-l8 what the draft points at (its lesson, its template lesson, a room it asks for, the year the school rewrites) is deleted while the publisher holds the draft and is about to
 *         write: no deadlock. Every foreign key to those is ON DELETE SET NULL, so the delete asks for the draft's row; the publisher holds the draft by an advisory lock
 *         that nothing else takes, and by its row only at the mark.
 *   kl-l9 somebody holds the draft's row and waits for the lesson while the publisher holds the lesson and comes to the mark (what the keys' actions of a deleted room, class, year
 *         or person do in the one order): no deadlock, the publication is undone and GONE, and the draft can be published afterwards, for each of the five kinds.
 *   kl-l10 somebody waits exclusively for the publication lock, or for the year, while the publisher holds the shared side and its services take it again: it is given at once, and
 *         the draft is published.
 *
 *   kl-u  a publication that stops in the middle says which drafts were published and which were not: a draft whose transaction fails is FAILED with its lesson as it was and
 *         the others go on, the ones after a server that ran out of time are NOT_TRIED with the reason, and what failed can be published again;
 *   kl-v  a draft whose mark fails is FAILED and nothing of it is saved (the lesson and the draft are one transaction), and a COMMIT whose answer is lost is PUBLISHED;
 *   kl-w  a call has a budget: with the real notices and the teacher apps told, a class of mixed drafts is published in calls that each stay within the budget (counted at the
 *         driver), every draft once, and what a call did not reach is NOT_TRIED for the budget and published by the next;
 *   kl-x  the weights hold: one draft of each kind costs no more than its weight (and the call's own read), in a class of 25 pupils and their guardians.
 *
 * Imported by prisma-adapter-probe.ts, which hands in its `check`.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarLessonsService } from '../../src/calendar/calendar-lessons.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import { dayOperationsOf } from '../../src/calendar/lost-day-operations';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { MassEditService } from '../../src/calendar/mass-edit.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { ScheduleActivitiesService } from '../../src/publication/schedule-activities.service';
import { ClassTeacherAdminService } from '../../src/class-teacher/class-teacher-admin.service';
import { ClassTeacherEngine } from '../../src/class-teacher/class-teacher-engine';
import { ClassTeacherService } from '../../src/class-teacher/class-teacher.service';
import type { PrismaService } from '../../src/database/prisma.service';
import { rostersOfYear } from '../../src/year-rollover/projected-rosters';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { RealtimeService } from '../../src/realtime/realtime.service';
import { sqlStateOf } from '../../src/cover/cover-errors';
import { PUBLISH_LIMITS, PUBLISH_STATEMENTS } from '../../src/class-teacher/class-teacher-publish';
import type { ChangeKind, PublishOutcome } from '../../src/class-teacher/class-teacher.types';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

export function klasslarareSlug(marker: string): string {
  return `${marker}-klasslarare`;
}

export async function sweepKlasslarareSchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [klasslarareSlug(marker)]);
}

/** Runs a body that must be refused and answers the refusal, so a check can read its code. */
async function refusedWith(body: () => Promise<unknown>): Promise<{ status: number; response: Record<string, unknown> }> {
  try {
    await body();
  } catch (error) {
    const e = error as { getStatus?: () => number; getResponse?: () => unknown };
    if (typeof e.getStatus === 'function') return { status: e.getStatus(), response: (e.getResponse?.() ?? {}) as Record<string, unknown> };
    throw error;
  }
  throw new Error('expected a refusal');
}

export async function klasslarareChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  await sweepKlasslarareSchool(owner, marker);
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const all = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;

  // The Monday at least a week ahead, so nothing about the week has begun.
  const monday = (await one<{ d: string }>(`SELECT (current_date + 7 + ((8 - extract(isodow FROM current_date + 7)::int) % 7))::text AS d`)).d;
  const plus = async (date: string, days: number) => (await one<{ d: string }>(`SELECT ($1::date + $2::int)::text AS d`, [date, days])).d;
  const tuesday = await plus(monday, 1);
  const thursday = await plus(monday, 3);

  const s = (
    await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`, [
      `${marker} klasslärare`,
      klasslarareSlug(marker),
    ])
  ).id;
  const year = (
    await one<{ id: string }>(
      `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
       VALUES ($1, 'probe klasslärare', current_date - 30, current_date + 450, true, 'NIOARIG', now()) RETURNING id`,
      [s],
    )
  ).id;
  const subject = async (name: string, code: string) =>
    (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, code, "countsTowardTimplan", "updatedAt") VALUES ($1, $2, $3, true, now()) RETURNING id`, [s, name, code])).id;
  const [matte, svenska, engelska] = [await subject('Matematik', 'KLMA'), await subject('Svenska', 'KLSV'), await subject('Engelska', 'KLEN')];
  const groupOf = async (name: string) =>
    (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'CLASS', 4, now()) RETURNING id`, [s, year, name])).id;
  const [g4a, g4b] = [await groupOf('4A'), await groupOf('4B')];
  const roomOf = async (name: string) => (await one<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`, [s, name])).id;
  const [sal1, sal2, sal3] = [await roomOf('Sal 1'), await roomOf('Sal 2'), await roomOf('Sal 3')];
  await owner.query(`UPDATE "Rooms" SET "requiresApproval" = true WHERE id = $1`, [sal3]);

  const person = async (role: string, label: string, adminProfile: string | null = null) => {
    const authId = randomUUID();
    const row = await one<{ id: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
       VALUES ($1, $2, $3, 'Probe', $4::"UserRole", $5::"AdminProfile", $6, true, now()) RETURNING id`,
      [s, `${marker}-kl-${label}@example.invalid`, label, role, adminProfile, authId],
    );
    const user: AuthenticatedUser = {
      authId,
      role: role as Role,
      userId: row.id,
      schoolId: s,
      channel: 'WEB',
      ...(role === 'SCHOOL_ADMIN' ? { adminProfile: adminProfile as never, hrRead: false } : {}),
    };
    return user;
  };
  const sara = await person('SCHOOL_ADMIN', 'sara', 'SCHEMALAGGARE');
  const expedition = await person('SCHOOL_ADMIN', 'expedition', 'EXPEDITION');
  const karin = await person('TEACHER', 'karin');
  const lars = await person('TEACHER', 'lars');
  const unlucky = await person('TEACHER', 'ingen');

  const master = async (subjectId: string, groupId: string, roomId: string, teacher: AuthenticatedUser, dow: number, from: string, to: string): Promise<string> =>
    (
      await one<{ id: string }>(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::time, $9::time, now()) RETURNING id`,
        [s, year, subjectId, groupId, teacher.userId, roomId, dow, from, to],
      )
    ).id;
  const dated = async (masterId: string, subjectId: string, groupId: string, roomId: string, teacher: AuthenticatedUser, date: string, from: string, to: string): Promise<string> => {
    const id = (
      await one<{ id: string }>(
        `INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6::date, ($6::date + $7::time) AT TIME ZONE 'Europe/Stockholm', ($6::date + $8::time) AT TIME ZONE 'Europe/Stockholm', now()) RETURNING id`,
        [s, masterId, subjectId, groupId, roomId, date, from, to],
      )
    ).id;
    await owner.query(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, 'LEAD')`, [s, id, teacher.userId]);
    return id;
  };
  const mMon = await master(matte, g4a, sal1, karin, 1, '08:30', '09:30');
  const mThu = await master(svenska, g4a, sal1, karin, 4, '09:00', '10:00');
  const mWed = await master(engelska, g4a, sal1, karin, 3, '09:00', '10:00');
  const mTue4b = await master(matte, g4b, sal2, lars, 2, '10:00', '10:30');
  const lMon = await dated(mMon, matte, g4a, sal1, karin, monday, '08:30', '09:30');
  const lThu = await dated(mThu, svenska, g4a, sal1, karin, thursday, '09:00', '10:00');
  const lTue4b = await dated(mTue4b, matte, g4b, sal2, lars, tuesday, '10:00', '10:30');
  // A move of one date goes only to a day the published calendar holds (M25, published-day.ts), and the lessons above are laid by hand, one date at a time. A group of its own has a short
  // lesson early on every weekday of the weeks the checks move in (the publication-budget checks go a week further for each draft, past a year of weeks): it shares no pupil, teacher or
  // room with anybody, so it is nobody's clash. (kl-ä) asks about days past these weeks, which must still lie in the school year.
  const PUBLISHED_WEEKS = 56;
  const g9z = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "updatedAt") VALUES ($1, $2, '9Z', 'TEACHING_GROUP', now()) RETURNING id`, [s, year])).id;
  await owner.query(
    `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "updatedAt")
     SELECT $1, $2, $3, $4, weekday, '06:00', '06:10', now() FROM generate_series(1, 5) AS weekday`,
    [s, year, matte, g9z],
  );
  await owner.query(
    `INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
     SELECT m."schoolId", m.id, m."subjectId", m."studentGroupId", day, (day + m."startTime") AT TIME ZONE 'Europe/Stockholm', (day + m."endTime") AT TIME ZONE 'Europe/Stockholm', now()
       FROM "MasterLessons" m
       JOIN (SELECT $2::date + n AS day FROM generate_series(0, $3::int) AS n) AS days ON extract(isodow FROM day) = m."dayOfWeek"
      WHERE m."studentGroupId" = $1`,
    [g9z, monday, PUBLISHED_WEEKS * 7 - 1],
  );
  await owner.query(
    `INSERT INTO "ClassTeacherOpenTimes" ("schoolId", "academicYearId", "dayOfWeek", "startTime", "endTime") SELECT $1, $2, d, '08:00', '12:00' FROM generate_series(1, 4) d`,
    [s, year],
  );
  await owner.query(`INSERT INTO "ClassTeacherAppointments" ("schoolId", "academicYearId", "studentGroupId", "userId", "appointedByUserId") VALUES ($1, $2, $3, $4, $5)`, [s, year, g4a, karin.userId, sara.userId]);

  const notifications = { childrenToName: async () => new Map(), recipientsForLessons: async () => [], recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => 0 } as unknown as NotificationsService;
  const realtime = {
    notifyMasterTimetableChanged: () => undefined,
    notifyLessonChanged: async () => undefined,
    notifyCoverBoardChanged: () => undefined,
  } as unknown as RealtimeService;
  const masters = new MasterLessonsService(api, realtime, notifications);
  const calendar = new CalendarLessonsService(api, realtime, notifications);
  const engine = new ClassTeacherEngine(api, masters, calendar, notifications, realtime);
  const teacherService = new ClassTeacherService(api, engine);
  const adminService = new ClassTeacherAdminService(api, engine);
  /** The version the page would read: the week view's own, so the probe never builds one by hand. */
  const weekOf = async (who: AuthenticatedUser, classId: string, from = monday) => teacherService.week(classId, { from }, who);
  const occasion = async (id: string, from = monday) => (await weekOf(karin, g4a, from)).occasions.find((row) => row.id === id)!;
  const template = async (id: string) => (await weekOf(karin, g4a)).template.find((row) => row.id === id)!;

  await check('(kl-a) the week: what Karin may change has no reason, what is a colleague’s is named, and the versions and rooms are the database’s', async () => {
    const week = await weekOf(karin, g4a);
    assert.equal(week.className, '4A');
    assert.equal(week.weekStart, monday);
    assert.deepEqual(week.days.length, 5);
    assert.deepEqual(week.openTimes.map((row) => [row.dayOfWeek, row.start, row.end]), [[1, '08:00', '12:00'], [2, '08:00', '12:00'], [3, '08:00', '12:00'], [4, '08:00', '12:00']]);
    const mon = week.occasions.find((row) => row.id === lMon)!;
    assert.deepEqual([mon.start, mon.end, mon.mine, mon.refusal, mon.draftId], ['08:30', '09:30', true, null, null]);
    assert.match(mon.version, /^[0-9a-f]{32}$/);
    assert.equal(week.occasions.some((row) => row.id === lTue4b), false, 'a lesson of another class is not in the week');
    assert.deepEqual(week.template.map((row) => [row.id, row.refusal]).sort(), [[mMon, null], [mThu, null], [mWed, null]].sort());
    assert.deepEqual(week.rooms.map((row) => [row.name, row.refusal]), [['Sal 1', null], ['Sal 2', null], ['Sal 3', 'ROOM_NEEDS_APPROVAL']]);
    // A colleague’s lesson is theirs: Lars’s class is not Karin’s to read.
    const refused = await refusedWith(() => weekOf(karin, g4b));
    assert.equal(refused.status, 403);
    assert.equal(refused.response.code, 'CLASS_TEACHER_NOT_APPOINTED');
    const nobody = await teacherService.mine(unlucky);
    assert.deepEqual(nobody.classes, []);
    assert.deepEqual((await teacherService.mine(karin)).classes.map((row) => row.name), ['4A']);
  });

  let monDraft = '';
  await check('(kl-b) a draft is born a draft in Karin’s name at revision 1, one waits per lesson, a stale one is refused with the lesson, and the frame names its reason', async () => {
    const mon = await occasion(lMon);
    const made = await teacherService.create(g4a, { kind: 'OCCASION_CANCEL', calendarLessonId: lMon, baseVersion: mon.version, note: 'Studiebesök' }, karin);
    monDraft = made.id;
    assert.deepEqual([made.status, made.rev, made.authorId, made.date, made.note], ['DRAFT', 1, karin.userId, monday, 'Studiebesök']);
    const row = await one<{ baseVersion: string; baseSnapshot: { status: string; roomId: string } }>(`SELECT "baseVersion", "baseSnapshot" FROM "ClassTeacherChanges" WHERE id = $1`, [made.id]);
    assert.equal(row.baseVersion, mon.version);
    assert.deepEqual([row.baseSnapshot.status, row.baseSnapshot.roomId], ['SCHEDULED', sal1]);

    const twice = await refusedWith(() => teacherService.create(g4a, { kind: 'OCCASION_ROOM', calendarLessonId: lMon, baseVersion: mon.version, targetRoomId: sal2 }, karin));
    assert.equal(twice.status, 409);
    assert.equal(twice.response.code, 'CLASS_TEACHER_DRAFT_EXISTS');
    // The global filter forwards a problem's code and flat params only, so the draft is named by id.
    assert.equal((twice.response.params as { draftId: string }).draftId, made.id);

    // The Thursday’s room changes under Karin, and a draft against the old version is refused with the lesson as it is.
    const thu = await occasion(lThu, thursday);
    await owner.query(`UPDATE "CalendarLessons" SET "roomId" = $2 WHERE id = $1`, [lThu, sal2]);
    const stale = await refusedWith(() => teacherService.create(g4a, { kind: 'OCCASION_CANCEL', calendarLessonId: lThu, baseVersion: thu.version }, karin));
    assert.equal(stale.status, 409);
    assert.equal(stale.response.code, 'CLASS_TEACHER_STALE');
    const nowThu = await occasion(lThu, thursday);
    assert.notEqual(nowThu.version, thu.version);
    assert.equal((stale.response.params as { version: string }).version, nowThu.version);
    await owner.query(`UPDATE "CalendarLessons" SET "roomId" = $2 WHERE id = $1`, [lThu, sal1]);

    // Another class’s lesson, asked for in Karin’s class: the frame says whose it is.
    const other = await refusedWith(() => teacherService.create(g4a, { kind: 'OCCASION_CANCEL', calendarLessonId: lTue4b, baseVersion: 'a'.repeat(32) }, karin));
    assert.equal(other.status, 403);
    assert.deepEqual([other.response.code, (other.response.params as { reason: string }).reason], ['CLASS_TEACHER_OUTSIDE_FRAME', 'OTHER_CLASS']);
    const stranger = await refusedWith(() => teacherService.create(g4b, { kind: 'OCCASION_CANCEL', calendarLessonId: lTue4b, baseVersion: 'a'.repeat(32) }, karin));
    assert.equal(stranger.response.code, 'CLASS_TEACHER_NOT_APPOINTED');
    // A teacher who is nobody’s klasslärare is refused at the door, and writes nothing.
    const nobody = await refusedWith(() => teacherService.create(g4a, { kind: 'OCCASION_CANCEL', calendarLessonId: lThu, baseVersion: thu.version }, lars));
    assert.equal(nobody.response.code, 'CLASS_TEACHER_NOT_APPOINTED');
    // A time the schemaläggare has not opened: Friday.
    const friday = await plus(monday, 4);
    const closed = await refusedWith(() =>
      teacherService.create(g4a, { kind: 'OCCASION_MOVE', calendarLessonId: lThu, baseVersion: thu.version, targetDate: friday, targetStart: '09:00', targetEnd: '10:00' }, karin),
    );
    assert.deepEqual([closed.response.code, (closed.response.params as { reason: string }).reason], ['CLASS_TEACHER_OUTSIDE_FRAME', 'TARGET_CLOSED']);
    assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM "ClassTeacherChanges" WHERE "schoolId" = $1`, [s])).n, 1);
  });

  await check('(kl-c) a draft edited at its revision moves to the next; the writer who read the old one is told how it stands now, and so is a discard', async () => {
    const edited = await teacherService.update(g4a, monDraft, { rev: 1, note: 'Studiebesök i Exempelby' }, karin);
    assert.deepEqual([edited.rev, edited.note], [2, 'Studiebesök i Exempelby']);
    const late = await refusedWith(() => teacherService.update(g4a, monDraft, { rev: 1, note: 'Mitt' }, karin));
    assert.equal(late.status, 409);
    assert.equal(late.response.code, 'CLASS_TEACHER_REV');
    assert.equal((late.response.params as { rev: number }).rev, 2);
    const lateDiscard = await refusedWith(() => teacherService.discard(g4a, monDraft, 1, karin));
    assert.equal(lateDiscard.response.code, 'CLASS_TEACHER_REV');
    // A draft is about a lesson and a writer for good.
    await assert.rejects(() => owner.query(`UPDATE "ClassTeacherChanges" SET "calendarLessonId" = $2 WHERE id = $1`, [monDraft, lThu]), /CLASS_TEACHER_CHANGE_IS_FIXED/);
    await teacherService.discard(g4a, monDraft, 2, karin);
    assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM "ClassTeacherChanges" WHERE id = $1`, [monDraft])).n, 0);
    const gone = await refusedWith(() => teacherService.discard(g4a, monDraft, 2, karin));
    assert.equal(gone.status, 404);
  });

  await check('(kl-d) the live check names a clash by what clashes and says nothing of who teaches it', async () => {
    const mon = await occasion(lMon);
    // Tuesday 10:00-10:30 in Sal 2 is Lars’s lesson of 4B: the room is taken, and so is nothing else.
    const clash = await teacherService.preview(g4a, { kind: 'OCCASION_MOVE', calendarLessonId: lMon, targetDate: tuesday, targetStart: '10:00', targetEnd: '10:30', targetRoomId: sal2 }, karin);
    assert.equal(clash.verdict.state, 'CONFLICT');
    const conflicts = (clash.verdict as { conflicts: Array<{ kind: string; other?: { className: string; subjectName: string } }> }).conflicts;
    assert.deepEqual(conflicts.map((c) => c.kind), ['ROOM']);
    assert.deepEqual([conflicts[0]!.other!.className, conflicts[0]!.other!.subjectName], ['4B', 'Matematik']);
    assert.equal(JSON.stringify(clash).includes(lars.userId!), false);
    assert.equal(JSON.stringify(clash).includes('Probe'), false);
    // The same hour in Sal 1 is free; so is another hour in Sal 2.
    const free = await teacherService.preview(g4a, { kind: 'OCCASION_MOVE', calendarLessonId: lMon, targetDate: tuesday, targetStart: '10:00', targetEnd: '10:30', targetRoomId: sal1 }, karin);
    assert.deepEqual(free.verdict, { state: 'OK' });
    // A template move into the same hour as Lars’s lesson meets the editor’s own check.
    const weekly = await teacherService.preview(g4a, { kind: 'TEMPLATE_MOVE', masterLessonId: mWed, targetDayOfWeek: 2, targetStart: '10:00', targetEnd: '10:30', targetRoomId: sal2 }, karin);
    assert.equal(weekly.verdict.state, 'CONFLICT');
    assert.equal(mon.refusal, null);
    // Nothing was written.
    assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM "ClassTeacherChanges" WHERE "schoolId" = $1`, [s])).n, 0);
    // A lov closes the day: a move onto it is a clash, found by the same rule a publish skips a date by.
    await owner.query(
      `INSERT INTO "SchoolBreaks" ("schoolId", "academicYearId", name, kind, "startDate", "endDate", "updatedAt") VALUES ($1, $2, 'Lov', 'HOLIDAY', $3::date, $3::date, now())`,
      [s, year, tuesday],
    );
    const lov = await teacherService.preview(g4a, { kind: 'OCCASION_MOVE', calendarLessonId: lMon, targetDate: tuesday, targetStart: '11:00', targetEnd: '11:30' }, karin);
    assert.deepEqual((lov.verdict as { conflicts: Array<{ kind: string }> }).conflicts.map((c) => c.kind), ['BREAK']);
    await owner.query(`DELETE FROM "SchoolBreaks" WHERE "schoolId" = $1`, [s]);
  });

  await check('(kl-e) the schemaläggare publishes a draft: the room changes through the day operations and the draft stays as the record, in Sara’s name', async () => {
    const thu = await occasion(lThu, thursday);
    const made = await teacherService.create(g4a, { kind: 'OCCASION_ROOM', calendarLessonId: lThu, baseVersion: thu.version, targetRoomId: sal2 }, karin);
    const drafts = await adminService.drafts(g4a, sara);
    assert.deepEqual(drafts.map((row) => [row.change.id, row.className, row.verdict.state]), [[made.id, '4A', 'OK']]);
    const outcomes = await adminService.publish(g4a, undefined, sara);
    assert.deepEqual(outcomes.outcomes, [{ id: made.id, outcome: 'PUBLISHED' }]);
    assert.equal((await one<{ roomId: string }>(`SELECT "roomId" FROM "CalendarLessons" WHERE id = $1`, [lThu])).roomId, sal2);
    const record = await one<{ status: string; publishedByUserId: string; publishedAt: Date | null; rev: number }>(
      `SELECT status, "publishedByUserId", "publishedAt", rev FROM "ClassTeacherChanges" WHERE id = $1`,
      [made.id],
    );
    // Revision 1 as written, 2 as published (the mark is the publication's only write of the draft: it holds the row and does not claim it first).
    assert.deepEqual([record.status, record.publishedByUserId, record.publishedAt !== null, record.rev], ['PUBLISHED', sara.userId, true, 2]);
    // A published draft is a record: nobody discards it.
    assert.equal((await refusedWith(() => adminService.discard(made.id, sara))).status, 404);
    await owner.query(`UPDATE "CalendarLessons" SET "roomId" = $2 WHERE id = $1`, [lThu, sal1]);
  });

  await check('(kl-f) the school’s option: refused while off; on, Karin publishes their own class, carried out as the administrator who appointed them', async () => {
    const mon = await occasion(lMon);
    const made = await teacherService.create(g4a, { kind: 'OCCASION_CANCEL', calendarLessonId: lMon, baseVersion: mon.version, note: 'Inställd av klassläraren' }, karin);
    const off = await refusedWith(() => teacherService.publish(g4a, {}, karin));
    assert.deepEqual([off.status, off.response.code], [403, 'CLASS_TEACHER_PUBLISH_OFF']);
    assert.equal((await one<{ status: string }>(`SELECT status FROM "CalendarLessons" WHERE id = $1`, [lMon])).status, 'SCHEDULED');
    assert.deepEqual(await adminService.updateSettings({ selfPublish: true }, sara), { selfPublish: true });
    const done = await teacherService.publish(g4a, { changeIds: [made.id] }, karin);
    assert.deepEqual(done.outcomes, [{ id: made.id, outcome: 'PUBLISHED' }]);
    const lesson = await one<{ status: string; cancelCause: string; note: string }>(`SELECT status, "cancelCause", note FROM "CalendarLessons" WHERE id = $1`, [lMon]);
    assert.deepEqual([lesson.status, lesson.cancelCause, lesson.note], ['CANCELLED', 'MANUAL', 'Inställd av klassläraren']);
    assert.equal((await one<{ by: string }>(`SELECT "publishedByUserId" AS by FROM "ClassTeacherChanges" WHERE id = $1`, [made.id])).by, sara.userId);
    // A cancelled lesson is closed to a second change.
    const again = await refusedWith(() => teacherService.create(g4a, { kind: 'OCCASION_ROOM', calendarLessonId: lMon, baseVersion: 'a'.repeat(32), targetRoomId: sal2 }, karin));
    assert.equal((again.response.params as { reason: string }).reason, 'NOT_SCHEDULED');
    await adminService.updateSettings({ selfPublish: false }, sara);
  });

  await check('(kl-g) a lesson of the grundschema moved, and a long one split in two, through the editor’s own services', async () => {
    const wed = await template(mWed);
    const move = await teacherService.create(g4a, { kind: 'TEMPLATE_MOVE', masterLessonId: mWed, baseVersion: wed.version, targetDayOfWeek: 3, targetStart: '10:00', targetEnd: '11:00' }, karin);
    assert.deepEqual((await adminService.publish(g4a, [move.id], sara)).outcomes, [{ id: move.id, outcome: 'PUBLISHED' }]);
    const moved = await one<{ dayOfWeek: number; startTime: string; endTime: string }>(`SELECT "dayOfWeek", "startTime"::text, "endTime"::text FROM "MasterLessons" WHERE id = $1`, [mWed]);
    assert.deepEqual([moved.dayOfWeek, moved.startTime, moved.endTime], [3, '10:00:00', '11:00:00']);

    const after = await template(mWed);
    const split = await teacherService.create(
      g4a,
      { kind: 'TEMPLATE_SPLIT', masterLessonId: mWed, baseVersion: after.version, targetDayOfWeek: 3, targetStart: '11:00', targetEnd: '11:30', keepEnd: '10:30', targetRoomId: sal2 },
      karin,
    );
    assert.deepEqual((await adminService.publish(g4a, [split.id], sara)).outcomes, [{ id: split.id, outcome: 'PUBLISHED' }]);
    const parts = await all<{ id: string; startTime: string; endTime: string; roomId: string; teacherId: string; subjectId: string }>(
      `SELECT id, "startTime"::text, "endTime"::text, "roomId", "teacherId", "subjectId" FROM "MasterLessons" WHERE "studentGroupId" = $1 AND "subjectId" = $2 ORDER BY "startTime"`,
      [g4a, engelska],
    );
    assert.deepEqual(parts.map((row) => [row.startTime, row.endTime, row.roomId]), [['10:00:00', '10:30:00', sal1], ['11:00:00', '11:30:00', sal2]]);
    assert.ok(parts.every((row) => row.teacherId === karin.userId && row.subjectId === engelska), 'both parts are the same teacher’s and subject’s');
    // The log of the editor has both writes, in the actor’s name.
    const log = await all<{ action: string; actorId: string }>(`SELECT action, "actorId" FROM "ScheduleChangeLogs" WHERE "schoolId" = $1 ORDER BY "createdAt"`, [s]);
    assert.ok(log.length >= 3 && log.every((row) => row.actorId === sara.userId));
  });

  await check('(kl-h) a clash found when the draft is published stops it and leaves the lesson as it was', async () => {
    const thu = await occasion(lThu, thursday);
    const made = await teacherService.create(g4a, { kind: 'OCCASION_MOVE', calendarLessonId: lThu, baseVersion: thu.version, targetDate: tuesday, targetStart: '10:00', targetEnd: '10:30', targetRoomId: sal1 }, karin);
    // Lars’s lesson moves into Sal 1 at that hour after the draft was made: the room is taken.
    await owner.query(`UPDATE "CalendarLessons" SET "roomId" = $2 WHERE id = $1`, [lTue4b, sal1]);
    const outcomes = (await adminService.publish(g4a, [made.id], sara)).outcomes;
    assert.equal(outcomes[0]!.outcome, 'CONFLICT');
    const lesson = await one<{ date: string; roomId: string }>(`SELECT date::text, "roomId" FROM "CalendarLessons" WHERE id = $1`, [lThu]);
    assert.deepEqual([lesson.date, lesson.roomId], [thursday, sal1]);
    assert.equal((await one<{ status: string }>(`SELECT status FROM "ClassTeacherChanges" WHERE id = $1`, [made.id])).status, 'DRAFT');
    await owner.query(`UPDATE "CalendarLessons" SET "roomId" = $2 WHERE id = $1`, [lTue4b, sal2]);
    // Out of the way, the same draft goes (the lesson is what it was when it was written).
    const retried = (await adminService.publish(g4a, [made.id], sara)).outcomes;
    assert.deepEqual(retried, [{ id: made.id, outcome: 'PUBLISHED' }]);
    const moved = await one<{ date: string; start: string }>(`SELECT date::text, to_char("startsAt" AT TIME ZONE 'Europe/Stockholm', 'HH24:MI') AS start FROM "CalendarLessons" WHERE id = $1`, [lThu]);
    assert.deepEqual([moved.date, moved.start], [tuesday, '10:00']);
  });

  await check('(kl-i) an appointment whose administrator is gone or no longer writes what the work needs lapses with a code, and mends', async () => {
    await owner.query(`UPDATE "Users" SET "isActive" = false WHERE id = $1`, [sara.userId]);
    const lapsed = await refusedWith(() => teacherService.check(g4a, karin));
    assert.deepEqual([lapsed.status, lapsed.response.code], [409, 'CLASS_TEACHER_APPOINTER_GONE']);
    await owner.query(`UPDATE "Users" SET "isActive" = true, "adminProfile" = 'EXPEDITION' WHERE id = $1`, [sara.userId]);
    assert.equal((await refusedWith(() => teacherService.preview(g4a, { kind: 'OCCASION_CANCEL', calendarLessonId: lThu }, karin))).response.code, 'CLASS_TEACHER_APPOINTER_GONE');
    const list = await adminService.appointments(year, expedition);
    assert.deepEqual(list.map((row) => [row.className, row.runs]), [['4A', false]]);
    await owner.query(`UPDATE "Users" SET "adminProfile" = 'SCHEMALAGGARE' WHERE id = $1`, [sara.userId]);
    assert.deepEqual((await teacherService.check(g4a, karin)).length, 0);
    assert.deepEqual((await adminService.appointments(year, sara)).map((row) => row.runs), [true]);
    // The schemaläggare takes it over, in their own name, by appointing again.
    const taken = await adminService.appoint({ studentGroupId: g4a, userId: karin.userId! }, sara);
    assert.equal(taken.length, 1);
  });

  await check('(kl-j) two writers of the same lesson at once leave one draft and one 409, never two drafts and never a silent loss', async () => {
    const thu = await occasion(lThu, tuesday);
    const results = await Promise.allSettled([
      teacherService.create(g4a, { kind: 'OCCASION_ROOM', calendarLessonId: lThu, baseVersion: thu.version, targetRoomId: sal2 }, karin),
      teacherService.create(g4a, { kind: 'OCCASION_CANCEL', calendarLessonId: lThu, baseVersion: thu.version }, karin),
    ]);
    const made = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    assert.equal(made.length, 1, 'exactly one draft was written');
    assert.equal(refused.length, 1);
    assert.equal((refused[0]!.reason as { getResponse: () => { code: string } }).getResponse().code, 'CLASS_TEACHER_DRAFT_EXISTS');
    assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM "ClassTeacherChanges" WHERE "calendarLessonId" = $1 AND status = 'DRAFT'`, [lThu])).n, 1);
    // Two edits at the same revision: one wins, the other is told how it stands.
    const id = (made[0] as PromiseFulfilledResult<{ id: string }>).value.id;
    const edits = await Promise.allSettled([
      teacherService.update(g4a, id, { rev: 1, note: 'A' }, karin),
      teacherService.update(g4a, id, { rev: 1, note: 'B' }, karin),
    ]);
    assert.equal(edits.filter((r) => r.status === 'fulfilled').length, 1);
    const lost = edits.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    assert.equal((lost.reason as { getResponse: () => { code: string } }).getResponse().code, 'CLASS_TEACHER_REV');
    const kept = await one<{ note: string; rev: number }>(`SELECT note, rev FROM "ClassTeacherChanges" WHERE id = $1`, [id]);
    assert.equal(kept.rev, 2);
    assert.ok(['A', 'B'].includes(kept.note));
  });

  // The rows a klasslärare reads and writes through the API’s role are the class’s own, whatever the service asks.
  await check('(kl-k) through the API’s role, a klasslärare reads and writes only their class’s drafts, and nothing of another school', async () => {
    const ownRows = await api.withRls(karin, (tx) => tx.classTeacherChange.findMany({ select: { id: true, studentGroupId: true } }));
    assert.ok(ownRows.every((row) => row.studentGroupId === g4a));
    const larsRows = await api.withRls(lars, (tx) => tx.classTeacherChange.findMany({ select: { id: true } }));
    assert.deepEqual(larsRows, []);
    const removed = await api.withRls(lars, (tx) => tx.classTeacherChange.deleteMany({}));
    assert.equal(removed.count, 0);
  });

  // ------------------------------------------------------------------------------------------------------------
  // What the review of the first version found (PR 286). Each check is the scenario that was shown, run again.
  // ------------------------------------------------------------------------------------------------------------
  const idrott = await subject('Idrott', 'KLID');
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** A second connection as the owner, for a lock held beside the services. */
  const holder = async () => {
    const connection = new Client((owner as unknown as { connectionParameters: object }).connectionParameters);
    await connection.connect();
    return connection;
  };
  const verdictOf = async (body: Parameters<typeof teacherService.preview>[1]) => (await teacherService.preview(g4a, body, karin)).verdict;
  const kindsOf = (verdict: { state: string }) => ((verdict as { conflicts?: Array<{ kind: string }> }).conflicts ?? []).map((one) => one.kind);

  await check('(kl-l) two who publish the same split at once carry it out once: one PUBLISHED, the other GONE, two lessons and not three, in six rounds', async () => {
    for (let round = 1; round <= 6; round++) {
      const lesson = await master(svenska, g4a, sal1, karin, 1, '10:00', '11:00');
      const made = await teacherService.create(
        g4a,
        { kind: 'TEMPLATE_SPLIT', masterLessonId: lesson, baseVersion: (await template(lesson)).version, targetDayOfWeek: 1, targetStart: '10:30', targetEnd: '11:00', keepEnd: '10:30' },
        karin,
      );
      const both = await Promise.allSettled([adminService.publish(g4a, [made.id], sara), adminService.publish(g4a, [made.id], sara)]);
      const outcomes = both.map((one) => (one.status === 'fulfilled' ? one.value.outcomes[0]!.outcome : `ERROR ${String((one as PromiseRejectedResult).reason)}`));
      assert.deepEqual([...outcomes].sort(), ['GONE', 'PUBLISHED'], `round ${round}: ${outcomes.join(', ')}`);
      const parts = await all<{ s: string; e: string }>(
        `SELECT "startTime"::text AS s, "endTime"::text AS e FROM "MasterLessons" WHERE "studentGroupId" = $1 AND "subjectId" = $2 AND "dayOfWeek" = 1 AND "startTime" >= '10:00' ORDER BY "startTime"`,
        [g4a, svenska],
      );
      assert.deepEqual(parts.map((part) => [part.s, part.e]), [['10:00:00', '10:30:00'], ['10:30:00', '11:00:00']], `round ${round}: the lesson is split once`);
      const record = await one<{ status: string; rev: number }>(`SELECT status, rev FROM "ClassTeacherChanges" WHERE id = $1`, [made.id]);
      assert.deepEqual([record.status, record.rev], ['PUBLISHED', 2], `round ${round}: published once, by the one that held the draft's row`);
      await owner.query(`DELETE FROM "MasterLessons" WHERE "studentGroupId" = $1 AND "subjectId" = $2 AND "dayOfWeek" = 1 AND "startTime" >= '10:00'`, [g4a, svenska]);
      await owner.query(`DELETE FROM "ClassTeacherChanges" WHERE id = $1`, [made.id]);
    }
  });

  await check('(kl-l3) a second publisher that comes after the first has taken the draft’s row, and before it has written, is told GONE, and the lesson is split once', async () => {
    const lesson = await master(svenska, g4a, sal1, karin, 1, '10:00', '11:00');
    const made = await teacherService.create(
      g4a,
      { kind: 'TEMPLATE_SPLIT', masterLessonId: lesson, baseVersion: (await template(lesson)).version, targetDayOfWeek: 1, targetStart: '10:30', targetEnd: '11:00', keepEnd: '10:30' },
      karin,
    );
    // The first publisher is held for 600 ms after it has taken the draft's row and before its first write, as a loaded host holds it.
    const engine = (adminService as unknown as { engine: { carryOut: (...args: unknown[]) => Promise<void> } }).engine;
    const original = engine.carryOut;
    let calls = 0;
    engine.carryOut = async function (this: unknown, ...args: unknown[]) {
      calls += 1;
      if (calls === 1) await new Promise((resolve) => setTimeout(resolve, 600));
      return original.apply(this, args);
    };
    try {
      const a = adminService.publish(g4a, [made.id], sara);
      await new Promise((resolve) => setTimeout(resolve, 300));
      const b = await adminService.publish(g4a, [made.id], sara);
      const answered = [(await a).outcomes[0]?.outcome, b.outcomes[0]?.outcome];
      const parts = await all<{ s: string; e: string }>(
        `SELECT "startTime"::text AS s, "endTime"::text AS e FROM "MasterLessons" WHERE "studentGroupId" = $1 AND "subjectId" = $2 AND "dayOfWeek" = 1 AND "startTime" >= '10:00' ORDER BY "startTime"`,
        [g4a, svenska],
      );
      console.log('       (kl-l3) answers ' + JSON.stringify(answered) + ' parts ' + JSON.stringify(parts.map((part) => part.s.slice(0, 5) + '-' + part.e.slice(0, 5))));
      console.log('       (kl-l3) the split was carried out ' + calls + ' time(s)');
      assert.equal(calls, 1, 'the draft was carried out once');
      assert.deepEqual(answered, ['PUBLISHED', 'GONE']);
      assert.equal(parts.length, 2, 'the lesson is split once');
    } finally {
      engine.carryOut = original;
      await owner.query(`DELETE FROM "MasterLessons" WHERE "studentGroupId" = $1 AND "subjectId" = $2 AND "dayOfWeek" = 1 AND "startTime" >= '10:00'`, [g4a, svenska]);
      await owner.query(`DELETE FROM "ClassTeacherChanges" WHERE id = $1`, [made.id]);
    }
  });

  await check('(kl-l2) a draft published once and named again is GONE in the answer, in order: once named, twice named, and beside an id that never was', async () => {
    const lesson = await master(svenska, g4a, sal1, karin, 1, '10:00', '11:00');
    const made = await teacherService.create(
      g4a,
      { kind: 'TEMPLATE_SPLIT', masterLessonId: lesson, baseVersion: (await template(lesson)).version, targetDayOfWeek: 1, targetStart: '10:30', targetEnd: '11:00', keepEnd: '10:30' },
      karin,
    );
    // The rows are taken away in a finally: a check that fails leaves nothing behind for (kl-o) and (kl-q) to fail on with other messages (g589, L-1 of the review of #590).
    try {
      const said = (outcomes: Array<{ id: string; outcome: string }>) => outcomes.map((one) => [one.id, one.outcome]);
      const never = '99999999-9999-4999-8999-999999999999';
      assert.deepEqual(said((await adminService.publish(g4a, [made.id], sara)).outcomes), [[made.id, 'PUBLISHED']]);
      // The second, a moment later: nothing is waiting, and the answer still has the draft in it.
      assert.deepEqual(said((await adminService.publish(g4a, [made.id], sara)).outcomes), [[made.id, 'GONE']]);
      // Named twice and beside an id that never was: one outcome for each, in the order named.
      assert.deepEqual(said((await adminService.publish(g4a, [never, made.id, never], sara)).outcomes), [[never, 'GONE'], [made.id, 'GONE']]);
      const parts = await all<{ s: string; e: string }>(
        `SELECT "startTime"::text AS s, "endTime"::text AS e FROM "MasterLessons" WHERE "studentGroupId" = $1 AND "subjectId" = $2 AND "dayOfWeek" = 1 AND "startTime" >= '10:00' ORDER BY "startTime"`,
        [g4a, svenska],
      );
      assert.deepEqual(parts.map((part) => [part.s, part.e]), [['10:00:00', '10:30:00'], ['10:30:00', '11:00:00']], 'the lesson is split once');
    } finally {
      await owner.query(`DELETE FROM "MasterLessons" WHERE "studentGroupId" = $1 AND "subjectId" = $2 AND "dayOfWeek" = 1 AND "startTime" >= '10:00'`, [g4a, svenska]);
      await owner.query(`DELETE FROM "ClassTeacherChanges" WHERE id = $1`, [made.id]);
    }
  });

  await check('(kl-m) a date’s lesson moved: a change after the check is met under the lock, the lesson’s row lock and the school’s publication lock are waited for', async () => {
    const wednesday = await plus(monday, 2);
    const lessonMaster = await master(matte, g4a, sal1, karin, 3, '11:30', '12:00');
    const lesson = await dated(lessonMaster, matte, g4a, sal1, karin, wednesday, '11:30', '12:00');
    const made = await teacherService.create(
      g4a,
      { kind: 'OCCASION_MOVE', calendarLessonId: lesson, baseVersion: (await occasion(lesson, wednesday)).version, targetDate: thursday, targetStart: '11:00', targetEnd: '11:30' },
      karin,
    );
    const row = (await api.withRls(sara, (tx) => tx.classTeacherChange.findUnique({ where: { id: made.id } })))!;
    // The writer as the publication runs it: in a transaction of its own that this call opens (a publication opens it around the judging and the mark too).
    const move = () =>
      api.withRls(sara, (tx) => (engine as unknown as { moveOccasion: (tx: unknown, actor: AuthenticatedUser, change: unknown, after: Array<() => void>) => Promise<void> }).moveOccasion(tx, sara, row, []));
    const untouched = async () => {
      const now = await one<{ date: string }>(`SELECT date::text FROM "CalendarLessons" WHERE id = $1`, [lesson]);
      assert.equal(now.date, wednesday, 'the lesson stayed where it was');
    };

    // The check judged it; then somebody changed the room, which is the lesson's version. The writer reads the lesson again.
    await owner.query(`UPDATE "CalendarLessons" SET "roomId" = $2 WHERE id = $1`, [lesson, sal2]);
    const changed = await refusedWith(move);
    assert.deepEqual([changed.status, String(changed.response.message)], [409, 'The lesson has changed.']);
    await untouched();
    await owner.query(`UPDATE "CalendarLessons" SET "roomId" = $2 WHERE id = $1`, [lesson, sal1]);

    // Another transaction holds the lesson's row: the writer waits for it, and meets the version it leaves.
    const writer = await holder();
    try {
      await writer.query('BEGIN');
      await writer.query(`SELECT id FROM "CalendarLessons" WHERE id = $1 FOR UPDATE`, [lesson]);
      let settled = false;
      const waiting = refusedWith(move).finally(() => {
        settled = true;
      });
      await sleep(1500);
      assert.equal(settled, false, 'the writer waits for the lesson’s row lock');
      await writer.query(`UPDATE "CalendarLessons" SET "roomId" = $2 WHERE id = $1`, [lesson, sal2]);
      await writer.query('COMMIT');
      const after = await waiting;
      assert.equal(after.response.message, 'The lesson has changed.', 'and, the lock got, reads the lesson as the other left it');
      await untouched();
    } finally {
      await writer.query('ROLLBACK').catch(() => undefined);
      await writer.end();
    }
    await owner.query(`UPDATE "CalendarLessons" SET "roomId" = $2 WHERE id = $1`, [lesson, sal1]);

    // The school's publication holds the grundschema exclusively: the writer waits for it and answers 409 after five seconds.
    const publication = await holder();
    try {
      await publication.query('BEGIN');
      await publication.query(`SELECT pg_advisory_xact_lock(hashtext('publication'), hashtext($1::uuid::text))`, [s]);
      const started = Date.now();
      const busy = await refusedWith(move);
      assert.deepEqual([busy.status, busy.response.code], [409, 'PUBLISH_IN_PROGRESS']);
      assert.ok(Date.now() - started >= 4000, 'it waited for the publication');
      await untouched();
    } finally {
      await publication.query('ROLLBACK').catch(() => undefined);
      await publication.end();
    }

    // Nothing in the way: it goes, and the draft is the record of it once published.
    const done = await adminService.publish(g4a, [made.id], sara);
    assert.deepEqual(done.outcomes, [{ id: made.id, outcome: 'PUBLISHED' }]);
    assert.equal((await one<{ date: string }>(`SELECT date::text FROM "CalendarLessons" WHERE id = $1`, [lesson])).date, thursday);
  });

  await check('(kl-n) the board’s rules hold a lesson of the template and of a date, and a date is held to the pupils of a teaching group and to the ombyte', async () => {
    const tuesdayDate = tuesday;
    await owner.query(
      `INSERT INTO "ClassTeacherOpenTimes" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime") SELECT $1, $2, $3, d, '07:00', '18:00' FROM generate_series(1, 4) d`,
      [s, year, g4a],
    );
    await owner.query(`INSERT INTO "FrameTimes" ("schoolId", "minGradeLevel", "maxGradeLevel", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, 1, 6, NULL, '08:00', '15:00', now())`, [s]);
    // The class's weekly meal is Tuesday 09:00-09:30; the one laid for the date is 11:30-12:00 (and replaces it that day).
    await owner.query(`INSERT INTO "LunchSittings" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, $2, $3, 2, '09:00', '09:30', now())`, [s, year, g4a]);
    await owner.query(
      `INSERT INTO "CalendarLunches" ("schoolId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
       VALUES ($1, $2, $3::date, ($3::date + time '11:30') AT TIME ZONE 'Europe/Stockholm', ($3::date + time '12:00') AT TIME ZONE 'Europe/Stockholm', now())`,
      [s, g4a, tuesdayDate],
    );
    await owner.query(
      `INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", type, "dayOfWeek", "startTime", "endTime", "minGradeLevel", "maxGradeLevel", "updatedAt")
       VALUES ($1, 'GRADE_LEVEL', 'UNAVAILABLE', 4, '13:00', '14:00', 1, 6, now())`,
      [s],
    );
    const lesson = await master(matte, g4a, sal1, karin, 1, '12:00', '13:00');
    const lessonDated = await dated(lesson, matte, g4a, sal1, karin, monday, '12:00', '13:00');
    const move = (day: number, from: string, to: string) => verdictOf({ kind: 'TEMPLATE_MOVE', masterLessonId: lesson, targetDayOfWeek: day, targetStart: from, targetEnd: to });
    const moveDate = (date: string, from: string, to: string) => verdictOf({ kind: 'OCCASION_MOVE', calendarLessonId: lessonDated, targetDate: date, targetStart: from, targetEnd: to });

    // The template: after the stage's day, on the class's meal, and in an hour closed to its year.
    assert.deepEqual(kindsOf(await move(2, '15:30', '16:30')), ['FRAME']);
    assert.deepEqual(kindsOf(await move(2, '09:00', '09:30')), ['LUNCH']);
    assert.deepEqual(kindsOf(await move(4, '13:00', '13:30')), ['GRADE_RULE']);
    assert.deepEqual(await move(2, '12:00', '13:00'), { state: 'OK' });
    // A date: the same three, and the date's own meal in place of the week's.
    assert.deepEqual(kindsOf(await moveDate(tuesdayDate, '15:30', '16:30')), ['FRAME']);
    assert.deepEqual(kindsOf(await moveDate(tuesdayDate, '11:30', '12:00')), ['LUNCH']);
    assert.deepEqual(await moveDate(tuesdayDate, '09:00', '09:30'), { state: 'OK' });
    assert.deepEqual(kindsOf(await moveDate(thursday, '13:00', '13:30')), ['GRADE_RULE']);
    assert.deepEqual(await moveDate(thursday, '12:00', '13:00'), { state: 'OK' });
    // A rule the school has not written holds nothing: the ramtid taken away, the template may go there.
    await owner.query(`DELETE FROM "FrameTimes" WHERE "schoolId" = $1`, [s]);
    assert.deepEqual(await move(2, '15:30', '16:30'), { state: 'OK' });

    // A teaching group that holds two of the class's pupils has a lesson on the Tuesday at noon, with another teacher.
    const mix = (
      await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, '4mix', 'TEACHING_GROUP', 4, now()) RETURNING id`, [s, year])
    ).id;
    for (const label of ['elev1', 'elev2']) {
      const pupil = (
        await one<{ id: string }>(
          `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "studentGroupId", "authId", "isActive", "updatedAt")
           VALUES ($1, $2, $3, 'Probe', 'STUDENT', $4, $5, true, now()) RETURNING id`,
          [s, `${marker}-kl-${label}@example.invalid`, label, g4a, randomUUID()],
        )
      ).id;
      await owner.query(`INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES ($1, $2, $3)`, [s, mix, pupil]);
    }
    const mixMaster = await master(idrott, mix, sal3, lars, 2, '12:00', '13:00');
    await dated(mixMaster, idrott, mix, sal3, lars, tuesdayDate, '12:00', '13:00');
    // The week's rule has always seen it; the date's rule now sees it too: no room, teacher or class in common, only pupils.
    const week = await move(2, '12:00', '13:00');
    assert.deepEqual(kindsOf(week), ['GROUP'], JSON.stringify(week));
    const onDate = await moveDate(tuesdayDate, '12:00', '13:00');
    assert.deepEqual(kindsOf(onDate), ['GROUP'], JSON.stringify(onDate));
    assert.deepEqual(
      (onDate as { conflicts: Array<{ other?: { className: string; subjectName: string; date?: string } }> }).conflicts[0]!.other,
      { className: '4mix', subjectName: 'Idrott', date: tuesdayDate, start: '12:00', end: '13:00' },
    );
    assert.equal(JSON.stringify(onDate).includes(lars.userId!), false, 'nobody is named');

    // Ombyte and dusch: a gym lesson of 4A on the Monday morning with twenty minutes of shower after it.
    await owner.query(`INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "studentGroupId", "subjectId", "minutesAfter", "updatedAt") VALUES ($1, $2, $3, $4, 20, now())`, [s, year, g4a, idrott]);
    const gym = await master(idrott, g4a, sal3, karin, 1, '10:00', '11:00');
    await dated(gym, idrott, g4a, sal3, karin, monday, '10:00', '11:00');
    assert.deepEqual(kindsOf(await move(1, '11:00', '12:00')), ['GROUP']);
    assert.deepEqual(kindsOf(await moveDate(monday, '11:00', '12:00')), ['GROUP']);
    assert.deepEqual(await moveDate(monday, '11:20', '12:20'), { state: 'OK' });

    for (const sql of [
      `DELETE FROM "TeachingRequirements" WHERE "schoolId" = $1`,
      `DELETE FROM "AvailabilityConstraints" WHERE "schoolId" = $1`,
      `DELETE FROM "CalendarLunches" WHERE "schoolId" = $1`,
      `DELETE FROM "LunchSittings" WHERE "schoolId" = $1`,
      `DELETE FROM "ClassTeacherOpenTimes" WHERE "schoolId" = $1 AND "studentGroupId" IS NOT NULL`,
      `DELETE FROM "CalendarLessons" WHERE "schoolId" = $1 AND "masterLessonId" = ANY ($2::uuid[])`,
      `DELETE FROM "MasterLessons" WHERE "schoolId" = $1 AND id = ANY ($2::uuid[])`,
    ]) {
      await owner.query(sql, sql.includes('$2') ? [s, [lesson, mixMaster, gym]] : [s]);
    }
    await owner.query(`DELETE FROM "StudentGroupMembers" WHERE "studentGroupId" = $1`, [mix]);
    await owner.query(`DELETE FROM "StudentGroups" WHERE id = $1`, [mix]);
    await owner.query(`DELETE FROM "Users" WHERE "schoolId" = $1 AND role = 'STUDENT'`, [s]);
  });

  await check('(kl-o) a change of the template says what it takes out of the calendar, meets a lesson moved for its date, and a draft school’s grundschema is shown to nobody who may not read it', async () => {
    const ending = await master(svenska, g4a, sal1, karin, 1, '10:00', '11:00');
    await owner.query(`UPDATE "MasterLessons" SET "endDate" = $2::date WHERE id = $1`, [ending, await plus(monday, 7)]);
    const first = await dated(ending, svenska, g4a, sal1, karin, monday, '10:00', '11:00');
    const second = await dated(ending, svenska, g4a, sal1, karin, await plus(monday, 7), '10:00', '11:00');
    await owner.query(`INSERT INTO "LessonLogs" ("schoolId", "calendarLessonId", homework, "updatedAt") VALUES ($1, $2, 'Läs kapitel 4', now())`, [s, second]);
    const to = (day: number) => ({ kind: 'TEMPLATE_MOVE' as const, masterLessonId: ending, targetDayOfWeek: day, targetStart: '10:00', targetEnd: '11:00' });

    // A day later is Tuesday the 2nd week after: past the template's own end. One lesson goes, with the homework on it.
    assert.deepEqual(await verdictOf(to(2)), { state: 'OK', removes: { lessons: 1, withLog: 1, withDayWork: 1 } });
    // The same day, and a split, take nothing.
    assert.deepEqual(await verdictOf({ ...to(1), targetStart: '10:00', targetEnd: '11:00' }), { state: 'OK' });

    // The first Monday was moved for its date to the Tuesday (a published exception). A change of the template would carry it
    // to a third day, so it is met as a clash and the lesson stays where it is.
    await owner.query(
      `UPDATE "CalendarLessons" SET date = $2::date, "startsAt" = ($2::date + time '13:00') AT TIME ZONE 'Europe/Stockholm', "endsAt" = ($2::date + time '14:00') AT TIME ZONE 'Europe/Stockholm' WHERE id = $1`,
      [first, tuesday],
    );
    const meets = await verdictOf(to(4));
    assert.deepEqual(kindsOf(meets), ['EXCEPTION']);
    assert.deepEqual((meets as { conflicts: Array<{ other?: unknown }> }).conflicts[0]!.other, { className: '4A', subjectName: 'Svenska', date: tuesday, start: '13:00', end: '14:00' });
    const made = await teacherService.create(g4a, { ...to(4), baseVersion: (await template(ending)).version }, karin);
    const refused = (await adminService.publish(g4a, [made.id], sara)).outcomes;
    assert.equal(refused[0]!.outcome, 'CONFLICT');
    const stays = await one<{ date: string; dow: number }>(`SELECT date::text, extract(isodow FROM date)::int AS dow FROM "CalendarLessons" WHERE id = $1`, [first]);
    assert.deepEqual([stays.date, stays.dow], [tuesday, 2], 'the exception stands on its own day, not on a third');
    assert.equal((await one<{ dayOfWeek: number }>(`SELECT "dayOfWeek" FROM "MasterLessons" WHERE id = $1`, [ending])).dayOfWeek, 1);
    // Once the date has passed it is history, and no longer in the way.
    await owner.query(`UPDATE "CalendarLessons" SET date = current_date - 30, "startsAt" = now() - interval '30 days', "endsAt" = now() - interval '30 days' + interval '1 hour' WHERE id = $1`, [first]);
    assert.equal(kindsOf(await verdictOf(to(4))).includes('EXCEPTION'), false);
    await teacherService.discard(g4a, made.id, 1, karin);

    // A school that publishes through a draft hides its grundschema from teachers; the klasslärare's own check must not show it.
    await owner.query(`INSERT INTO "PublicationSettings" ("schoolId", "publishMode", "updatedAt") VALUES ($1, 'DRAFT', now()) ON CONFLICT ("schoolId") DO UPDATE SET "publishMode" = 'DRAFT'`, [s]);
    try {
      assert.equal(await api.withRls(lars, (tx) => tx.masterLesson.count()), 0, 'a teacher reads no grundschema in a draft school');
      // 4B's Tuesday 10:00-10:30 in Sal 2 is Lars's: Karin asks for the room at that hour, and is told the room is taken, not whose lesson.
      const body = { kind: 'TEMPLATE_MOVE' as const, masterLessonId: ending, targetDayOfWeek: 2, targetStart: '10:00', targetEnd: '10:30', targetRoomId: sal2 };
      const hidden = await teacherService.preview(g4a, body, karin);
      assert.ok(kindsOf(hidden.verdict).includes('ROOM'));
      assert.equal(JSON.stringify(hidden).includes('4B'), false, 'no other class is named');
      assert.equal(JSON.stringify(hidden).includes('Matematik'), false, 'no other subject is named');
      assert.equal((hidden.verdict as { conflicts: Array<{ other?: unknown }> }).conflicts.every((one) => one.other === undefined), true);
      // The administrator reads the same draft in full.
      const draft = await teacherService.create(g4a, { ...body, baseVersion: (await template(ending)).version }, karin);
      const full = (await adminService.drafts(g4a, sara)).find((row) => row.change.id === draft.id)!;
      assert.ok(JSON.stringify(full.verdict).includes('4B'), 'the administrator sees what the draft clashes with');
      // The klasslärare's live check, too: what a draft of the grundschema clashes with is the room, not the lesson. (A date's draft
      // of the same class may name the calendar's lesson, which the teacher reads; another draft's verdict is not this one's.)
      const checked = (await teacherService.check(g4a, karin)).find((row) => row.change.id === draft.id)!;
      assert.equal(JSON.stringify(checked.verdict).includes('4B'), false, `the live check shows no other class: ${JSON.stringify(checked.verdict)}`);
      assert.ok(kindsOf(checked.verdict).includes('ROOM'));
      await teacherService.discard(g4a, draft.id, 1, karin);
    } finally {
      await owner.query(`UPDATE "PublicationSettings" SET "publishMode" = 'DIRECT' WHERE "schoolId" = $1`, [s]);
    }
    await owner.query(`DELETE FROM "CalendarLessons" WHERE id = ANY ($1::uuid[])`, [[first, second]]);
    await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [ending]);
  });

  await check('(kl-o2) a move of the template that takes lessons with a vikarie, a log or a note says so before it is published, and in the outcome when it is (g646)', async () => {
    const ending = await master(svenska, g4a, sal1, karin, 1, '10:00', '11:00');
    await owner.query(`UPDATE "MasterLessons" SET "endDate" = $2::date WHERE id = $1`, [ending, await plus(monday, 7)]);
    const stays = await dated(ending, svenska, g4a, sal1, karin, monday, '10:00', '11:00');
    // The lesson that stays only moves a day, and carries a vikarie, a note and a log on the way: no loss, and no part of what the move takes (g656).
    await owner.query(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, 'SUBSTITUTE')`, [s, stays, lars.userId]);
    await owner.query(`UPDATE "CalendarLessons" SET note = 'Hålls' WHERE id = $1`, [stays]);
    await owner.query(`INSERT INTO "LessonLogs" ("schoolId", "calendarLessonId", homework, "updatedAt") VALUES ($1, $2, 'Läs kapitel 1', now())`, [s, stays]);
    // Four lessons that a move to Tuesday takes (past the template's end): one with a vikarie, one with a lesson log, one with a note, and one that carries nothing. (A lesson in a room of its own is a
    // lesson moved for its date, which the move meets as a clash and does not take: it never reaches this count.)
    const withVikarie = await dated(ending, svenska, g4a, sal1, karin, await plus(monday, 7), '10:00', '11:00');
    await owner.query(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, 'SUBSTITUTE')`, [s, withVikarie, lars.userId]);
    const logged = await dated(ending, svenska, g4a, sal1, karin, await plus(monday, 14), '10:00', '11:00');
    await owner.query(`INSERT INTO "LessonLogs" ("schoolId", "calendarLessonId", homework, "updatedAt") VALUES ($1, $2, 'Läs kapitel 5', now())`, [s, logged]);
    const plain = await dated(ending, svenska, g4a, sal1, karin, await plus(monday, 21), '10:00', '11:00');
    const noted = await dated(ending, svenska, g4a, sal1, karin, await plus(monday, 28), '10:00', '11:00');
    await owner.query(`UPDATE "CalendarLessons" SET note = 'Prov på tisdag' WHERE id = $1`, [noted]);
    const move = { kind: 'TEMPLATE_MOVE' as const, masterLessonId: ending, targetDayOfWeek: 2, targetStart: '10:00', targetEnd: '11:00' };
    // The log counts for withLog; the vikarie and the note are what the log never said, and withDayWork counts all three.
    assert.deepEqual(await verdictOf(move), { state: 'OK', removes: { lessons: 4, withLog: 1, withDayWork: 3 } });
    const made = await teacherService.create(g4a, { ...move, baseVersion: (await template(ending)).version }, karin);
    const outcome = (await adminService.publish(g4a, [made.id], sara)).outcomes[0]!;
    assert.deepEqual(outcome, { id: made.id, outcome: 'PUBLISHED', removed: { lessons: 4, withDayWork: 3 } }, 'the publication says what the preview said');
    assert.deepEqual((await owner.query(`SELECT id FROM "CalendarLessons" WHERE "masterLessonId" = $1 ORDER BY date`, [ending])).rows.map((row: { id: string }) => row.id), [stays], 'the lessons are gone from the calendar, the one that stays stays');
    assert.equal(await one<{ n: number }>(`SELECT count(*)::int AS n FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = ANY ($1::uuid[])`, [[withVikarie, logged, plain, noted]]).then((row) => row.n), 0, 'and what hung on them with them');
    await owner.query(`DELETE FROM "CalendarLessons" WHERE id = $1`, [stays]);
    await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [ending]);
  });

  // The preview says what the publication does (g645 F5, g656 #2/#3): the same change asked of the preview and then carried out, on rows the database holds. The rows are put there by hand, and the lesson's own ids are chosen so that
  // the id alone would keep the wrong row.
  const rowWithId = async (id: string, masterId: string, date: string): Promise<string> => {
    await owner.query(
      `INSERT INTO "CalendarLessons" (id, "schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7::date, ($7::date + time '10:00') AT TIME ZONE 'Europe/Stockholm', ($7::date + time '11:00') AT TIME ZONE 'Europe/Stockholm', now())`,
      [id, s, masterId, svenska, g4a, sal1, date],
    );
    await owner.query(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, 'LEAD')`, [s, id, karin.userId]);
    return id;
  };
  const cleanup = async (masterId: string) => {
    await owner.query(`DELETE FROM "CalendarLessons" WHERE "masterLessonId" = $1`, [masterId]);
    await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [masterId]);
  };
  const survivorsOf = async (masterId: string) => (await owner.query(`SELECT id, date::text AS date FROM "CalendarLessons" WHERE "masterLessonId" = $1 ORDER BY date, id`, [masterId])).rows as Array<{ id: string; date: string }>;

  await check('(kl-o3) two rows of one lesson that land on one day: the preview names the row the publication takes (g645 F5, g656 #2)', async () => {
    const mm = await master(svenska, g4a, sal1, karin, 1, '10:00', '11:00');
    const plainId = '00000000-0000-4000-8000-0000000000a1';
    const vikarieId = 'ffffffff-0000-4000-8000-0000000000a2';
    const day = await plus(monday, 14);
    await rowWithId(plainId, mm, day);
    await rowWithId(vikarieId, mm, day);
    await owner.query(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, 'SUBSTITUTE')`, [s, vikarieId, lars.userId]);
    const move = { kind: 'TEMPLATE_MOVE' as const, masterLessonId: mm, targetDayOfWeek: 2, targetStart: '10:00', targetEnd: '11:00' };
    const preview = await verdictOf(move);
    const made = await teacherService.create(g4a, { ...move, baseVersion: (await template(mm)).version }, karin);
    const outcome = (await adminService.publish(g4a, [made.id], sara)).outcomes[0]!;
    const left = await survivorsOf(mm);
    assert.deepEqual(left.map((row) => row.id), [vikarieId], 'the row with the vikarie keeps the day');
    await cleanup(mm);
    assert.equal((preview as { removes?: { withDayWork: number } }).removes?.withDayWork, (outcome as unknown as { removed: { withDayWork: number } }).removed.withDayWork, 'the preview says what the publication took');
  });

  const handMovedWorld = async () => {
    const mm = await master(svenska, g4a, sal1, karin, 1, '10:00', '11:00');
    await owner.query(`UPDATE "MasterLessons" SET "endDate" = $2::date WHERE id = $1`, [mm, await plus(monday, 7)]);
    const r1 = await dated(mm, svenska, g4a, sal1, karin, monday, '10:00', '11:00');
    const lastDay = await plus(monday, 7);
    const r2 = await dated(mm, svenska, g4a, sal1, karin, lastDay, '10:00', '11:00');
    const beyond = await plus(monday, 14);
    const moved = await teacherService.create(g4a, { kind: 'OCCASION_MOVE', calendarLessonId: r2, baseVersion: (await occasion(r2, lastDay)).version, targetDate: beyond, targetStart: '10:00', targetEnd: '11:00' }, karin);
    const published = (await adminService.publish(g4a, [moved.id], sara)).outcomes[0]!;
    return { mm, r1, r2, beyond };
  };

  await check('(kl-o4) a change that moves nothing, with a row a klasslärare has moved past the template’s end: the preview and the publication leave it (g656 #3)', async () => {
    const { mm, r1, r2 } = await handMovedWorld();
    const move = { kind: 'TEMPLATE_MOVE' as const, masterLessonId: mm, targetDayOfWeek: 1, targetStart: '10:00', targetEnd: '11:00' };
    const preview = await verdictOf(move);
    const made = await teacherService.create(g4a, { ...move, baseVersion: (await template(mm)).version }, karin);
    const outcome = (await adminService.publish(g4a, [made.id], sara)).outcomes[0]!;
    const left = await survivorsOf(mm);
    await cleanup(mm);
    assert.deepEqual(left.map((row) => row.id).sort(), [r1, r2].sort(), 'the row the klasslärare moved is left');
    assert.equal((preview as { removes?: unknown }).removes, undefined, 'and the preview says nothing is taken');
  });

  await check('(kl-o5) the same change with another room is a change of the slot to the editor, which then takes the row too, and the preview says so', async () => {
    const { mm, r1, r2 } = await handMovedWorld();
    const move = { kind: 'TEMPLATE_MOVE' as const, masterLessonId: mm, targetDayOfWeek: 1, targetStart: '10:00', targetEnd: '11:00', targetRoomId: sal2 };
    const preview = await verdictOf(move);
    const made = await teacherService.create(g4a, { ...move, baseVersion: (await template(mm)).version }, karin);
    const outcome = (await adminService.publish(g4a, [made.id], sara)).outcomes[0]!;
    const left = await survivorsOf(mm);
    await cleanup(mm);
    const said = (preview as { removes?: { lessons: number } }).removes?.lessons ?? 0;
    const took = (outcome as unknown as { removed?: { lessons: number } }).removed?.lessons ?? 0;
    assert.equal(said, took, `the preview said ${said} and the publication took ${took}`);
  });

  await check('(kl-p) a läsår that has ended is history, a date outside the läsår is no school day, and the klasslärare’s words are added to the lesson’s note', async () => {
    const oldYear = (
      await one<{ id: string }>(
        `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
         VALUES ($1, 'probe klasslärare förra året', current_date - 400, current_date - 40, false, 'NIOARIG', now()) RETURNING id`,
        [s],
      )
    ).id;
    const g3a = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, '3A', 'CLASS', 3, now()) RETURNING id`, [s, oldYear])).id;
    const oldMaster = (
      await one<{ id: string }>(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, 1, '08:30', '09:30', now()) RETURNING id`,
        [s, oldYear, matte, g3a, karin.userId, sal1],
      )
    ).id;
    await owner.query(`INSERT INTO "ClassTeacherOpenTimes" ("schoolId", "academicYearId", "dayOfWeek", "startTime", "endTime") VALUES ($1, $2, 1, '08:00', '12:00')`, [s, oldYear]);
    await owner.query(`INSERT INTO "ClassTeacherAppointments" ("schoolId", "academicYearId", "studentGroupId", "userId", "appointedByUserId") VALUES ($1, $2, $3, $4, $5)`, [s, oldYear, g3a, karin.userId, sara.userId]);

    // Offered no more, and every change of its grundschema refused by name, also by the database.
    assert.deepEqual((await teacherService.mine(karin)).classes.map((row) => row.name), ['4A']);
    const lessons = (await weekOf(karin, g3a)).template;
    assert.deepEqual(lessons.map((row) => [row.id, row.refusal]), [[oldMaster, 'YEAR_ENDED']]);
    const ended = await refusedWith(() =>
      teacherService.create(g3a, { kind: 'TEMPLATE_MOVE', masterLessonId: oldMaster, baseVersion: lessons[0]!.version, targetDayOfWeek: 1, targetStart: '10:00', targetEnd: '11:00' }, karin),
    );
    assert.deepEqual([ended.status, ended.response.code, (ended.response.params as { reason: string }).reason], [403, 'CLASS_TEACHER_OUTSIDE_FRAME', 'YEAR_ENDED']);
    assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM "ClassTeacherChanges" WHERE "studentGroupId" = $1`, [g3a])).n, 0);

    // A date outside the läsår of the class: the Monday after its last day, inside the hours that are open.
    const afterYear = (await one<{ d: string }>(`SELECT (current_date + 450 + ((8 - extract(isodow FROM current_date + 450)::int) % 7) + 7)::text AS d`)).d;
    const lessonMaster = await master(matte, g4a, sal1, karin, 3, '09:00', '09:30');
    const lesson = await dated(lessonMaster, matte, g4a, sal1, karin, await plus(monday, 2), '09:00', '09:30');
    const wednesday = await plus(monday, 2);
    const version = (await occasion(lesson, wednesday)).version;
    const tooLate = await refusedWith(() =>
      teacherService.create(g4a, { kind: 'OCCASION_MOVE', calendarLessonId: lesson, baseVersion: version, targetDate: afterYear, targetStart: '09:00', targetEnd: '09:30' }, karin),
    );
    assert.deepEqual([tooLate.response.code, (tooLate.response.params as { reason: string }).reason], ['CLASS_TEACHER_OUTSIDE_FRAME', 'TARGET_CLOSED']);

    // The lesson's own note and the klasslärare's: both, not the one in place of the other.
    await owner.query(`UPDATE "CalendarLessons" SET note = 'Ta med gympakläder' WHERE id = $1`, [lesson]);
    const moved = await teacherService.create(
      g4a,
      { kind: 'OCCASION_MOVE', calendarLessonId: lesson, baseVersion: (await occasion(lesson, wednesday)).version, targetDate: thursday, targetStart: '08:00', targetEnd: '08:30', note: 'Flyttad pga besök' },
      karin,
    );
    assert.deepEqual((await adminService.publish(g4a, [moved.id], sara)).outcomes, [{ id: moved.id, outcome: 'PUBLISHED' }]);
    const after = await one<{ date: string; note: string }>(`SELECT date::text, note FROM "CalendarLessons" WHERE id = $1`, [lesson]);
    assert.deepEqual([after.date, after.note], [thursday, 'Ta med gympakläder · Flyttad pga besök']);
  });

  await check('(kl-q) a room changed for a date and published is not written back by a later change of the template: it is met as a clash until the room is put back', async () => {
    const lessonMaster = await master(svenska, g4a, sal1, karin, 1, '10:00', '11:00');
    const lesson = await dated(lessonMaster, svenska, g4a, sal1, karin, monday, '10:00', '11:00');
    const roomOf = async () => (await one<{ roomId: string; start: string }>(`SELECT "roomId", to_char("startsAt" AT TIME ZONE 'Europe/Stockholm', 'HH24:MI') AS start FROM "CalendarLessons" WHERE id = $1`, [lesson]));
    const later = { kind: 'TEMPLATE_MOVE' as const, masterLessonId: lessonMaster, targetDayOfWeek: 1, targetStart: '10:30', targetEnd: '11:30' };

    // Sal 1 is closed for the date, so Karin takes Sal 2 for it, and the schemaläggare publishes: the date's lesson stands in Sal 2.
    const room = await teacherService.create(g4a, { kind: 'OCCASION_ROOM', calendarLessonId: lesson, baseVersion: (await occasion(lesson)).version, targetRoomId: sal2 }, karin);
    assert.deepEqual((await adminService.publish(g4a, [room.id], sara)).outcomes, [{ id: room.id, outcome: 'PUBLISHED' }]);
    assert.equal((await roomOf()).roomId, sal2);

    // Then the template's hour is moved. The change would write the template's room, Sal 1, on every future lesson of it and take
    // the date's room back unasked; it is met as a clash that names the date, in the check and at publication, and nothing moves.
    const meets = await verdictOf(later);
    assert.deepEqual(kindsOf(meets), ['EXCEPTION'], JSON.stringify(meets));
    assert.deepEqual((meets as { conflicts: Array<{ other?: unknown }> }).conflicts[0]!.other, { className: '4A', subjectName: 'Svenska', date: monday, start: '10:00', end: '11:00' });
    const draft = await teacherService.create(g4a, { ...later, baseVersion: (await template(lessonMaster)).version }, karin);
    const refused = (await adminService.publish(g4a, [draft.id], sara)).outcomes;
    assert.deepEqual([refused[0]!.outcome, (refused[0] as { conflicts?: Array<{ kind: string }> }).conflicts?.map((one) => one.kind)], ['CONFLICT', ['EXCEPTION']]);
    assert.deepEqual(await roomOf(), { roomId: sal2, start: '10:00' }, 'the date keeps its room and its hour');
    assert.equal((await one<{ startTime: string }>(`SELECT "startTime"::text FROM "MasterLessons" WHERE id = $1`, [lessonMaster])).startTime, '10:00:00', 'and the template is unchanged');

    // The way out is three steps: a change of the template waits for the lesson (PENDING_TEMPLATE_CHANGE), so it is thrown first;
    // the room is put back for the date (a room change to the template's own); and then the change is written again, goes through,
    // and brings the date along, in the template's room, as it should.
    const waiting = await one<{ rev: number }>(`SELECT rev FROM "ClassTeacherChanges" WHERE id = $1`, [draft.id]);
    await teacherService.discard(g4a, draft.id, waiting.rev, karin);
    const back = await teacherService.create(g4a, { kind: 'OCCASION_ROOM', calendarLessonId: lesson, baseVersion: (await occasion(lesson)).version, targetRoomId: sal1 }, karin);
    assert.deepEqual((await adminService.publish(g4a, [back.id], sara)).outcomes, [{ id: back.id, outcome: 'PUBLISHED' }]);
    assert.deepEqual(await verdictOf(later), { state: 'OK' });
    const again = await teacherService.create(g4a, { ...later, baseVersion: (await template(lessonMaster)).version }, karin);
    assert.deepEqual((await adminService.publish(g4a, [again.id], sara)).outcomes, [{ id: again.id, outcome: 'PUBLISHED' }]);
    assert.deepEqual(await roomOf(), { roomId: sal1, start: '10:30' });

    await owner.query(`DELETE FROM "CalendarLessons" WHERE id = $1`, [lesson]);
    await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [lessonMaster]);
  });

  await check('(kl-r) a room the school shares holds two classes whose pupils fit and refuses three, and the klasslärare’s verdict says what the editor’s own check says, for the template and for a date', async () => {
    const g4c = await groupOf('4C');
    const aula = await roomOf('Aula');
    await owner.query(`UPDATE "Rooms" SET "canBeShared" = true, capacity = 20 WHERE id = $1`, [aula]);
    await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "placementSharedMode", "updatedAt") VALUES ($1, false, '11:00', '13:00', 30, 'HARD', now()) ON CONFLICT ("schoolId") DO UPDATE SET "placementSharedMode" = 'HARD'`, [s]);
    // Eight pupils in each of the three classes: two fit twenty seats, three do not.
    for (const [label, group] of [['a', g4a], ['b', g4b], ['c', g4c]] as const) {
      await owner.query(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "studentGroupId", "authId", "isActive", "updatedAt")
         SELECT $1, $2 || n || '@example.invalid', 'elev' || n, 'Probe', 'STUDENT', $3, gen_random_uuid(), true, now() FROM generate_series(1, 8) n`,
        [s, `${marker}-kl-aula-${label}`, group],
      );
    }
    const mine = await master(svenska, g4a, sal1, karin, 1, '11:00', '12:00');
    const mineDated = await dated(mine, svenska, g4a, sal1, karin, monday, '11:00', '12:00');
    const theirs = await master(matte, g4b, aula, lars, 4, '10:00', '11:00');
    const theirsDated = await dated(theirs, matte, g4b, aula, lars, thursday, '10:00', '11:00');
    const intoTheHall = { targetDayOfWeek: 4, targetStart: '10:00', targetEnd: '11:00', targetRoomId: aula };
    const templateVerdict = () => verdictOf({ kind: 'TEMPLATE_MOVE', masterLessonId: mine, ...intoTheHall });
    const dateVerdict = () => verdictOf({ kind: 'OCCASION_MOVE', calendarLessonId: mineDated, targetDate: thursday, targetStart: '10:00', targetEnd: '11:00', targetRoomId: aula });
    /** What the editor's own check (findConflicts, the one a hand edit and the swaps of G1 are applied through) says of the same hour in the same room. */
    const editorsKinds = async () =>
      (
        await api.withRls(sara, async (tx) =>
          masters.findConflicts(
            tx,
            await rostersOfYear(tx, sara, year),
            { id: mine, academicYearId: year, studentGroupId: g4a, subjectId: svenska },
            { dayOfWeek: 4, startMinutes: 600, endMinutes: 660, teacherId: karin.userId!, coTeacherId: null, roomId: aula, extraGroupIds: [], studentIds: [] },
          ),
        )
      ).map((one) => one.kind);

    // Two classes, sixteen pupils in a hall of twenty: the klasslärare may put 4A beside 4B, as the editor may.
    assert.deepEqual(await templateVerdict(), { state: 'OK' });
    assert.deepEqual(await dateVerdict(), { state: 'OK' });
    assert.deepEqual(await editorsKinds(), []);

    // A third class in the hall at the same hour: twenty-four pupils, and the hour is refused by all of them.
    const third = await master(engelska, g4c, aula, unlucky, 4, '10:00', '11:00');
    const thirdDated = await dated(third, engelska, g4c, aula, unlucky, thursday, '10:00', '11:00');
    // The hall cannot hold the three together, so each of the two lessons already there is a clash of its own, as the editor counts them.
    assert.deepEqual(await editorsKinds(), ['ROOM', 'ROOM']);
    assert.deepEqual(kindsOf(await templateVerdict()), ['ROOM', 'ROOM']);
    assert.deepEqual(kindsOf(await dateVerdict()), ['ROOM', 'ROOM']);
    // The template: the draft is written, and the publisher is told the same at publication, the lesson staying where it was.
    const draft = await teacherService.create(g4a, { kind: 'TEMPLATE_MOVE', masterLessonId: mine, ...intoTheHall, baseVersion: (await template(mine)).version }, karin);
    const refused = (await adminService.publish(g4a, [draft.id], sara)).outcomes[0] as { outcome: string; conflicts?: Array<{ kind: string }> };
    assert.deepEqual([refused.outcome, refused.conflicts?.map((one) => one.kind)], ['CONFLICT', ['ROOM', 'ROOM']]);
    assert.equal((await one<{ dayOfWeek: number }>(`SELECT "dayOfWeek" FROM "MasterLessons" WHERE id = $1`, [mine])).dayOfWeek, 1);
    await teacherService.discard(g4a, draft.id, (await one<{ rev: number }>(`SELECT rev FROM "ClassTeacherChanges" WHERE id = $1`, [draft.id])).rev, karin);
    await owner.query(`DELETE FROM "CalendarLessons" WHERE id = $1`, [thirdDated]);
    await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [third]);

    // One date's room: a lesson of 4A on the Thursday at the hour 4B is in the hall. The verdict and the gate of the room change
    // (CalendarLessonsService.changeRoom, with G3's own test of the shared room) agree, in both directions.
    const there = await master(matte, g4a, sal1, karin, 4, '10:00', '11:00');
    const thereDated = await dated(there, matte, g4a, sal1, karin, thursday, '10:00', '11:00');
    await owner.query(`DELETE FROM "CalendarLessons" WHERE id = $1`, [mineDated]);
    await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [mine]);
    const inTheHall = () => verdictOf({ kind: 'OCCASION_ROOM', calendarLessonId: thereDated, targetRoomId: aula });
    assert.deepEqual(await inTheHall(), { state: 'OK' });
    const roomChange = await teacherService.create(g4a, { kind: 'OCCASION_ROOM', calendarLessonId: thereDated, baseVersion: (await occasion(thereDated, thursday)).version, targetRoomId: aula }, karin);
    assert.deepEqual((await adminService.publish(g4a, [roomChange.id], sara)).outcomes, [{ id: roomChange.id, outcome: 'PUBLISHED' }]);
    assert.equal((await one<{ roomId: string }>(`SELECT "roomId" FROM "CalendarLessons" WHERE id = $1`, [thereDated])).roomId, aula);
    // Put back, and a third class comes to the hall that hour: the verdict says ROOM and the publication of a draft written meanwhile is refused.
    await owner.query(`UPDATE "CalendarLessons" SET "roomId" = $2 WHERE id = $1`, [thereDated, sal1]);
    const crowd = await master(engelska, g4c, aula, unlucky, 4, '10:00', '11:00');
    const crowdDated = await dated(crowd, engelska, g4c, aula, unlucky, thursday, '10:00', '11:00');
    assert.deepEqual(kindsOf(await inTheHall()), ['ROOM', 'ROOM']);
    const crowded = await teacherService.create(g4a, { kind: 'OCCASION_ROOM', calendarLessonId: thereDated, baseVersion: (await occasion(thereDated, thursday)).version, targetRoomId: aula }, karin);
    const gate = (await adminService.publish(g4a, [crowded.id], sara)).outcomes[0] as { outcome: string; conflicts?: Array<{ kind: string }> };
    assert.deepEqual([gate.outcome, gate.conflicts?.map((one) => one.kind)], ['CONFLICT', ['ROOM', 'ROOM']]);
    assert.equal((await one<{ roomId: string }>(`SELECT "roomId" FROM "CalendarLessons" WHERE id = $1`, [thereDated])).roomId, sal1);
    // The day operations' own door for the same room change says the same, so the verdict never promises what the gate refuses.
    const direct = await refusedWith(() => calendar.changeRoom(thereDated, { roomId: aula }, sara));
    assert.equal(direct.status, 409);
    await teacherService.discard(g4a, crowded.id, (await one<{ rev: number }>(`SELECT rev FROM "ClassTeacherChanges" WHERE id = $1`, [crowded.id])).rev, karin);

    await owner.query(`DELETE FROM "CalendarLessons" WHERE "schoolId" = $1 AND id = ANY ($2::uuid[])`, [s, [thereDated, crowdDated, theirsDated, mineDated]]);
    await owner.query(`DELETE FROM "MasterLessons" WHERE "schoolId" = $1 AND id = ANY ($2::uuid[])`, [s, [there, crowd, theirs, mine]]);
    await owner.query(`DELETE FROM "LunchSettings" WHERE "schoolId" = $1`, [s]);
    await owner.query(`DELETE FROM "Users" WHERE "schoolId" = $1 AND role = 'STUDENT'`, [s]);
    await owner.query(`DELETE FROM "StudentGroups" WHERE id = $1`, [g4c]);
  });

  await check('(kl-s) a lesson an exam week has cancelled, and the replacement lesson it laid, meet the klasslärare as named reasons and never as an error', async () => {
    const activities = new ScheduleActivitiesService(api, realtime, notifications);
    // A replacement lesson is laid for a class that has pupils to be on it.
    await owner.query(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "studentGroupId", "authId", "isActive", "updatedAt")
       VALUES ($1, $2, 'Ella', 'Probe', 'STUDENT', $3, gen_random_uuid(), true, now())`,
      [s, `${marker}-kl-prov-elev@example.invalid`, g4a],
    );
    // The replacement lesson's subject is one that does not count towards the timplan (the minutes go as credits).
    const prov = (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, code, "countsTowardTimplan", "updatedAt") VALUES ($1, 'Prov', 'KLPR', false, now()) RETURNING id`, [s])).id;
    const examMaster = await master(matte, g4a, sal1, karin, 2, '09:00', '10:00');
    const examDated = await dated(examMaster, matte, g4a, sal1, karin, tuesday, '09:00', '10:00');
    const reasonOf = async (id: string) => (await weekOf(karin, g4a, tuesday)).occasions.find((row) => row.id === id)?.refusal;

    // A draft written before the exam week was laid: the date's room (a change of the template for the same lesson waits behind it).
    const roomDraft = await teacherService.create(g4a, { kind: 'OCCASION_ROOM', calendarLessonId: examDated, baseVersion: (await occasion(examDated, tuesday)).version, targetRoomId: sal2 }, karin);

    // The exam: a schedule activity (D3) for 4A over the lesson's hour, which cancels the lesson and lays one replacement lesson.
    const made = await activities.create(
      { academicYearId: year, name: 'Prov i matematik 4A', fromDate: tuesday, toDate: tuesday, startTime: '09:00', endTime: '10:00', scope: 'GROUPS', groupIds: [g4a], replacementSubjectId: prov, teachers: [{ studentGroupId: g4a, teacherId: lars.userId! }], notify: false },
      sara,
    );
    assert.equal(made.cancelled >= 1, true, 'the activity cancelled the lesson');
    assert.equal((await one<{ status: string }>(`SELECT status FROM "CalendarLessons" WHERE id = $1`, [examDated])).status, 'CANCELLED');
    const replacement = await one<{ id: string }>(`SELECT sal."calendarLessonId" AS id FROM "ScheduleActivityLessons" sal WHERE sal."activityId" = $1`, [made.activity.id]);
    assert.ok(replacement, 'the activity laid a replacement lesson');

    // The week names both: the cancelled lesson and the replacement lesson are not the klasslärare's to change, with a reason each.
    const cancelledReason = await reasonOf(examDated);
    const replacementReason = await reasonOf(replacement.id);
    assert.equal(cancelledReason, 'NOT_SCHEDULED');
    assert.equal(replacementReason, 'NOT_A_REGULAR_LESSON');
    // A new draft against either is refused at the door with the reason and its code: a 403, never a 500.
    for (const [id, reason] of [[examDated, cancelledReason], [replacement.id, replacementReason]] as const) {
      for (const kind of ['OCCASION_CANCEL', 'OCCASION_ROOM', 'OCCASION_MOVE'] as const) {
        const body = {
          kind,
          calendarLessonId: id,
          baseVersion: 'a'.repeat(32),
          ...(kind === 'OCCASION_ROOM' ? { targetRoomId: sal2 } : {}),
          ...(kind === 'OCCASION_MOVE' ? { targetDate: tuesday, targetStart: '10:00', targetEnd: '11:00' } : {}),
        };
        const refused = await refusedWith(() => teacherService.create(g4a, body, karin));
        assert.deepEqual([refused.status, refused.response.code], [403, 'CLASS_TEACHER_OUTSIDE_FRAME'], `${kind} on ${String(reason)}`);
        assert.equal((refused.response.params as { reason: string }).reason, reason);
      }
    }
    // The preview says the same without writing: a verdict that is a refusal with the reason, not an error.
    for (const [id, reason] of [[examDated, cancelledReason], [replacement.id, replacementReason]] as const) {
      const previewed = (await teacherService.preview(g4a, { kind: 'OCCASION_CANCEL', calendarLessonId: id }, karin)).verdict;
      assert.deepEqual(previewed, { state: 'REFUSED', reason });
    }

    // The draft written before the exam week: its lesson has changed under it, and the check, the list and the publication say so.
    const checked = (await teacherService.check(g4a, karin)).find((row) => row.change.id === roomDraft.id)!;
    assert.ok(['STALE', 'REFUSED'].includes(checked.verdict.state), `the room draft reads as ${checked.verdict.state}`);
    const seen = (await adminService.drafts(g4a, sara)).find((row) => row.change.id === roomDraft.id)!;
    assert.ok(['STALE', 'REFUSED'].includes(seen.verdict.state));
    const published = (await adminService.publish(g4a, [roomDraft.id], sara)).outcomes[0] as { outcome: string };
    assert.ok(['STALE', 'REFUSED'].includes(published.outcome), `publishing the room draft answers ${published.outcome}`);
    assert.equal((await one<{ roomId: string }>(`SELECT "roomId" FROM "CalendarLessons" WHERE id = $1`, [examDated])).roomId, sal1, 'the cancelled lesson keeps its room');
    await teacherService.discard(g4a, roomDraft.id, (await one<{ rev: number }>(`SELECT rev FROM "ClassTeacherChanges" WHERE id = $1`, [roomDraft.id])).rev, karin);

    // A draft for the template's hour, written after, goes on over the cancelled lesson: it is judged and published, and the
    // cancelled lesson, which no change of the template moves, stays cancelled where it was.
    const hourDraft = await teacherService.create(g4a, { kind: 'TEMPLATE_MOVE', masterLessonId: examMaster, baseVersion: (await template(examMaster)).version, targetDayOfWeek: 2, targetStart: '08:00', targetEnd: '09:00' }, karin);
    const hourVerdict = (await teacherService.check(g4a, karin)).find((row) => row.change.id === hourDraft.id)!.verdict;
    assert.ok(['OK', 'CONFLICT'].includes(hourVerdict.state), `the template draft reads as ${hourVerdict.state}`);
    const hourOutcome = (await adminService.publish(g4a, [hourDraft.id], sara)).outcomes[0] as { outcome: string };
    assert.equal(hourOutcome.outcome, 'PUBLISHED');
    const after = await one<{ status: string; start: string }>(`SELECT status, to_char("startsAt" AT TIME ZONE 'Europe/Stockholm', 'HH24:MI') AS start FROM "CalendarLessons" WHERE id = $1`, [examDated]);
    assert.deepEqual([after.status, after.start], ['CANCELLED', '09:00']);

    // Taking the exam week away goes through with the template moved since (the editor's reversal knows a lesson whose template has
    // moved: it does not put the old hour back beside the new one), and the klasslärare's week is read as ever. The class has the lesson
    // in the week: the template went to 08:00 after the exam week was laid and wrote no row for it (the cancelled one stood where it
    // was), so the cancelled row goes to the template's hour and is a lesson again, said in the answer (it was deleted, and the day
    // stood without the lesson, until the next publication).
    // (The exam planner lets the replacement lesson's room go first, freeTheRooms, as the removal of any activity asks of whoever calls it:
    // the room the replacement lesson holds is what would keep the class's lesson cancelled, at its old hour or at its new one.)
    await owner.query(`UPDATE "CalendarLessons" SET "roomId" = NULL WHERE id = $1`, [replacement.id]);
    const removed = await activities.remove(made.activity.id, sara);
    assert.deepEqual(removed.relocated, [{ lessonId: examDated, from: tuesday, to: tuesday }]);
    assert.deepEqual(removed.removedTemplateMoved, []);
    const carried = await one<{ status: string; cancelCause: string | null; start: string; end: string }>(
      `SELECT status, "cancelCause", to_char("startsAt" AT TIME ZONE 'Europe/Stockholm', 'HH24:MI') AS start, to_char("endsAt" AT TIME ZONE 'Europe/Stockholm', 'HH24:MI') AS "end" FROM "CalendarLessons" WHERE id = $1`,
      [examDated],
    );
    assert.deepEqual([carried.status, carried.cancelCause, carried.start, carried.end], ['SCHEDULED', null, '08:00', '09:00']);
    assert.equal((await weekOf(karin, g4a, tuesday)).className, '4A');
    assert.deepEqual(
      (await template(examMaster)).start,
      '08:00',
    );
    await owner.query(`DELETE FROM "CalendarLessons" WHERE "schoolId" = $1 AND "masterLessonId" = $2`, [s, examMaster]);
    await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [examMaster]);
    await owner.query(`DELETE FROM "Users" WHERE "schoolId" = $1 AND role = 'STUDENT'`, [s]);
  });

  await check('(kl-t) a lesson Generera wrote from a förläggning is not the klasslärare’s to move: listed refused, a draft refused with the reason, and a draft written before it was placed is REFUSED at publication, not CONFLICT with nothing in it', async () => {
    // A lesson of 4A’s template that nothing has placed and no draft waits for: Tuesday 08:30, in the open hours.
    const mP = await master(svenska, g4a, sal1, karin, 2, '08:30', '09:30');
    const before = await template(mP);
    assert.equal(before.refusal, null);
    const made = await teacherService.create(g4a, { kind: 'TEMPLATE_MOVE', masterLessonId: mP, baseVersion: before.version, targetDayOfWeek: 2, targetStart: '10:00', targetEnd: '11:00' }, karin);
    // Generera writes the lesson from a förläggning on the timplanspost.
    await owner.query(`UPDATE "MasterLessons" SET "fromPlacement" = true WHERE id = $1`, [mP]);
    try {
      assert.equal((await template(mP)).refusal, 'LESSON_IS_PLACED', 'the week lists the lesson as refused, with its reason');
      const checked = (await teacherService.check(g4a, karin)).find((row) => row.change.id === made.id)!;
      assert.deepEqual(checked.verdict, { state: 'REFUSED', reason: 'LESSON_IS_PLACED' });
      const seen = (await adminService.drafts(g4a, sara)).find((row) => row.change.id === made.id)!;
      assert.deepEqual(seen.verdict, { state: 'REFUSED', reason: 'LESSON_IS_PLACED' });
      const rev = (await one<{ rev: number }>(`SELECT rev FROM "ClassTeacherChanges" WHERE id = $1`, [made.id])).rev;
      assert.deepEqual((await adminService.publish(g4a, [made.id], sara)).outcomes, [{ id: made.id, outcome: 'REFUSED', reason: 'LESSON_IS_PLACED' }]);
      const row = await one<{ dayOfWeek: number; startTime: string }>(`SELECT "dayOfWeek", "startTime"::text FROM "MasterLessons" WHERE id = $1`, [mP]);
      assert.deepEqual([row.dayOfWeek, row.startTime], [2, '08:30:00'], 'the lesson was not moved');
      const draft = await one<{ status: string; rev: number }>(`SELECT status, rev FROM "ClassTeacherChanges" WHERE id = $1`, [made.id]);
      assert.deepEqual([draft.status, draft.rev], ['DRAFT', rev], 'a draft refused when it was judged is left a draft at its revision');
      await teacherService.discard(g4a, made.id, rev, karin);

      // And a new draft for it is refused as it is written, by its reason, with nothing written.
      const version = (await template(mP)).version;
      const refused = await refusedWith(() => teacherService.create(g4a, { kind: 'TEMPLATE_MOVE', masterLessonId: mP, baseVersion: version, targetDayOfWeek: 2, targetStart: '10:00', targetEnd: '11:00' }, karin));
      assert.deepEqual([refused.status, refused.response.code, refused.response.params], [403, 'CLASS_TEACHER_OUTSIDE_FRAME', { reason: 'LESSON_IS_PLACED' }]);
      assert.equal((await one<{ n: string }>(`SELECT count(*) AS n FROM "ClassTeacherChanges" WHERE "masterLessonId" = $1`, [mP])).n, '0');
    } finally {
      await owner.query(`UPDATE "MasterLessons" SET "fromPlacement" = false WHERE id = $1`, [mP]);
    }
    // The same race: the förläggning wrote it between the judging and the writing. The editor says LESSON_IS_PLACED and the outcome says what
    // it is (the draft was judged OK before the lesson was marked, so the mark is put on at the editor's own refusal).
    const second = await teacherService.create(g4a, { kind: 'TEMPLATE_MOVE', masterLessonId: mP, baseVersion: (await template(mP)).version, targetDayOfWeek: 2, targetStart: '10:00', targetEnd: '11:00' }, karin);
    const winner = new (class extends MasterLessonsService {
      override async update(...args: Parameters<MasterLessonsService['update']>): ReturnType<MasterLessonsService['update']> {
        await owner.query(`UPDATE "MasterLessons" SET "fromPlacement" = true WHERE id = $1`, [mP]);
        try {
          return await super.update(...args);
        } finally {
          await owner.query(`UPDATE "MasterLessons" SET "fromPlacement" = false WHERE id = $1`, [mP]);
        }
      }
    })(api, realtime, notifications);
    const racing = new ClassTeacherAdminService(api, new ClassTeacherEngine(api, winner, calendar, notifications, realtime));
    const outcome = (await racing.publish(g4a, [second.id], sara)).outcomes[0]!;
    assert.deepEqual(outcome, { id: second.id, outcome: 'REFUSED', reason: 'LESSON_IS_PLACED' });
    await teacherService.discard(g4a, second.id, (await one<{ rev: number }>(`SELECT rev FROM "ClassTeacherChanges" WHERE id = $1`, [second.id])).rev, karin);
    await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [mP]);
  });


  // ---------------------------------------------------------------------------------------------------------------------------------
  // E5a, R4: a draft is one transaction. A class of its own (4R) with its own klasslärare and room, so that nothing the other checks left is in the way of a draft here, and the REAL
  // notices and appsändning, as the API has them (a notice written in a transaction that rolled back must not be left behind).
  // ---------------------------------------------------------------------------------------------------------------------------------
  const realNotifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as never);
  const realRealtime = new RealtimeService(new Proxy({}, { get: () => () => undefined }) as never);
  const rMasters = new MasterLessonsService(api, realRealtime, realNotifications);
  const rCalendar = new CalendarLessonsService(api, realRealtime, realNotifications);
  const rEngine = new ClassTeacherEngine(api, rMasters, rCalendar, realNotifications, realRealtime);
  const rAdmin = new ClassTeacherAdminService(api, rEngine);
  const rTeacher = new ClassTeacherService(api, rEngine);
  const rMass = new MassEditService(api, rMasters, new ScheduleVersionsService(api, realNotifications), new LessonSplitService(api, realRealtime, rMasters));
  const g4r = await groupOf('4R');
  const rita = await person('TEACHER', 'rita');
  const sal5 = await roomOf('Sal 5');
  await owner.query(`INSERT INTO "ClassTeacherAppointments" ("schoolId", "academicYearId", "studentGroupId", "userId", "appointedByUserId") VALUES ($1, $2, $3, $4, $5)`, [s, year, g4r, rita.userId, sara.userId]);
  await owner.query(
    `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "studentGroupId", "authId", "isActive", "updatedAt")
     SELECT $1, 'kl-r'||g||'-${marker}@example.invalid', 'R'||g, 'Probe', 'STUDENT', $2, gen_random_uuid(), true, now() FROM generate_series(1, 12) g`,
    [s, g4r],
  );
  const mR = await master(matte, g4r, sal5, rita, 1, '08:30', '09:30');
  const rMonday = await plus(monday, 21);
  const KINDS = ['OCCASION_CANCEL', 'OCCASION_ROOM', 'OCCASION_MOVE', 'TEMPLATE_MOVE', 'TEMPLATE_SPLIT'] as const;
  type Kind = (typeof KINDS)[number];
  interface Round {
    id: string;
    kind: Kind;
    lessonId: string | null;
    masterId: string | null;
  }
  /** What a round of the class leaves behind is taken away: the drafts, the dated lessons of the Monday and the template lessons that are not the base one. */
  const clearClass = async () => {
    await owner.query(`DELETE FROM "ClassTeacherChanges" WHERE "studentGroupId" = $1`, [g4r]);
    await owner.query(`DELETE FROM "CalendarLessons" WHERE "schoolId" = $1 AND "studentGroupId" = $2 AND "masterLessonId" = $3`, [s, g4r, mR]);
    await owner.query(`DELETE FROM "MasterLessons" WHERE "studentGroupId" = $1 AND id <> $2`, [g4r, mR]);
  };
  /** A draft of the kind for a lesson of its own, written by Rita through the service. */
  const draftOf = async (kind: Kind): Promise<Round> => {
    if (kind === 'OCCASION_CANCEL' || kind === 'OCCASION_ROOM' || kind === 'OCCASION_MOVE') {
      const lessonId = await dated(mR, matte, g4r, sal5, rita, rMonday, '08:30', '09:30');
      const version = (await teacherService.week(g4r, { from: rMonday }, rita)).occasions.find((row) => row.id === lessonId)!.version;
      const body =
        kind === 'OCCASION_CANCEL'
          ? { kind, calendarLessonId: lessonId, baseVersion: version }
          : kind === 'OCCASION_ROOM'
            ? { kind, calendarLessonId: lessonId, baseVersion: version, targetRoomId: sal2 }
            : { kind, calendarLessonId: lessonId, baseVersion: version, targetDate: await plus(rMonday, 1), targetStart: '11:00', targetEnd: '11:30' };
      return { id: (await rTeacher.create(g4r, body, rita)).id, kind, lessonId, masterId: null };
    }
    const [dow, from, to] = kind === 'TEMPLATE_MOVE' ? [3, '08:00', '09:00'] : [2, '09:00', '10:30'];
    const masterId = await master(svenska, g4r, sal5, rita, dow, from, to);
    const version = (await teacherService.week(g4r, { from: monday }, rita)).template.find((row) => row.id === masterId)!.version;
    const body =
      kind === 'TEMPLATE_MOVE'
        ? { kind, masterLessonId: masterId, baseVersion: version, targetDayOfWeek: 4, targetStart: '08:00', targetEnd: '09:00' }
        : { kind, masterLessonId: masterId, baseVersion: version, targetDayOfWeek: 3, targetStart: '11:00', targetEnd: '11:30', keepEnd: '10:00' };
    return { id: (await rTeacher.create(g4r, body, rita)).id, kind, lessonId: null, masterId };
  };
  /** What the lesson (or the class's template) looks like: the same string before a draft is published and after a publication that rolled back. */
  const lessonLook = async (round: Round): Promise<string> =>
    round.lessonId
      ? JSON.stringify(await all(`SELECT status::text, "roomId", date::text, to_char("startsAt" AT TIME ZONE 'Europe/Stockholm', 'HH24:MI') AS "start" FROM "CalendarLessons" WHERE id = $1`, [round.lessonId]))
      : JSON.stringify(await all(`SELECT "dayOfWeek", "startTime"::text, "endTime"::text, "roomId" FROM "MasterLessons" WHERE "studentGroupId" = $1 ORDER BY "dayOfWeek", "startTime", id`, [g4r]));
  const noticesNow = async () => Number((await one<{ n: string }>(`SELECT count(*) AS n FROM "Notifications" WHERE "schoolId" = $1`, [s])).n);
  const draftRow = async (id: string) => one<{ status: string; rev: number }>(`SELECT status, rev FROM "ClassTeacherChanges" WHERE id = $1`, [id]);
  const deadlocked = (error: unknown): boolean => {
    const e = error as { code?: unknown; message?: unknown; getResponse?: () => unknown };
    const body = typeof e?.getResponse === 'function' ? (e.getResponse() as { code?: unknown }) : undefined;
    return sqlStateOf(error) === '40P01' || e?.code === 'P2034' || body?.code === 'WRITE_CONFLICT' || /deadlock/i.test(String(e?.message ?? ''));
  };

  await check('(kl-l4) two who publish one draft at once, the second 0 to 78 ms behind, carry it out once, for each of the five kinds: one PUBLISHED and one GONE, the lesson changed once', async () => {
    const rounds = Number(process.env['KL_ROUNDS'] ?? '6');
    const step = Number(process.env['KL_STEP_MS'] ?? '2');
    for (const kind of KINDS) {
      const tally: Record<string, number> = {};
      for (let round = 1; round <= rounds; round += 1) {
        await clearClass();
        const draft = await draftOf(kind);
        const before = await lessonLook(draft);
        const lag = step * (round % 40);
        const both = await Promise.allSettled([
          rAdmin.publish(g4r, [draft.id], sara),
          (async () => {
            if (lag > 0) await sleep(lag);
            return rAdmin.publish(g4r, [draft.id], sara);
          })(),
        ]);
        const failed = both.filter((one) => one.status === 'rejected') as PromiseRejectedResult[];
        assert.deepEqual(failed.map((one) => String(one.reason)), [], `${kind} round ${round}: nobody is refused with an error`);
        // A publisher that starts after the first has committed names a draft that is no longer waiting: the answer has it, as GONE (#590), never an empty list.
        const outcomes = both.map((one) => (one as PromiseFulfilledResult<{ outcomes: Array<{ outcome: string }> }>).value.outcomes[0]?.outcome ?? 'EMPTY').sort();
        tally[outcomes.join('+')] = (tally[outcomes.join('+')] ?? 0) + 1;
        assert.deepEqual(outcomes, ['GONE', 'PUBLISHED'], `${kind} round ${round} (lag ${lag} ms): ${outcomes.join(' + ')}`);
        assert.notEqual(await lessonLook(draft), before, `${kind} round ${round}: the lesson was changed`);
        const record = await draftRow(draft.id);
        assert.deepEqual([record.status, record.rev], ['PUBLISHED', 2], `${kind} round ${round}: published once`);
        if (kind === 'TEMPLATE_SPLIT') {
          const parts = await all<{ s: string; e: string }>(`SELECT "startTime"::text AS s, "endTime"::text AS e FROM "MasterLessons" WHERE "studentGroupId" = $1 AND "subjectId" = $2 ORDER BY "dayOfWeek", "startTime"`, [g4r, svenska]);
          assert.equal(parts.length, 2, `${kind} round ${round}: the lesson is split once (${parts.map((part) => `${part.s}-${part.e}`).join(', ')})`);
        }
      }
      if (process.env['KL_SHOW']) console.log(`kl-l4 ${kind}: ${rounds} rounds ${JSON.stringify(tally)}`);
    }
    await clearClass();
  });

  await check('(kl-l5) a publication that fails after each step leaves the lesson and the draft in agreement, for each kind: rolled back whole (the draft untouched, no notice behind) or done whole', async () => {
    const engineAny = rEngine as unknown as { evaluate: unknown; carryOut: unknown };
    const original = { evaluate: engineAny.evaluate, carryOut: engineAny.carryOut as (...args: unknown[]) => Promise<void> };
    const realWithRls = api.withRls.bind(api);
    const restore = () => {
      engineAny.evaluate = original.evaluate;
      engineAny.carryOut = original.carryOut;
      (api as unknown as { withRls: unknown }).withRls = realWithRls;
    };
    try {
      for (const kind of KINDS) {
        for (const point of ['after the lock', 'after the judging', 'after the lesson is written', 'at the mark', 'the COMMIT answer lost'] as const) {
          await clearClass();
          const draft = await draftOf(kind);
          const before = await lessonLook(draft);
          const draftBefore = await draftRow(draft.id);
          const noticesBefore = await noticesNow();
          const boom = new Error(`probe: ${point}`);
          if (point === 'after the lock') engineAny.evaluate = async () => { throw boom; };
          if (point === 'after the judging') engineAny.carryOut = async () => { throw boom; };
          if (point === 'after the lesson is written') engineAny.carryOut = async (...args: unknown[]) => { await original.carryOut.apply(rEngine, args); throw boom; };
          if (point === 'at the mark') {
            await owner.query(`CREATE OR REPLACE FUNCTION probe_kl_r4() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'probe: the mark' USING ERRCODE = 'XX001'; END $f$`);
            await owner.query(`DROP TRIGGER IF EXISTS probe_kl_r4 ON "ClassTeacherChanges"`);
            await owner.query(`CREATE TRIGGER probe_kl_r4 BEFORE UPDATE ON "ClassTeacherChanges" FOR EACH ROW WHEN (OLD.id = '${draft.id}'::uuid AND NEW.status = 'PUBLISHED') EXECUTE FUNCTION probe_kl_r4()`);
          }
          const change = (await api.withRls(sara, (tx) => tx.classTeacherChange.findUnique({ where: { id: draft.id } })))!;
          if (point === 'the COMMIT answer lost') {
            let armed = true;
            (api as unknown as { withRls: unknown }).withRls = async (user: AuthenticatedUser, body: (tx: never) => Promise<unknown>, options?: unknown) => {
              const result = await (realWithRls as (...a: unknown[]) => Promise<unknown>)(user, body, options);
              if (armed) {
                armed = false;
                throw new Error('probe: the answer was lost');
              }
              return result;
            };
          }
          let said: { outcome: string } | null = null;
          try {
            said = await rEngine.publishOne(sara, change);
          } finally {
            restore();
            if (point === 'at the mark') {
              await owner.query(`DROP TRIGGER probe_kl_r4 ON "ClassTeacherChanges"`);
              await owner.query(`DROP FUNCTION probe_kl_r4()`);
            }
          }
          const after = await lessonLook(draft);
          const record = await draftRow(draft.id);
          const label = `${kind}, ${point}`;
          if (point === 'the COMMIT answer lost') {
            // The transaction committed whole: the lesson is changed AND the draft is published, and the engine reads that off the draft's row and says PUBLISHED.
            assert.equal(said.outcome, 'PUBLISHED', `${label}: the row says it was published`);
            assert.notEqual(after, before, `${label}: the lesson is changed`);
            assert.deepEqual([record.status, record.rev], ['PUBLISHED', draftBefore.rev + 1], `${label}: and the draft is published`);
          } else {
            // Rolled back whole: the draft is a draft as it was, and the answer says so (FAILED) and does not throw.
            assert.equal(said.outcome, 'FAILED', `${label}: the answer is FAILED, not an error`);
            assert.equal(after, before, `${label}: the lesson is as it was`);
            assert.deepEqual([record.status, record.rev], ['DRAFT', draftBefore.rev], `${label}: the draft is untouched`);
            assert.equal(await noticesNow(), noticesBefore, `${label}: nothing was told of a change that was not made`);
          }
        }
      }
    } finally {
      restore();
      await clearClass();
    }
  });

  await check('(kl-l6) a publication beside a save, a discard, a new draft, a hand edit, a cancellation, a change of room and a mass edit, in both start orders and at four lags, meets no deadlock', async () => {
    const rounds = Number(process.env['KL_LOCK_ROUNDS'] ?? '1');
    const partners = ['save', 'discard', 'create', 'hand edit', 'cancel', 'change room', 'mass edit'] as const;
    for (const kind of KINDS) {
      for (const partner of partners) {
        for (const order of ['publisher first', 'partner first'] as const) {
          for (const lag of [0, 4, 15, 40]) {
            for (let round = 0; round < rounds; round += 1) {
              await clearClass();
              const draft = await draftOf(kind);
              const rev = (await draftRow(draft.id)).rev;
              const template = draft.masterId !== null;
              const publisher = () => rAdmin.publish(g4r, [draft.id], sara);
              const partnerRun = async (): Promise<unknown> => {
                switch (partner) {
                  case 'save':
                    return rTeacher.update(g4r, draft.id, { rev, note: 'ändrad' }, rita);
                  case 'discard':
                    return rTeacher.discard(g4r, draft.id, rev, rita);
                  case 'create':
                    return draftOf(template ? 'OCCASION_MOVE' : 'TEMPLATE_MOVE');
                  case 'hand edit':
                    return template ? rMasters.update(draft.masterId!, { isLocked: true }, sara) : rCalendar.changeRoom(draft.lessonId!, { roomId: sal2 }, sara);
                  case 'cancel':
                    return template ? rMasters.update(draft.masterId!, { roomId: sal2 }, sara) : rCalendar.cancel(draft.lessonId!, { reason: 'probe' }, sara);
                  case 'change room':
                    return template ? rMasters.update(draft.masterId!, { roomId: sal3 }, sara) : rCalendar.changeRoom(draft.lessonId!, { roomId: sal2 }, sara);
                  case 'mass edit':
                    return rMass.edit({ items: [{ lessonId: draft.masterId ?? mR, patch: { roomId: sal2 } }] } as never, sara);
                }
              };
              const runs = order === 'publisher first' ? [publisher(), sleep(lag).then(partnerRun)] : [partnerRun(), sleep(lag).then(publisher)];
              for (const one of await Promise.allSettled(runs)) {
                if (one.status === 'rejected') {
                  assert.ok(!deadlocked(one.reason), `${kind} against ${partner}, ${order}, lag ${lag}: a deadlock (${String((one.reason as Error)?.message ?? one.reason).slice(0, 140)})`);
                }
              }
            }
          }
        }
      }
    }
    await clearClass();
  });


  await check('(kl-l8) the draft’s row is no lock the publication holds while it writes: what the draft points at (its lesson, its template lesson, a room it asks for, the year the school rewrites) can be deleted or rewritten while the draft is carried out, and nobody is a deadlock', async () => {
    // The publisher is held in carryOut, after it has judged the draft and while it holds the draft; then a path that DELETES what the draft points at is let run, and the publisher goes on to write.
    // Every foreign key to the lesson, the template lesson and the room is ON DELETE SET NULL: the delete takes the draft's row, so a publisher that held the row while it asked for the lesson was a deadlock.
    const eng = rEngine as unknown as { carryOut: (...args: unknown[]) => Promise<void> };
    const original = eng.carryOut;
    const watcher = await holder();
    const waiting = async () => Number((await watcher.query<{ n: string }>(`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`)).rows[0]!.n);
    const withDraftIn = async (kind: Kind, partner: string): Promise<{ id: string; lessonId: string | null; masterId: string | null; roomId: string | null }> => {
      await clearClass();
      if (kind === 'OCCASION_ROOM') {
        const roomId = await roomOf(`kl-l8 sal ${partner.slice(0, 12)}`);
        const lessonId = await dated(mR, matte, g4r, sal5, rita, rMonday, '08:30', '09:30');
        const version = (await teacherService.week(g4r, { from: rMonday }, rita)).occasions.find((row) => row.id === lessonId)!.version;
        return { id: (await rTeacher.create(g4r, { kind, calendarLessonId: lessonId, baseVersion: version, targetRoomId: roomId }, rita)).id, lessonId, masterId: null, roomId };
      }
      const made = await draftOf(kind);
      return { id: made.id, lessonId: made.lessonId, masterId: made.masterId, roomId: null };
    };
    const cases: Array<{ kind: Kind; partner: string; run: (draft: { lessonId: string | null; masterId: string | null; roomId: string | null }, other: Client) => Promise<unknown> }> = [
      { kind: 'OCCASION_CANCEL', partner: 'a delete of the dated lesson', run: (d, other) => other.query(`DELETE FROM "CalendarLessons" WHERE id = $1`, [d.lessonId]) },
      { kind: 'OCCASION_MOVE', partner: 'a delete of the dated lesson', run: (d, other) => other.query(`DELETE FROM "CalendarLessons" WHERE id = $1`, [d.lessonId]) },
      {
        kind: 'OCCASION_CANCEL',
        partner: 'a rewrite of the year (the year exclusively, the lessons held, then deleted)',
        run: async (_d, other) => {
          await other.query('BEGIN');
          try {
            await other.query(`SELECT pg_advisory_xact_lock_shared(hashtext('publication'), hashtext($1::uuid::text))`, [s]);
            await other.query(`SELECT pg_advisory_xact_lock(hashtext('grundschema-regenerate'), hashtext($1::uuid::text))`, [year]);
            await other.query(`SELECT id FROM "CalendarLessons" WHERE "studentGroupId" = $1 ORDER BY id FOR UPDATE`, [g4r]);
            await other.query(`DELETE FROM "CalendarLessons" WHERE "studentGroupId" = $1`, [g4r]);
            await other.query('COMMIT');
          } catch (error) {
            await other.query('ROLLBACK').catch(() => undefined);
            throw error;
          }
        },
      },
      { kind: 'TEMPLATE_MOVE', partner: 'MasterLessonsService.remove', run: (d) => rMasters.remove(d.masterId!, sara) },
      { kind: 'TEMPLATE_SPLIT', partner: 'a delete of the template lesson', run: (d, other) => other.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [d.masterId]) },
      { kind: 'OCCASION_ROOM', partner: 'a delete of the room the draft asks for', run: (d, other) => other.query(`DELETE FROM "Rooms" WHERE id = $1`, [d.roomId]) },
    ];
    try {
      for (const one of cases) {
        const draft = await withDraftIn(one.kind, one.partner);
        let enter!: () => void;
        let release!: () => void;
        const entered = new Promise<void>((resolve) => (enter = resolve));
        const released = new Promise<void>((resolve) => (release = resolve));
        eng.carryOut = async function (this: unknown, ...args: unknown[]) {
          const change = args.find((arg) => arg && typeof arg === 'object' && 'kind' in (arg as object) && 'id' in (arg as object)) as { id: string } | undefined;
          if (change?.id === draft.id) {
            enter();
            await released;
          }
          return original.apply(this, args);
        };
        const other = await holder();
        try {
          const publishing = rAdmin.publish(g4r, [draft.id], sara);
          await Promise.race([entered, publishing.then(() => undefined, () => undefined)]);
          const partnerRun = one.run(draft, other);
          let done = false;
          partnerRun.then(() => (done = true), () => (done = true));
          // The partner is let run until it is done, or waits for a lock (what it waits for is what the publisher holds).
          const t0 = Date.now();
          while (!done && Date.now() - t0 < 6000 && (await waiting()) === 0) await sleep(15);
          release();
          const [published, partnered] = await Promise.allSettled([publishing, partnerRun]);
          for (const [who, result] of [['the publisher', published], [one.partner, partnered]] as const) {
            if (result.status === 'rejected') assert.ok(!deadlocked(result.reason), `${one.kind} against ${one.partner}: a deadlock, and it fell on ${who} (${String((result.reason as Error)?.message ?? result.reason).slice(0, 120)})`);
          }
          assert.equal(partnered.status, 'fulfilled', `${one.kind} against ${one.partner}: the partner went through (${String((partnered as PromiseRejectedResult).reason ?? '').slice(0, 120)})`);
        } finally {
          release();
          eng.carryOut = original;
          await other.end().catch(() => undefined);
        }
      }
    } finally {
      eng.carryOut = original;
      await watcher.end().catch(() => undefined);
      await owner.query(`DELETE FROM "Rooms" WHERE "schoolId" = $1 AND name LIKE 'kl-l8 sal%'`, [s]);
      await clearClass();
    }
  });

  await check('(kl-l9) the publisher never waits for the draft’s row at the mark, where it holds the lesson: somebody who holds the row and waits for the lesson is no deadlock, and the publication is undone and GONE', async () => {
    // What the keys' actions do when somebody deletes a room, a class, a year or a person, in the order nobody can rely on (the triggers' names, the keys' ids as text): the draft's
    // row first and then a lesson's. The publisher has written the lesson and stands before the mark.
    const eng = rEngine as unknown as { carryOut: (...args: unknown[]) => Promise<void> };
    const original = eng.carryOut;
    try {
      for (const kind of KINDS) {
        await clearClass();
        const draft = await draftOf(kind);
        const before = await lessonLook(draft);
        const row = await draftRow(draft.id);
        const notices = await noticesNow();
        let enter!: () => void;
        let release!: () => void;
        const entered = new Promise<void>((resolve) => (enter = resolve));
        const released = new Promise<void>((resolve) => (release = resolve));
        eng.carryOut = async function (this: unknown, ...args: unknown[]) {
          await original.apply(this, args);
          enter();
          await released;
        };
        const other = await holder();
        const watcher = await holder();
        try {
          const pid = (await other.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
          const publishing = rAdmin.publish(g4r, [draft.id], sara);
          await Promise.race([entered, publishing.then(() => undefined, () => undefined)]);
          await other.query('BEGIN');
          await other.query(`SELECT 1 FROM "ClassTeacherChanges" WHERE id = $1 FOR UPDATE`, [draft.id]);
          const lesson = draft.lessonId
            ? other.query(`SELECT 1 FROM "CalendarLessons" WHERE id = $1 FOR UPDATE`, [draft.lessonId])
            : other.query(`SELECT 1 FROM "MasterLessons" WHERE id = $1 FOR UPDATE`, [draft.masterId]);
          const partner = lesson.then(() => other.query('COMMIT'));
          partner.catch(() => undefined);
          // It waits for the lesson, which the publisher holds: without this the step would prove nothing.
          const t0 = Date.now();
          let waits = false;
          while (!waits && Date.now() - t0 < 6000) {
            waits = (await watcher.query<{ waits: boolean }>(`SELECT wait_event_type = 'Lock' AS waits FROM pg_stat_activity WHERE pid = $1`, [pid])).rows[0]?.waits === true;
            if (!waits) await sleep(15);
          }
          assert.ok(waits, `${kind}: the partner did not wait for the lesson, so the publisher does not hold it`);
          release();
          const [published, partnered] = await Promise.allSettled([publishing, partner]);
          for (const [who, result] of [['the publisher', published], ['the partner', partnered]] as const) {
            assert.equal(result.status, 'fulfilled', `${kind}: ${who} fell (${String((result as PromiseRejectedResult).reason ?? '').slice(0, 160)})`);
          }
          assert.deepEqual((published as PromiseFulfilledResult<Awaited<typeof publishing>>).value.outcomes, [{ id: draft.id, outcome: 'GONE' }], kind);
        } finally {
          release();
          eng.carryOut = original;
          await other.query('ROLLBACK').catch(() => undefined);
          await other.end().catch(() => undefined);
          await watcher.end().catch(() => undefined);
        }
        // Undone whole: the lesson, the draft and the notices are as they were, and the draft can be published once nobody holds it.
        assert.equal(await lessonLook(draft), before, `${kind}: the lesson was left changed`);
        assert.deepEqual(await draftRow(draft.id), row, `${kind}: the draft was left changed`);
        assert.equal(await noticesNow(), notices, `${kind}: somebody was told of a publication that was undone`);
        assert.deepEqual((await rAdmin.publish(g4r, [draft.id], sara)).outcomes, [{ id: draft.id, outcome: 'PUBLISHED' }], `${kind}: the draft could not be published afterwards`);
        assert.notEqual(await lessonLook(draft), before, `${kind}: the second publication changed nothing`);
      }
    } finally {
      eng.carryOut = original;
      await clearClass();
    }
  });

  await check('(kl-l10) somebody who waits for a lock exclusively does not stop the publisher that holds its shared side: the services take the publication lock and the year’s again, and the draft is published', async () => {
    // Kasta utkast and a publication take the publication lock exclusively, Generera and a restore the year's. They queue behind the publisher, who then asks for the shared side
    // again in the editor's services: that must be given at once and not put behind them in the queue.
    const eng = rEngine as unknown as { carryOut: (...args: unknown[]) => Promise<void> };
    const original = eng.carryOut;
    const locks: Array<{ name: string; kinds: readonly Kind[]; sql: string; key: string }> = [
      { name: 'the publication lock', kinds: KINDS, sql: `SELECT pg_advisory_xact_lock(hashtext('publication'), hashtext($1::uuid::text))`, key: s },
      { name: 'the year', kinds: ['TEMPLATE_MOVE', 'TEMPLATE_SPLIT'], sql: `SELECT pg_advisory_xact_lock(hashtext('grundschema-regenerate'), hashtext($1::uuid::text))`, key: year },
    ];
    try {
      for (const lock of locks) {
        for (const kind of lock.kinds) {
          await clearClass();
          const draft = await draftOf(kind);
          let enter!: () => void;
          let release!: () => void;
          const entered = new Promise<void>((resolve) => (enter = resolve));
          const released = new Promise<void>((resolve) => (release = resolve));
          eng.carryOut = async function (this: unknown, ...args: unknown[]) {
            enter();
            await released;
            return original.apply(this, args);
          };
          const other = await holder();
          const watcher = await holder();
          try {
            const pid = (await other.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
            const publishing = rAdmin.publish(g4r, [draft.id], sara);
            await Promise.race([entered, publishing.then(() => undefined, () => undefined)]);
            await other.query('BEGIN');
            const exclusive = other.query(lock.sql, [lock.key]).then(() => other.query('COMMIT'));
            exclusive.catch(() => undefined);
            const t0 = Date.now();
            let waits = false;
            while (!waits && Date.now() - t0 < 6000) {
              waits = (await watcher.query<{ waits: boolean }>(`SELECT wait_event_type = 'Lock' AS waits FROM pg_stat_activity WHERE pid = $1`, [pid])).rows[0]?.waits === true;
              if (!waits) await sleep(15);
            }
            assert.ok(waits, `${kind}: nobody waited for ${lock.name}, so the step proves nothing`);
            release();
            const outcomes = (await publishing).outcomes;
            assert.deepEqual(outcomes, [{ id: draft.id, outcome: 'PUBLISHED' }], `${kind} with somebody waiting for ${lock.name}`);
            await exclusive;
          } finally {
            release();
            eng.carryOut = original;
            await other.query('ROLLBACK').catch(() => undefined);
            await other.end().catch(() => undefined);
            await watcher.end().catch(() => undefined);
          }
        }
      }
    } finally {
      eng.carryOut = original;
      await clearClass();
    }
  });

  await check('(kl-l7) one publisher alone gets what it got before R4: random classes with drafts of every kind (clean, clashing, stale) are published by the old way (claim, write in services’ own transactions, mark) in one class and by the new in an identical one, and the answers, the lessons, the template, the drafts and the notices are the same', async () => {
    const worlds = Number(process.env['KL_ORACLE_WORLDS'] ?? '10');
    const actorOf = sara;
    /** The way a draft was published before R4, from the pieces that are still public: judged in a transaction of its own, claimed in another, carried out through the services in theirs, marked in a last. */
    const publishOldWay = async (change: { id: string; rev: number; kind: string; calendarLessonId: string | null; masterLessonId: string | null; note: string | null; targetRoomId: string | null; targetDayOfWeek: number | null; targetStart: Date | null; targetEnd: Date | null; keepEnd: Date | null; targetDate: Date | null; academicYearId: string }): Promise<string[]> => {
      const row = change as never;
      const verdict = await api.withRls(actorOf, (tx) => rEngine.evaluate(tx, row));
      if (verdict.state !== 'OK') return [verdict.state, (verdict as { reason?: string }).reason ?? '', ((verdict as { conflicts?: Array<{ kind: string }> }).conflicts ?? []).map((one) => one.kind).join(','), ((verdict as { changed?: Array<{ field: string }> }).changed ?? []).map((one) => one.field).join(',')];
      const claimed = await api.withRls(actorOf, async (tx) => {
        const taken = await tx.classTeacherChange.updateMany({ where: { id: change.id, rev: change.rev, status: 'DRAFT' }, data: { updatedAt: new Date() } });
        return taken.count === 1 ? (await tx.classTeacherChange.findUnique({ where: { id: change.id }, select: { rev: true } }))!.rev : null;
      });
      if (claimed === null) return ['GONE', '', '', ''];
      const hhmm = (time: Date | null) => time!.toISOString().slice(11, 16);
      try {
        switch (change.kind) {
          case 'OCCASION_CANCEL':
            await rCalendar.cancel(change.calendarLessonId!, { reason: change.note ?? undefined, cause: 'MANUAL' }, actorOf);
            break;
          case 'OCCASION_ROOM':
            await rCalendar.changeRoom(change.calendarLessonId!, { roomId: change.targetRoomId! }, actorOf);
            break;
          case 'OCCASION_MOVE': {
            const after: Array<() => void> = [];
            await api.withRls(actorOf, (tx) => (rEngine as unknown as { moveOccasion: (...a: unknown[]) => Promise<void> }).moveOccasion(tx, actorOf, row, after));
            for (const say of after) say();
            break;
          }
          case 'TEMPLATE_MOVE':
            await rMasters.update(change.masterLessonId!, { dayOfWeek: change.targetDayOfWeek!, startTime: hhmm(change.targetStart), endTime: hhmm(change.targetEnd), ...(change.targetRoomId ? { roomId: change.targetRoomId } : {}) }, actorOf);
            break;
          case 'TEMPLATE_SPLIT': {
            const original = (await api.withRls(actorOf, (tx) => tx.masterLesson.findUnique({ where: { id: change.masterLessonId! } })))!;
            const originalEnd = original.endTime.toISOString().slice(11, 16);
            await rMasters.update(original.id, { endTime: hhmm(change.keepEnd) }, actorOf);
            try {
              await rMasters.create(
                { academicYearId: original.academicYearId, subjectId: original.subjectId, studentGroupId: original.studentGroupId, teacherId: original.teacherId, coTeacherId: original.coTeacherId, roomId: change.targetRoomId ?? original.roomId, dayOfWeek: change.targetDayOfWeek!, startTime: hhmm(change.targetStart), endTime: hhmm(change.targetEnd), isLocked: original.isLocked, recurrence: original.recurrence, startDate: original.startDate?.toISOString().slice(0, 10), endDate: original.endDate?.toISOString().slice(0, 10) } as never,
                actorOf,
              );
            } catch (error) {
              await rMasters.update(original.id, { endTime: originalEnd }, actorOf);
              throw error;
            }
            break;
          }
        }
      } catch (error) {
        const code = (error as { getResponse?: () => { code?: string } }).getResponse?.()?.code;
        if (code === 'LESSON_IS_PLACED' || code === 'DIRECT_REACH_UNANSWERED') return ['REFUSED', '', '', ''];
        if ((error as { getStatus?: () => number }).getStatus?.() === 409) {
          const again = await api.withRls(actorOf, (tx) => rEngine.evaluate(tx, row)).catch(() => null);
          return ['CONFLICT', '', again?.state === 'CONFLICT' ? again.conflicts.map((one) => one.kind).join(',') : '', ''];
        }
        if ((error as { getStatus?: () => number }).getStatus) return ['FAILED', '', '', ''];
        throw error;
      }
      await api.withRls(actorOf, (tx) => tx.classTeacherChange.updateMany({ where: { id: change.id, rev: claimed, status: 'DRAFT' }, data: { status: 'PUBLISHED' } }));
      return ['PUBLISHED', '', '', ''];
    };
    const shapeOf = (outcome: { outcome: string; reason?: string; conflicts?: Array<{ kind: string }>; changed?: Array<{ field: string }> }) => [outcome.outcome, outcome.reason ?? '', (outcome.conflicts ?? []).map((one) => one.kind).join(','), (outcome.changed ?? []).map((one) => one.field).join(',')];
    // A tiny seeded generator: the same worlds in every run.
    const random = (seed: number) => {
      let state = seed * 2654435761 >>> 0;
      return () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    };
    interface OracleWorld {
      group: string;
      teacher: AuthenticatedUser;
      rooms: string[];
      drafts: Array<{ id: string }>;
      look: () => Promise<string>;
    }
    /** One class, the same for a seed: its lessons, a class beside it that holds a room, and the drafts (written in the same order, some made stale after they were written). */
    const plant = async (seed: number, label: string): Promise<OracleWorld> => {
      const roll = random(seed);
      const group = await groupOf(`O${label}${seed}`);
      const teacher = await person('TEACHER', `o${label}${seed}`);
      const rooms = [await roomOf(`o${label}${seed}-0`), await roomOf(`o${label}${seed}-1`), await roomOf(`o${label}${seed}-2`)];
      await owner.query(`INSERT INTO "ClassTeacherAppointments" ("schoolId", "academicYearId", "studentGroupId", "userId", "appointedByUserId") VALUES ($1, $2, $3, $4, $5)`, [s, year, group, teacher.userId, sara.userId]);
      const beside = await groupOf(`B${label}${seed}`);
      const besideTeacher = await person('TEACHER', `b${label}${seed}`);
      const base = await master(matte, group, rooms[0]!, teacher, 1, '08:30', '09:30');
      const baseBeside = await master(matte, beside, rooms[2]!, besideTeacher, 1, '08:30', '09:30');
      const drafts: Array<{ id: string }> = [];
      const versionOf = async (id: string) => (await teacherService.week(group, { from: await plus(monday, 21) }, teacher)).occasions.find((row) => row.id === id)?.version;
      for (let i = 0; i < 6; i += 1) {
        const kind = (['OCCASION_CANCEL', 'OCCASION_ROOM', 'OCCASION_MOVE'] as const)[Math.floor(roll() * 3)]!;
        const date = await plus(monday, 21 + 7 * i);
        const lessonId = await dated(base, matte, group, rooms[0]!, teacher, date, '08:30', '09:30');
        if (kind === 'OCCASION_ROOM' && roll() < 0.4) await dated(baseBeside, matte, beside, rooms[2]!, besideTeacher, date, '08:30', '09:30');
        if (kind === 'OCCASION_MOVE' && roll() < 0.4) await dated(base, svenska, group, rooms[1]!, teacher, await plus(date, 1), '11:00', '11:30');
        const weekFrom = date;
        const version = (await teacherService.week(group, { from: weekFrom }, teacher)).occasions.find((row) => row.id === lessonId)!.version;
        void versionOf;
        const body = kind === 'OCCASION_CANCEL' ? { kind, calendarLessonId: lessonId, baseVersion: version } : kind === 'OCCASION_ROOM' ? { kind, calendarLessonId: lessonId, baseVersion: version, targetRoomId: rooms[2]! } : { kind, calendarLessonId: lessonId, baseVersion: version, targetDate: await plus(date, 1), targetStart: '11:00', targetEnd: '11:30' };
        const made = await rTeacher.create(group, body, teacher);
        drafts.push({ id: made.id });
        if (roll() < 0.2) await owner.query(`UPDATE "CalendarLessons" SET "roomId" = $2 WHERE id = $1`, [lessonId, rooms[1]!]);
      }
      for (const [kind, dow, from, to, body] of [
        ['TEMPLATE_MOVE', 3, '08:00', '09:00', { targetDayOfWeek: 4, targetStart: '08:00', targetEnd: '09:00' }],
        ['TEMPLATE_SPLIT', 2, '09:00', '10:30', { targetDayOfWeek: 3, targetStart: '11:00', targetEnd: '11:30', keepEnd: '10:00' }],
      ] as const) {
        if (roll() < 0.3) continue;
        const lesson = await master(svenska, group, rooms[0]!, teacher, dow, from, to);
        if (roll() < 0.35) await master(engelska, group, rooms[1]!, teacher, body.targetDayOfWeek, body.targetStart, body.targetEnd);
        const version = (await teacherService.week(group, { from: monday }, teacher)).template.find((row) => row.id === lesson)!.version;
        drafts.push({ id: (await rTeacher.create(group, { kind, masterLessonId: lesson, baseVersion: version, ...body }, teacher)).id });
      }
      const look = async () => {
        const lessons = await all<{ date: string; start: string; end: string; status: string; room: string | null; note: string | null; subject: string }>(
          `SELECT date::text, to_char("startsAt" AT TIME ZONE 'Europe/Stockholm', 'HH24:MI') AS start, to_char("endsAt" AT TIME ZONE 'Europe/Stockholm', 'HH24:MI') AS "end", c.status::text,
                  r.name AS room, c.note, sub.name AS subject
             FROM "CalendarLessons" c LEFT JOIN "Rooms" r ON r.id = c."roomId" JOIN "Subjects" sub ON sub.id = c."subjectId" WHERE c."studentGroupId" = $1 ORDER BY date, start, subject`,
          [group],
        );
        const masters2 = await all<{ dow: number; start: string; end: string; room: string | null; subject: string }>(
          `SELECT "dayOfWeek" AS dow, "startTime"::text AS start, "endTime"::text AS "end", r.name AS room, sub.name AS subject
             FROM "MasterLessons" m LEFT JOIN "Rooms" r ON r.id = m."roomId" JOIN "Subjects" sub ON sub.id = m."subjectId" WHERE m."studentGroupId" = $1 ORDER BY dow, start, subject`,
          [group],
        );
        const states = await all<{ kind: string; status: string }>(`SELECT kind::text, status::text FROM "ClassTeacherChanges" WHERE "studentGroupId" = $1 ORDER BY "createdAt", id`, [group]);
        const strip = (text: string) => text.replace(new RegExp(`o${label}${seed}-`, 'g'), 'room-');
        return strip(JSON.stringify({ lessons, masters2, states }));
      };
      return { group, teacher, rooms, drafts, look };
    };
    const noticesByType = async () => JSON.stringify(await all(`SELECT type::text, count(*)::int AS n FROM "Notifications" WHERE "schoolId" = $1 GROUP BY type ORDER BY type`, [s]));
    let published = 0;
    let other = 0;
    const kinds: Record<string, number> = {};
    for (let seed = 1; seed <= worlds; seed += 1) {
      const oldWorld = await plant(seed, 'a');
      const newWorld = await plant(seed, 'b');
      assert.equal(await oldWorld.look(), await newWorld.look(), `seed ${seed}: the two classes are planted alike`);
      const oldAnswers: string[][] = [];
      const newAnswers: string[][] = [];
      const noticesBefore = await noticesByType();
      for (const draft of oldWorld.drafts) {
        const change = (await api.withRls(sara, (tx) => tx.classTeacherChange.findUnique({ where: { id: draft.id } })))!;
        oldAnswers.push(await publishOldWay(change as never));
      }
      const noticesOld = await noticesByType();
      for (const draft of newWorld.drafts) {
        const change = (await api.withRls(sara, (tx) => tx.classTeacherChange.findUnique({ where: { id: draft.id } })))!;
        newAnswers.push(shapeOf(await rEngine.publishOne(sara, change)));
      }
      const noticesNew = await noticesByType();
      assert.deepEqual(newAnswers, oldAnswers, `seed ${seed}: the answers`);
      assert.equal(await newWorld.look(), await oldWorld.look(), `seed ${seed}: the lessons, the template and the drafts`);
      // The notices written by each way: the same types and the same numbers (the difference from one snapshot to the next).
      const delta = (a: string, b: string) => {
        const was = new Map((JSON.parse(a) as Array<{ type: string; n: number }>).map((row) => [row.type, row.n]));
        return JSON.stringify((JSON.parse(b) as Array<{ type: string; n: number }>).map((row) => [row.type, row.n - (was.get(row.type) ?? 0)]).filter(([, n]) => n !== 0));
      };
      assert.equal(delta(noticesOld, noticesNew), delta(noticesBefore, noticesOld), `seed ${seed}: the notices`);
      for (const answer of newAnswers) {
        kinds[answer[0]!] = (kinds[answer[0]!] ?? 0) + 1;
        if (answer[0] === 'PUBLISHED') published += 1;
        else other += 1;
      }
    }
    if (process.env['KL_SHOW']) console.log(`kl-l7: ${worlds} worlds, answers ${JSON.stringify(kinds)}`);
    assert.ok(published > 0 && other > 0, `the worlds have both clean and refused drafts (${published} and ${other})`);
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  // E5a: what a publication that stops says, and the budget of a call. A class of its own (4P) with 25 pupils and a guardian for each, and the REAL notices and teacher-app
  // broadcast (as the API has them), so that the statements counted are what a publication costs.
  // ---------------------------------------------------------------------------------------------------------------------------------
  const engineWith = (cancel?: (n: number) => Error | null) => {
    const days = new (class extends CalendarLessonsService {
      private calls = 0;
      override async cancelIn(...args: Parameters<CalendarLessonsService['cancelIn']>): ReturnType<CalendarLessonsService['cancelIn']> {
        this.calls += 1;
        const failure = cancel?.(this.calls) ?? null;
        if (failure) throw failure;
        return super.cancelIn(...args);
      }
    })(api, realRealtime, realNotifications);
    const real = new ClassTeacherEngine(api, new MasterLessonsService(api, realRealtime, realNotifications), days, realNotifications, realRealtime);
    return { engine: real, admin: new ClassTeacherAdminService(api, real) };
  };
  // A class of its own with its own klasslärare and room, so that nothing the other checks left (Karin's lessons, Sal 1) is in the way of a draft here.
  const g4p = await groupOf('4P');
  const paula = await person('TEACHER', 'paula');
  const sal4 = await roomOf('Sal 4');
  await owner.query(`INSERT INTO "ClassTeacherAppointments" ("schoolId", "academicYearId", "studentGroupId", "userId", "appointedByUserId") VALUES ($1, $2, $3, $4, $5)`, [s, year, g4p, paula.userId, sara.userId]);
  await owner.query(
    `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "studentGroupId", "authId", "isActive", "updatedAt")
     SELECT $1, 'kl-p'||g||'-${marker}@example.invalid', 'P'||g, 'Probe', 'STUDENT', $2, gen_random_uuid(), true, now() FROM generate_series(1, 25) g`,
    [s, g4p],
  );
  await owner.query(
    `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
     SELECT $1, 'kl-v'||g||'-${marker}@example.invalid', 'V'||g, 'Probe', 'GUARDIAN', gen_random_uuid(), true, now() FROM generate_series(1, 25) g`,
    [s],
  );
  await owner.query(
    `INSERT INTO "GuardianStudents" ("schoolId","guardianId","studentId")
     SELECT $1, v.id, p.id FROM (SELECT id, row_number() over (order by email) rn FROM "Users" WHERE "schoolId" = $1 AND role = 'GUARDIAN') v
       JOIN (SELECT id, row_number() over (order by email) rn FROM "Users" WHERE "schoolId" = $1 AND role = 'STUDENT' AND "studentGroupId" = $2) p USING (rn)`,
    [s, g4p],
  );
  const mP4 = await master(matte, g4p, sal4, paula, 1, '08:30', '09:30');
  let nextWeek = 3;
  const weekOfP = async (id: string, date: string) => (await teacherService.week(g4p, { from: date }, paula)).occasions.find((row) => row.id === id)!;
  const clearDrafts = () => owner.query(`DELETE FROM "ClassTeacherChanges" WHERE "studentGroupId" = $1`, [g4p]);
  /** A dated lesson of 4P on a Monday of its own, and a draft of the kind for it (written by Karin, through the service). */
  const occasionDraft = async (kind: 'OCCASION_CANCEL' | 'OCCASION_ROOM' | 'OCCASION_MOVE'): Promise<{ id: string; lessonId: string }> => {
    const date = await plus(monday, 7 * nextWeek);
    nextWeek += 1;
    const lessonId = await dated(mP4, matte, g4p, sal4, paula, date, '08:30', '09:30');
    const version = (await weekOfP(lessonId, date)).version;
    const body =
      kind === 'OCCASION_CANCEL'
        ? { kind, calendarLessonId: lessonId, baseVersion: version }
        : kind === 'OCCASION_ROOM'
          ? { kind, calendarLessonId: lessonId, baseVersion: version, targetRoomId: sal2 }
          : { kind, calendarLessonId: lessonId, baseVersion: version, targetDate: await plus(date, 1), targetStart: '11:00', targetEnd: '11:30' };
    return { id: (await teacherService.create(g4p, body, paula)).id, lessonId };
  };
  const statusOf = async (ids: string[]) => (await all<{ status: string }>(`SELECT status FROM "ClassTeacherChanges" WHERE id = ANY($1::uuid[]) ORDER BY "createdAt", id`, [ids])).map((row) => row.status);
  const cancelledOf = async (ids: string[]) => Number((await one<{ n: string }>(`SELECT count(*) AS n FROM "CalendarLessons" WHERE id = ANY($1::uuid[]) AND status = 'CANCELLED'`, [ids])).n);
  const statementsDuring = async <T>(body: () => Promise<T>): Promise<{ result: T; sent: number }> => {
    let sent = 0;
    const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
    const query = prototype.query;
    prototype.query = function (this: Client, ...args: unknown[]) {
      sent += 1;
      return query.apply(this, args);
    };
    try {
      return { result: await body(), sent };
    } finally {
      prototype.query = query;
    }
  };
  const warnings = (engine: ClassTeacherEngine) => {
    const logger = (engine as unknown as { logger: { warn: (m: string) => void } }).logger;
    const real = logger.warn.bind(logger);
    const seen: string[] = [];
    logger.warn = (message: string) => void seen.push(message);
    return { seen, restore: () => void (logger.warn = real) };
  };

  await check('(kl-u) a publication that stops in the middle says which drafts were published and which were not: the failed draft is FAILED with its lesson as it was, the others go on, and a server out of time stops the rest as NOT_TRIED', async () => {
    await clearDrafts();
    const drafts = [];
    for (let i = 0; i < 6; i += 1) drafts.push(await occasionDraft('OCCASION_CANCEL'));
    const ids = drafts.map((draft) => draft.id);
    const victim = drafts[3]!;
    await owner.query(`CREATE OR REPLACE FUNCTION probe_kl_stop() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'probe: the database went' USING ERRCODE = 'XX001'; END $f$`);
    await owner.query(`DROP TRIGGER IF EXISTS probe_kl_stop ON "CalendarLessons"`);
    await owner.query(`CREATE TRIGGER probe_kl_stop BEFORE UPDATE ON "CalendarLessons" FOR EACH ROW WHEN (OLD.id = '${victim.lessonId}'::uuid) EXECUTE FUNCTION probe_kl_stop()`);
    const { engine, admin } = engineWith();
    const logged = warnings(engine);
    try {
      const outcomes = (await admin.publish(g4p, undefined, sara)).outcomes;
      assert.deepEqual(outcomes.map((one) => [one.id, one.outcome]), ids.map((id, index) => [id, index === 3 ? 'FAILED' : 'PUBLISHED']), 'one draft failed and the answer says so; the others were published');
      assert.deepEqual(await statusOf(ids), ['PUBLISHED', 'PUBLISHED', 'PUBLISHED', 'DRAFT', 'PUBLISHED', 'PUBLISHED']);
      assert.equal(await cancelledOf(drafts.map((draft) => draft.lessonId)), 5, 'five lessons are cancelled and the failed draft’s lesson is as it was');
      assert.equal((await one<{ status: string }>(`SELECT status FROM "CalendarLessons" WHERE id = $1`, [victim.lessonId])).status, 'SCHEDULED');
      assert.ok(logged.seen.some((line) => line.startsWith('A class teacher change failed [') && line.includes('row=DRAFT')), `the log says it: ${logged.seen.join(' | ')}`);
      assert.ok(logged.seen.some((line) => line.startsWith("A class's publication did not publish everything [") && line.includes('published=5, failed=1')), `and how many: ${logged.seen.join(' | ')}`);
      assert.ok(!logged.seen.join(' ').includes(victim.lessonId), 'a lesson is not named in the log');
    } finally {
      logged.restore();
      await owner.query(`DROP TRIGGER probe_kl_stop ON "CalendarLessons"`);
      await owner.query(`DROP FUNCTION probe_kl_stop()`);
    }
    // What failed can be published again: the draft was never touched.
    assert.deepEqual((await admin.publish(g4p, [victim.id], sara)).outcomes, [{ id: victim.id, outcome: 'PUBLISHED' }]);
    assert.equal(await cancelledOf(drafts.map((draft) => draft.lessonId)), 6);

    // A server that runs out of time: the third cancellation meets a transaction that expired; what is after it is not tried, and the answer says why.
    await clearDrafts();
    const more = [];
    for (let i = 0; i < 6; i += 1) more.push(await occasionDraft('OCCASION_CANCEL'));
    const moreIds = more.map((draft) => draft.id);
    const out = engineWith((call) => (call === 3 ? new Prisma.PrismaClientKnownRequestError('Transaction API error: Transaction already closed: expired', { code: 'P2028', clientVersion: 'probe' }) : null));
    const stopped = (await out.admin.publish(g4p, undefined, sara)).outcomes;
    assert.deepEqual(
      stopped.map((one): [string, string, string | undefined] => [one.id, one.outcome, one.stoppedBy]),
      moreIds.map((id, index): [string, string, string | undefined] => (index < 2 ? [id, 'PUBLISHED', undefined] : index === 2 ? [id, 'FAILED', 'TIME'] : [id, 'NOT_TRIED', 'TIME'])),
    );
    assert.deepEqual(await statusOf(moreIds), ['PUBLISHED', 'PUBLISHED', 'DRAFT', 'DRAFT', 'DRAFT', 'DRAFT']);
    assert.equal(await cancelledOf(more.map((draft) => draft.lessonId)), 2, 'two lessons are cancelled, and the drafts after the stop were not touched');
    await clearDrafts();
  });

  await check('(kl-v) a draft whose mark fails is FAILED and nothing of it is saved (the lesson and the draft are in one transaction), and a COMMIT whose answer is lost is PUBLISHED: the row says so', async () => {
    await clearDrafts();
    const drafts = [];
    for (let i = 0; i < 4; i += 1) drafts.push(await occasionDraft('OCCASION_CANCEL'));
    const ids = drafts.map((draft) => draft.id);
    const victim = drafts[1]!;
    await owner.query(`CREATE OR REPLACE FUNCTION probe_kl_mark() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'probe: the mark was lost' USING ERRCODE = 'XX001'; END $f$`);
    await owner.query(`DROP TRIGGER IF EXISTS probe_kl_mark ON "ClassTeacherChanges"`);
    await owner.query(`CREATE TRIGGER probe_kl_mark BEFORE UPDATE ON "ClassTeacherChanges" FOR EACH ROW WHEN (OLD.id = '${victim.id}'::uuid AND NEW.status = 'PUBLISHED') EXECUTE FUNCTION probe_kl_mark()`);
    const { engine, admin } = engineWith();
    const logged = warnings(engine);
    try {
      const outcomes = (await admin.publish(g4p, undefined, sara)).outcomes;
      assert.deepEqual(outcomes.map((one) => one.outcome), ['PUBLISHED', 'FAILED', 'PUBLISHED', 'PUBLISHED']);
      assert.ok(outcomes[1]!.stoppedBy === undefined, 'a mark that is refused is not the server running out of time: the call went on');
      assert.deepEqual(await statusOf(ids), ['PUBLISHED', 'DRAFT', 'PUBLISHED', 'PUBLISHED']);
      assert.equal(await cancelledOf(drafts.map((draft) => draft.lessonId)), 3, 'the lesson of the draft that could not be marked is NOT cancelled: it was written in the same transaction');
    } finally {
      logged.restore();
      await owner.query(`DROP TRIGGER probe_kl_mark ON "ClassTeacherChanges"`);
      await owner.query(`DROP FUNCTION probe_kl_mark()`);
    }
    // And with the mark in place again, the same draft goes.
    assert.deepEqual((await admin.publish(g4p, [victim.id], sara)).outcomes, [{ id: victim.id, outcome: 'PUBLISHED' }]);
    // A COMMIT that went through and whose answer did not: the draft's row is read again and says PUBLISHED, and the lesson is cancelled.
    await clearDrafts();
    const lost = await occasionDraft('OCCASION_CANCEL');
    const realWithRls = api.withRls.bind(api);
    let armed = true;
    (api as unknown as { withRls: unknown }).withRls = async (user: AuthenticatedUser, body: (tx: never) => Promise<unknown>, options?: unknown) => {
      const result = await (realWithRls as (...a: unknown[]) => Promise<unknown>)(user, body, options);
      if (armed && String(body).includes('enterGrundschemaWrite')) {
        armed = false;
        throw new Error('probe: the answer was lost');
      }
      return result;
    };
    try {
      assert.deepEqual((await admin.publish(g4p, [lost.id], sara)).outcomes, [{ id: lost.id, outcome: 'PUBLISHED' }]);
    } finally {
      (api as unknown as { withRls: unknown }).withRls = realWithRls;
    }
    assert.equal(await cancelledOf([lost.lessonId]), 1);
    // And a COMMIT that is still to come when the answer is lost: the transaction has done everything, holds the draft's lock and commits 400 ms later. The row is read behind that
    // lock, so the answer is what it came to and not what the row was while the commit was on its way.
    await clearDrafts();
    const late = await occasionDraft('OCCASION_CANCEL');
    let first = true;
    let committed: Promise<unknown> = Promise.resolve();
    (api as unknown as { withRls: unknown }).withRls = async (user: AuthenticatedUser, body: (tx: never) => Promise<unknown>, options?: unknown) => {
      if (!first || !String(body).includes('enterGrundschemaWrite')) return (realWithRls as (...a: unknown[]) => Promise<unknown>)(user, body, options);
      first = false;
      let written!: () => void;
      const isWritten = new Promise<void>((resolve) => (written = resolve));
      committed = (realWithRls as (...a: unknown[]) => Promise<unknown>)(
        user,
        async (tx: never) => {
          const result = await body(tx);
          written();
          await new Promise((resolve) => setTimeout(resolve, 400));
          return result;
        },
        options,
      );
      await Promise.race([isWritten, committed]);
      throw new Error('probe: the answer was lost before the commit');
    };
    try {
      assert.deepEqual((await admin.publish(g4p, [late.id], sara)).outcomes, [{ id: late.id, outcome: 'PUBLISHED' }]);
    } finally {
      (api as unknown as { withRls: unknown }).withRls = realWithRls;
      await committed;
    }
    assert.equal(await cancelledOf([late.lessonId]), 1);
    await clearDrafts();
  });

  await check('(kl-w) a call has a budget: a class of mixed drafts is published in calls that each stay within it (counted at the driver, with the real notices), every draft once, and what a call did not reach is NOT_TRIED for the budget', async () => {
    await clearDrafts();
    const made: Array<{ id: string; kind: ChangeKind }> = [];
    // The kinds in turn, so that every call meets a mix: cancel, move, cancel, room, and so on until the 14 cancellations, 8 room changes and 8 moves are used.
    const left = { OCCASION_CANCEL: 14, OCCASION_ROOM: 8, OCCASION_MOVE: 8 };
    const plan: Array<'OCCASION_CANCEL' | 'OCCASION_ROOM' | 'OCCASION_MOVE'> = [];
    const turn = ['OCCASION_CANCEL', 'OCCASION_MOVE', 'OCCASION_CANCEL', 'OCCASION_ROOM'] as const;
    for (let at = 0; left.OCCASION_CANCEL + left.OCCASION_ROOM + left.OCCASION_MOVE > 0; at += 1) {
      const kind = turn[at % turn.length]!;
      if (left[kind] > 0) {
        left[kind] -= 1;
        plan.push(kind);
      } else if (at > 400) throw new Error('the plan does not end');
    }
    for (const kind of plan) made.push({ id: (await occasionDraft(kind)).id, kind });
    // The template drafts: three moves of lessons of the template and a split.
    const templateOf = async (dow: number, from: string, to: string) => {
      const id = await master(svenska, g4p, sal4, paula, dow, from, to);
      return { id, version: (await teacherService.week(g4p, { from: monday }, paula)).template.find((row) => row.id === id)!.version };
    };
    for (const [dow, from, to, targetDow, targetFrom, targetTo] of [
      [3, '08:00', '09:00', 4, '08:00', '09:00'],
      [3, '09:00', '10:00', 3, '10:00', '11:00'],
      [4, '09:00', '10:00', 4, '10:00', '11:00'],
    ] as const) {
      const lesson = await templateOf(dow, from, to);
      made.push({ id: (await teacherService.create(g4p, { kind: 'TEMPLATE_MOVE', masterLessonId: lesson.id, baseVersion: lesson.version, targetDayOfWeek: targetDow, targetStart: targetFrom, targetEnd: targetTo }, paula)).id, kind: 'TEMPLATE_MOVE' });
    }
    const split = await templateOf(2, '09:00', '10:30');
    made.push({ id: (await teacherService.create(g4p, { kind: 'TEMPLATE_SPLIT', masterLessonId: split.id, baseVersion: split.version, targetDayOfWeek: 3, targetStart: '11:00', targetEnd: '11:30', keepEnd: '10:00' }, paula)).id, kind: 'TEMPLATE_SPLIT' });
    const { admin } = engineWith();
    const everyone = made.map((draft) => draft.id);
    const seen = new Map<string, PublishOutcome>();
    const calls: Array<{ sent: number; published: number; notTried: number }> = [];
    let ask: string[] | undefined;
    for (let round = 0; round < 12; round += 1) {
      const { result, sent } = await statementsDuring(() => admin.publish(g4p, ask, sara));
      const outcomes = result.outcomes;
      for (const one of outcomes) if (one.outcome !== 'NOT_TRIED') assert.ok(!seen.has(one.id) || seen.get(one.id)!.outcome === 'NOT_TRIED', `a draft is tried once: ${one.id}`);
      for (const one of outcomes) seen.set(one.id, one);
      const left = outcomes.filter((one) => one.outcome === 'NOT_TRIED');
      assert.ok(left.every((one) => one.stoppedBy === 'BUDGET'), 'what is left is left for the budget and nothing else');
      calls.push({ sent, published: outcomes.filter((one) => one.outcome === 'PUBLISHED').length, notTried: left.length });
      if (left.length === 0) break;
      ask = left.map((one) => one.id);
    }
    if (process.env['KL_SHOW']) console.log(`kl-w: ${made.length} drafts in ${calls.length} calls: ${JSON.stringify(calls)} (budget ${PUBLISH_LIMITS.statements})`);
    assert.ok(calls.length >= 3, `the class needs more than one call: ${JSON.stringify(calls)}`);
    for (const call of calls) assert.ok(call.sent <= PUBLISH_LIMITS.statements, `a call of ${call.sent} statements is over the budget of ${PUBLISH_LIMITS.statements}: ${JSON.stringify(calls)}`);
    assert.deepEqual(everyone.map((id) => seen.get(id)?.outcome), everyone.map(() => 'PUBLISHED'), 'every draft is published by the end, once');
    assert.equal(calls.at(-1)!.notTried, 0);
    assert.equal(calls.reduce((sum, call) => sum + call.published, 0), made.length, 'each draft counted once');
    await clearDrafts();
    // The template lessons this check made (and the second part of the split) go, so that the next check has the week to itself.
    await owner.query(`DELETE FROM "MasterLessons" WHERE "studentGroupId" = $1 AND id <> $2`, [g4p, mP4]);
  });

  await check('(kl-x) the weights hold: a draft of each kind costs no more statements than its weight (and the call’s own read of four), in a class of 25 pupils and their guardians', async () => {
    await clearDrafts();
    const { admin } = engineWith();
    const costOf = async (kind: ChangeKind, id: string): Promise<number> => {
      const { result, sent } = await statementsDuring(() => admin.publish(g4p, [id], sara));
      assert.deepEqual(result.outcomes.map((one) => one.outcome), ['PUBLISHED'], `${kind} is published`);
      return sent;
    };
    const costs: Record<string, number> = {};
    for (const kind of ['OCCASION_CANCEL', 'OCCASION_ROOM', 'OCCASION_MOVE'] as const) costs[kind] = await costOf(kind, (await occasionDraft(kind)).id);
    const lesson = await master(svenska, g4p, sal4, paula, 4, '08:00', '09:00');
    const v = (await teacherService.week(g4p, { from: monday }, paula)).template.find((row) => row.id === lesson)!.version;
    costs['TEMPLATE_MOVE'] = await costOf('TEMPLATE_MOVE', (await teacherService.create(g4p, { kind: 'TEMPLATE_MOVE', masterLessonId: lesson, baseVersion: v, targetDayOfWeek: 4, targetStart: '10:00', targetEnd: '11:00' }, paula)).id);
    const wide = await master(svenska, g4p, sal4, paula, 2, '09:00', '10:30');
    const wv = (await teacherService.week(g4p, { from: monday }, paula)).template.find((row) => row.id === wide)!.version;
    costs['TEMPLATE_SPLIT'] = await costOf('TEMPLATE_SPLIT', (await teacherService.create(g4p, { kind: 'TEMPLATE_SPLIT', masterLessonId: wide, baseVersion: wv, targetDayOfWeek: 2, targetStart: '11:00', targetEnd: '11:30', keepEnd: '10:00' }, paula)).id);
    if (process.env['KL_SHOW']) console.log(`kl-x: statements of one draft of each kind, with the call's own read: ${JSON.stringify(costs)}; the weights ${JSON.stringify(PUBLISH_STATEMENTS)}`);
    for (const [kind, sent] of Object.entries(costs)) {
      assert.ok(sent <= PUBLISH_STATEMENTS[kind as ChangeKind] + 4, `${kind}: ${sent} statements, the weight is ${PUBLISH_STATEMENTS[kind as ChangeKind]} (+4 for the call's own read): ${JSON.stringify(costs)}`);
    }
    await clearDrafts();
  });

  await check('(kl-y) a lesson moved for its day keeps where it stood: through a second move and back, against a new generation, and the migration’s statements fill what an older API left out', async () => {
    const migration = readFileSync(join(__dirname, '../../prisma/migrations/20270416090000_en_flyttad_lektion_minns_var_den_stod/migration.sql'), 'utf8');
    const block = (name: string): string => migration.slice(migration.indexOf(`-- >>> ${name}\n`), migration.indexOf(`-- <<< ${name}\n`));
    const fill = block('ifyllnad');
    const question = block('läsfråga').split('\n').slice(1).map((line) => line.replace(/^-- ?/, '')).join('\n');
    const asked = async () => {
      const row = (await owner.query<{ utanKolumner: string; tillbakaMenMarkta: string }>(question)).rows[0]!;
      return [Number(row.utanKolumner), Number(row.tillbakaMenMarkta)];
    };

    // A week of its own, with a Wednesday lesson in a room of its own.
    const weekStart = await plus(monday, 35);
    const [tue, wed, thu, fri] = [await plus(weekStart, 1), await plus(weekStart, 2), await plus(weekStart, 3), await plus(weekStart, 4)];
    const old = await roomOf('Sal 9');
    const series = await master(engelska, g4a, old, karin, 3, '08:00', '08:45');
    const lesson = await dated(series, engelska, g4a, old, karin, wed, '08:00', '08:45');
    const stands = async () =>
      one<{ date: string; roomId: string | null; fromDate: string | null; from: string | null; to: string | null; fromRoom: string | null }>(
        `SELECT date::text, "roomId", "movedFromDate"::text AS "fromDate", to_char("movedFromStartsAt" AT TIME ZONE 'Europe/Stockholm', 'YYYY-MM-DD HH24:MI') AS "from",
                to_char("movedFromEndsAt" AT TIME ZONE 'Europe/Stockholm', 'HH24:MI') AS "to", "movedFromRoomId" AS "fromRoom" FROM "CalendarLessons" WHERE id = $1`,
        [lesson],
      );
    const move = async (from: string, targetDate: string, targetStart: string, targetEnd: string, targetRoomId: string) => {
      const version = (await occasion(lesson, from)).version;
      const made = await teacherService.create(g4a, { kind: 'OCCASION_MOVE', calendarLessonId: lesson, baseVersion: version, targetDate, targetStart, targetEnd, targetRoomId }, karin);
      assert.deepEqual((await adminService.publish(g4a, [made.id], sara)).outcomes, [{ id: made.id, outcome: 'PUBLISHED' }]);
    };
    const moved = async () => (await api.withRls(sara, (tx) => dayOperationsOf(tx, [lesson]))).get(lesson)!.dayMoved;
    const origin = { fromDate: wed, from: `${wed} 08:00`, to: '08:45', fromRoom: old };

    assert.equal(await moved(), false);
    await move(wed, thu, '11:00', '11:45', sal1);
    assert.deepEqual(await stands(), { date: thu, roomId: sal1, ...origin });
    await move(thu, tue, '11:00', '11:45', sal2);
    assert.deepEqual(await stands(), { date: tue, roomId: sal2, ...origin }, 'the second move leaves where it first stood');
    assert.equal(await moved(), true);

    // A second lesson moved by the day operations’ own write, with no record of the move beside it (the schedule maker’s move writes none): the columns alone hold its day.
    const otherSeries = await master(engelska, g4a, old, karin, 3, '10:30', '11:00');
    const other = await dated(otherSeries, engelska, g4a, old, karin, wed, '10:30', '11:00');
    await api.withRls(sara, async (tx) => {
      const row = (await tx.calendarLesson.findUniqueOrThrow({ where: { id: other } }));
      const day = 86_400_000;
      await calendar.moveIn(tx, row, { date: thu, startsAt: new Date(row.startsAt.getTime() + day), endsAt: new Date(row.endsAt.getTime() + day), roomId: row.roomId });
    });
    assert.equal((await api.withRls(sara, (tx) => dayOperationsOf(tx, [other]))).get(other)!.dayMoved, true);

    // The week laid again: the Wednesday has had both its lessons, and no second one of either is laid.
    await new CalendarService(api).publish({ academicYearId: year, fromDate: weekStart, toDate: fri }, sara);
    const inWeek = async (of: string) =>
      (await all<{ date: string }>(`SELECT date::text FROM "CalendarLessons" WHERE "masterLessonId" = $1 AND date BETWEEN $2 AND $3 ORDER BY date`, [of, weekStart, fri])).map((row) => row.date);
    assert.deepEqual(await inWeek(series), [tue]);
    assert.deepEqual(await inWeek(otherSeries), [thu]);

    // What an API from before the columns leaves: a published move and nothing on the row. The statements fill it as the move would have, and only it.
    await owner.query(fill);
    assert.deepEqual(await asked(), [0, 0]);
    await owner.query(`UPDATE "CalendarLessons" SET "movedFromDate" = NULL, "movedFromStartsAt" = NULL, "movedFromEndsAt" = NULL, "movedFromRoomId" = NULL WHERE id = $1`, [lesson]);
    assert.deepEqual(await asked(), [1, 0]);
    await owner.query(fill);
    assert.deepEqual(await stands(), { date: tue, roomId: sal2, ...origin });
    assert.deepEqual(await asked(), [0, 0]);
    const versions = () => all<{ id: string; xmin: string }>(`SELECT id, xmin::text FROM "CalendarLessons" WHERE "schoolId" = $1 ORDER BY id`, [s]);
    const before = await versions();
    await owner.query(fill);
    assert.deepEqual(await versions(), before, 'run again, the statements write no row');

    // Moved back by a move: the trace goes, and the day is as any other.
    await move(tue, wed, '08:00', '08:45', old);
    assert.deepEqual(await stands(), { date: wed, roomId: old, fromDate: null, from: null, to: null, fromRoom: null });
    assert.equal(await moved(), false);
    assert.deepEqual(await asked(), [0, 0]);
    // Moved back by an API from before the columns: the clock is the old one and the columns are not taken off. The statements take them off.
    await move(wed, thu, '11:00', '11:45', sal1);
    await owner.query(`UPDATE "CalendarLessons" SET date = "movedFromDate", "startsAt" = "movedFromStartsAt", "endsAt" = "movedFromEndsAt", "roomId" = "movedFromRoomId" WHERE id = $1`, [lesson]);
    assert.deepEqual(await asked(), [0, 1]);
    await owner.query(fill);
    assert.deepEqual([(await stands()).fromDate, await asked()], [null, [0, 0]]);

    // The room before the move goes with the room; the day and the clock stay.
    await move(wed, thu, '11:00', '11:45', sal1);
    await owner.query(`DELETE FROM "Rooms" WHERE id = $1`, [old]);
    assert.deepEqual(await stands(), { date: thu, roomId: sal1, ...origin, fromRoom: null });
    // All three or none.
    for (const half of [`"movedFromEndsAt" = NULL`, `"movedFromDate" = NULL, "movedFromStartsAt" = NULL, "movedFromEndsAt" = NULL, "movedFromRoomId" = '${sal1}'`]) {
      await assert.rejects(owner.query(`UPDATE "CalendarLessons" SET ${half} WHERE id = $1`, [lesson]), (error) => (error as { code?: string }).code === '23514');
    }
  });

  await check('(kl-z) a lesson moved to another day stays the week’s only one, on its day and at its hour, when its room is changed in Direkt and the week is laid again', async () => {
    const weekStart = await plus(monday, 49);
    const [thu, fri] = [await plus(weekStart, 3), await plus(weekStart, 4)];
    const calendarService = new CalendarService(api);
    const lay = (toDate: string) => calendarService.publish({ academicYearId: year, fromDate: weekStart, toDate }, sara);
    const series = await master(engelska, g4a, sal1, karin, 1, '10:00', '10:45');
    await lay(fri);
    const rows = () =>
      all<{ id: string; date: string; from: string; roomId: string | null; moved: string | null }>(
        `SELECT id, date::text, to_char("startsAt" AT TIME ZONE 'Europe/Stockholm', 'HH24:MI') AS "from", "roomId", "movedFromDate"::text AS moved
           FROM "CalendarLessons" WHERE "masterLessonId" = $1 AND date BETWEEN $2 AND $3 ORDER BY date`,
        [series, weekStart, fri],
      );
    const [row] = await rows();
    const version = (await occasion(row!.id, weekStart)).version;
    const made = await teacherService.create(g4a, { kind: 'OCCASION_MOVE', calendarLessonId: row!.id, baseVersion: version, targetDate: thu, targetStart: '11:00', targetEnd: '11:45' }, karin);
    assert.deepEqual((await adminService.publish(g4a, [made.id], sara)).outcomes, [{ id: made.id, outcome: 'PUBLISHED' }]);
    // A window that ends on the day it was moved from: that day has had its lesson.
    await lay(weekStart);
    assert.equal((await rows()).length, 1);
    await masters.update(series, { roomId: sal2 } as never, sara);
    await lay(fri);
    assert.deepEqual(await rows(), [{ id: row!.id, date: thu, from: '11:00', roomId: sal2, moved: weekStart }]);
  });

  await check('(kl-ä) a move of one date goes only to a day the published calendar holds: a lov and a day where all is cancelled are told apart from it, and the way back is never refused', async () => {
    // A week past every other lesson of the school: nothing is published there but what this check lays.
    const bare = await plus(monday, 7 * PUBLISHED_WEEKS + 7);
    const [tue, wed, thu] = [await plus(bare, 1), await plus(bare, 2), await plus(bare, 3)];
    const room = await roomOf('Sal 10');
    // A Tuesday: no other check of the probe has given Karin a lesson that day.
    const series = await master(matte, g4a, room, karin, 2, '08:00', '08:45');
    // The lesson that is moved stands in a published week of its own.
    const home = await plus(monday, 7 * (PUBLISHED_WEEKS - 1) + 1);
    const lesson = await dated(series, matte, g4a, room, karin, home, '08:00', '08:45');
    const move = (targetDate: string) => ({ kind: 'OCCASION_MOVE' as const, calendarLessonId: lesson, targetDate, targetStart: '11:00', targetEnd: '11:45' });
    const version = (await occasion(lesson, home)).version;
    const notPublished = { state: 'REFUSED', reason: 'NOT_PUBLISHED' };

    // A day after the last one that is published: tried, and saved.
    assert.deepEqual(await verdictOf(move(tue)), notPublished);
    const saved = await refusedWith(() => teacherService.create(g4a, { ...move(tue), baseVersion: version }, karin));
    assert.deepEqual([saved.status, saved.response.code, saved.response.params], [403, 'CLASS_TEACHER_OUTSIDE_FRAME', { reason: 'NOT_PUBLISHED' }]);

    // A lov there is said as a lov.
    await owner.query(
      `INSERT INTO "SchoolBreaks" ("schoolId", "academicYearId", name, kind, "startDate", "endDate", "updatedAt") VALUES ($1, $2, 'Lov', 'HOLIDAY', $3::date, $3::date, now())`,
      [s, year, wed],
    );
    const lov = (await verdictOf(move(wed))) as { conflicts?: Array<{ kind: string }> };
    assert.deepEqual((lov.conflicts ?? []).map((one) => one.kind), ['BREAK']);
    await owner.query(`DELETE FROM "SchoolBreaks" WHERE "schoolId" = $1`, [s]);

    // A day that holds only a moved row is not published; one where the one lesson is cancelled is.
    const visitor = await dated(series, matte, g4a, room, karin, thu, '09:00', '09:45');
    await owner.query(
      `UPDATE "CalendarLessons" SET "movedFromDate" = $2::date, "movedFromStartsAt" = ($2::date + '09:00'::time) AT TIME ZONE 'Europe/Stockholm',
              "movedFromEndsAt" = ($2::date + '09:45'::time) AT TIME ZONE 'Europe/Stockholm' WHERE id = $1`,
      [visitor, home],
    );
    assert.deepEqual(await verdictOf(move(thu)), notPublished);
    // The same row, had it been published on the Thursday and since been given another hour there, or moved from there to another day: the Thursday is published.
    const standing = (date: string, from: string, fromHour: string) =>
      owner.query(
        `UPDATE "CalendarLessons" SET date = $2::date, "startsAt" = ($2::date + '09:00'::time) AT TIME ZONE 'Europe/Stockholm', "endsAt" = ($2::date + '09:45'::time) AT TIME ZONE 'Europe/Stockholm',
                "movedFromDate" = $3::date, "movedFromStartsAt" = ($3::date + $4::time) AT TIME ZONE 'Europe/Stockholm', "movedFromEndsAt" = ($3::date + $4::time + interval '45 minutes') AT TIME ZONE 'Europe/Stockholm'
          WHERE id = $1`,
        [visitor, date, from, fromHour],
      );
    await standing(thu, thu, '08:00');
    assert.deepEqual(await verdictOf(move(thu)), { state: 'OK' });
    await standing(tue, thu, '08:00');
    assert.deepEqual(await verdictOf(move(thu)), { state: 'OK' });
    await standing(thu, home, '09:00');
    const theme = await dated(series, matte, g4a, room, karin, bare, '09:00', '09:45');
    await owner.query(`UPDATE "CalendarLessons" SET status = 'CANCELLED' WHERE id = $1`, [theme]);
    assert.deepEqual(await verdictOf(move(bare)), { state: 'OK' });

    // A draft saved while the day was published is refused when it is judged again and when it is published, in the list as alone.
    const made = await teacherService.create(g4a, { ...move(bare), baseVersion: version }, karin);
    await owner.query(`DELETE FROM "CalendarLessons" WHERE id = $1`, [theme]);
    const listed = (await adminService.drafts(g4a, sara)).find((row) => row.change.id === made.id)!;
    assert.deepEqual(listed.verdict, notPublished);
    const outcome = (await adminService.publish(g4a, [made.id], sara)).outcomes[0]!;
    assert.deepEqual([outcome.outcome, (outcome as { reason?: string }).reason], ['REFUSED', 'NOT_PUBLISHED']);
    // The klasslärare cannot save it with another note alone, can give it a published day, and can throw it away.
    const noteOnly = await refusedWith(() => teacherService.update(g4a, made.id, { rev: made.rev, note: 'Ny' }, karin));
    assert.deepEqual([noteOnly.status, noteOnly.response.params], [403, { reason: 'NOT_PUBLISHED' }]);
    const next = await plus(home, -1);
    const changed = await teacherService.update(g4a, made.id, { rev: made.rev, targetDate: next }, karin);
    assert.equal(changed.targetDate, next);
    await owner.query(`DELETE FROM "CalendarLessons" WHERE "schoolId" = $1 AND date = $2::date`, [s, next]);
    await teacherService.discard(g4a, made.id, changed.rev, karin);

    // A weekday among the published weeks with no lesson of anybody on it is refused as well: there is no published lesson to go by.
    const empty = await plus(monday, 7 * (PUBLISHED_WEEKS - 2) + 2);
    await owner.query(`DELETE FROM "CalendarLessons" WHERE "schoolId" = $1 AND date = $2::date`, [s, empty]);
    assert.deepEqual(await verdictOf(move(empty)), notPublished);

    // A schedule-breaking activity (a theme day, a try-out day) cancels the day's lessons and takes none of them away, so the day stays published.
    const activityWeek = await plus(monday, 7 * PUBLISHED_WEEKS + 21);
    const activityDay = await plus(activityWeek, 2);
    await new CalendarService(api).publish({ academicYearId: year, fromDate: activityWeek, toDate: await plus(activityWeek, 4) }, sara);
    const subjectOfTheme = await subject('Temadag', 'KLTD');
    await owner.query(`UPDATE "Subjects" SET "countsTowardTimplan" = false WHERE id = $1`, [subjectOfTheme]);
    const ofTheDay = () =>
      all<{ status: string }>(`SELECT DISTINCT status::text AS status FROM "CalendarLessons" WHERE "schoolId" = $1 AND date = $2::date AND "studentGroupId" = $3 AND "masterLessonId" IS NOT NULL`, [s, activityDay, g4a]);
    assert.deepEqual(await ofTheDay(), [{ status: 'SCHEDULED' }]);
    await new ScheduleActivitiesService(api, realtime, notifications).create(
      { academicYearId: year, name: 'Temadag', fromDate: activityDay, toDate: activityDay, scope: 'SCHOOL', replacementSubjectId: subjectOfTheme, notify: false },
      sara,
    );
    assert.deepEqual(await ofTheDay(), [{ status: 'CANCELLED' }]);
    assert.notEqual((await verdictOf(move(activityDay))).state, 'REFUSED');

    // Back to the day it was moved from, whatever is published there.
    await owner.query(
      `UPDATE "CalendarLessons" SET "movedFromDate" = $2::date, "movedFromStartsAt" = ($2::date + '08:00'::time) AT TIME ZONE 'Europe/Stockholm',
              "movedFromEndsAt" = ($2::date + '08:45'::time) AT TIME ZONE 'Europe/Stockholm' WHERE id = $1`,
      [lesson, tue],
    );
    assert.deepEqual(await verdictOf({ ...move(tue), targetStart: '08:00', targetEnd: '08:45' }), { state: 'OK' });
    await owner.query(`DELETE FROM "CalendarLessons" WHERE "masterLessonId" = $1`, [series]);
    await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [series]);
  });
}
