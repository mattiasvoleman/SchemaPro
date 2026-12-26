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
 *   (öv-d) satserna räknas: de växer med lektionerna (domaren frågar en gång per lektion) och står under taket.
 *
 * Två skolspår (slug `probe-overlamning` och `probe-overlamning-b`) som tas bort.
 */
import { NotFoundException } from '@nestjs/common';
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { ahead, YEAR_AHEAD } from './year-ahead';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { PrismaService } from '../../src/database/prisma.service';
import { TeacherHandoverService } from '../../src/teacher-handover/teacher-handover.service';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-overlamning';
const OTHER_SLUG = 'probe-overlamning-b';
/**
 * The statements one preview of this school may send (BEGIN, set_config and COMMIT included): a fixed part, and the clash rule once a lesson that goes over. A tjänst of 25 lessons
 * is 55 + 25 × 10 = 305 statements, six seconds at a round trip of 20 ms, well inside the request's 60 s.
 */
const FIXED_CEILING = 55;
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
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined };
  const masters = new MasterLessonsService(api, realtime as never, {} as never);
  const service = new TeacherHandoverService(api, masters);

  try {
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

    // Dated lessons of M1 from the date: one held with attendance, one coming, one where the successor already stands in.
    const dated = async (week: number, teachers: [string, string][]): Promise<string> => {
      const date = new Date(`${FROM_DATE}T00:00:00.000Z`);
      date.setUTCDate(date.getUTCDate() + 7 * week);
      const day = date.toISOString().slice(0, 10);
      const id = await one(
        `INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, $7, now()) RETURNING id`,
        [school, lessonId.get('M1'), subjectId.get('Matematik'), classId.get('7A'), day, `${day}T07:00:00Z`, `${day}T08:00:00Z`],
      );
      for (const [teacher, role] of teachers) await owner.query(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, $4::"TeacherAssignmentRole")`, [school, id, teacher, role]);
      return id;
    };
    const held = await dated(0, [[T1, 'LEAD']]);
    const pupil = await one(`INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "studentGroupId", "updatedAt") VALUES ($1, $2, 'E', 'Lev', 'STUDENT', gen_random_uuid(), $3, now()) RETURNING id`, [school, `${SLUG}-elev@example.invalid`, classId.get('7A')]);
    await owner.query(`INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", "updatedAt") VALUES ($1, $2, $3, now())`, [school, held, pupil]);
    await dated(1, [[T1, 'LEAD']]);
    await dated(2, [[T2, 'SUBSTITUTE']]);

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
    console.log('probe-overlamning: ok');
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug IN ($1, $2)`, [SLUG, OTHER_SLUG]).catch(() => undefined);
    await api.$disconnect();
    await owner.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
