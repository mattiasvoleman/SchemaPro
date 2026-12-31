/**
 * Överlämningens sista steg (V2c2) mot en riktig databas, som API-rollen under RLS, genom de riktiga tjänsterna: uppdrag, rastvaktspass, klasslärarskap och tentamensvakter.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-overlamning-uppdrag.ts
 *
 * Skolan: en lärare slutar och är mentor med två fasta tider, har ett uppdrag som är slut och ett som börjar senare, fem rastvaktspass (ett med ett beslut före datumet, ett med
 * ett beslut efter, ett som möter efterträdarens eget, ett vid en tid då efterträdaren vikarierar), två klasser som klasslärare (i den ena är efterträdaren redan det) och tre lagda
 * prov (ett före datumet, ett efter och ett efter då efterträdaren har lektion).
 *
 *   (ou-a) datum framåt: *Pröva* säger vad som går och vad som lämnas, klasslärarskapet är inte förkryssat; körningen skriver det *Pröva* sa; mentorsrätten till elevens
 *          ledigheter är den gamla lärarens dagen före och efterträdarens från datumet; beslutet före datumet står kvar på det gamla passet; *Ångra allt* ger samma rader;
 *   (ou-b) datum idag: klasslärarskapet tas från den som slutar, också i klassen där efterträdaren redan stod; *Ångra allt* utser hen igen;
 *   (ou-c) efterträdaren inaktiveras före sista steget: steget faller med en kod och inget av det sparas; *Fortsätt* går när personen finns igen;
 *   (ou-d) det som ändrats efter körningen lämnas av *Ångra allt* och sägs.
 *
 * Skolor med slug `probe-overlamning-uppdrag-*` som tas bort.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { todayInZone, zonedTimeToUtc } from '../../src/common/utils/time';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { ExamPlannerService } from '../../src/exams/exam-planner.service';
import { ExamsService } from '../../src/exams/exams.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import type { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import type { OptimizationProxyService } from '../../src/optimization/optimization-proxy.service';
import { ScheduleActivitiesService } from '../../src/publication/schedule-activities.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';
import { dutySlotConstraintData } from '../../src/staffing/duty-slot';
import { TeacherHandoverJobService, type HandoverRunView } from '../../src/teacher-handover/teacher-handover.job';
import { TeacherHandoverService } from '../../src/teacher-handover/teacher-handover.service';
import { TeacherHandoverSweep } from '../../src/teacher-handover/teacher-handover.sweep';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
}

let failures = 0;
async function check(label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
    console.log(`ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${label}\n     ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  }
}

const MARKER = 'probe-overlamning-uppdrag';
const ZONE = 'Europe/Stockholm';
const iso = (value: Date) => value.toISOString().slice(0, 10);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const plusDays = (value: string, days: number) => iso(new Date(day(value).getTime() + days * 86_400_000));
const weekdayOf = (value: string) => day(value).getUTCDay() || 7;
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const at = (date: string, hhmm: string) => zonedTimeToUtc(date, hhmm, ZONE);

const TODAY = iso(todayInZone(ZONE));
const THIS_MONDAY = plusDays(TODAY, 1 - weekdayOf(TODAY));
/** Week 1 is before the date ahead, week 3 after it. */
const W1 = plusDays(THIS_MONDAY, 7);
const W3 = plusDays(THIS_MONDAY, 21);
const AHEAD = plusDays(THIS_MONDAY, 14);
/** The dates of the weekdays of a week: 1 = Monday. */
const on = (monday: string, weekday: number) => plusDays(monday, weekday - 1);

const notificationsOff = { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService;

async function main(): Promise<void> {
  Logger.overrideLogger(['error']);
  const owner = new PrismaClient({ adapter: createPgAdapter(requiredEnv('PROBE_OWNER_URL')) });
  const api = new PrismaService();
  const realtime = { notifyLessonChanged: async () => undefined, notifyLessonsChanged: async () => undefined, notifyCoverBoardChanged: () => undefined, notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
  const notifications = new NotificationsService(api, notificationsOff);
  const versions = new ScheduleVersionsService(api, notifications);
  const masters = new MasterLessonsService(api, realtime, notifications);
  const splits = new LessonSplitService(api, realtime, masters);
  const activities = new ScheduleActivitiesService(api, realtime, notifications);
  const exams = new ExamsService(api);
  const planner = new ExamPlannerService(api, {} as OptimizationProxyService, activities);
  const handovers = new TeacherHandoverService(api, masters);
  const jobs = new TeacherHandoverJobService(api, handovers, masters, splits, versions, notifications, new TeacherHandoverSweep(api));

  let hook: ((index: number) => Promise<void>) | null = null;
  const internals = jobs as unknown as { step: (flight: unknown, index: number, write: unknown) => Promise<void> };
  const original = internals.step.bind(jobs);
  internals.step = async (flight, index, write) => {
    if (hook) await hook(index);
    await original(flight, index, write);
  };

  const sweepSchools = () => owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });

  async function givenSchool(suffix: string) {
    const slug = `${MARKER}-${suffix}`;
    const school = await owner.school.create({ data: { name: slug, slug, timezone: ZONE } });
    const year = await owner.academicYear.create({
      data: { schoolId: school.id, name: slug, startDate: day(plusDays(THIS_MONDAY, -70)), endDate: day(plusDays(THIS_MONDAY, 278)), gradeNumbering: 'NIOARIG', isActive: true },
    });
    const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT', extra: Record<string, unknown> = {}) =>
      owner.user.create({ data: { schoolId: school.id, authId: randomUUID(), role, firstName: key, lastName: 'Uppdrag', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
    const admin = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
    const leaving = (await person('Slutar', 'TEACHER')).id;
    const successor = (await person('Tar', 'TEACHER')).id;
    const other = (await person('Tredje', 'TEACHER')).id;
    const group = async (name: string) => (await owner.studentGroup.create({ data: { schoolId: school.id, academicYearId: year.id, name: `${slug} ${name}`, kind: 'CLASS', gradeLevel: 7 } })).id;
    const a = await group('7A');
    const b = await group('7B');
    const pupil = (await person('Elev', 'STUDENT', { studentGroupId: a })).id;
    const subject = async (name: string, counts: boolean) => (await owner.subject.create({ data: { schoolId: school.id, name: `${slug} ${name}`, countsTowardTimplan: counts } })).id;
    const maths = await subject('matte', true);
    const provSubject = await subject('prov', false);
    const room = async (name: string) => (await owner.room.create({ data: { schoolId: school.id, name: `${slug} ${name}`, capacity: 30 } })).id;
    const sal1 = await room('sal 1');
    const sal2 = await room('sal 2');
    await owner.examRoom.create({ data: { roomId: sal1, schoolId: school.id, seats: 30 } });
    const adminUser: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'WEB' };

    // ------------------------------------------------------------ the calendar and the exams
    const lesson = async (date: string, from: string, to: string, groupId: string, teacherId: string, roomId: string | null) => {
      const master = await owner.masterLesson.create({
        data: { schoolId: school.id, academicYearId: year.id, subjectId: maths, studentGroupId: groupId, teacherId, roomId, dayOfWeek: weekdayOf(date), startTime: time(from), endTime: time(to), startDate: day(date), endDate: day(date) },
      });
      const row = await owner.calendarLesson.create({
        data: { schoolId: school.id, subjectId: maths, studentGroupId: groupId, roomId, masterLessonId: master.id, date: day(date), startsAt: at(date, from), endsAt: at(date, to), status: 'SCHEDULED' },
      });
      await owner.calendarLessonTeacher.create({ data: { schoolId: school.id, calendarLessonId: row.id, teacherId, role: 'LEAD' } });
      return row.id;
    };
    const beforeDate = on(W1, 2);
    const afterDate = on(W3, 2);
    const busyDate = on(W3, 3);
    await lesson(beforeDate, '10:00', '11:00', a, other, sal1);
    await lesson(afterDate, '10:00', '11:00', a, other, sal1);
    await lesson(busyDate, '10:00', '11:00', a, other, sal1);
    await lesson(busyDate, '10:00', '11:00', b, successor, sal2);
    await exams.updateSettings(
      { enabled: true, maxPerClassPerDay: 1, maxPerClassPerWeek: 3, writersPerInvigilator: 30, turnoverMinutes: 10, replacementSubjectId: provSubject } as never,
      adminUser,
    );
    const lay = async (name: string, date: string) => {
      const exam = await exams.create({ subjectId: maths, name, lengthMinutes: 60, writers: 25, windowKind: 'WEEK', windowFrom: date, windowTo: date, groupIds: [a], academicYearId: year.id } as never, adminUser);
      const laid = await planner.apply(
        { academicYearId: year.id, items: [{ examId: exam.id, examVersion: exam.version, date, start: '10:00', rooms: [{ roomId: sal1, writers: 25, teacherIds: [leaving] }] }], notify: false } as never,
        adminUser,
      );
      assert.equal(laid.applied, 1, JSON.stringify(laid));
      return exam.id;
    };
    const examBefore = await lay('Före', beforeDate);
    const examAfter = await lay('Efter', afterDate);
    const examBusy = await lay('Krock', busyDate);

    // ------------------------------------------------------------ uppdrag
    const duty = async (label: string, kind: 'MENTORSKAP' | 'ANNAT', userId: string, extra: Record<string, unknown>, slots: Array<[number, string, string]>) => {
      const row = await owner.teacherDuty.create({ data: { schoolId: school.id, academicYearId: year.id, userId, kind, label, minutesPerWeek: 60, countsAsTeaching: kind === 'MENTORSKAP', ...extra } });
      for (const [dayOfWeek, startTime, endTime] of slots) {
        const constraint = await owner.availabilityConstraint.create({ data: dutySlotConstraintData(school.id, userId, { dayOfWeek, startTime, endTime }) });
        await owner.teacherDutySlot.create({ data: { schoolId: school.id, teacherDutyId: row.id, availabilityConstraintId: constraint.id } });
      }
      return row.id;
    };
    const mentor = await duty('Mentor 7A', 'MENTORSKAP', leaving, { studentGroupId: a }, [[1, '15:30', '16:00'], [4, '15:30', '16:00']]);
    const ended = await duty('Slut', 'ANNAT', leaving, { validTo: day(plusDays(AHEAD, -5)) }, []);
    const later = await duty('Senare', 'ANNAT', leaving, { validFrom: day(plusDays(AHEAD, 7)) }, [[2, '15:00', '15:30']]);

    // ------------------------------------------------------------ rastvaktspass
    const area = async (name: string) => (await owner.supervisionArea.create({ data: { schoolId: school.id, name: `${slug} ${name}` } })).id;
    const yard = await area('Gården');
    const hall = await area('Hallen');
    const shift = async (userId: string, areaId: string, dayOfWeek: number, from: string, to: string) =>
      (await owner.supervisionShift.create({ data: { schoolId: school.id, academicYearId: year.id, areaId, userId, dayOfWeek, startTime: time(from), endTime: time(to) } })).id;
    const sSplit = await shift(leaving, yard, 2, '12:00', '12:15');
    const sDecidedBefore = await shift(leaving, yard, 3, '12:00', '12:15');
    const sDecidedAfter = await shift(leaving, yard, 4, '12:00', '12:15');
    const sMeets = await shift(leaving, yard, 5, '12:00', '12:15');
    const sCover = await shift(leaving, yard, 1, '12:00', '12:15');
    await shift(successor, hall, 5, '12:05', '12:20');
    const otherShift = await shift(other, hall, 1, '12:05', '12:20');
    const absence = async (userId: string, date: string) =>
      (await owner.teacherAbsence.create({ data: { schoolId: school.id, userId, startsAt: at(date, '00:00'), endsAt: at(plusDays(date, 1), '00:00') } })).id;
    const cover = async (shiftId: string, absentTeacherId: string, areaId: string, date: string, from: string, to: string, substituteId: string) => {
      const absenceId = await absence(absentTeacherId, date);
      await owner.supervisionCover.create({
        data: { schoolId: school.id, shiftId, date: day(date), areaId, startsAt: at(date, from), endsAt: at(date, to), absenceId, absentTeacherId, decision: 'SUBSTITUTE', substituteId },
      });
    };
    await cover(sDecidedBefore, leaving, yard, on(W1, 3), '12:00', '12:15', other);
    await cover(sDecidedAfter, leaving, yard, on(W3, 4), '12:00', '12:15', other);
    await cover(otherShift, other, hall, on(W3, 1), '12:05', '12:20', successor);

    // ------------------------------------------------------------ klasslärarskap
    const appoint = (studentGroupId: string, userId: string) => owner.classTeacherAppointment.create({ data: { schoolId: school.id, academicYearId: year.id, studentGroupId, userId, appointedByUserId: admin.id } });
    await appoint(a, leaving);
    await appoint(b, leaving);
    await appoint(b, successor);

    return {
      schoolId: school.id,
      yearId: year.id,
      admin: adminUser,
      leaving,
      successor,
      other,
      pupil,
      a,
      b,
      mentor,
      ended,
      later,
      shifts: { split: sSplit, decidedBefore: sDecidedBefore, decidedAfter: sDecidedAfter, meets: sMeets, cover: sCover },
      exams: { before: examBefore, after: examAfter, busy: examBusy },
      areas: { yard, hall },
      rooms: { sal1, sal2 },
      dates: { after: afterDate },
      make: { duty, shift, cover, appoint, group, lay, lesson, person },
    };
  }
  type School = Awaited<ReturnType<typeof givenSchool>>;

  /** Everything the last step can write, as text: rows by their content, not by the ids an undo makes again. */
  const stateOf = async (s: School): Promise<string> => {
    const where = { schoolId: s.schoolId };
    const duties = await owner.teacherDuty.findMany({
      where,
      select: { id: true, userId: true, label: true, validFrom: true, validTo: true, slots: { select: { availabilityConstraint: { select: { userId: true, dayOfWeek: true, startTime: true, endTime: true, type: true } } } } },
      orderBy: { id: 'asc' },
    });
    const constraints = await owner.availabilityConstraint.findMany({ where, select: { userId: true, dayOfWeek: true, startTime: true, endTime: true }, orderBy: [{ userId: 'asc' }, { dayOfWeek: 'asc' }, { startTime: 'asc' }] });
    const shifts = await owner.supervisionShift.findMany({ where, select: { id: true, userId: true, dayOfWeek: true, startTime: true, validFrom: true, validTo: true }, orderBy: { id: 'asc' } });
    const covers = await owner.supervisionCover.findMany({ where, select: { id: true, shiftId: true, date: true }, orderBy: { id: 'asc' } });
    const appointments = await owner.classTeacherAppointment.findMany({ where, select: { studentGroupId: true, userId: true }, orderBy: [{ studentGroupId: 'asc' }, { userId: 'asc' }] });
    const invigilators = await owner.examInvigilator.findMany({ where, select: { examId: true, roomId: true, teacherId: true }, orderBy: [{ examId: 'asc' }, { teacherId: 'asc' }] });
    const activity = await owner.scheduleActivityTeacher.findMany({ where, select: { activityId: true, studentGroupId: true, teacherId: true, role: true }, orderBy: [{ activityId: 'asc' }, { teacherId: 'asc' }] });
    const rows = await owner.calendarLessonTeacher.findMany({ where, select: { calendarLessonId: true, teacherId: true, role: true }, orderBy: [{ calendarLessonId: 'asc' }, { teacherId: 'asc' }] });
    return JSON.stringify({ duties: duties.map((row) => ({ ...row, slots: row.slots.map((slot) => JSON.stringify(slot.availabilityConstraint)).sort() })), constraints, shifts, covers, appointments, invigilators, activity, rows });
  };

  const settled = async (s: School): Promise<HandoverRunView> => {
    for (let waited = 0; jobs.running.length > 0; waited += 1) {
      assert.ok(waited < 3000, 'the run did not end in 60 s');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const { run } = await jobs.latest(s.yearId, s.admin);
    assert.ok(run, 'the year has no run');
    return run;
  };

  const prepared = async (s: School, fromDate: string, over: Record<string, unknown> = {}) => {
    const body = { academicYearId: s.yearId, fromTeacherId: s.leaving, toTeacherId: s.successor, fromDate, ...over };
    const preview = await handovers.preview(body as never, s.admin);
    return { preview, body: { ...body, hash: preview.hash } };
  };
  const run = async (s: School, fromDate: string, over: Record<string, unknown> = {}) => {
    const { preview, body } = await prepared(s, fromDate, over);
    const { runId } = await jobs.start(body as never, s.admin);
    const view = await settled(s);
    return { preview, runId, view };
  };

  /** The pupil's mentors on a day, by the database's own rule (app.leave_mentors). */
  const mentorsOn = async (s: School, date: string): Promise<string[]> =>
    (await owner.$queryRaw<{ id: string }[]>`SELECT m::uuid::text AS id FROM app.leave_mentors(${s.schoolId}::uuid, ${s.pupil}::uuid, ${date}::date, ${date}::date) AS m`).map((row) => row.id);
  const dutyOf = async (s: School, userId: string) =>
    owner.teacherDuty.findFirstOrThrow({
      where: { schoolId: s.schoolId, userId, label: 'Mentor 7A' },
      select: { id: true, validFrom: true, validTo: true, slots: { select: { availabilityConstraint: { select: { userId: true, dayOfWeek: true, startTime: true, endTime: true } } } } },
    });
  const slotsText = (duty: Awaited<ReturnType<typeof dutyOf>>) =>
    duty.slots.map(({ availabilityConstraint: c }) => `${c.userId}|${c.dayOfWeek}|${c.startTime.toISOString().slice(11, 16)}-${c.endTime.toISOString().slice(11, 16)}`).sort();
  const appointed = async (s: School, groupId: string) =>
    (await owner.classTeacherAppointment.findMany({ where: { studentGroupId: groupId }, select: { userId: true } })).map((row) => row.userId).sort();
  const invigilatorOf = async (examId: string) => (await owner.examInvigilator.findMany({ where: { examId }, select: { teacherId: true } })).map((row) => row.teacherId);
  /** The teachers of the replacement lesson(s) an exam laid. */
  const replacementTeachers = async (examId: string) => {
    const exam = await owner.exam.findUniqueOrThrow({ where: { id: examId }, select: { activity: { select: { id: true } } } });
    const links = await owner.scheduleActivityLesson.findMany({ where: { activityId: exam.activity!.id }, select: { calendarLesson: { select: { teachers: { select: { teacherId: true } } } } } });
    return links.flatMap((link) => link.calendarLesson.teachers.map((teacher) => teacher.teacherId));
  };

  await sweepSchools();
  try {
    await check('(ou-a) a date ahead: what goes and what stays, what is written, the mentor’s right before and after the date, and Ångra allt', async () => {
      const s = await givenSchool('a');
      const before = await stateOf(s);
      const { preview } = await prepared(s, AHEAD);
      const duty = Object.fromEntries(preview.duties.map((entry) => [entry.label, entry]));
      assert.equal(duty['Mentor 7A']!.action, 'SPLIT');
      assert.equal(duty['Mentor 7A']!.times.length, 2);
      assert.equal(duty['Slut']!.action, 'ENDED');
      assert.equal(duty['Senare']!.action, 'MOVE');
      const shiftBlock = new Map(preview.shifts.map((entry) => [entry.shiftId, entry.blocked]));
      assert.equal(shiftBlock.get(s.shifts.split), null);
      assert.equal(shiftBlock.get(s.shifts.decidedBefore), null, 'a decision before the date stays on the old row');
      assert.equal(shiftBlock.get(s.shifts.decidedAfter), 'BOARD_DECISION');
      assert.equal(shiftBlock.get(s.shifts.meets), 'SUPERVISION');
      assert.equal(shiftBlock.get(s.shifts.cover), 'BOARD_DECISION');
      assert.deepEqual(preview.classes.map((entry) => [entry.groupName.split(' ').at(-1), entry.successorAlready, entry.selected]), [['7A', false, false], ['7B', true, false]], 'no class is ticked for a date ahead');
      const examOf = new Map(preview.exams.map((entry) => [entry.examId, entry]));
      assert.equal(examOf.has(s.exams.before), false, 'an exam whose window closed before the date is not the handover’s');
      assert.equal(examOf.get(s.exams.after)!.status, 'GOES');
      assert.equal(examOf.get(s.exams.busy)!.blocked, 'SUCCESSOR_BUSY');

      const { view, runId } = await run(s, AHEAD, { classGroupIds: [s.a, s.b] });
      assert.equal(view.status, 'DONE', `${view.errorCode} ${JSON.stringify(view.errorParams)} ${view.error}`);
      assert.deepEqual({ duties: view.written.duties, shifts: view.written.shifts, classes: view.written.classes, exams: view.written.exams }, { duties: 2, shifts: 2, classes: 1, exams: 1 });
      assert.deepEqual(
        view.left.map((entry) => `${entry.kind}:${entry.thing}:${entry.reason}`).sort(),
        ['EXAM_LEFT:EXAM:SUCCESSOR_BUSY', 'SHIFT_LEFT:SHIFT:BOARD_DECISION', 'SHIFT_LEFT:SHIFT:BOARD_DECISION', 'SHIFT_LEFT:SHIFT:SUPERVISION'],
      );
      // Every thing left is named: the exam by its name, a pass by its area and time.
      assert.ok(view.left.every((entry) => entry.label));

      // The mentor's duty: the leaver's ends the day before and keeps both times; the successor's begins on the date with the same times as theirs.
      const old = await dutyOf(s, s.leaving);
      const next = await dutyOf(s, s.successor);
      assert.equal(old.id, s.mentor);
      assert.equal(iso(old.validTo!), plusDays(AHEAD, -1));
      assert.equal(iso(next.validFrom!), AHEAD);
      assert.deepEqual(slotsText(old), [`${s.leaving}|1|15:30-16:00`, `${s.leaving}|4|15:30-16:00`]);
      assert.deepEqual(slotsText(next), [`${s.successor}|1|15:30-16:00`, `${s.successor}|4|15:30-16:00`]);
      assert.deepEqual(await mentorsOn(s, plusDays(AHEAD, -1)), [s.leaving]);
      assert.deepEqual(await mentorsOn(s, AHEAD), [s.successor]);
      assert.equal((await owner.teacherDuty.findUniqueOrThrow({ where: { id: s.later } })).userId, s.successor);
      assert.equal((await owner.teacherDuty.findUniqueOrThrow({ where: { id: s.ended } })).userId, s.leaving);

      // The pass with the decision before the date: the old row keeps the decision and the leaver, the new row is the successor's from the date.
      const oldShift = await owner.supervisionShift.findUniqueOrThrow({ where: { id: s.shifts.decidedBefore } });
      assert.equal(oldShift.userId, s.leaving);
      assert.ok(oldShift.validTo && iso(oldShift.validTo) < AHEAD);
      assert.equal(await owner.supervisionCover.count({ where: { shiftId: s.shifts.decidedBefore } }), 1);
      const added = await owner.supervisionShift.findFirstOrThrow({ where: { schoolId: s.schoolId, userId: s.successor, dayOfWeek: 3 } });
      assert.equal(iso(added.validFrom!), on(plusDays(AHEAD, 0), 3));

      // Klasslärare: appointed now, the leaver stays until somebody takes them off; the class where the successor already was is left alone.
      assert.deepEqual(await appointed(s, s.a), [s.leaving, s.successor].sort());
      assert.deepEqual(await appointed(s, s.b), [s.leaving, s.successor].sort());
      assert.equal((await owner.classTeacherAppointment.findFirstOrThrow({ where: { studentGroupId: s.a, userId: s.successor } })).appointedByUserId, s.admin.userId);
      assert.deepEqual(view.classesToLeave.map((name) => name.split(' ').at(-1)), ['7A', '7B']);

      // The exam after the date: the invigilator, the activity's teacher and the replacement lesson are the successor's; the other two exams are as they were.
      assert.deepEqual(await invigilatorOf(s.exams.after), [s.successor]);
      assert.deepEqual(await replacementTeachers(s.exams.after), [s.successor]);
      assert.deepEqual(await invigilatorOf(s.exams.before), [s.leaving]);
      assert.deepEqual(await replacementTeachers(s.exams.before), [s.leaving]);
      assert.deepEqual(await invigilatorOf(s.exams.busy), [s.leaving]);
      assert.deepEqual(await replacementTeachers(s.exams.busy), [s.leaving], 'the rows put on by hand leave an exam’s lesson alone');

      await jobs.undo(runId, s.admin);
      const undone = await settled(s);
      assert.equal(undone.status, 'UNDONE', `${undone.errorCode} ${JSON.stringify(undone.errorParams)}`);
      assert.deepEqual(undone.left, []);
      assert.equal(await stateOf(s), before);
      assert.deepEqual(await mentorsOn(s, AHEAD), [s.leaving]);
    });

    await check('(ou-b) the date today: the leaver is taken off as klasslärare, and Ångra allt appoints them again', async () => {
      const s = await givenSchool('b');
      const before = await stateOf(s);
      const { preview } = await prepared(s, TODAY);
      assert.deepEqual(preview.classes.map((entry) => [entry.selected, entry.adds, entry.removes]), [[true, true, true], [true, false, true]]);
      const { view, runId } = await run(s, TODAY);
      assert.equal(view.status, 'DONE', `${view.errorCode} ${view.error}`);
      assert.equal(view.written.classes, 2);
      assert.deepEqual(await appointed(s, s.a), [s.successor]);
      assert.deepEqual(await appointed(s, s.b), [s.successor]);
      assert.deepEqual(view.classesToLeave, []);
      assert.deepEqual(await mentorsOn(s, TODAY), [s.successor]);
      assert.deepEqual(await invigilatorOf(s.exams.before), [s.successor], 'an exam on the date or later goes');

      await jobs.undo(runId, s.admin);
      const undone = await settled(s);
      assert.equal(undone.status, 'UNDONE', `${undone.errorCode} ${JSON.stringify(undone.errorParams)}`);
      assert.deepEqual(undone.left, []);
      assert.equal(await stateOf(s), before);
    });

    await check('(ou-c) the successor deactivated before the last step: nothing of it is saved, and Fortsätt writes it once they are back', async () => {
      const s = await givenSchool('c');
      let beforeRest = '';
      hook = async (index) => {
        if (index !== 1) return;
        beforeRest = await stateOf(s);
        await owner.user.update({ where: { id: s.successor }, data: { isActive: false, deactivatedAt: new Date() } });
      };
      const { view, runId } = await run(s, TODAY);
      hook = null;
      assert.equal(view.status, 'FAILED');
      assert.equal(view.errorCode, 'TEACHER_HANDOVER_PERSON_GONE', JSON.stringify(view.errorParams));
      assert.equal(await stateOf(s), beforeRest, 'nothing of the failing step is saved');
      await owner.user.update({ where: { id: s.successor }, data: { isActive: true, deactivatedAt: null } });
      await jobs.continueRun(runId, s.admin);
      const done = await settled(s);
      assert.equal(done.status, 'DONE', `${done.errorCode} ${done.error}`);
      assert.equal(done.written.duties, 3);
    });

    await check('(ou-e) what comes or changes between Pröva and Starta: each is another answer, and Starta is refused', async () => {
      const s = await givenSchool('e');
      const changes: Array<[string, () => Promise<() => Promise<unknown>>]> = [
        ['a new uppdrag', async () => {
          const id = await s.make.duty('Nytt uppdrag', 'ANNAT', s.leaving, {}, []);
          return () => owner.teacherDuty.delete({ where: { id } });
        }],
        ['a new pass', async () => {
          const id = await s.make.shift(s.leaving, s.areas.hall, 3, '13:00', '13:15');
          return () => owner.supervisionShift.delete({ where: { id } });
        }],
        ['a new klasslärarskap', async () => {
          const groupId = await s.make.group('7C');
          const row = await s.make.appoint(groupId, s.leaving);
          return () => owner.classTeacherAppointment.delete({ where: { id: row.id } });
        }],
        ['a decision of the vikarie board on a pass', async () => {
          await s.make.cover(s.shifts.split, s.leaving, s.areas.yard, s.dates.after, '12:00', '12:15', s.other);
          return () => owner.supervisionCover.deleteMany({ where: { shiftId: s.shifts.split } });
        }],
        // Last: an exam is not taken away again.
        ['a new exam', async () => {
          // A Friday: the fixture has the leaving teacher away on that week's Wednesday and Thursday.
          await s.make.lesson(on(W3, 5), '10:00', '11:00', s.a, s.other, null);
          await s.make.lay('Nytt', on(W3, 5));
          return async () => undefined;
        }],
      ];
      for (const [what, change] of changes) {
        const { body } = await prepared(s, AHEAD);
        const takeBack = await change();
        await assert.rejects(
          jobs.start(body as never, s.admin),
          (error: { response?: { code?: string } }) => error.response?.code === 'TEACHER_HANDOVER_CHANGED',
          what,
        );
        await takeBack();
      }
      assert.equal(await owner.teacherHandover.count({ where: { schoolId: s.schoolId } }), 0);
    });

    await check('(ou-f) what keeps the successor off a vakt is what the exam page asks, with what the run itself gives them', async () => {
      const s = await givenSchool('f');
      const date = s.dates.after;
      const weekday = weekdayOf(date);
      const cases: Array<[string, string, () => Promise<() => Promise<unknown>>]> = [
        ['an absence', 'ABSENT', async () => {
          const row = await owner.teacherAbsence.create({ data: { schoolId: s.schoolId, userId: s.successor, startsAt: at(date, '00:00'), endsAt: at(plusDays(date, 1), '00:00') } });
          return () => owner.teacherAbsence.delete({ where: { id: row.id } });
        }],
        ['a rastvakt', 'SUPERVISION', async () => {
          const id = await s.make.shift(s.successor, s.areas.yard, weekday, '10:00', '10:30');
          return () => owner.supervisionShift.delete({ where: { id } });
        }],
        ['the fixed hours of an uppdrag', 'DUTY', async () => {
          const id = await s.make.duty('Fast tid', 'ANNAT', s.successor, {}, [[weekday, '10:00', '11:00']]);
          return () => dropDuty(id);
        }],
        ['a time on the date they are unavailable', 'UNAVAILABLE', async () => {
          const row = await owner.availabilityConstraint.create({
            data: { schoolId: s.schoolId, resourceType: 'TEACHER', userId: s.successor, type: 'UNAVAILABLE', date: day(date), dayOfWeek: null, startTime: time('08:00'), endTime: time('12:00') },
          });
          return () => owner.availabilityConstraint.delete({ where: { id: row.id } });
        }],
        ['a room booking', 'BOOKED', async () => {
          const row = await owner.roomBooking.create({ data: { schoolId: s.schoolId, roomId: s.rooms.sal2, bookedById: s.successor, title: 'Möte', startsAt: at(date, '10:00'), endsAt: at(date, '11:00'), status: 'APPROVED' } });
          return () => owner.roomBooking.delete({ where: { id: row.id } });
        }],
        // The two the run itself gives: the exam page would accept the successor today, and not once these are theirs.
        ['fixed hours that go over in the same run', 'DUTY', async () => {
          const id = await s.make.duty('Följer med', 'ANNAT', s.leaving, {}, [[weekday, '10:00', '11:00']]);
          return () => dropDuty(id);
        }],
        ['a pass that goes over in the same run', 'SUPERVISION', async () => {
          const id = await s.make.shift(s.leaving, s.areas.yard, weekday, '10:00', '10:30');
          return () => owner.supervisionShift.delete({ where: { id } });
        }],
      ];
      async function dropDuty(id: string) {
        const slots = await owner.teacherDutySlot.findMany({ where: { teacherDutyId: id }, select: { availabilityConstraintId: true } });
        await owner.teacherDuty.delete({ where: { id } });
        await owner.availabilityConstraint.deleteMany({ where: { id: { in: slots.map((slot) => slot.availabilityConstraintId) } } });
      }
      const examOf = async () => (await prepared(s, AHEAD)).preview.exams.find((exam) => exam.examId === s.exams.after)!;
      assert.equal((await examOf()).status, 'GOES', 'nothing stands in the way before');
      for (const [what, kind, make] of cases) {
        const takeBack = await make();
        const exam = await examOf();
        assert.equal(exam.status, 'LEFT', what);
        assert.equal(exam.blocked, 'SUCCESSOR_BUSY', what);
        assert.ok(exam.conflicts.some((conflict) => conflict.kind === kind), `${what}: ${JSON.stringify(exam.conflicts.map((conflict) => conflict.kind))}`);
        await takeBack();
      }
      // And the run writes what Pröva said, when what is in the way is the run's own.
      await s.make.duty('Följer med', 'ANNAT', s.leaving, {}, [[weekday, '10:00', '11:00']]);
      const { view } = await run(s, AHEAD);
      assert.equal(view.status, 'DONE');
      assert.deepEqual(await invigilatorOf(s.exams.after), [s.leaving]);
      assert.ok(view.left.some((row) => row.kind === 'EXAM_LEFT' && row.reason === 'SUCCESSOR_BUSY'));
    });

    await check('(ou-g) a chain of two handovers: the earlier is not undone before the later, and in the right order everything is as it was', async () => {
      const s = await givenSchool('g');
      const before = await stateOf(s);
      const first = await run(s, TODAY);
      assert.equal(first.view.status, 'DONE');
      const between = await stateOf(s);
      const second = await run(s, TODAY, { fromTeacherId: s.successor, toTeacherId: s.other });
      assert.equal(second.view.status, 'DONE');
      // All four kinds have gone on to the third.
      for (const kind of ['duties', 'shifts', 'classes', 'exams'] as const) assert.ok(second.view.written[kind] > 0, `${kind} did not go on`);

      await assert.rejects(
        jobs.undo(first.runId, s.admin),
        (error: { response?: { code?: string } }) => error.response?.code === 'TEACHER_HANDOVER_TAKEN_OVER_LATER',
      );
      await jobs.undo(second.runId, s.admin);
      assert.equal((await settled(s)).status, 'UNDONE');
      assert.equal(await stateOf(s), between);

      await jobs.undo(first.runId, s.admin);
      await settled(s);
      assert.equal((await owner.teacherHandover.findUniqueOrThrow({ where: { id: first.runId }, select: { status: true } })).status, 'UNDONE');
      assert.equal(await stateOf(s), before);
    });

    await check('(ou-h) the exam page while Ångra allt gives a vakt back: it cannot name the one who left for another sitting at that hour', async () => {
      const s = await givenSchool('h');
      const date = s.dates.after;
      const { runId } = await run(s, TODAY);
      assert.deepEqual(await invigilatorOf(s.exams.after), [s.successor]);
      // A second exam at the same hour, another class in another room.
      await owner.examRoom.create({ data: { roomId: s.rooms.sal2, schoolId: s.schoolId, seats: 30 } });
      await s.make.lesson(date, '10:00', '11:00', s.b, (await s.make.person('Fjarde', 'TEACHER')).id, null);
      const second = await exams.create({ subjectId: (await owner.exam.findUniqueOrThrow({ where: { id: s.exams.after }, select: { subjectId: true } })).subjectId, name: 'Samtidigt', lengthMinutes: 60, writers: 25, windowKind: 'WEEK', windowFrom: date, windowTo: date, groupIds: [s.b], academicYearId: s.yearId } as never, s.admin);

      /** Until this many sessions of the database stand waiting for a lock, or `settledEarly` answers. */
      const waiting = async (sessions: number, settledEarly: () => boolean = () => false) => {
        for (let tries = 0; !settledEarly(); tries += 1) {
          const [row] = await owner.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          if (Number(row!.n) >= sessions) return;
          assert.ok(tries < 400, `no ${sessions} sessions waiting for a lock after 4 s`);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      // The vakt to be given back is held, so Ångra stops between its question and its swap.
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const holding = owner.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT "examId" FROM "ExamInvigilators" WHERE "examId" = ${s.exams.after}::uuid FOR UPDATE`;
          await held;
        },
        { timeout: 60_000 },
      );
      let laid: { applied: number } | null = null;
      let applying: Promise<unknown> = Promise.resolve();
      try {
        await jobs.undo(runId, s.admin);
        await waiting(1);
        applying = planner
          .apply({ academicYearId: s.yearId, items: [{ examId: second.id, examVersion: second.version, date, start: '10:00', rooms: [{ roomId: s.rooms.sal2, writers: 25, teacherIds: [s.leaving] }] }], notify: false } as never, s.admin)
          .then((out) => (laid = out));
        await waiting(2, () => laid !== null);
      } finally {
        release();
        await holding;
        await applying;
      }
      const view = await settled(s);
      assert.equal(view.status, 'UNDONE');
      assert.equal(laid!.applied, 0, `the exam page laid the second exam with the one who left: ${JSON.stringify(laid)}`);
      assert.deepEqual(await invigilatorOf(s.exams.after), [s.leaving]);
      assert.deepEqual(await invigilatorOf(second.id), []);
    });

    await check('(ou-d) what somebody has changed after the run is left by Ångra allt, and said', async () => {
      const s = await givenSchool('d');
      const { view, runId } = await run(s, TODAY);
      assert.equal(view.status, 'DONE', `${view.errorCode} ${view.error}`);
      await owner.teacherDuty.update({ where: { id: s.later }, data: { label: 'Senare, ändrad' } });
      // The successor's appointment made again since: it is not the run's any more.
      await owner.classTeacherAppointment.updateMany({ where: { studentGroupId: s.a, userId: s.successor }, data: { updatedAt: new Date(Date.now() + 5_000) } });
      await jobs.undo(runId, s.admin);
      const undone = await settled(s);
      assert.equal(undone.status, 'UNDONE', `${undone.errorCode} ${JSON.stringify(undone.errorParams)}`);
      assert.deepEqual(undone.left.map((entry) => `${entry.thing}:${entry.reason}`).sort(), ['CLASS:ROW_CHANGED', 'DUTY:ROW_CHANGED']);
      assert.equal((await owner.teacherDuty.findUniqueOrThrow({ where: { id: s.later } })).userId, s.successor);
      assert.deepEqual(await appointed(s, s.a), [s.leaving, s.successor].sort());
    });
  } finally {
    await sweepSchools();
    await owner.$disconnect();
    await api.$disconnect();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
  }
}

void main();
