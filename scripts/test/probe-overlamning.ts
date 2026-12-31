/**
 * Pröva en överlämning (V2a), mot en riktig databas som API-rollen under RLS, genom de riktiga tjänsterna och den riktiga domaren:
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-overlamning.ts
 *
 * Skolan: T1 slutar och T2 tar över. T1 har 7A:s Matematik (måndag och onsdag 08:00, och en lektion som är slut före datumet) och är andra lärare på 8B:s NO (tisdag 08:00, T3).
 * T2 har 8B:s Matematik måndag 08:00 (krockar med 7A:s) och ett rastvaktspass onsdag 08:30. T1 har ett mentorskap, klasslärarskapet för 7A och daterade lektioner: en hållen med
 * närvaro, en kommande, en där T2 redan vikarierar.
 *
 *   (öv-a) svaret säger vad som går över och vad som krockar, med domarens egen regel och passet den inte läser;
 *   (öv-b) INGENTING skrivs: varje tabell överlämningen rör är rad för rad som förut; läsloggen får sin rad om tjänsten;
 *   (öv-c) en administratör i en annan skola får 404 för året, och en schemaläggare utan HR-läs får inga perioder;
 *   (öv-d) satserna räknas: de växer med lektionerna (domaren frågar en gång per lektion) och står under taket;
 *   (öv-e) kalenderns grupper summerar till alla rader från datumet, med inställda och krockande för sig;
 *   (öv-f) en läsare utan HR-läs får samma svar till formen på vart och ett av läsårets veckodatum, fast tjänsten har en period;
 *   (öv-g) bytestiden mellan två lektioner och en annan skolas upptagna tid prövas, och skrivningen nekar samma sak;
 *   (öv-h) ett pass med beslut på tavlan och en delad post som databasen vägrar sägs;
 *   (öv-i) stängd sal, stängd klass och lunchrast nekar inte (M2), lunchrasten sägs; behörighet med Vägra prövas också för en lektion utan post;
 *   (öv-j) ett slumpat prov: minst 200 lektioner där Prövas svar jämförs med vad "Byt lärare från en vecka" gör, med lov, perioder, udda och jämna veckor, bytestid och inställda rader;
 *   (öv-m) förläggningar som följer med sin post: post utan lektion, andra läraren, bytestiden, en lektion som stannar, flyttade och parkerade skrivna lektioner;
 *   (öv-n) ett slumpat prov av förläggning mot förläggning: paren Pröva nämner är de Generera domare nekar efter den körda delningen, utom de som nekades före;
 *   (öv-l) förläggningar (L2e): en lektion som går över och hamnar på en förläggning hos efterträdaren sägs, och en förläggning som följer med sin post och hamnar på efterträdarens egen
 *          lektion sägs; inget nekas, och utan förläggningar sägs ingenting.
 *
 * Skolspår med slug `probe-overlamning*` (och en huvudman) som tas bort.
 */
import { HttpException, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { ahead, YEAR_AHEAD } from './year-ahead';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { isoWeekday } from '../../src/calendar/publish-days';
import { runsOn } from '../../src/calendar/lesson-recurrence';
import { PrismaService } from '../../src/database/prisma.service';
import type { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { TeacherHandoverService } from '../../src/teacher-handover/teacher-handover.service';
import { TeacherHandoverJobService } from '../../src/teacher-handover/teacher-handover.job';
import { TeacherHandoverSweep } from '../../src/teacher-handover/teacher-handover.sweep';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { judgedRowOf, judgePlacements } from '../../src/requirement-placements/placement-judge';
import { rostersOfYear } from '../../src/year-rollover/projected-rosters';
import type { LessonRecurrence } from '@prisma/client';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-overlamning';
const OTHER_SLUG = 'probe-overlamning-b';
/**
 * The statements one preview of this school may send (BEGIN, set_config and COMMIT included): a fixed part, and the clash rule once a lesson that goes over. A tjänst of 25 lessons
 * is 57 + 25 × 10 = 307 statements, six seconds at a round trip of 20 ms, well inside the request's 60 s.
 * Two of the fixed ones are V2c2's: the vikarie passes the successor holds on the vikarietavla, and the klasslärare drafts the leaving teacher has waiting.
 */
const FIXED_CEILING = 57;
const PER_LESSON_CEILING = 10;

const FROM_DATE = ahead('2027-01-11');

const WORLD: World = {
  classes: [{ key: '7A', grade: 7 }, { key: '8B', grade: 8 }],
  teachers: ['T1', 'T2', 'T3'],
  rooms: ['R1', 'R2', 'R3'],
  subjects: ['Matematik', 'NO'],
  lessons: [
    { key: 'M1', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 1, start: '08:00', minutes: 60 },
    { key: 'M2', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 3, start: '08:00', minutes: 60 },
    { key: 'OLD', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 4, start: '10:00', minutes: 60, endDate: ahead('2026-12-18') },
    { key: 'NO', class: '8B', subject: 'NO', teacher: 'T3', coTeacher: 'T1', room: 'R2', day: 2, start: '08:00', minutes: 60 },
    { key: 'M3', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 5, start: '08:00', minutes: 60 },
    { key: 'OWN', class: '8B', subject: 'Matematik', teacher: 'T2', room: 'R3', day: 1, start: '08:00', minutes: 60 },
  ],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
  meals: [],
};

/** The statements `body` sends to Postgres, counted where pg sends them. */
async function statementsDuring(body: () => Promise<unknown>): Promise<number> {
  let sent = 0;
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    sent += 1;
    return query.apply(this, args);
  };
  try {
    await body();
  } finally {
    prototype.query = query;
  }
  return sent;
}

/** Every row of the tables a handover would write, as text: what a preview may not change. */
const snapshot = async (owner: Client, schoolId: string): Promise<string> => {
  const tables = ['MasterLessons', 'MasterLessonGroups', 'TeachingRequirements', 'TeachingRequirementPlacements', 'TeacherDuties', 'TeacherDutySlots', 'AvailabilityConstraints', 'SupervisionShifts', 'ClassTeacherAppointments', 'CalendarLessons', 'CalendarLessonTeachers', 'ScheduleVersions', 'Notifications'];
  const parts: string[] = [];
  for (const table of tables) {
    const { rows } = await owner.query<{ row: string }>(`SELECT t::text AS row FROM "${table}" t WHERE "schoolId" = $1 ORDER BY 1`, [schoolId]);
    parts.push(`${table}:${rows.map((entry) => entry.row).join(';')}`);
  }
  return parts.join('\n');
};

async function main() {
  Logger.overrideLogger(['error', 'warn']);
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined };
  const masters = new MasterLessonsService(api, realtime as never, {} as never);
  const service = new TeacherHandoverService(api, masters);

  try {
    await removeSchools(owner);
    const planted = await plant(owner, SLUG, { year: YEAR_AHEAD, ...WORLD });
    const other = await plant(owner, OTHER_SLUG, { year: YEAR_AHEAD, ...WORLD });
    const { school, year, caller, teacherId, classId, subjectId, lessonId } = {
      school: planted.school,
      year: planted.year,
      caller: planted.caller,
      teacherId: planted.teacherId,
      classId: planted.classId,
      subjectId: planted.subjectId,
      lessonId: planted.lessonId,
    };
    const T1 = teacherId.get('T1')!;
    const T2 = teacherId.get('T2')!;
    const T3 = teacherId.get('T3')!;
    const admin = { ...caller, adminProfile: 'FULL' } as AuthenticatedUser;

    const one = async (sql: string, params: unknown[]): Promise<string> => (await owner.query<{ id: string }>(sql, params)).rows[0]!.id;
    const post = (group: string, subject: string, teacher: string, coTeacher: string | null) =>
      one(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "studentGroupId", "subjectId", "teacherId", "coTeacherId", "lessonsPerWeek", "minutesPerLesson", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, 2, 60, now()) RETURNING id`,
        [school, year, classId.get(group), subjectId.get(subject), teacher, coTeacher],
      );
    const maths = await post('7A', 'Matematik', T1, null);
    await post('8B', 'NO', T3, T1);
    await post('8B', 'Matematik', T2, null);
    await owner.query(`INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "teachingTargetMinutesPerWeek", "updatedAt") VALUES ($1, $2, $3, 100, 150, now())`, [school, T2, year]);
    await owner.query(`INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "updatedAt") VALUES ($1, $2, $3, 'MENTORSKAP', 'Mentor 7A', 60, now())`, [school, T1, year]);
    const area = await one(`INSERT INTO "SupervisionAreas" ("schoolId", name) VALUES ($1, 'Gården') RETURNING id`, [school]);
    await owner.query(`INSERT INTO "SupervisionShifts" ("schoolId", "academicYearId", "areaId", "userId", "dayOfWeek", "startTime", "endTime") VALUES ($1, $2, $3, $4, 3, '08:30', '08:50')`, [school, year, area, T2]);
    await owner.query(`INSERT INTO "ClassTeacherAppointments" ("schoolId", "academicYearId", "studentGroupId", "userId") VALUES ($1, $2, $3, $4)`, [school, year, classId.get('7A'), T1]);

    // Dated lessons of M3 (Fridays, goes over) from the date: one held with attendance, one coming, one where the successor already stands in. And one of M1, which clashes and stays.
    const dated = async (week: number, teachers: [string, string][], key = 'M3', offset = 4, status = 'SCHEDULED'): Promise<string> => {
      const date = new Date(`${FROM_DATE}T00:00:00.000Z`);
      date.setUTCDate(date.getUTCDate() + 7 * week + offset);
      const day = date.toISOString().slice(0, 10);
      const id = await one(
        `INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, $7, $8::"LessonStatus", now()) RETURNING id`,
        [school, lessonId.get(key), subjectId.get('Matematik'), classId.get('7A'), day, `${day}T07:00:00Z`, `${day}T08:00:00Z`, status],
      );
      for (const [teacher, role] of teachers) await owner.query(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, $4::"TeacherAssignmentRole")`, [school, id, teacher, role]);
      return id;
    };
    const held = await dated(0, [[T1, 'LEAD']]);
    const pupil = await one(`INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "studentGroupId", "updatedAt") VALUES ($1, $2, 'E', 'Lev', 'STUDENT', gen_random_uuid(), $3, now()) RETURNING id`, [school, `${SLUG}-elev@example.invalid`, classId.get('7A')]);
    await owner.query(`INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", "updatedAt") VALUES ($1, $2, $3, now())`, [school, held, pupil]);
    await dated(1, [[T1, 'LEAD']]);
    await dated(2, [[T2, 'SUBSTITUTE']]);
    await dated(1, [[T1, 'LEAD']], 'M1', 0);
    // A cancelled Friday of M3, which changes teacher with the rest and is counted for itself; and a Friday before the date, which no handover from the date touches.
    await dated(3, [[T1, 'LEAD']], 'M3', 4, 'CANCELLED');
    await dated(-2, [[T1, 'LEAD']]);

    const body = { academicYearId: year, fromTeacherId: T1, toTeacherId: T2, fromDate: FROM_DATE };
    const before = await snapshot(owner, school);
    let preview!: Awaited<ReturnType<TeacherHandoverService['preview']>>;
    const statements = await statementsDuring(async () => {
      preview = await service.preview(body, admin);
    });

    // (öv-a)
    const lesson = (key: string) => preview.lessons.find((entry) => entry.lessonId === lessonId.get(key))!;
    assert.deepEqual(preview.posts.map((entry) => entry.roles.join('+')).sort(), ['CO_TEACHER', 'LEAD']);
    assert.equal(lesson('M1').status, 'CLASH');
    assert.deepEqual(lesson('M1').conflicts.map((hit) => [hit.kind, hit.groupName]), [['LESSON', '8B']]);
    assert.equal(lesson('M2').status, 'CLASH');
    assert.deepEqual(lesson('M2').conflicts.map((hit) => [hit.kind, hit.areaName]), [['SUPERVISION', 'Gården']]);
    assert.equal(lesson('OLD').status, 'ENDED');
    assert.equal(lesson('NO').status, 'GOES');
    assert.deepEqual(preview.duties.map((entry) => [entry.label, entry.action]), [['Mentor 7A', 'SPLIT']]);
    assert.deepEqual(preview.classes.map((entry) => [entry.groupName, entry.successorAlready]), [['7A', false]]);
    assert.equal(preview.calendar.takenOver, 1);
    assert.equal(preview.calendar.becomesOrdinary, 1);
    assert.equal(preview.calendar.passed, 1);
    assert.equal(preview.calendar.passedWithAttendance, 1);
    assert.equal(preview.load.periodsHidden, false);
    assert.equal(preview.load.successor.fromDate.status, 'OVER');
    assert.ok(preview.notes.some((note) => note.code === 'ONE_NOTICE_PER_PERSON'));
    assert.equal(preview.posts.find((entry) => entry.requirementId === maths)!.minutesPerWeek, 120);

    // (öv-b)
    assert.equal(await snapshot(owner, school), before, 'a preview wrote something');
    const read = await owner.query(`SELECT 1 FROM "PersonalDataAccess" WHERE "schoolId" = $1`, [school]);
    assert.ok(read.rows.length >= 1, 'the read of the tjänst is not in the läslogg');

    // (öv-c)
    await assert.rejects(service.preview(body, { ...other.caller, adminProfile: 'FULL' } as AuthenticatedUser), NotFoundException);
    const planner = await service.preview(body, { ...caller, adminProfile: 'SCHEMALAGGARE', hrRead: false } as AuthenticatedUser);
    assert.equal(planner.load.periodsHidden, true);
    assert.equal(planner.lessons.length, preview.lessons.length);

    // (öv-d)
    const fixed = await statementsDuring(() => service.preview({ ...body, requirementIds: [], dutyIds: [], supervisionShiftIds: [], classGroupIds: [], examIds: [] }, admin));
    const perLesson = (statements - fixed) / preview.summary.lessons;
    console.log(`  (öv-d) ${statements} statements for ${preview.summary.lessons} lessons going over: ${fixed} fixed and ${perLesson.toFixed(1)} a lesson`);
    assert.ok(fixed <= FIXED_CEILING, `${fixed} statements with no lesson, the ceiling is ${FIXED_CEILING}`);
    assert.ok(perLesson <= PER_LESSON_CEILING, `${perLesson} statements a lesson, the ceiling is ${PER_LESSON_CEILING}`);

    // (öv-e) every row from the date is in one group
    const calendar = preview.calendar;
    assert.equal(calendar.cancelled, 1);
    assert.equal(calendar.clashing, 1, 'the dated lesson of M1, which clashes');
    const rows = await owner.query(
      `SELECT 1 FROM "CalendarLessons" c WHERE c."schoolId" = $1 AND c.date >= $2 AND (c."masterLessonId" IN (SELECT id FROM "MasterLessons" WHERE "teacherId" = $3 OR "coTeacherId" = $3) OR EXISTS (SELECT 1 FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c.id AND t."teacherId" = $3))`,
      [school, FROM_DATE, T1],
    );
    const { passedWithAttendance: _within, busyRows: _listed, ...groups } = calendar;
    assert.equal(Object.values(groups).reduce((sum, value) => sum + value, 0), rows.rows.length, `the groups ${JSON.stringify(groups)} do not add up to the ${rows.rows.length} rows`);

    // (öv-k) the successor is never on two dated lessons at once: their own lesson at the hour of the second Friday keeps that row with the leaving teacher, listed with both.
    const theirs = await dated(1, [[T2, 'LEAD']], 'OWN');
    const booked = await service.preview(body, admin);
    assert.deepEqual([booked.calendar.takenOver, booked.calendar.busy], [preview.calendar.takenOver - 1, 1]);
    assert.deepEqual(
      booked.calendar.busyRows.map((row) => [row.subjectName, row.groupName, row.conflicts.map((hit) => [hit.kind, hit.subjectName, hit.groupName])]),
      [['Matematik', '7A', [['LESSON', 'Matematik', '7A']]]],
    );
    await owner.query(`DELETE FROM "CalendarLessons" WHERE id = $1`, [theirs]);

    await everyWeek(owner, service, { school, year, T1, T2, admin, caller });
    const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false, enqueue: () => undefined } as unknown as NotificationDeliveryService);
    const splits = new LessonSplitService(api, realtime as never, new MasterLessonsService(api, realtime as never, notifications));
    await changeoverAndOtherSchool(owner, service, splits);
    await boardAndPost(owner, service);
    await teacherQuestionsOnly(owner, service, splits);
    await atRandom(owner, service, splits);
    await placements(owner, service);
    await rowsBeside(owner, service);
    await rowPairs(owner, api, masters, service, splits, notifications);
    console.log('probe-overlamning: ok');
  } finally {
    await removeSchools(owner).catch((error) => console.error('cleanup', error));
    await api.$disconnect();
    await owner.end();
  }
}

/** (öv-f) The same school, the successor with a period of 37 % in the spring: a reader without HR-läs gets the same shape on every week of the year. */
async function everyWeek(owner: Client, service: TeacherHandoverService, args: { school: string; year: string; T1: string; T2: string; admin: AuthenticatedUser; caller: AuthenticatedUser }) {
  const { school, year, T1, T2, caller } = args;
  const employment = (await owner.query<{ id: string }>(`SELECT id FROM "TeacherEmployments" WHERE "userId" = $1 AND "academicYearId" = $2`, [T2, year])).rows[0]!.id;
  await owner.query(
    `INSERT INTO "TeacherEmploymentPeriods" ("schoolId", "employmentId", "userId", "academicYearId", "validFrom", "validTo", "employmentPercent", "teachingTargetMinutesPerWeek", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, 37, 60, now())`,
    [school, employment, T2, year, ahead('2027-02-01'), ahead('2027-03-28')],
  );
  const planner = { ...caller, adminProfile: 'SCHEMALAGGARE', hrRead: false } as AuthenticatedUser;
  const shapes = new Set<string>();
  const seen = new Set<string>();
  for (let date = YEAR_AHEAD.from; date <= YEAR_AHEAD.to; date = new Date(Date.parse(date) + 7 * 86_400_000).toISOString().slice(0, 10)) {
    const { load, canRun } = await service.preview({ academicYearId: year, fromTeacherId: T1, toTeacherId: T2, fromDate: date }, planner);
    for (const finding of load.fromDateFindings) seen.add(finding.code);
    shapes.add(
      JSON.stringify({
        canRun,
        hidden: load.periodsHidden,
        year: load.yearFindings.map((finding) => [finding.code, finding.params]),
        fromDate: load.fromDateFindings.map((finding) => [finding.code, finding.params]),
        successorTarget: load.successor.fromDate.target,
        leavingTarget: load.leaving.fromDate.target,
      }),
    );
  }
  assert.equal(shapes.size, 1, `the answer changes shape with the date:\n${[...shapes].join('\n')}`);
  assert.ok(seen.has('STAFF_TEACHER_OVER_TARGET_HIDDEN'), `the successor is over in no week, so nothing is shown: ${[...seen].join(', ')}`);
}

const removeSchools = async (owner: Client): Promise<void> => {
  await owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${SLUG}%`]);
  await owner.query(`DELETE FROM "Huvudmen" WHERE name LIKE $1`, [`${SLUG}%`]);
};

/** What "Byt lärare från en vecka" answered. */
type Written = { ok: true } | { ok: false; code: string; reasons: string[]; resource?: string };

async function written(splits: LessonSplitService, lessonId: string, change: { teacherId?: string; coTeacherId?: string }, user: AuthenticatedUser, from = FROM_DATE): Promise<Written> {
  try {
    await splits.split(lessonId, { from, change } as never, user);
    return { ok: true };
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    const body = error.getResponse() as { code?: string; params?: Record<string, string> };
    if (!body.code) throw error;
    return { ok: false, code: body.code, reasons: (body.params?.['reasons'] ?? '').split(','), ...(body.params?.['resource'] ? { resource: body.params['resource'] } : {}) };
  }
}

/** A school of its own for a section, and the preview of its T1 handing over to T2. */
async function section(owner: Client, service: TeacherHandoverService, key: string, world: World, date = FROM_DATE) {
  const planted = await plant(owner, `${SLUG}-${key}`, { year: YEAR_AHEAD, ...world });
  const T1 = planted.teacherId.get('T1')!;
  const T2 = planted.teacherId.get('T2')!;
  const admin = { ...planted.caller, adminProfile: 'FULL' } as AuthenticatedUser;
  const ask = (at = date) => service.preview({ academicYearId: planted.year, fromTeacherId: T1, toTeacherId: T2, fromDate: at }, admin);
  return { ...planted, T1, T2, admin, ask, service, id: (lesson: string) => planted.lessonId.get(lesson)! };
}

/** The same login at a second school of the huvudman, busy there on Tuesdays at 10:00; both schools have marked it as shared. */
async function sharedElsewhere(owner: Client, school: string, teacher: string, slug: string): Promise<void> {
  const one = async (sql: string, params: unknown[] = []): Promise<string> => (await owner.query<{ id: string }>(sql, params)).rows[0]!.id;
  const huvudman = await one(`INSERT INTO "Huvudmen" (name) VALUES ($1) RETURNING id`, [`${slug} huvudman`]);
  const second = await one(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`, [`${slug} andra`, `${slug}-andra`]);
  await owner.query(`INSERT INTO "HuvudmanSchools" ("schoolId", "huvudmanId") VALUES ($1, $3), ($2, $3)`, [school, second, huvudman]);
  const year = await one(`INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES ($1, 'andra', $2, $3, true, now()) RETURNING id`, [second, YEAR_AHEAD.from, YEAR_AHEAD.to]);
  const authId = (await owner.query<{ authId: string }>(`SELECT "authId" FROM "Users" WHERE id = $1`, [teacher])).rows[0]!.authId;
  const twin = randomUUID();
  await owner.query('BEGIN');
  await owner.query(`SELECT set_config('app.login_join', $1, true)`, [twin]);
  await owner.query(`INSERT INTO "Users" (id, "schoolId", email, "firstName", "lastName", role, "authId", "updatedAt") VALUES ($1, $2, $3, 'T2', 'Andra', 'TEACHER', $4, now())`, [twin, second, `${slug}-andra@example.invalid`, authId]);
  await owner.query('COMMIT');
  await owner.query(`INSERT INTO "SharedTeacherMarks" ("schoolId", "teacherId", "withSchoolId") VALUES ($1, $2, $3), ($3, $4, $1)`, [school, teacher, second, twin]);
  const group = await one(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, '7X', 'CLASS', 7, now()) RETURNING id`, [second, year]);
  const subject = await one(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, 'Idrott', now()) RETURNING id`, [second]);
  await owner.query(`INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, $2, $3, $4, $5, 2, '10:00', '11:00', now())`, [second, year, subject, group, twin]);
}

/** (öv-g) Bytestiden mellan två lektioner och en annan skolas upptagna tid: Pröva säger det skrivningen nekar. */
async function changeoverAndOtherSchool(owner: Client, service: TeacherHandoverService, splits: LessonSplitService): Promise<void> {
  const school = await section(owner, service, 'g', {
    classes: [{ key: '7A', grade: 7 }, { key: '8B', grade: 8 }],
    teachers: ['T1', 'T2'],
    rooms: ['R1', 'R2'],
    subjects: ['Matematik'],
    lessons: [
      { key: 'BEFORE', class: '8B', subject: 'Matematik', teacher: 'T2', room: 'R2', day: 1, start: '08:00', minutes: 55 },
      { key: 'CHANGE', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 1, start: '09:00', minutes: 60 },
      { key: 'AWAY', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 2, start: '10:00', minutes: 60 },
      { key: 'FREE', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 3, start: '10:00', minutes: 60 },
    ],
    unavailable: [],
    frames: [{ grades: [7, 9], start: '08:00', end: '15:00', changeover: 10 }],
    meals: [],
  });
  await sharedElsewhere(owner, school.school, school.T2, `${SLUG}-g`);
  const preview = await school.ask();
  const lesson = (key: string) => preview.lessons.find((entry) => entry.lessonId === school.id(key))!;
  assert.deepEqual(lesson('CHANGE').conflicts.map((hit) => [hit.kind, hit.groupName]), [['CHANGEOVER', '8B']]);
  assert.deepEqual(lesson('AWAY').conflicts.map((hit) => hit.kind), ['OTHER_SCHOOL']);
  assert.deepEqual([lesson('CHANGE').status, lesson('AWAY').status, lesson('FREE').status], ['CLASH', 'CLASH', 'GOES']);
  const change = await written(splits, school.id('CHANGE'), { teacherId: school.T2 }, school.admin);
  assert.ok(!change.ok && change.reasons.includes('CHANGEOVER'), `the write answered ${JSON.stringify(change)}`);
  const away = await written(splits, school.id('AWAY'), { teacherId: school.T2 }, school.admin);
  assert.ok(!away.ok && away.reasons.includes('OTHER_SCHOOL'), `the write answered ${JSON.stringify(away)}`);
  assert.deepEqual(await written(splits, school.id('FREE'), { teacherId: school.T2 }, school.admin), { ok: true });
}

/** (öv-h) Ett pass med beslut på tavlan och en delad post där efterträdaren skulle bli både andra lärare och andelslärare. */
async function boardAndPost(owner: Client, service: TeacherHandoverService): Promise<void> {
  const school = await section(owner, service, 'h', {
    classes: [{ key: '7A', grade: 7 }, { key: '8B', grade: 8 }],
    teachers: ['T1', 'T2', 'T3'],
    rooms: ['R1'],
    subjects: ['Matematik', 'NO'],
    lessons: [],
    unavailable: [],
    frames: [],
    meals: [],
  });
  const one = async (sql: string, params: unknown[]): Promise<string> => (await owner.query<{ id: string }>(sql, params)).rows[0]!.id;
  const T3 = school.teacherId.get('T3')!;
  const post = (group: string, subject: string, coTeacher: string) =>
    one(`INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "studentGroupId", "subjectId", "teacherId", "coTeacherId", "lessonsPerWeek", "minutesPerLesson", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, 3, 60, now()) RETURNING id`, [
      school.school, school.year, school.classId.get(group), school.subjectId.get(subject), T3, coTeacher,
    ]);
  const share = (requirement: string, teacher: string) =>
    owner.query(`INSERT INTO "TeachingRequirementShares" ("schoolId", "requirementId", "teacherId", lessons, minutes, "updatedAt") VALUES ($1, $2, $3, 1, 60, now())`, [school.school, requirement, teacher]);
  const coLeaves = await post('7A', 'Matematik', school.T1);
  await share(coLeaves, school.T2);
  const shareLeaves = await post('8B', 'NO', school.T2);
  await share(shareLeaves, school.T1);
  // The database is what refuses the shape.
  await assert.rejects(owner.query(`UPDATE "TeachingRequirements" SET "coTeacherId" = $1 WHERE id = $2`, [school.T2, coLeaves]), /REQUIREMENT_SHARES_DO_NOT_FIT/);

  const thursday = new Date(Date.parse(FROM_DATE) + 3 * 86_400_000).toISOString().slice(0, 10);
  const area = await one(`INSERT INTO "SupervisionAreas" ("schoolId", name) VALUES ($1, 'Gården') RETURNING id`, [school.school]);
  const shift = await one(`INSERT INTO "SupervisionShifts" ("schoolId", "academicYearId", "areaId", "userId", "dayOfWeek", "startTime", "endTime") VALUES ($1, $2, $3, $4, 4, '10:00', '10:20') RETURNING id`, [school.school, school.year, area, school.T1]);
  const absence = await one(`INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt") VALUES ($1, $2, $3, $4) RETURNING id`, [school.school, school.T1, `${thursday}T06:00:00Z`, `${thursday}T16:00:00Z`]);
  await owner.query(`INSERT INTO "SupervisionCovers" ("schoolId", "shiftId", date, "areaId", "startsAt", "endsAt", "absenceId", "absentTeacherId", decision) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'NO_COVER')`, [
    school.school, shift, thursday, area, `${thursday}T09:00:00Z`, `${thursday}T09:20:00Z`, absence, school.T1,
  ]);

  const preview = await school.ask();
  assert.deepEqual(preview.shifts.map((entry) => entry.conflicts.map((hit) => hit.kind)), [['BOARD_DECISION']]);
  assert.deepEqual(preview.posts.map((entry) => entry.status), ['ON_POST', 'ON_POST']);
  assert.equal(preview.notes.filter((note) => note.code === 'POST_KEPT_SHARED').length, 2);
}

/** (öv-i) M2: stängd sal, stängd klass och lunchrast nekar inte, fast dagens skrivning gör det; behörighet med Vägra prövas för en lektion utan post. */
async function teacherQuestionsOnly(owner: Client, service: TeacherHandoverService, splits: LessonSplitService): Promise<void> {
  const school = await section(owner, service, 'i', {
    classes: [{ key: '7A', grade: 7 }, { key: '8B', grade: 8 }, { key: '9C', grade: 9 }],
    teachers: ['T1', 'T2'],
    rooms: ['R1', 'R2', 'R3'],
    subjects: ['Matematik', 'NO'],
    lessons: [
      { key: 'ROOM', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 1, start: '08:00', minutes: 60 },
      { key: 'CLASS', class: '8B', subject: 'Matematik', teacher: 'T1', room: 'R2', day: 2, start: '08:00', minutes: 60 },
      { key: 'LUNCH', class: '9C', subject: 'Matematik', teacher: 'T1', room: 'R3', day: 3, start: '11:00', minutes: 90 },
      { key: 'QUAL', class: '7A', subject: 'NO', teacher: 'T1', room: 'R1', day: 4, start: '08:00', minutes: 60 },
    ],
    unavailable: [
      { kind: 'room', key: 'R1', day: 1, start: '08:00', end: '09:00' },
      { kind: 'class', key: '8B', day: 2, start: '08:00', end: '09:00' },
    ],
    frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
    meals: [],
  });
  await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = true WHERE id = $1`, [school.id('LUNCH')]);
  await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, '11:00', '12:30', 30, now())`, [school.school]);
  await owner.query(`INSERT INTO "StaffingPolicies" ("schoolId", "qualificationMode", "updatedAt") VALUES ($1, 'REFUSE', now())`, [school.school]);
  for (const [teacher, subjects] of [[school.T1, ['Matematik', 'NO']], [school.T2, ['Matematik']]] as const) {
    for (const subject of subjects) {
      await owner.query(`INSERT INTO "TeacherSubjectQualifications" ("schoolId", "userId", "subjectId", "minGradeLevel", "maxGradeLevel", kind, "updatedAt") VALUES ($1, $2, $3, 7, 9, 'LEGITIMATION', now())`, [school.school, teacher, school.subjectId.get(subject)]);
    }
  }

  for (const date of [YEAR_AHEAD.from, FROM_DATE]) {
    const preview = await school.ask(date);
    const lesson = (key: string) => preview.lessons.find((entry) => entry.lessonId === school.id(key))!;
    assert.deepEqual(['ROOM', 'CLASS', 'LUNCH'].map((key) => [lesson(key).status, lesson(key).conflicts.length]), [['GOES', 0], ['GOES', 0], ['GOES', 0]], `at ${date}`);
    assert.deepEqual([lesson('QUAL').status, lesson('QUAL').conflicts.map((hit) => hit.kind)], ['CLASH', ['NOT_QUALIFIED']], `at ${date}`);
    assert.ok(preview.notes.some((note) => note.code === 'LUNCH_BREAK_TAKEN'), `the break the lock takes is not told at ${date}`);
  }

  // What M2 decides the preview leaves be, and today's write refuses (V2b writes with the teacher's questions only).
  const room = await written(splits, school.id('ROOM'), { teacherId: school.T2 }, school.admin);
  assert.ok(!room.ok && room.reasons.includes('AVAILABILITY') && room.resource === 'ROOM', JSON.stringify(room));
  const group = await written(splits, school.id('CLASS'), { teacherId: school.T2 }, school.admin);
  assert.ok(!group.ok && group.reasons.includes('AVAILABILITY') && group.resource === 'GROUP', JSON.stringify(group));
  const lunch = await written(splits, school.id('LUNCH'), { teacherId: school.T2 }, school.admin, ahead('2026-08-17'));
  assert.ok(!lunch.ok && lunch.reasons.includes('LUNCH'), JSON.stringify(lunch));
  const qual = await written(splits, school.id('QUAL'), { teacherId: school.T2 }, school.admin);
  assert.ok(!qual.ok && qual.code === 'STAFF_TEACHER_NOT_QUALIFIED', JSON.stringify(qual));
}

/** A seeded generator, so that a world that fails can be planted again from its seed. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CHANGEOVER_MINUTES = 10;
const minutesOfClock = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
const clockOfMinutes = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

type Planned = World['lessons'][number];

/** Whether two lessons may both stand in a timetable: when they share a teacher, a class or a room, not at once and with the corridor between them, unless their weeks never meet. */
function mayStandBeside(a: Planned, b: Planned): boolean {
  if (a.day !== b.day) return true;
  const teachers = (lesson: Planned) => [lesson.teacher, lesson.coTeacher].filter((teacher) => teacher !== undefined);
  if (a.class !== b.class && a.room !== b.room && !teachers(a).some((teacher) => teachers(b).includes(teacher))) return true;
  if ((a.recurrence === 'ODD_WEEKS' && b.recurrence === 'EVEN_WEEKS') || (a.recurrence === 'EVEN_WEEKS' && b.recurrence === 'ODD_WEEKS')) return true;
  if ((a.endDate && b.startDate && a.endDate < b.startDate) || (b.endDate && a.startDate && b.endDate < a.startDate)) return true;
  const [startA, startB] = [minutesOfClock(a.start), minutesOfClock(b.start)];
  return startA >= startB + b.minutes + CHANGEOVER_MINUTES || startB >= startA + a.minutes + CHANGEOVER_MINUTES;
}

/** A week of T1 (who leaves), T2 (who takes over) and six others, with periods, odd and even weeks, a corridor and hours T2 is away. */
function randomWorld(next: () => number): World {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const classes = [7, 8, 9].flatMap((grade) => ['A', 'B', 'C', 'D'].map((letter) => ({ key: `${grade}${letter}`, grade })));
  const periods: Array<Pick<Planned, 'startDate' | 'endDate'>> = [{}, {}, {}, {}, { endDate: ahead('2026-12-18') }, { startDate: ahead('2027-01-11') }, { startDate: ahead('2027-03-01') }];
  const others = ['T3', 'T4', 'T5', 'T6', 'T7', 'T8'];
  const lessons: Planned[] = [];
  const add = (prefix: string, count: number, people: () => Pick<Planned, 'teacher' | 'coTeacher'>) => {
    for (let index = 0; index < count; index += 1) {
      for (let attempt = 0; attempt < 500; attempt += 1) {
        const minutes = pick([40, 50, 60, 70]);
        const lesson: Planned = {
          key: `${prefix}${index}`,
          class: pick(classes).key,
          subject: pick(['Matematik', 'NO']),
          ...people(),
          room: `R${Math.floor(next() * 30)}`,
          day: 1 + Math.floor(next() * 5),
          start: clockOfMinutes(480 + 5 * Math.floor(next() * ((900 - 480 - minutes) / 5))),
          minutes,
          recurrence: pick(['ALL_WEEKS', 'ALL_WEEKS', 'ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'] as const),
          ...pick(periods),
        };
        if (lessons.every((other) => mayStandBeside(lesson, other))) {
          lessons.push(lesson);
          break;
        }
      }
    }
  };
  add('L', 14, () => ({ teacher: 'T1', ...(next() < 0.2 ? { coTeacher: pick(others) } : {}) }));
  add('C', 8, () => ({ teacher: pick(others), coTeacher: 'T1' }));
  add('S', 14, () => ({ teacher: 'T2', ...(next() < 0.1 ? { coTeacher: pick(others) } : {}) }));
  add('O', 6, () => ({ teacher: pick(others) }));
  const unavailable = [0, 1, 2].map(() => {
    const start = 480 + 60 * Math.floor(next() * 7);
    return { kind: 'teacher' as const, key: 'T2', day: 1 + Math.floor(next() * 5), start: clockOfMinutes(start), end: clockOfMinutes(start + 60) };
  });
  return {
    classes,
    teachers: ['T1', 'T2', ...others],
    rooms: Array.from({ length: 30 }, (_, index) => `R${index}`),
    subjects: ['Matematik', 'NO'],
    lessons,
    unavailable,
    frames: [{ grades: [7, 9], start: '08:00', end: '16:00', changeover: CHANGEOVER_MINUTES }],
    meals: [],
  };
}

/** (öv-j) Pröva mot "Byt lärare från en vecka", lektion för lektion i Prövas ordning: samma svar för var och en, och samma daterade rader efteråt. */
async function atRandom(owner: Client, service: TeacherHandoverService, splits: LessonSplitService): Promise<void> {
  const breaks = [
    { from: ahead('2027-02-22'), to: ahead('2027-02-26'), grades: null },
    { from: ahead('2027-03-29'), to: ahead('2027-04-02'), grades: 9 },
  ];
  const froms = [FROM_DATE, ahead('2026-08-17'), ahead('2027-03-01'), ahead('2026-10-05')];
  const base = Number(process.env['PROBE_SEED'] ?? 20261226);
  const seen = new Map<string, number>();
  const deviations: string[] = [];
  let compared = 0;
  let cancelled = 0;
  for (let run = 0; compared < 220; run += 1) {
    assert.ok(run < 30, `only ${compared} lessons compared after ${run} worlds`);
    const seed = base + run;
    const next = seeded(seed);
    const world = randomWorld(next);
    const from = froms[run % froms.length]!;
    const school = await section(owner, service, `j${run}`, world, from);
    for (const entry of breaks) {
      await owner.query(`INSERT INTO "SchoolBreaks" ("schoolId", "academicYearId", name, "startDate", "endDate", "minGradeLevel", "maxGradeLevel", "updatedAt") VALUES ($1, $2, 'Lov', $3, $4, $5, $5, now())`, [school.school, school.year, entry.from, entry.to, entry.grades]);
    }
    // Behörighet Vägra: T2 is behörig in Matematik and in NO for years 7 and 8 only.
    await owner.query(`INSERT INTO "StaffingPolicies" ("schoolId", "qualificationMode", "updatedAt") VALUES ($1, 'REFUSE', now())`, [school.school]);
    for (const [teacher, subject, top] of [[school.T1, 'Matematik', 9], [school.T1, 'NO', 9], [school.T2, 'Matematik', 9], [school.T2, 'NO', 8]] as const) {
      await owner.query(`INSERT INTO "TeacherSubjectQualifications" ("schoolId", "userId", "subjectId", "minGradeLevel", "maxGradeLevel", kind, "updatedAt") VALUES ($1, $2, $3, 7, $4, 'LEGITIMATION', now())`, [school.school, teacher, school.subjectId.get(subject), top]);
    }
    // Up to two dated lessons of each lesson T1 is on, from the date; a quarter of them cancelled.
    let planted = 0;
    for (const lesson of world.lessons.filter((entry) => entry.teacher === 'T1' || entry.coTeacher === 'T1')) {
      const grade = world.classes.find((entry) => entry.key === lesson.class)!.grade;
      const window = { recurrence: lesson.recurrence, startDate: lesson.startDate ? new Date(lesson.startDate) : null, endDate: lesson.endDate ? new Date(lesson.endDate) : null };
      const dates: string[] = [];
      for (let time = Date.parse(from); time <= Date.parse(YEAR_AHEAD.to); time += 86_400_000) {
        const date = new Date(time).toISOString().slice(0, 10);
        const off = breaks.some((entry) => date >= entry.from && date <= entry.to && (entry.grades === null || entry.grades === grade));
        if (!off && isoWeekday(date) === lesson.day && runsOn(window, new Date(time))) dates.push(date);
      }
      for (const date of new Set([dates[0], dates[Math.floor(next() * dates.length)]].filter((entry) => entry !== undefined))) {
        const status = next() < 0.25 ? 'CANCELLED' : 'SCHEDULED';
        const id = (
          await owner.query<{ id: string }>(
            `INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", status, "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6::date, ($6::date + $7::time) AT TIME ZONE 'Europe/Stockholm', ($6::date + $8::time) AT TIME ZONE 'Europe/Stockholm', $9::"LessonStatus", now()) RETURNING id`,
            [school.school, school.id(lesson.key), school.subjectId.get(lesson.subject), school.classId.get(lesson.class), school.roomId.get(lesson.room!), date, lesson.start, clockOfMinutes(minutesOfClock(lesson.start) + lesson.minutes), status],
          )
        ).rows[0]!.id;
        for (const [teacher, role] of [[lesson.teacher, 'LEAD'], [lesson.coTeacher, 'ASSISTANT']] as const) {
          if (teacher) await owner.query(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, $4::"TeacherAssignmentRole")`, [school.school, id, school.teacherId.get(teacher), role]);
        }
        planted += 1;
      }
    }

    const preview = await school.ask(from);
    const going = preview.lessons
      .filter((lesson) => lesson.status !== 'ENDED')
      .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime) || a.lessonId.localeCompare(b.lessonId));
    for (const lesson of going) {
      const answer = await written(splits, lesson.lessonId, lesson.roles.includes('LEAD') ? { teacherId: school.T2 } : { coTeacherId: school.T2 }, school.admin, from);
      compared += 1;
      for (const conflict of lesson.conflicts) seen.set(conflict.kind, (seen.get(conflict.kind) ?? 0) + 1);
      seen.set(lesson.status, (seen.get(lesson.status) ?? 0) + 1);
      if (answer.ok !== (lesson.status === 'GOES')) {
        deviations.push(`seed ${seed} from ${from}, day ${lesson.dayOfWeek} ${lesson.startTime} ${lesson.recurrence} ${lesson.startDate ?? ''}..${lesson.endDate ?? ''}: ${lesson.status} ${JSON.stringify(lesson.conflicts)}, the write ${JSON.stringify(answer)}`);
      }
    }
    if (deviations.length > 0) break;

    // The dated lessons after the writes: what went over, what a clash left, and what was cancelled. Today's write leaves two kinds of row with the old teacher that V2b has to write itself: a
    // cancelled row, counted for itself, and the second teacher's row (ASSISTANT), which the propagation of a change never rewrites (propagate-template.ts writes the LEAD rows).
    const rows = (
      await owner.query<{ teacherId: string; role: string; status: string; moved: boolean }>(
        `SELECT t."teacherId", t.role::text AS role, c.status::text AS status, (m."teacherId" IS DISTINCT FROM $2 AND m."coTeacherId" IS DISTINCT FROM $2) AS moved
           FROM "CalendarLessons" c JOIN "CalendarLessonTeachers" t ON t."calendarLessonId" = c.id JOIN "MasterLessons" m ON m.id = c."masterLessonId"
          WHERE c."schoolId" = $1 AND c.date >= $3 AND t."teacherId" IN ($2, $4)`,
        [school.school, school.T1, from, school.T2],
      )
    ).rows;
    const leftBehind = rows.filter((row) => row.teacherId === school.T1 && row.moved && row.status !== 'CANCELLED');
    assert.deepEqual(leftBehind.filter((row) => row.role !== 'ASSISTANT'), [], `seed ${seed}: a row the leaving teacher leads stayed with them`);
    const counted = {
      takenOver: rows.filter((row) => row.teacherId === school.T2).length + leftBehind.length,
      cancelled: rows.filter((row) => row.teacherId === school.T1 && row.moved && row.status === 'CANCELLED').length,
      clashing: rows.filter((row) => row.teacherId === school.T1 && !row.moved).length,
    };
    assert.deepEqual(
      { takenOver: preview.calendar.takenOver, cancelled: preview.calendar.cancelled, clashing: preview.calendar.clashing },
      counted,
      `seed ${seed} from ${from}, ${planted} rows planted`,
    );
    cancelled += counted.cancelled;
  }
  console.log(`  (öv-j) ${compared} lessons compared, ${cancelled} cancelled rows: ${[...seen].map(([kind, count]) => `${kind} ${count}`).join(', ')}`);
  assert.deepEqual(deviations, []);
  for (const kind of ['GOES', 'CLASH', 'LESSON', 'CHANGEOVER', 'UNAVAILABLE', 'NOT_QUALIFIED']) assert.ok((seen.get(kind) ?? 0) > 0, `no world showed ${kind}`);
  assert.ok(cancelled > 0, 'no cancelled row was planted on a lesson that goes over');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

/**
 * (öv-l) T1 lämnar med 7A:s Matematik, förlagd måndag 10:00 och inte skriven. T2 har 7B:s NO förlagd måndag 13:00 och en egen 7B-lektion måndag 10:00. T1 har en handlagd 7A-lektion måndag
 * 13:00 utan post. Efter bytet har T2 båda förläggningarna: T1:s lektion hamnar på T2:s, och T1:s förläggning på T2:s lektion.
 */
async function placements(owner: Client, service: TeacherHandoverService): Promise<void> {
  const school = await section(owner, service, 'l', {
    classes: [{ key: '7A', grade: 7 }, { key: '7B', grade: 7 }],
    teachers: ['T1', 'T2'],
    rooms: ['R1'],
    subjects: ['Matematik', 'NO', 'Slöjd'],
    lessons: [
      { key: 'GOES', class: '7A', subject: 'Slöjd', teacher: 'T1', day: 1, start: '13:00', minutes: 60 },
      { key: 'OWN', class: '7B', subject: 'Slöjd', teacher: 'T2', day: 1, start: '10:00', minutes: 60 },
    ],
    unavailable: [],
    frames: [],
    meals: [],
  });
  const post = async (group: string, subject: string, teacher: string): Promise<string> =>
    (
      await owner.query<{ id: string }>(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "studentGroupId", "subjectId", "teacherId", "lessonsPerWeek", "minutesPerLesson", "updatedAt") VALUES ($1, $2, $3, $4, $5, 1, 60, now()) RETURNING id`,
        [school.school, school.year, school.classId.get(group), school.subjectId.get(subject), teacher],
      )
    ).rows[0]!.id;
  const leaving = await post('7A', 'Matematik', school.T1);
  const theirs = await post('7B', 'NO', school.T2);
  const notesOf = async () => (await school.ask()).notes.filter((note) => note.code === 'LESSON_ON_PLACEMENT').map((note) => note.params);

  assert.deepEqual(await notesOf(), [], 'a year with no förläggning is told of none');
  const place = (requirement: string, start: string, room: string | null) =>
    owner.query(`INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", "updatedAt") VALUES ($1, $2, 1, $3, 60, $4, now())`, [school.school, requirement, start, room]);
  await place(leaving, '10:00', school.roomId.get('R1')!);
  await place(theirs, '13:00', null);

  const preview = await school.ask();
  assert.equal(preview.canRun, true, 'a förläggning refuses nothing');
  assert.equal(preview.lessons.find((entry) => entry.lessonId === school.id('GOES'))!.status, 'GOES', 'the lesson goes, and is told of');
  assert.deepEqual(
    preview.notes
      .filter((note) => note.code === 'LESSON_ON_PLACEMENT')
      .map(({ params }) => `${params['groupName']} ${params['subjectName']} ${params['start']} / ${params['placedClass']} ${params['placedSubject']}`)
      .sort(),
    ['7A Slöjd 13:00 / 7B NO', '7B Slöjd 10:00 / 7A Matematik'],
  );

  // A lesson Generera laid and may lay elsewhere is told nothing about, and the post that stays takes its förläggning with it.
  await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = true WHERE id = $1`, [school.id('OWN')]);
  assert.deepEqual((await notesOf()).map((params) => params['start']), ['13:00']);
  const kept = await school.service.preview({ academicYearId: school.year, fromTeacherId: school.T1, toTeacherId: school.T2, fromDate: FROM_DATE, requirementIds: [], lessonIds: [] }, school.admin);
  assert.deepEqual(kept.notes.filter((note) => note.code === 'LESSON_ON_PLACEMENT'), [], 'nothing goes, so nothing lands');
}

const notePairs = (params: Record<string, string | number>): string =>
  [
    `${params['placedClass']} ${params['placedSubject']} ${params['start']}`,
    `${params['otherClass']} ${params['otherSubject']} ${params['otherStart']}`,
  ]
    .sort()
    .join(` + ${params['day']} + `);

/**
 * (öv-m) Förläggningar som följer med sin post: vad Pröva säger om dem mot efterträdarens stående lektioner. Varje fall har en skola för sig.
 */
async function rowsBeside(owner: Client, service: TeacherHandoverService): Promise<void> {
  const oneOf = async (sql: string, params: unknown[]): Promise<string> => (await owner.query<{ id: string }>(sql, params)).rows[0]!.id;
  const bare = { teachers: ['T1', 'T2', 'T3'], rooms: ['R1', 'R2'], subjects: ['Matematik', 'NO', 'Slöjd'], unavailable: [], frames: [], meals: [] };
  const classes = [{ key: '7A', grade: 7 }, { key: '7B', grade: 7 }, { key: '7C', grade: 7 }];
  const lessonOn = (key: string, group: string, teacher: string, start: string, day = 1) => ({ key, class: group, subject: 'Slöjd', teacher, day, start, minutes: 60 });
  const given = async (key: string, lessons: World['lessons'], frames: World['frames'] = []) => {
    const school = await section(owner, service, `m-${key}`, { ...bare, classes, lessons, frames });
    const post = (group: string, subject: string, teacher: string, coTeacher: string | null = null) =>
      oneOf(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "studentGroupId", "subjectId", "teacherId", "coTeacherId", "lessonsPerWeek", "minutesPerLesson", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, 1, 60, now()) RETURNING id`,
        [school.school, school.year, school.classId.get(group), school.subjectId.get(subject), teacher, coTeacher],
      );
    const place = (requirement: string, start: string, room: string | null = null, day = 1) =>
      oneOf(`INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", "updatedAt") VALUES ($1, $2, $3, $4, 60, $5, now()) RETURNING id`, [school.school, requirement, day, start, room]);
    const said = async () =>
      (await school.ask()).notes
        .filter((note) => note.code === 'LESSON_ON_PLACEMENT')
        .map(({ params }) => `${params['groupName']} ${params['start']} / ${params['placedClass']} ${params['placedStart']}-${params['placedEnd']} near=${params['near']}`)
        .sort();
    /** The school's lesson `lesson` is one written from the förläggning of `subject`, and its post's. */
    const writtenFrom = async (lesson: string, subject: string, parked = false) =>
      owner.query(`UPDATE "MasterLessons" SET "isLocked" = true, "isGenerated" = true, "fromPlacement" = true, "isParked" = $3, "subjectId" = $2 WHERE id = $1`, [school.id(lesson), school.subjectId.get(subject), parked]);
    return { ...school, post, place, said, writtenFrom };
  };

  // A post with a förläggning and no lesson of its own: nothing goes over but the post, and the row is told all the same.
  const bareRow = await given('a', [lessonOn('OWN', '7B', 'T2', '10:00')]);
  await bareRow.place(await bareRow.post('7A', 'Matematik', bareRow.T1), '10:30');
  assert.deepEqual(await bareRow.said(), ['7B 10:00 / 7A 10:30-11:30 near=0']);

  // The leaving teacher as the post's second teacher: the successor takes that place, and the row is held against their lessons.
  const second = await given('b', [lessonOn('OWN', '7B', 'T2', '10:00')]);
  await second.place(await second.post('7A', 'Matematik', second.teacherId.get('T3')!, second.T1), '10:00');
  assert.deepEqual(await second.said(), ['7B 10:00 / 7A 10:00-11:00 near=0']);

  // Within the changeover: a row with a room is a lesson Generera keeps no minutes from, a row without one is laid by the engine and needs them.
  const changeover = [{ grades: [7, 9] as [number, number], start: '08:00', end: '16:00', changeover: 10 }];
  const roomed = await given('c', [lessonOn('OWN', '7B', 'T2', '10:00')], changeover);
  await roomed.place(await roomed.post('7A', 'Matematik', roomed.T1), '11:05', roomed.roomId.get('R1')!);
  assert.deepEqual(await roomed.said(), []);
  const roomless = await given('d', [lessonOn('OWN', '7B', 'T2', '10:00')], changeover);
  await roomless.place(await roomless.post('7A', 'Matematik', roomless.T1), '11:05');
  assert.deepEqual(await roomless.said(), ['7B 10:00 / 7A 11:05-12:05 near=1']);

  // A lesson that stays, since the successor has one at its time, lands nowhere: no word of the förläggning beside it.
  const stays = await given('e', [lessonOn('GOES', '7A', 'T1', '10:00'), lessonOn('OWN', '7B', 'T2', '10:00')]);
  await stays.place(await stays.post('7C', 'NO', stays.T2), '10:00');
  const preview = await stays.ask();
  assert.equal(preview.lessons.find((entry) => entry.lessonId === stays.id('GOES'))!.status, 'CLASH');
  assert.deepEqual((await stays.said()).filter((line) => line.startsWith('7A ')), []);

  // A förläggning whose written lesson has been moved stands for itself: Generera writes the lesson back to the row.
  const moved = await given('f', [lessonOn('WRITTEN', '7A', 'T1', '14:00', 3), lessonOn('OWN', '7B', 'T2', '10:00')]);
  await moved.place(await moved.post('7A', 'Matematik', moved.T1), '10:00');
  await moved.writtenFrom('WRITTEN', 'Matematik');
  assert.deepEqual(await moved.said(), ['7B 10:00 / 7A 10:00-11:00 near=0']);

  // And so does one whose written lesson is on the tray.
  const parked = await given('g', [lessonOn('WRITTEN', '7A', 'T1', '10:00'), lessonOn('OWN', '7B', 'T2', '10:00')]);
  await parked.place(await parked.post('7A', 'Matematik', parked.T1), '10:00');
  await parked.writtenFrom('WRITTEN', 'Matematik', true);
  assert.deepEqual(await parked.said(), ['7B 10:00 / 7A 10:00-11:00 near=0']);

  // The successor's own written lesson that was moved from its row is rewritten by Generera: a row that lands where it stands now lands on nothing.
  const theirs = await given('h', [lessonOn('WRITTEN', '7B', 'T2', '10:00')]);
  await theirs.place(await theirs.post('7B', 'NO', theirs.T2), '13:00');
  await theirs.writtenFrom('WRITTEN', 'NO');
  await theirs.place(await theirs.post('7A', 'Matematik', theirs.T1), '10:00');
  assert.deepEqual(await theirs.said(), []);
}

/**
 * (öv-n) Två förläggningar hos efterträdaren, slumpat: paren Pröva nämner är de som Generera domare nekar (TEACHER) efter den körda delningen och inte nekade före den.
 * Lov, perioder, udda och jämna veckor, medlärare och ett block. Domaren får paren två och två, så att varje par får sitt eget svar.
 */
async function rowPairs(owner: Client, api: PrismaService, masters: MasterLessonsService, service: TeacherHandoverService, splits: LessonSplitService, notifications: NotificationsService): Promise<void> {
  const jobs = new TeacherHandoverJobService(api, service, masters, splits, new ScheduleVersionsService(api, notifications), notifications, new TeacherHandoverSweep(api));
  const oneOf = async (sql: string, params: unknown[]): Promise<string> => (await owner.query<{ id: string }>(sql, params)).rows[0]!.id;
  const monday = ahead('2027-02-22');
  const friday = ahead('2027-02-26');
  const windows: [string | null, string | null][] = [[null, null], [null, null], [null, null], [null, friday], [monday, null], [ahead('2027-01-11'), null], [null, ahead('2027-03-26')]];
  const base = Number(process.env['PROBE_SEED'] ?? 20261229);
  let told = 0;
  let before = 0;
  for (let run = 0; run < 24; run += 1) {
    const next = seeded(base + run);
    const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
    const classes = ['7A', '7B', '7C', '8A', '8B'].map((key) => ({ key, grade: Number(key[0]) }));
    const school = await section(owner, service, `n${run}`, { classes, teachers: ['T1', 'T2', 'T3'], rooms: ['R1', 'R2', 'R3'], subjects: ['Matematik', 'NO', 'Slöjd', 'Musik'], lessons: [], unavailable: [], frames: [], meals: [] });
    await owner.query(`INSERT INTO "SchoolBreaks" ("schoolId", "academicYearId", name, "startDate", "endDate", "updatedAt") VALUES ($1, $2, 'Lov', $3, $4, now())`, [school.school, school.year, monday, friday]);
    const teacher = () => pick([school.T1, school.T1, school.T1, school.T2, school.T2, school.teacherId.get('T3')!]);
    const insertPost = (groupId: string, subject: string, lead: string, coTeacher: string | null, weeks: string, window: [string | null, string | null], block: string | null) =>
      oneOf(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "studentGroupId", "subjectId", "teacherId", "coTeacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "startDate", "endDate", "blockId", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, 1, 60, $7::"LessonRecurrence", $8, $9, $10, now()) RETURNING id`,
        [school.school, school.year, groupId, school.subjectId.get(subject), lead, coTeacher, weeks, window[0], window[1], block],
      );
    const taken = new Set<string>();
    for (let index = 0; index < 9; index += 1) {
      const group = pick(classes).key;
      const subject = pick(['Matematik', 'NO', 'Slöjd', 'Musik']);
      if (taken.has(`${group}|${subject}`)) continue;
      taken.add(`${group}|${subject}`);
      const lead = teacher();
      const other = teacher();
      const weeks = pick(['ALL_WEEKS', 'ALL_WEEKS', 'ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS']);
      const post = await insertPost(school.classId.get(group)!, subject, lead, next() < 0.2 && other !== lead ? other : null, weeks, pick(windows), null);
      await owner.query(`INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", recurrence, "updatedAt") VALUES ($1, $2, $3, $4, 60, $5, $6::"LessonRecurrence", now())`, [
        school.school,
        post,
        pick([1, 1, 2]),
        pick(['08:00', '08:30', '09:00', '10:00']),
        next() < 0.3 ? school.roomId.get(pick(['R1', 'R2', 'R3'])) : null,
        weeks,
      ]);
    }
    // A block of two groups, each member's lesson a förläggning of the member's post.
    const block = await oneOf(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'Språk', now()) RETURNING id`, [school.school, school.year]);
    for (const [name, subject, lead] of [['Spanska', 'Musik', school.T1], ['Tyska', 'Slöjd', next() < 0.5 ? school.T2 : school.teacherId.get('T3')!]] as const) {
      const group = await oneOf(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'TEACHING_GROUP', 7, now()) RETURNING id`, [school.school, school.year, name]);
      await insertPost(group, subject, lead, null, 'ALL_WEEKS', [null, null], block);
    }
    await owner.query(`INSERT INTO "TeachingBlockPlacements" ("schoolId", "blockId", "academicYearId", "dayOfWeek", "startTime", minutes, "updatedAt") VALUES ($1, $2, $3, $4, $5, 60, now())`, [school.school, block, school.year, pick([1, 2]), pick(['08:00', '09:00'])]);

    const refusedBefore = await refusedPairs(owner, api, masters, school);
    const preview = await school.ask();
    const named = preview.notes.filter((note) => note.code === 'PLACEMENTS_CLASH').map((note) => notePairs(note.params)).sort();
    const body = { academicYearId: school.year, fromTeacherId: school.T1, toTeacherId: school.T2, fromDate: FROM_DATE };
    await jobs.start({ ...body, hash: preview.hash }, school.admin);
    for (let waited = 0; jobs.running.length > 0; waited += 1) {
      assert.ok(waited < 3000, 'the run did not end in 60 s');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const { run: done } = await jobs.latest(school.year, school.admin);
    assert.equal(done?.status, 'DONE', `${done?.errorCode} ${JSON.stringify(done?.errorParams)}`);
    const expected = (await refusedPairs(owner, api, masters, school, school.T2)).filter((pair) => !refusedBefore.includes(pair));
    assert.deepEqual(named, expected, `(öv-n) seed ${base + run}`);
    told += named.length;
    before += refusedBefore.length;
  }
  assert.ok(told >= 15 && before >= 5, `the worlds hold too little to say anything: ${told} pairs told, ${before} refused before`);
  console.log(`  (öv-n) ${told} pairs told after the run as Generera refuses them, and none of the ${before} that stood before`);
}

/** A date read as text (node-pg reads a date column as the machine's own midnight, which is the day before in UTC). */
const dateOfText = (day: string | null): Date | null => (day === null ? null : new Date(`${day}T00:00:00.000Z`));

/** Every two förläggningar of the year that Generera's judge refuses for the teacher when they stand alone together; of `teacherId`'s rows only, where one is given. */
async function refusedPairs(owner: Client, api: PrismaService, masters: MasterLessonsService, school: { year: string; school: string; admin: AuthenticatedUser }, teacherId?: string): Promise<string[]> {
  const { rows } = await owner.query<{ id: string; postId: string; groupId: string; subjectId: string; teacher: string | null; co: string | null; from: string | null; to: string | null; day: number; start: string; minutes: number; roomId: string | null; weeks: LessonRecurrence; className: string; subjectName: string }>(
    `SELECT p.id::text AS id, r.id::text AS "postId", r."studentGroupId"::text AS "groupId", r."subjectId"::text AS "subjectId", r."teacherId"::text AS teacher, r."coTeacherId"::text AS co, r."startDate"::text AS "from", r."endDate"::text AS "to",
            p."dayOfWeek" AS day, to_char(p."startTime", 'HH24:MI') AS start, p.minutes, p."roomId"::text AS "roomId", p.recurrence AS weeks, g.name AS "className", s.name AS "subjectName"
       FROM "TeachingRequirementPlacements" p JOIN "TeachingRequirements" r ON r.id = p."requirementId" JOIN "StudentGroups" g ON g.id = r."studentGroupId" JOIN "Subjects" s ON s.id = r."subjectId"
      WHERE r."academicYearId" = $1
     UNION ALL
     SELECT p.id::text || ':' || r.id::text, r.id::text, r."studentGroupId"::text, r."subjectId"::text, r."teacherId"::text, r."coTeacherId"::text, r."startDate"::text, r."endDate"::text,
            p."dayOfWeek", to_char(p."startTime", 'HH24:MI'), p.minutes, NULL, p.recurrence, g.name, s.name
       FROM "TeachingBlockPlacements" p JOIN "TeachingRequirements" r ON r."blockId" = p."blockId" JOIN "StudentGroups" g ON g.id = r."studentGroupId" JOIN "Subjects" s ON s.id = r."subjectId"
      WHERE p."academicYearId" = $1
      ORDER BY 1`,
    [school.year],
  );
  const own = rows.filter((row) => teacherId === undefined || row.teacher === teacherId || row.co === teacherId);
  const judged = own.map((row) =>
    judgedRowOf(
      { id: row.postId, studentGroupId: row.groupId, subjectId: row.subjectId, teacherId: row.teacher, coTeacherId: row.co, startDate: dateOfText(row.from), endDate: dateOfText(row.to) },
      { dayOfWeek: row.day, startMinutes: minutesOfClock(row.start), minutes: row.minutes, roomId: row.roomId, recurrence: row.weeks, teacherId: null },
      row.id,
    ),
  );
  return api.withRls(school.admin, async (tx) => {
    const basis = await rostersOfYear(tx, school.admin, school.year, { isActive: true, predecessorId: null });
    const out: string[] = [];
    for (let i = 0; i < own.length; i += 1) {
      for (let j = i + 1; j < own.length; j += 1) {
        const verdicts = await judgePlacements(tx, masters, { academicYearId: school.year, schoolId: school.school, gradeNumbering: 'NIOARIG', basis, rows: [judged[i]!, judged[j]!], beside: [] });
        if (verdicts[0]!.reason !== 'TEACHER') continue;
        const [a, b] = [own[i]!, own[j]!];
        out.push([`${a.className} ${a.subjectName} ${a.start}`, `${b.className} ${b.subjectName} ${b.start}`].sort().join(` + ${a.day} + `));
      }
    }
    return out.sort();
  });
}
