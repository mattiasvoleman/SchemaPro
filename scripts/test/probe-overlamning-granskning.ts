/**
 * Granskningen av PR #811: fallen som granskningen fällde, och mutanterna som överlevde enhetsproven och probe-overlamning-jobbet.ts. Mot en riktig databas, som API-rollen.
 *
 *   DATABASE_URL=… (app_authenticated) PROBE_OWNER_URL=… (postgres) ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-overlamning-granskning.ts
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { HttpException, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { throwError } from 'rxjs';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { BlockCardSplitService } from '../../src/calendar/block-card-split.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import { CalendarLessonsService } from '../../src/calendar/calendar-lessons.service';
import { CoverService } from '../../src/cover/cover.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { FirstScheduleService } from '../../src/first-schedule/first-schedule.service';
import { OptimizationJobsService } from '../../src/optimization/optimization-jobs.service';
import { OptimizationProxyService } from '../../src/optimization/optimization-proxy.service';
import { ScheduleCandidatesService } from '../../src/optimization/schedule-candidates.service';
import { StaffingProposalService } from '../../src/optimization/staffing-proposal.service';
import type { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { DraftService } from '../../src/publication/draft.service';
import { PublicationsService } from '../../src/publication/publications.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TeacherHandoverJobService, type HandoverRunView } from '../../src/teacher-handover/teacher-handover.job';
import { TeacherHandoverService } from '../../src/teacher-handover/teacher-handover.service';
import { TeacherHandoverSweep } from '../../src/teacher-handover/teacher-handover.sweep';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';
import { TermHalvesService } from '../../src/resources/term-halves.service';
import { BoardFillService } from '../../src/board-fill/board-fill.service';
import { BoardTrayService } from '../../src/board-tray/board-tray.service';
import { PossibleTimesService } from '../../src/calendar/possible-times.service';
import { YearRolloverService } from '../../src/year-rollover/year-rollover.service';

/** Every statement any connection sends, counted where the driver sends it. */
let statements = 0;
const driver = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
const send = driver.query;
driver.query = function (this: unknown, ...args: unknown[]) {
  statements += 1;
  return send.apply(this, args);
};

const YEAR_START = '2096-08-13';
const YEAR_END = '2097-06-11';
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const iso = (value: Date) => value.toISOString().slice(0, 10);
const plusDays = (value: string, days: number) => iso(new Date(day(value).getTime() + days * 86_400_000));
const weekdayOf = (value: string) => day(value).getUTCDay() || 7;
const monday = (week: number) => plusDays(YEAR_START, week * 7);
const mondayOfDate = (value: string) => plusDays(value, 1 - weekdayOf(value));

const owner = new PrismaClient({ adapter: createPgAdapter(process.env['PROBE_OWNER_URL']!) });
const api = new PrismaService();
const realtime = { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
const notificationsOff = { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService;
const notifications = new NotificationsService(api, notificationsOff);
const calendar = new CalendarService(api);
const versions = new ScheduleVersionsService(api, notifications);
const masters = new MasterLessonsService(api, realtime, notifications);
const splits = new LessonSplitService(api, realtime, masters);
const cards = new (BlockCardSplitService as unknown as new (...a: unknown[]) => BlockCardSplitService)(api, realtime, splits);
const Publications = PublicationsService as unknown as new (...args: unknown[]) => PublicationsService;
const publications = new Publications(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions);
const drafts = new DraftService(api, calendar, versions, realtime);
const rollover = new YearRolloverService(api, notifications);
const reach = new DirectReachService(api);
const handovers = new TeacherHandoverService(api, masters);
const jobs = new TeacherHandoverJobService(api, handovers, masters, splits, versions, notifications, new TeacherHandoverSweep(api));

let sent: any = null;
const proxy = new OptimizationProxyService(
  api,
  { post: (_url: string, body: unknown) => { sent = body; return throwError(() => new Error('engine stub')); }, get: () => throwError(() => new Error('engine stub')) } as never,
  { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 1 }) } as never,
  masters,
);

/** Generera up to the engine. Answers {asked} (lessons a week sent) or {code, detail} when refused before the engine. */
async function generate(s: School): Promise<{ asked?: number; code?: string; detail?: unknown }> {
  sent = null;
  try {
    const value = await proxy.triggerScheduling(s.yearId, s.admin);
    return { code: 'ANSWERED', detail: value };
  } catch (error: any) {
    const code = error.response?.code;
    if (code === 'ENGINE_UNAVAILABLE' && sent) return { asked: sent.requirements.reduce((sum: number, r: any) => sum + r.lessonsPerWeek, 0) };
    return { code: code ?? error.message, detail: error.response };
  }
}

let hook: ((index: number, runId: string) => Promise<void>) | null = null;
const setHook = (h: typeof hook) => { hook = h; };
const internals = jobs as unknown as { step: (flight: { run: { runId: string } }, index: number, write: unknown) => Promise<void> };
const original = internals.step.bind(jobs);
internals.step = async (flight, index, write) => {
  if (hook) await hook(index, flight.run.runId);
  await original(flight, index, write);
};

const codeOf = (error: unknown): string | undefined =>
  error instanceof HttpException ? ((error.getResponse() as { code?: string }).code ?? String(error.getStatus())) : undefined;
const attempt = async (body: () => Promise<unknown>): Promise<string> => {
  try { await body(); return 'ok'; } catch (e) { return codeOf(e) ?? (e as Error).message.slice(0, 300); }
};

const idle = async () => {
  for (let waited = 0; jobs.running.length > 0; waited += 1) {
    assert.ok(waited < 6000, 'the run did not end');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
const settled = async (s: School): Promise<HandoverRunView> => {
  await idle();
  const { run } = await jobs.latest(s.yearId, s.admin);
  assert.ok(run, 'no run');
  return run;
};

interface School {
  schoolId: string; yearId: string; slug: string;
  admin: AuthenticatedUser;
  A: string; B: string; C: string; D: string;
  groups: Record<string, string>;
  rooms: string[];
  subjects: Record<string, string>;
  pupils: string[];
  person: (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT', extra?: Record<string, unknown>) => Promise<string>;
  group: (name: string, grade?: number) => Promise<string>;
  subject: (name: string) => Promise<string>;
  post: (group: string, subject: string, teacher: string | null, extra?: Record<string, unknown>) => Promise<string>;
  lesson: (group: string, subject: string, teacher: string | null, dayOfWeek: number, start: string, extra?: Record<string, unknown>) => Promise<string>;
}

let n = 0;
async function school(name: string): Promise<School> {
  n += 1;
  const slug = `probe-overlamning-granskning-${name}-${process.pid}-${n}`;
  const sch = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const person: School['person'] = async (key, role, extra = {}) =>
    (await owner.user.create({ data: { schoolId: sch.id, authId: randomUUID(), role, firstName: key, lastName: 'Gransk', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...extra } })).id;
  const adminId = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
  const admin = await owner.user.findUniqueOrThrow({ where: { id: adminId } });
  const A = await person('A', 'TEACHER'), B = await person('B', 'TEACHER'), C = await person('C', 'TEACHER'), D = await person('D', 'TEACHER');
  const year = await owner.academicYear.create({ data: { schoolId: sch.id, name: slug, startDate: day(YEAR_START), endDate: day(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
  const groups: Record<string, string> = {};
  const subjects: Record<string, string> = {};
  const rooms: string[] = [];
  for (let r = 1; r <= 8; r += 1) rooms.push((await owner.room.create({ data: { schoolId: sch.id, name: `${slug} sal ${r}`, capacity: 40 } })).id);
  const group: School['group'] = async (gname, grade = 7) => (groups[gname] ??= (await owner.studentGroup.create({ data: { schoolId: sch.id, academicYearId: year.id, name: `${slug} ${gname}`, kind: 'CLASS', gradeLevel: grade } })).id);
  const subject: School['subject'] = async (sname) => (subjects[sname] ??= (await owner.subject.create({ data: { schoolId: sch.id, name: `${slug} ${sname}` } })).id);
  const post: School['post'] = async (g, sub, teacher, extra = {}) =>
    (await owner.teachingRequirement.create({ data: { schoolId: sch.id, academicYearId: year.id, studentGroupId: await group(g), subjectId: await subject(sub), teacherId: teacher, lessonsPerWeek: 1, minutesPerLesson: 60, ...extra } })).id;
  const lesson: School['lesson'] = async (g, sub, teacher, dayOfWeek, start, extra = {}) => {
    const [h, m] = start.split(':').map(Number);
    const end = `${String(h! + 1).padStart(2, '0')}:${String(m!).padStart(2, '0')}`;
    return (await owner.masterLesson.create({ data: { schoolId: sch.id, academicYearId: year.id, studentGroupId: await group(g), subjectId: await subject(sub), teacherId: teacher, dayOfWeek, startTime: time(start), endTime: time(end), ...extra } })).id;
  };
  await group('7A'); await group('7B');
  const pupils = [await person('E1', 'STUDENT', { studentGroupId: groups['7A'] }), await person('E2', 'STUDENT', { studentGroupId: groups['7B'] })];
  return {
    schoolId: sch.id, yearId: year.id, slug,
    admin: { authId: admin.authId, userId: admin.id, schoolId: sch.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' } as AuthenticatedUser,
    A, B, C, D, groups, rooms, subjects, pupils, person, group, subject, post, lesson,
  };
}

const layOut = async (s: School) => {
  await publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
  await reach.acknowledge(s.admin);
};

async function preview(s: School, fromDate: string, extra: Record<string, unknown> = {}, user = s.admin, from = s.A, to = s.B) {
  const body = { academicYearId: s.yearId, fromTeacherId: from, toTeacherId: to, fromDate, ...extra };
  const p = await handovers.preview(body as never, user);
  return { preview: p, body: { ...body, hash: p.hash } as never };
}
async function run(s: School, fromDate: string, extra: Record<string, unknown> = {}, user = s.admin, from = s.A, to = s.B) {
  const { preview: p, body } = await preview(s, fromDate, extra, user, from, to);
  const { runId } = await jobs.start(body, user);
  const view = await settled(s);
  return { runId, view, preview: p };
}
async function undo(s: School, runId: string, user = s.admin) {
  await jobs.undo(runId, user);
  return settled(s);
}

const items = (runId: string) => owner.teacherHandoverItem.findMany({ where: { handoverId: runId }, select: { kind: true, refId: true, newRefId: true, reason: true, wrote: true } });

async function lessons(s: School) {
  const rows = await owner.masterLesson.findMany({
    where: { schoolId: s.schoolId },
    include: { subject: { select: { name: true } }, studentGroup: { select: { name: true } } },
    orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
  });
  const who = (id: string | null) => (id === null ? '-' : id === s.A ? 'A' : id === s.B ? 'B' : id === s.C ? 'C' : id === s.D ? 'D' : '?');
  return rows.map((r) => ({
    id: r.id,
    text: `${r.studentGroup.name.split(' ').at(-1)} ${r.subject.name.split(' ').at(-1)} d${r.dayOfWeek} ${r.startTime.toISOString().slice(11, 16)} ${who(r.teacherId)}${r.coTeacherId ? `+${who(r.coTeacherId)}` : ''} ${r.startDate ? iso(r.startDate) : ''}..${r.endDate ? iso(r.endDate) : ''} ${r.recurrence === 'ALL_WEEKS' ? '' : r.recurrence} ${r.isGenerated ? 'gen' : ''}${r.isLocked ? ' lås' : ''}${r.fromPlacement ? ' fp' : ''}${r.isParked ? ' park' : ''}`,
  }));
}
const show = async (s: School) => (await lessons(s)).map((l) => `   ${l.text}`).join('\n');

async function done() {
  await owner.$disconnect();
  await api.$disconnect();
}
async function cleanSchools() {
  await owner.school.deleteMany({ where: { slug: { startsWith: 'probe-overlamning-granskning-' } } });
}

Logger.overrideLogger(['error']);

let failures = 0;
async function check(label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
    console.log(`ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${label}\n     ${error instanceof Error ? (error.message.length > 800 ? error.message.slice(-600) : error.message) : String(error)}`);
  } finally {
    setHook(null);
    await idle();
  }
}

/** Two classes' posts of A, a lesson each. */
async function two(tag: string) {
  const s = await school(tag);
  const matte = await s.post('7A', 'matte', s.A);
  const no = await s.post('7B', 'NO', s.A);
  const matteLesson = await s.lesson('7A', 'matte', s.A, 1, '08:00', { roomId: s.rooms[0], isGenerated: true });
  const noLesson = await s.lesson('7B', 'NO', s.A, 2, '08:00', { roomId: s.rooms[1] });
  await layOut(s);
  return { s, matte, no, matteLesson, noLesson };
}
const postOf = (id: string) => owner.teachingRequirement.findUniqueOrThrow({ where: { id }, select: { teacherId: true } });
const lessonOf = (id: string) => owner.masterLesson.findUniqueOrThrow({ where: { id }, select: { teacherId: true, isGenerated: true } });
const beforeFirstStep = (write: () => Promise<unknown>) => {
  let done = false;
  setHook(async () => {
    if (done) return;
    done = true;
    await write();
  });
};

async function card(tag: string, grade: number, lov: boolean) {
  const s = await school(tag);
  await s.group('X', grade);
  if (lov) await owner.schoolBreak.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: 'prao', startDate: day(monday(0)), endDate: day(plusDays(monday(0), 4)), minGradeLevel: grade, maxGradeLevel: grade } });
  const block = (await owner.teachingBlock.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${s.slug} språk` } })).id;
  await s.post('7A', 'spanska', s.A, { blockId: block });
  await s.post('X', 'tyska', s.C, { blockId: block });
  await s.lesson('7A', 'spanska', s.A, 4, '13:00', { roomId: s.rooms[0], isGenerated: true });
  await s.lesson('X', 'tyska', s.C, 4, '13:00', { roomId: s.rooms[1], isGenerated: true });
  await layOut(s);
  return s;
}

/** The same card laid from the block's own förläggning: its lessons are locked and written from it. */
async function placedCard(tag: string, lov: boolean) {
  const s = await card(tag, 8, lov);
  const rows = await owner.teachingRequirement.findMany({ where: { academicYearId: s.yearId }, select: { id: true, blockId: true }, orderBy: { id: 'asc' } });
  const block = rows[0]!.blockId!;
  await owner.teachingBlockPlacement.create({
    data: { schoolId: s.schoolId, academicYearId: s.yearId, blockId: block, dayOfWeek: 4, startTime: time('13:00'), minutes: 60, recurrence: 'ALL_WEEKS' },
  });
  await owner.masterLesson.updateMany({ where: { academicYearId: s.yearId }, data: { isLocked: true, fromPlacement: true } });
  return { s, block };
}
const owned = async (s: School) => (await owner.masterLesson.findMany({ where: { academicYearId: s.yearId }, select: { isGenerated: true, fromPlacement: true } })).map((row) => `${row.isGenerated ? 'motorns' : 'skolans'}${row.fromPlacement ? ' förlagd' : ''}`).sort();
const refusesTheSchool = async (s: School) => {
  const answer = (await generate(s)).detail as { status?: string; conflicts?: { summaryCode?: string } } | undefined;
  return answer?.status === 'INFEASIBLE' ? (answer.conflicts?.summaryCode ?? 'INFEASIBLE') : null;
};

/** A language card of `members` posts and `slots` hours a week: the leaving teacher's is the first, the rest are other teachers'. */
async function bigCard(tag: string, members: number, slots: number) {
  const s = await school(tag);
  const block = (await owner.teachingBlock.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${s.slug} språk` } })).id;
  for (let m = 0; m < members; m += 1) {
    const teacher = m === 0 ? s.A : await s.person(`T${m}`, 'TEACHER');
    await s.post(`k${m}`, `spr${m}`, teacher, { blockId: block, lessonsPerWeek: slots });
    for (let k = 0; k < slots; k += 1) await s.lesson(`k${m}`, `spr${m}`, teacher, 1 + k, '10:00');
  }
  await layOut(s);
  return s;
}

/** The statements of the card's step and of its undo. */
async function statementsOf(s: School): Promise<{ step: number; undo: number; rows: number }> {
  const at: number[] = [];
  setHook(async () => {
    at.push(statements);
  });
  const { view, runId } = await run(s, monday(3));
  assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
  setHook(null);
  const before = statements;
  const undone = await undo(s, runId);
  assert.equal(undone.status, 'UNDONE', `${undone.status} ${undone.errorCode}`);
  assert.equal(undone.leftCount, 0, JSON.stringify(undone.left));
  return { step: at[1]! - at[0]!, undo: statements - before, rows: await owner.masterLesson.count({ where: { schoolId: s.schoolId } }) };
}

/** A write somebody else holds open until `commit`. */
function holding(write: (tx: PrismaClient) => Promise<unknown>) {
  let release!: () => void;
  let taken!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const ready = new Promise<void>((resolve) => (taken = resolve));
  const done = owner.$transaction(
    async (tx) => {
      await write(tx as unknown as PrismaClient);
      taken();
      await gate;
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
  return {
    ready,
    commit: async () => {
      release();
      await done;
    },
  };
}

/** Until a connection of this database stands waiting for a lock. */
async function waitsForALock(started: Promise<unknown>): Promise<void> {
  let ended = false;
  void started.then(async () => {
    await idle();
    ended = true;
  });
  for (let waited = 0; waited < 150 && !ended; waited += 1) {
    const [row] = await owner.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS "n" FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row!.n > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail('körningen väntade inte på låset');
}

const toldFamilies = (userId: string) => owner.notification.count({ where: { userId, type: 'SCHEDULE_CHANGED' } });
const onTheRow = async (id: string, s: School) =>
  (await owner.calendarLessonTeacher.findMany({ where: { calendarLessonId: id }, select: { teacherId: true, role: true } }))
    .map((row) => `${row.role}:${row.teacherId === s.A ? 'A' : row.teacherId === s.B ? 'B' : row.teacherId === s.C ? 'C' : row.teacherId === s.D ? 'D' : '?'}`)
    .sort();

async function main(): Promise<void> {
  await cleanSchools();

  for (const [label, grade, lov, date] of [['hela lektionen går över', 7, false, YEAR_START], ['syskonets årskurs börjar senare, så bara den valda klipps', 8, true, monday(1)]] as const) {
    await check(`(gr-a) ett blockkort där ${label}: Generera frågar lika mycket efter körningen som före`, async () => {
      const s = await card(`kort${grade}`, grade, lov);
      const before = await generate(s);
      assert.equal(before.asked, 2, JSON.stringify(before));
      const { view, runId } = await run(s, date);
      assert.equal(view.status, 'DONE');
      const after = await generate(s);
      // Handed over, the card's lessons are the school's: Generera has nothing of them to ask, and must not refuse the school for a half-locked card.
      const answer = after.detail as { status?: string; conflicts?: { summaryCode?: string } } | undefined;
      assert.notEqual(answer?.status, 'INFEASIBLE', `Generera nekar: ${answer?.conflicts?.summaryCode}`);
      const undone = await undo(s, runId);
      assert.equal(undone.status, 'UNDONE');
      assert.equal(undone.leftCount, 0, JSON.stringify(undone.left));
      // Och hela kortet är Genereras igen: ett syskon som blivit skolans för gott ger ett halvlåst kort.
      const back = await generate(s);
      assert.equal(back.asked, 2, `efter Ångra allt: ${JSON.stringify((back.detail as { conflicts?: { summary?: string } } | undefined)?.conflicts?.summary)}`);
    });
  }

  for (const [label, change] of [
    ['lagt en ny förläggning på samma plats', async (s: School, post: string) => owner.teachingRequirementPlacement.create({ data: { schoolId: s.schoolId, requirementId: post, dayOfWeek: 1, startTime: time('08:00'), minutes: 60, roomId: s.rooms[0], recurrence: 'ALL_WEEKS' } })],
    ['tagit bort posten', async (_s: School, post: string) => owner.teachingRequirement.delete({ where: { id: post } })],
  ] as const) {
    await check(`(gr-b) Ångra allt går även när skolan efter körningen har ${label}`, async () => {
      const s = await school('forlagg');
      const post = await s.post('7A', 'matte', s.A);
      await owner.teachingRequirementPlacement.create({ data: { schoolId: s.schoolId, requirementId: post, dayOfWeek: 1, startTime: time('08:00'), minutes: 60, roomId: s.rooms[0], recurrence: 'ALL_WEEKS' } });
      await s.lesson('7A', 'matte', s.A, 1, '08:00', { roomId: s.rooms[0], isGenerated: true, isLocked: true, fromPlacement: true });
      await layOut(s);
      const { view, runId } = await run(s, monday(12));
      assert.equal(view.status, 'DONE');
      await change(s, post);
      const undone = await undo(s, runId);
      assert.equal(undone.status, 'UNDONE', `${undone.status} ${undone.errorCode}`);
    });
  }

  await check('(gr-c) tjänsten prövas i steget, och körningens rad säger inga siffror eller datum ur den', async () => {
    const { s } = await two('hr');
    await owner.staffingPolicy.create({ data: { schoolId: s.schoolId, overAllocationMode: 'REFUSE', qualificationMode: 'OFF', fullTimeTeachingMinutesPerWeek: 600, overAllocationTolerancePercent: 0 } });
    const employment = await owner.teacherEmployment.create({ data: { schoolId: s.schoolId, userId: s.B, academicYearId: s.yearId, employmentPercent: 100 } });
    beforeFirstStep(() => owner.teacherEmploymentPeriod.create({ data: { schoolId: s.schoolId, employmentId: employment.id, userId: s.B, academicYearId: s.yearId, validFrom: day(monday(20)), validTo: day(plusDays(monday(30), 4)), employmentPercent: 1 } }));
    const { view } = await run(s, monday(3));
    assert.equal(view.status, 'FAILED', `steget prövade inte tjänsten: ${view.status}`);
    const said = view.errorParams as Record<string, unknown>;
    for (const key of ['minutes', 'target', 'limit', 'from', 'to']) assert.ok(!(key in said), `${key}=${String(said[key])} står på raden`);
  });

  await check('(gr-d) en handlagd rad före datumet behåller den som slutar', async () => {
    const { s } = await two('hand');
    const manual = await owner.calendarLesson.create({ data: { schoolId: s.schoolId, subjectId: s.subjects['matte']!, studentGroupId: s.groups['7A']!, date: day(plusDays(monday(2), 4)), startsAt: new Date(`${plusDays(monday(2), 4)}T12:00:00.000Z`), endsAt: new Date(`${plusDays(monday(2), 4)}T13:00:00.000Z`) } as never });
    await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: manual.id, teacherId: s.A, role: 'LEAD' } });
    await run(s, monday(10));
    const teachers = await owner.calendarLessonTeacher.findMany({ where: { calendarLessonId: manual.id }, select: { teacherId: true } });
    assert.deepEqual(teachers.map((row) => row.teacherId), [s.A]);
  });

  await check('(gr-e) en post som någon annan fått mellan stegen: den och dess lektion lämnas', async () => {
    const { s, no, noLesson } = await two('andrad');
    beforeFirstStep(() => owner.teachingRequirement.update({ where: { id: no }, data: { teacherId: s.C } }));
    await run(s, monday(10));
    assert.equal((await postOf(no)).teacherId, s.C);
    assert.equal((await lessonOf(noLesson)).teacherId, s.A);
    assert.equal(await owner.masterLesson.count({ where: { schoolId: s.schoolId, studentGroupId: s.groups['7B'] } }), 1, 'lektionen klipptes');
  });

  await check('(gr-f) en post som hunnit sluta före datumet flyttas inte', async () => {
    const { s, no } = await two('slut');
    beforeFirstStep(() => owner.teachingRequirement.update({ where: { id: no }, data: { endDate: day(plusDays(monday(5), 4)) } as never }));
    await run(s, monday(10));
    assert.equal((await postOf(no)).teacherId, s.A);
  });

  await check('(gr-g) Ångra allt lämnar ett pass som har fått närvaro, och en post som någon har ändrat', async () => {
    const { s, matte } = await two('narvaro');
    const { runId } = await run(s, monday(10));
    // On the post nobody changes.
    const row = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groups['7B'], date: { gte: day(monday(10)) } }, select: { id: true }, orderBy: { date: 'asc' } });
    await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, studentId: s.pupils[1]!, status: 'PRESENT' } });
    await owner.teachingRequirement.update({ where: { id: matte }, data: { teacherId: s.D } });
    const undone = await undo(s, runId);
    assert.equal(undone.status, 'UNDONE');
    assert.equal((await postOf(matte)).teacherId, s.D, 'ångringen skrev över en ändrad post');
    const teachers = await owner.calendarLessonTeacher.findMany({ where: { calendarLessonId: row.id }, select: { teacherId: true } });
    assert.deepEqual(teachers.map((entry) => entry.teacherId), [s.B], 'ångringen bytte lärare på ett pass med närvaro');
  });

  await check('(gr-h) en maskinlagd lektion som går över hel blir skolans, så att Generera inte lägger den en gång till', async () => {
    const { s, matteLesson } = await two('skolans');
    await run(s, YEAR_START);
    assert.equal((await lessonOf(matteLesson)).isGenerated, false);
  });

  await check('(gr-i) en ångring som har fallit går inte att göra klart förbi en senare överlämning av samma poster', async () => {
    const { s } = await two('gammal');
    const first = await run(s, monday(10));
    let seen = 0;
    setHook(async () => {
      seen += 1;
      if (seen === 2) throw new Error('borta');
    });
    const fell = await undo(s, first.runId);
    assert.equal(fell.status, 'FAILED');
    setHook(null);
    await run(s, monday(20), {}, s.admin, s.B, s.C);
    await assert.rejects(jobs.undo(first.runId, s.admin), (error: unknown) => codeOf(error) === 'TEACHER_HANDOVER_TAKEN_OVER_LATER');
  });

  await check('(gr-j) utkastet kan inte kastas medan körningen går', async () => {
    const { s } = await two('kasta');
    await drafts.switchMode('DRAFT', s.admin);
    let answer = '';
    setHook(async (index) => {
      if (index === 1) answer = await attempt(() => drafts.discard(s.yearId, s.admin));
    });
    await run(s, monday(12));
    assert.equal(answer, 'TEACHER_HANDOVER_ACTIVE');
  });

  await check('(gr-k) Genereras skrivning nekas medan körningen går', async () => {
    const { s, matteLesson } = await two('generera');
    // Nothing of the engine's to lay, so that Generera goes straight to its write.
    await owner.masterLesson.update({ where: { id: matteLesson }, data: { isGenerated: false } });
    let answer: string | undefined;
    setHook(async (index) => {
      if (index === 1) answer = (await generate(s)).code;
    });
    await run(s, monday(12));
    assert.equal(answer, 'TEACHER_HANDOVER_ACTIVE');
  });

  for (const [label, resume] of [['sveps', false], ['sveps och fortsätts i en annan process', true]] as const) {
    await check(`(gr-l) en körning vars lån har gått ut och som ${label} skrivs inte vidare av den gamla`, async () => {
      const { s } = await two('lan');
      const second = new TeacherHandoverJobService(api, handovers, masters, splits, versions, notifications, new TeacherHandoverSweep(api));
      let runId = '';
      setHook(async (index, id) => {
        if (index !== 1 || runId) return;
        runId = id;
        await owner.teacherHandover.update({ where: { id }, data: { leaseUntil: new Date(Date.now() - 1000), heartbeatAt: new Date(Date.now() - 600_000) } });
        await new TeacherHandoverSweep(api).sweep();
        if (!resume) return;
        await second.continueRun(id, s.admin);
        while (second.running.length > 0) await new Promise((wait) => setTimeout(wait, 20));
      });
      const { view } = await run(s, monday(10));
      if (resume) {
        assert.equal(view.status, 'DONE');
        assert.equal(view.done, view.total);
      } else {
        assert.equal(view.status, 'FAILED');
        assert.ok(view.done < view.total);
        assert.ok((await owner.teachingRequirement.count({ where: { schoolId: s.schoolId, teacherId: s.A } })) > 0, 'den gamla skrev vidare');
      }
    });
  }

  await check('(gr-m) tjänsteförslaget, Generera, kandidaterna och det första schemat nekas medan körningen går', async () => {
    const { s } = await two('nekade');
    // A lesson of somebody else's that Generera laid, so that there is a draft to take candidates from.
    await s.post('7B', 'sv', s.C);
    await s.lesson('7B', 'sv', s.C, 3, '10:00', { roomId: s.rooms[2], isGenerated: true });
    const proposal = new StaffingProposalService(api, proxy);
    const generateJobs = new OptimizationJobsService(proxy, api);
    const candidates = new ScheduleCandidatesService(api, proxy, versions, realtime);
    // The refusal comes before the tray and the writer are asked for anything.
    const firstSchedule = new FirstScheduleService(api, { trayIn: async () => ({ bricks: [] }) } as never, versions, {} as never);
    const said: Record<string, string> = {};
    setHook(async (index) => {
      if (index !== 1) return;
      said['proposal'] = await attempt(() => proposal.apply({ academicYearId: s.yearId, basisSha256: '0'.repeat(64), changes: [] } as never, s.admin));
      said['generate'] = await attempt(() => generateJobs.start(s.yearId, s.admin));
      said['candidates'] = await attempt(() => candidates.start({ academicYearId: s.yearId, count: 1 } as never, s.admin));
      said['firstSchedule'] = await attempt(() => firstSchedule.start({ academicYearId: s.yearId } as never, s.admin));
    });
    await run(s, monday(12));
    const refused = 'TEACHER_HANDOVER_ACTIVE';
    assert.deepEqual(said, { proposal: refused, generate: refused, candidates: refused, firstSchedule: refused });
  });

  await check('(gr-n) Ångra allt lämnar ett pass och en lektion vars lärare någon har bytt efter körningen', async () => {
    const { s } = await two('bytt');
    const { runId } = await run(s, monday(10));
    const half = await owner.masterLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groups['7A'], teacherId: s.B }, select: { id: true } });
    await owner.masterLesson.update({ where: { id: half.id }, data: { teacherId: s.D } });
    const row = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groups['7B'], date: { gte: day(monday(10)) } }, select: { id: true }, orderBy: { date: 'asc' } });
    await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: row.id } });
    await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, teacherId: s.D, role: 'LEAD' } });
    const undone = await undo(s, runId);
    assert.equal(undone.status, 'UNDONE');
    assert.equal((await lessonOf(half.id)).teacherId, s.D, 'ångringen skrev över en ändrad lektion');
    const teachers = await owner.calendarLessonTeacher.findMany({ where: { calendarLessonId: row.id }, select: { teacherId: true } });
    assert.deepEqual(teachers.map((entry) => entry.teacherId), [s.D], 'ångringen skrev över ett ändrat pass');
  });

  const placement = (s: School, post: string, dayOfWeek: number, start: string, teacherId?: string, id?: string) =>
    owner.teachingRequirementPlacement.create({ data: { schoolId: s.schoolId, requirementId: post, dayOfWeek, startTime: time(start), minutes: 60, roomId: s.rooms[0]!, recurrence: 'ALL_WEEKS', ...(teacherId ? { teacherId } : {}), ...(id ? { id } : {}) } });
  const laid = (s: School, teacher: string, dayOfWeek: number) => s.lesson('7A', 'matte', teacher, dayOfWeek, '08:00', { roomId: s.rooms[0], isGenerated: true, isLocked: true, fromPlacement: true });
  const placements = async (post: string) =>
    (await owner.teachingRequirementPlacement.findMany({ where: { requirementId: post }, orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }] })).map((row) => ({ day: row.dayOfWeek, start: row.startTime.toISOString().slice(11, 16), teacherId: row.teacherId }));

  await check('(gr-o) en förläggning på en annan tid än den klippta lektionens står kvar', async () => {
    const s = await school('annantid');
    const post = await s.post('7A', 'matte', s.A, { lessonsPerWeek: 2 });
    await placement(s, post, 1, '08:00');
    // Ids are random and the first match by id is taken: the other time's row is made to come first.
    await placement(s, post, 1, '12:00', undefined, `00000000${randomUUID().slice(8)}`);
    await laid(s, s.A, 1);
    await layOut(s);
    const { view } = await run(s, monday(12));
    assert.equal(view.status, 'DONE');
    assert.deepEqual((await placements(post)).map((row) => row.start), ['12:00']);
  });

  await check('(gr-p) förläggningen läggs inte tillbaka när skolan har flyttat lektionens andra halva', async () => {
    const s = await school('flyttad');
    const post = await s.post('7A', 'matte', s.A);
    await placement(s, post, 1, '08:00');
    await laid(s, s.A, 1);
    await layOut(s);
    const { view, runId } = await run(s, monday(12));
    assert.equal(view.status, 'DONE');
    const half = await owner.masterLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, teacherId: s.B }, select: { id: true } });
    await owner.masterLesson.update({ where: { id: half.id }, data: { startTime: time('13:00'), endTime: time('14:00') } });
    const undone = await undo(s, runId);
    assert.equal(undone.status, 'UNDONE');
    assert.deepEqual(await placements(post), []);
  });

  await check('(gr-aq) en förlagd lektion som var skolans kommer tillbaka som skolans efter Ångra allt', async () => {
    const s = await school('skolansforlagd');
    const post = await s.post('7A', 'matte', s.A);
    await placement(s, post, 1, '08:00');
    const lesson = await laid(s, s.A, 1);
    await owner.masterLesson.update({ where: { id: lesson }, data: { isGenerated: false } });
    await layOut(s);
    const { view, runId } = await run(s, monday(12));
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    assert.deepEqual(await placements(post), []);
    assert.equal((await undo(s, runId)).status, 'UNDONE');
    assert.equal((await placements(post)).length, 1);
    assert.deepEqual(await lessonOf(lesson), { teacherId: s.A, isGenerated: false });
  });

  await check('(gr-av) en klass som lagts till för hand efter körningen: Ångra allt gör inte lektionen förlagd igen', async () => {
    const s = await school('extraklass');
    const post = await s.post('7A', 'matte', s.A);
    await placement(s, post, 1, '08:00');
    const lesson = await laid(s, s.A, 1);
    await layOut(s);
    const { view, runId } = await run(s, monday(12));
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    // The run took the förläggning, so the lesson is an ordinary one and takes a class by hand. A lesson a förläggning writes takes none (LESSON_IS_PLACED): laid back, the next Generera would
    // keep this lesson for its two classes and write the row beside it.
    // On both halves, so that Ångra can put them together again.
    const halves = await owner.masterLesson.findMany({ where: { OR: [{ id: lesson }, { splitOfId: lesson }] }, select: { id: true } });
    assert.equal(halves.length, 2);
    for (const half of halves) await masters.update(half.id, { extraGroupIds: [s.groups['7B']!] } as never, s.admin);
    assert.equal((await undo(s, runId)).status, 'UNDONE');
    assert.equal((await owner.masterLesson.findUniqueOrThrow({ where: { id: lesson }, select: { fromPlacement: true } })).fromPlacement, false);
    assert.deepEqual(await placements(post), []);
    assert.equal((await lessonOf(lesson)).teacherId, s.A);
  });

  await check('(gr-aw) elever som namngetts för hand efter körningen: Ångra allt gör inte lektionen förlagd igen', async () => {
    const s = await school('namngivnaefter');
    const post = await s.post('7A', 'matte', s.A);
    await placement(s, post, 1, '08:00');
    const lesson = await laid(s, s.A, 1);
    await layOut(s);
    const { view, runId } = await run(s, monday(12));
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    const halves = await owner.masterLesson.findMany({ where: { OR: [{ id: lesson }, { splitOfId: lesson }] }, select: { id: true } });
    assert.equal(halves.length, 2);
    for (const half of halves) await masters.update(half.id, { studentIds: [s.pupils[1]!] } as never, s.admin);
    assert.equal((await undo(s, runId)).status, 'UNDONE');
    assert.equal((await owner.masterLesson.findUniqueOrThrow({ where: { id: lesson }, select: { fromPlacement: true } })).fromPlacement, false);
    assert.deepEqual(await placements(post), []);
  });

  await check('(gr-ar) notisen nämner inte ämnet för ett kortsyskon som bara klipptes', async () => {
    const s = await bigCard('syskonamne', 2, 1);
    await owner.notification.deleteMany({ where: { schoolId: s.schoolId } });
    const { view } = await run(s, monday(3));
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    const rows = await owner.notification.findMany({ where: { userId: s.B, type: 'SCHEDULE_CHANGED' }, select: { meta: true } });
    assert.deepEqual(rows.map((row) => (row.meta as { subjectName: string }).subjectName.replace(`${s.slug} `, '')), ['spr0']);
  });

  await check('(gr-as) en klippt lektion har sina namngivna elever på båda halvorna', async () => {
    const { s, matteLesson } = await two('namngivna');
    await owner.masterLessonStudent.create({ data: { schoolId: s.schoolId, masterLessonId: matteLesson, studentId: s.pupils[0]! } });
    const { view } = await run(s, monday(10));
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    const named = await owner.masterLessonStudent.findMany({ where: { schoolId: s.schoolId }, select: { masterLessonId: true } });
    assert.equal(new Set(named.map((row) => row.masterLessonId)).size, 2);
  });

  await check('(gr-at) i Utkast står kalenderraderna kvar på den gamla halvan tills läsåret publiceras', async () => {
    const { s, matteLesson } = await two('utkastrader');
    const row = await owner.calendarLesson.findFirstOrThrow({ where: { masterLessonId: matteLesson, date: day(monday(12)) }, select: { id: true } });
    await drafts.switchMode('DRAFT', s.admin);
    const { view } = await run(s, monday(10));
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    assert.equal((await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id }, select: { masterLessonId: true } })).masterLessonId, matteLesson);
  });

  await check('(gr-q) en delad posts förläggningar följer läraren, och Ångra allt ger tillbaka dem', async () => {
    const s = await school('delad');
    const post = await s.post('7A', 'matte', s.A, { lessonsPerWeek: 3 });
    await owner.teachingRequirement.update({ where: { id: post }, data: { shares: { create: [{ teacherId: s.C, lessons: 1, minutes: 60 }] } } as never });
    await placement(s, post, 1, '08:00', s.A);
    await placement(s, post, 3, '08:00', s.C);
    await placement(s, post, 4, '08:00', s.A); // no lesson laid from it
    await laid(s, s.A, 1);
    await laid(s, s.C, 3);
    await layOut(s);
    const before = await placements(post);
    const { view, runId } = await run(s, monday(10));
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    assert.equal((await placements(post)).find((row) => row.day === 4)?.teacherId, s.B);
    const undone = await undo(s, runId);
    assert.equal(undone.status, 'UNDONE', `${undone.status} ${undone.errorCode}`);
    assert.equal(undone.leftCount, 0, JSON.stringify(undone.left));
    assert.deepEqual(await placements(post), before);
  });

  await check('(gr-z) en förlagd lektion som lämnas för att efterträdaren är upptagen: Pröva och körningen säger att Generera nekas', async () => {
    const s = await school('nekas');
    const post = await s.post('7A', 'matte', s.A);
    await s.post('7B', 'NO', s.B);
    await placement(s, post, 1, '08:00');
    await laid(s, s.A, 1);
    await s.lesson('7B', 'NO', s.B, 1, '08:00', { roomId: s.rooms[1] });
    await layOut(s);
    const { view, preview: asked } = await run(s, monday(10));
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    assert.deepEqual(asked.notes.find((note) => note.code === 'PLACED_LESSON_REFUSES_GENERATE')?.params, { count: 1 });
    assert.deepEqual(view.left.filter((entry) => entry.kind === 'LESSON_LEFT').map((entry) => entry.generateRefused), [true]);
    assert.equal((await placements(post)).length, 1);
  });

  for (const [whose, grade] of [['syskonets', 8], ['den som slutars', 7]] as const) {
    await check(`(gr-aa) ett förlagt blockkort där ${whose} årskurs börjar senare: Generera nekar inte skolan efter körningen, och Ångra allt ger tillbaka det`, async () => {
      const { s } = await placedCard('forlagtkort', false);
      await owner.schoolBreak.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: 'prao', startDate: day(monday(0)), endDate: day(plusDays(monday(0), 4)), minGradeLevel: grade, maxGradeLevel: grade } });
      const before = await owned(s);
      assert.equal(await refusesTheSchool(s), null, 'redan före körningen');
      const { view, runId } = await run(s, monday(1));
      assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
      assert.equal(await refusesTheSchool(s), null, `efter körningen: ${(await owned(s)).join(', ')}`);
      const undone = await undo(s, runId);
      assert.equal(undone.status, 'UNDONE', `${undone.status} ${undone.errorCode}`);
      assert.deepEqual([undone.leftCount, await owned(s)], [0, before], JSON.stringify(undone.left));
    });
  }

  for (const [label, lov] of [['', false], [' och syskonets årskurs börjar senare', true]] as const) {
    await check(`(gr-ab) kortets förläggning går inte att lägga tillbaka${label}: hela kortet förblir skolans`, async () => {
      const { s, block } = await placedCard('hallen', lov);
      const { view, runId } = await run(s, monday(1));
      assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
      await owner.teachingBlockPlacement.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, blockId: block, dayOfWeek: 4, startTime: time('13:00'), minutes: 60, recurrence: 'ALL_WEEKS' } });
      const undone = await undo(s, runId);
      assert.equal(undone.status, 'UNDONE', `${undone.status} ${undone.errorCode}`);
      assert.ok(undone.left.some((entry) => entry.reason === 'PLACEMENT_KEPT_AWAY'), JSON.stringify(undone.left));
      assert.deepEqual([...new Set(await owned(s))], ['skolans']);
    });
  }

  await check('(gr-ac) en sal ändrad för hand på ett av kortets syskon efter körningen: Ångra allt lämnar hela kortet skolans', async () => {
    const s = await card('syskonsal', 7, false);
    const { view, runId } = await run(s, YEAR_START);
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    await owner.masterLesson.updateMany({ where: { academicYearId: s.yearId, teacherId: s.B }, data: { roomId: s.rooms[5] } });
    const undone = await undo(s, runId);
    assert.equal(undone.status, 'UNDONE', `${undone.status} ${undone.errorCode}`);
    assert.equal(await refusesTheSchool(s), null, (await owned(s)).join(', '));
  });

  await check('(gr-ad) veckorna ändrade för hand efter körningen: Ångra allt ger inte lektionen tillbaka till motorn', async () => {
    const { s, matteLesson } = await two('veckor');
    const { view, runId } = await run(s, YEAR_START);
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    await owner.masterLesson.update({ where: { id: matteLesson }, data: { recurrence: 'ODD_WEEKS' } });
    const undone = await undo(s, runId);
    assert.equal(undone.status, 'UNDONE', `${undone.status} ${undone.errorCode}`);
    assert.deepEqual(await lessonOf(matteLesson), { teacherId: s.A, isGenerated: false });
  });

  await check('(gr-ae) läsåret kopieras inte medan körningen går, och går att kopiera när den är klar', async () => {
    const { s } = await two('arsskifte');
    const next = { name: `${s.slug} nästa`, startDate: '2097-08-12', endDate: '2098-06-10', graduatingGradeLevel: 9 };
    const copy = async () => {
      const { planHash } = await rollover.previewRollover(s.yearId, next, s.admin);
      await rollover.executeRollover(s.yearId, { ...next, planHash }, s.admin);
    };
    let answer = '';
    setHook(async (index) => {
      if (index === 1) answer = await attempt(copy);
    });
    await run(s, monday(12));
    assert.equal(answer, 'TEACHER_HANDOVER_ACTIVE');
    await copy();
    assert.equal(await owner.academicYear.count({ where: { predecessorId: s.yearId } }), 1);
  });

  await check('(gr-ag) terminsdelningen nekas medan körningen går', async () => {
    const { s, matte } = await two('delning');
    const slojd = await s.subject('slöjd');
    let answer = '';
    setHook(async (index) => {
      if (index === 1) answer = await attempt(() => new TermHalvesService(api).split(matte, { subjects: [{ subjectId: slojd }], springStartDate: '2097-01-14' } as never, s.admin));
    });
    await run(s, monday(12));
    assert.equal(answer, 'TEACHER_HANDOVER_ACTIVE');
  });

  await check('(gr-ah) Direkt, publicering, Ångra allt: en dag som medläraren redan hade tagit över får inte tillbaka den som slutar', async () => {
    const s = await school('beslutaddag');
    await s.post('7A', 'matte', s.A, { coTeacherId: s.B });
    await s.lesson('7A', 'matte', s.A, 1, '08:00', { coTeacherId: s.B, roomId: s.rooms[0] });
    await layOut(s);
    const row = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, date: day(monday(10)) } });
    const absence = await owner.teacherAbsence.create({ data: { schoolId: s.schoolId, userId: s.A, startsAt: day(monday(10)), endsAt: new Date(`${monday(10)}T23:00:00Z`) } });
    const live = { notifyMasterTimetableChanged: () => undefined, notifyLessonChanged: async () => undefined, notifyBoardChanged: () => undefined, notifyCalendarChanged: () => undefined } as unknown as RealtimeService;
    await new CoverService(api, live, notifications, new CalendarLessonsService(api, live, notifications)).decide(row.id, { absenceId: absence.id, kind: 'CO_TEACHER', expected: 'OPEN' } as never, s.admin);
    assert.deepEqual(await onTheRow(row.id, s), ['ASSISTANT:B']);
    const { runId } = await run(s, monday(1));
    await publications.legacyPublish({ academicYearId: s.yearId, fromDate: monday(2) }, s.admin);
    await reach.acknowledge(s.admin);
    assert.equal((await undo(s, runId)).status, 'UNDONE');
    assert.deepEqual(await onTheRow(row.id, s), ['ASSISTANT:B'], 'den frånvarande står på passet igen');
  });

  await check('(gr-ai) Ta in nekas medan körningen går: två lärares lektioner skulle kunna läggas på samma tid, och det senare steget fick lämna den ena', async () => {
    const s = await school('taIn');
    await s.post('7A', 'matte', s.A, { lessonsPerWeek: 2 });
    await s.post('7B', 'NO', s.A, { lessonsPerWeek: 2 });
    await s.lesson('7A', 'matte', s.A, 1, '08:00', { roomId: s.rooms[0], isGenerated: true });
    await s.lesson('7B', 'NO', s.A, 2, '08:00', { roomId: s.rooms[1], isGenerated: true });
    await layOut(s);
    const fill = new BoardFillService(api, new BoardTrayService(api, masters), masters, new PossibleTimesService(api, masters), versions);
    const propose = () => fill.propose({ academicYearId: s.yearId, scope: 'SCHOOL' } as never, s.admin);
    const take = (proposal: Awaited<ReturnType<typeof propose>>) =>
      fill.apply({ academicYearId: s.yearId, basis: proposal.basis, items: proposal.placed.map((entry) => ({ key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: `${String(Math.floor(entry.startMinutes / 60)).padStart(2, '0')}:${String(entry.startMinutes % 60).padStart(2, '0')}`, roomId: entry.roomId })) } as never, s.admin);
    const before = await propose();
    assert.equal(before.placed.length, 2, 'två brickor att ta in');
    let between: string[] = [];
    setHook(async (index) => {
      if (index === 1) between = [await attempt(() => take(before)), await attempt(async () => take(await propose()))];
    });
    const { view } = await run(s, monday(12));
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    assert.deepEqual(between, ['TEACHER_HANDOVER_ACTIVE', 'TEACHER_HANDOVER_ACTIVE']);
    // När körningen är klar är förslaget från före den för gammalt, och ett nytt läggs på efterträdaren.
    assert.equal(await attempt(() => take(before)), 'BOARD_FILL_STALE');
    await take(await propose());
    const laid = await owner.masterLesson.findMany({ where: { academicYearId: s.yearId, startDate: null, endDate: null }, select: { teacherId: true } });
    assert.deepEqual(laid.map((lesson) => lesson.teacherId), [s.B, s.B]);
  });

  await check('(gr-aj) ett blockkort ur en förläggning med salar där en årskurs har lov före datumet: Generera frågar efter körningen, och Ångra allt ger kortet tillbaka', async () => {
    const s = await school('forlagdasalar');
    await s.group('X', 8);
    await owner.schoolBreak.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: 'prao', startDate: day(monday(0)), endDate: day(plusDays(monday(0), 4)), minGradeLevel: 8, maxGradeLevel: 8 } });
    const block = (await owner.teachingBlock.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${s.slug} språk` } })).id;
    const spanska = await s.post('7A', 'spanska', s.A, { blockId: block });
    const tyska = await s.post('X', 'tyska', s.C, { blockId: block });
    const placement = (await owner.teachingBlockPlacement.create({ data: { schoolId: s.schoolId, blockId: block, academicYearId: s.yearId, dayOfWeek: 4, startTime: time('13:00'), minutes: 60, recurrence: 'ALL_WEEKS' } })).id;
    await owner.teachingBlockPlacementRoom.createMany({ data: [{ schoolId: s.schoolId, placementId: placement, requirementId: spanska, roomId: s.rooms[0]! }, { schoolId: s.schoolId, placementId: placement, requirementId: tyska, roomId: s.rooms[1]! }] });
    const written = { isGenerated: true, isLocked: true, fromPlacement: true };
    await s.lesson('7A', 'spanska', s.A, 4, '13:00', { roomId: s.rooms[0], ...written });
    await s.lesson('X', 'tyska', s.C, 4, '13:00', { roomId: s.rooms[1], ...written });
    await layOut(s);
    assert.equal((await generate(s)).asked, 2);
    const { view, runId } = await run(s, monday(1));
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    const answer = (await generate(s)).detail as { status?: string; conflicts?: { summary?: string } } | undefined;
    assert.notEqual(answer?.status, 'INFEASIBLE', `Generera nekar: ${answer?.conflicts?.summary}`);
    const undone = await undo(s, runId);
    assert.equal(undone.status, 'UNDONE');
    assert.equal(undone.leftCount, 0, JSON.stringify(undone.left));
    assert.equal((await generate(s)).asked, 2);
  });

  await check('(gr-ak) en dag som före körningen satts på efterträdaren för hand står kvar efter Ångra allt, när inget har publicerats sedan dess', async () => {
    const s = await school('handforut');
    await s.post('7A', 'matte', s.A);
    await s.lesson('7A', 'matte', s.A, 1, '08:00', { roomId: s.rooms[0] });
    await layOut(s);
    const row = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, date: day(monday(10)) } });
    await owner.calendarLessonTeacher.updateMany({ where: { calendarLessonId: row.id }, data: { teacherId: s.B } });
    const { runId } = await run(s, monday(1));
    assert.equal((await undo(s, runId)).status, 'UNDONE');
    assert.deepEqual(await onTheRow(row.id, s), ['LEAD:B']);
  });

  await check('(gr-al) en lektion flyttad för hand efter körningen: Ångra allt ger läraren tillbaka men inte lektionen till motorn', async () => {
    const { s, matteLesson } = await two('flyttad');
    const { view, runId } = await run(s, YEAR_START);
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    await owner.masterLesson.update({ where: { id: matteLesson }, data: { dayOfWeek: 3 } });
    const undone = await undo(s, runId);
    assert.equal(undone.status, 'UNDONE', `${undone.status} ${undone.errorCode}`);
    assert.deepEqual(await lessonOf(matteLesson), { teacherId: s.A, isGenerated: false });
  });

  await check('(gr-am) en påfyllning efter körningen är ingen publicering: en dag satt för hand står kvar efter Ångra allt', async () => {
    const s = await school('pafylld');
    await s.post('7A', 'matte', s.A);
    await s.lesson('7A', 'matte', s.A, 1, '08:00', { roomId: s.rooms[0] });
    await layOut(s);
    const row = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, date: day(monday(10)) } });
    await owner.calendarLessonTeacher.updateMany({ where: { calendarLessonId: row.id }, data: { teacherId: s.B } });
    const { runId } = await run(s, monday(1));
    await owner.timetablePublication.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, kind: 'REFILL', outcome: 'PUBLISHED', publishMode: 'DRAFT', validFrom: day(monday(1)), validTo: day(monday(20)) } });
    assert.equal((await undo(s, runId)).status, 'UNDONE');
    assert.deepEqual(await onTheRow(row.id, s), ['LEAD:B']);
  });

  await check('(gr-an) en låst lektion som Generera lade förblir motorns, med låset, när den går över hel', async () => {
    const { s, matteLesson } = await two('lastmotor');
    await owner.masterLesson.update({ where: { id: matteLesson }, data: { isLocked: true } });
    const { view } = await run(s, YEAR_START);
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    assert.deepEqual(await owner.masterLesson.findUniqueOrThrow({ where: { id: matteLesson }, select: { teacherId: true, isGenerated: true, isLocked: true } }), { teacherId: s.B, isGenerated: true, isLocked: true });
  });

  await check('(gr-ao) en lektion låst för hand efter körningen: Ångra allt ger läraren tillbaka men inte lektionen till motorn', async () => {
    const { s, matteLesson } = await two('lastefter');
    const { view, runId } = await run(s, YEAR_START);
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    await owner.masterLesson.update({ where: { id: matteLesson }, data: { isLocked: true } });
    const undone = await undo(s, runId);
    assert.equal(undone.status, 'UNDONE', `${undone.status} ${undone.errorCode}`);
    assert.deepEqual(await lessonOf(matteLesson), { teacherId: s.A, isGenerated: false });
  });

  await check('(gr-ap) en rad som körningen skrev och som sedan ändrats för hand står kvar efter Ångra allt, också när läsåret publicerats sedan dess', async () => {
    const s = await school('skrivenrad');
    await s.post('7A', 'matte', s.A);
    await s.lesson('7A', 'matte', s.A, 1, '08:00', { roomId: s.rooms[0] });
    await layOut(s);
    const { view, runId } = await run(s, monday(1));
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    const row = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, date: day(monday(10)) } });
    await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, teacherId: s.A, role: 'ASSISTANT' } });
    await owner.timetablePublication.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, kind: 'PUBLISH', outcome: 'PUBLISHED', publishMode: 'DIRECT', validFrom: day(monday(1)), validTo: day(monday(20)) } });
    assert.equal((await undo(s, runId)).status, 'UNDONE');
    assert.deepEqual(await onTheRow(row.id, s), ['ASSISTANT:A', 'LEAD:B']);
  });

  await check('(gr-r) en förare som har tappat körningen skriver inget i den som en annan har tagit över', async () => {
    const { s } = await two('forare');
    const second = new TeacherHandoverJobService(api, handovers, masters, splits, versions, notifications, new TeacherHandoverSweep(api));
    const inner = second as unknown as { step: (...args: unknown[]) => Promise<void> };
    const secondStep = inner.step.bind(second);
    let doneWhenReleased: number | undefined;
    inner.step = async (...args) => {
      // The new driver holds its hand until the old one has given up or gone on to the end.
      while (jobs.running.length > 0) await new Promise((wait) => setTimeout(wait, 20));
      doneWhenReleased ??= (await jobs.latest(s.yearId, s.admin)).run!.done;
      await secondStep(...args);
    };
    let taken = false;
    setHook(async (index, id) => {
      if (index !== 1 || taken) return;
      taken = true;
      await owner.teacherHandover.update({ where: { id }, data: { leaseUntil: new Date(Date.now() - 1000), heartbeatAt: new Date(Date.now() - 600_000) } });
      await new TeacherHandoverSweep(api).sweep();
      await second.continueRun(id, s.admin);
    });
    await run(s, monday(10));
    while (second.running.length > 0) await new Promise((wait) => setTimeout(wait, 20));
    assert.equal(doneWhenReleased, 1, 'den gamla skrev in i den övertagna körningen');
    assert.equal((await jobs.latest(s.yearId, s.admin)).run!.status, 'DONE');
  });

  await check('(gr-s) ett blockkort skrivs med lika många satser hur många lektioner det än har, framåt och bakåt', async () => {
    // The same three hours of the leaving teacher's in both: what differs is how many other posts share the card.
    const small = await statementsOf(await bigCard('litet', 2, 3));
    const large = await statementsOf(await bigCard('stort', 12, 3));
    assert.deepEqual([small.rows, large.rows], [6, 36], 'ångringen lade inte tillbaka korten');
    // Ten is room for a heartbeat of the lease in one of them; a statement for each lesson would be hundreds.
    assert.ok(Math.abs(large.step - small.step) <= 10, `steget: ${small.step} satser för 6 lektioner och ${large.step} för 36`);
    assert.ok(Math.abs(large.undo - small.undo) <= 10, `ångringen: ${small.undo} satser för 6 lektioner och ${large.undo} för 36`);
  });

  await check('(gr-t) i Utkast byts den som slutar på en rad med en kollegas vikarie, utan besked till familjerna', async () => {
    const s = await school('utkastvik');
    await s.post('7A', 'matte', s.C, { coTeacherId: s.A });
    await s.lesson('7A', 'matte', s.C, 1, '08:00', { coTeacherId: s.A, roomId: s.rooms[0] });
    await layOut(s);
    const row = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, date: { gte: day(monday(12)) } }, select: { id: true }, orderBy: { date: 'asc' } });
    await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: row.id, role: 'LEAD' } });
    await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, teacherId: s.D, role: 'SUBSTITUTE' } });
    await drafts.switchMode('DRAFT', s.admin);
    await owner.notification.deleteMany({ where: { schoolId: s.schoolId } });
    const { view, runId } = await run(s, monday(10));
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    assert.deepEqual(await onTheRow(row.id, s), ['ASSISTANT:B', 'SUBSTITUTE:D']);
    assert.equal(await toldFamilies(s.pupils[0]!), 0, 'familjen fick besked före publiceringen');
    assert.equal((await undo(s, runId)).status, 'UNDONE');
    assert.deepEqual(await onTheRow(row.id, s), ['ASSISTANT:A', 'SUBSTITUTE:D']);
    assert.equal(await toldFamilies(s.pupils[0]!), 0, 'familjen fick besked om ångringen i Utkast');
  });

  await check('(gr-y) Utkast, publicering, Direkt: Ångra allt ger de publicerade passen tillbaka, men inte ett hållet pass och inte ett som fått en annan för dagen', async () => {
    const { s, matteLesson, noLesson } = await two('lagesbyte');
    const rows = () => owner.calendarLesson.findMany({ where: { masterLessonId: { in: [matteLesson, noLesson] }, date: { gte: day(monday(10)) } }, select: { id: true, masterLessonId: true }, orderBy: [{ date: 'asc' }, { startsAt: 'asc' }] });
    const [dayRow, heldRow] = (await rows()).filter((row) => row.masterLessonId === matteLesson).slice(3, 5).map((row) => row.id);
    await owner.calendarLessonTeacher.updateMany({ where: { calendarLessonId: dayRow!, role: 'LEAD' }, data: { teacherId: s.C } });
    await drafts.switchMode('DRAFT', s.admin);
    const { view, runId } = await run(s, monday(10));
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
    assert.deepEqual(await onTheRow(heldRow!, s), ['LEAD:B'], 'publiceringen gav inte efterträdaren passet');
    await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: heldRow!, studentId: s.pupils[0]!, status: 'PRESENT' } });
    await drafts.switchMode('DIRECT', s.admin);
    await reach.acknowledge(s.admin);
    await owner.notification.deleteMany({ where: { schoolId: s.schoolId } });
    assert.equal((await undo(s, runId)).status, 'UNDONE');
    const after = await Promise.all((await rows()).map(async (row) => ({ id: row.id, teachers: (await onTheRow(row.id, s)).join() })));
    assert.ok(after.length > 20);
    for (const row of after) assert.equal(row.teachers, row.id === dayRow ? 'LEAD:C' : row.id === heldRow ? 'LEAD:B' : 'LEAD:A', row.id === dayRow ? 'dagens lärare' : row.id === heldRow ? 'det hållna passet' : 'ett publicerat pass har kvar efterträdaren');
    for (const pupil of s.pupils) assert.equal(await toldFamilies(pupil), 1, 'familjen fick inte ett besked');
  });

  await check('(gr-u) posten läses under sitt lås: ett byte som någon annan håller på att skriva väntas in och står kvar', async () => {
    const { s, no, noLesson } = await two('postlas');
    const { body } = await preview(s, monday(10));
    const other = holding((tx) => tx.teachingRequirement.update({ where: { id: no }, data: { teacherId: s.C } }));
    await other.ready;
    const started = jobs.start(body, s.admin);
    try {
      await waitsForALock(started);
    } finally {
      await other.commit();
    }
    await started;
    await settled(s);
    assert.equal((await postOf(no)).teacherId, s.C, 'jobbet skrev över bytet');
    assert.equal((await lessonOf(noLesson)).teacherId, s.A);
  });

  await check('(gr-v) steget väntar på efterträdarens tjänst innan det prövar den', async () => {
    const { s } = await two('tjanstlas');
    await owner.teacherEmployment.create({ data: { schoolId: s.schoolId, userId: s.B, academicYearId: s.yearId, employmentPercent: 100 } });
    const { body } = await preview(s, monday(10));
    const other = holding((tx) => tx.$queryRaw`SELECT "id" FROM "TeacherEmployments" WHERE "userId" = ${s.B}::uuid FOR UPDATE`);
    await other.ready;
    const started = jobs.start(body, s.admin);
    try {
      await waitsForALock(started);
    } finally {
      await other.commit();
    }
    await started;
    assert.equal((await settled(s)).status, 'DONE');
  });

  await check('(gr-w) bara familjerna vars pass bytte lärare får besked, en gång för körningen och en för ångringen', async () => {
    const { s } = await two('familj');
    // Every row of 7B's from the date has attendance, so none of them changes hands.
    const held = await owner.calendarLesson.findMany({ where: { schoolId: s.schoolId, studentGroupId: s.groups['7B'], date: { gte: day(monday(10)) } }, select: { id: true } });
    await owner.attendanceRecord.createMany({ data: held.map((row) => ({ schoolId: s.schoolId, calendarLessonId: row.id, studentId: s.pupils[1]!, status: 'PRESENT' as const })) });
    await owner.notification.deleteMany({ where: { schoolId: s.schoolId } });
    const { view, runId } = await run(s, monday(10));
    assert.equal(view.status, 'DONE', `${view.status} ${view.errorCode}`);
    assert.deepEqual([await toldFamilies(s.pupils[0]!), await toldFamilies(s.pupils[1]!)], [1, 0]);
    assert.equal((await undo(s, runId)).status, 'UNDONE');
    assert.deepEqual([await toldFamilies(s.pupils[0]!), await toldFamilies(s.pupils[1]!)], [2, 0]);
  });

  for (const how of ['avbröts av en omstart', 'sveptes bort'] as const) {
    await check(`(gr-x) lärarna får veta av en körning som ${how}, när lånet har gått ut, och igen om den fortsätts`, async () => {
      const { s } = await two('besked');
      await owner.notification.deleteMany({ where: { schoolId: s.schoolId } });
      const sweeper = new TeacherHandoverSweep(api);
      const told = async () => {
        const rows = await owner.notification.findMany({ where: { userId: { in: [s.A, s.B] }, type: 'SCHEDULE_CHANGED' }, select: { meta: true } });
        return rows.map((row) => (row.meta as { subjectName: string }).subjectName.replace(`${s.slug} `, '')).sort();
      };
      const expire = (id: string) => owner.teacherHandover.update({ where: { id }, data: { leaseUntil: new Date(Date.now() - 1000), heartbeatAt: new Date(Date.now() - 600_000) } });
      // A process of its own, which the first case shuts down.
      const leaving = new TeacherHandoverJobService(api, handovers, masters, splits, versions, notifications, sweeper);
      const inner = leaving as unknown as { step: (...args: unknown[]) => Promise<void> };
      const step = inner.step.bind(leaving);
      let runId = '';
      // A shutdown empties `running` at once, while the step under it is still ending and holds the run's row, which the door skips: the steps are waited for themselves.
      const steps: Promise<unknown>[] = [];
      const hooked = async (...args: unknown[]) => {
        const [flight, index] = args as [{ run: { runId: string } }, number];
        if (index === 1) {
          runId = flight.run.runId;
          if (how === 'sveptes bort') {
            await expire(runId);
            await sweeper.sweep();
          } else {
            await leaving.onModuleDestroy();
          }
        }
        await step(...args);
      };
      inner.step = (...args) => {
        const call = hooked(...args);
        steps.push(call);
        return call;
      };
      const { body } = await preview(s, monday(10));
      await leaving.start(body, s.admin);
      while (!runId || leaving.running.length > 0) await new Promise((wait) => setTimeout(wait, 20));
      await Promise.allSettled(steps);
      const { run: failed } = await jobs.latest(s.yearId, s.admin);
      assert.equal(failed!.status, 'FAILED');
      assert.equal(failed!.errorCode, how === 'sveptes bort' ? 'TEACHER_HANDOVER_ABANDONED' : 'TEACHER_HANDOVER_INTERRUPTED');
      assert.deepEqual(await told(), [], 'sagt före lånets utgång');
      if (how === 'avbröts av en omstart') {
        await sweeper.tell();
        assert.deepEqual(await told(), [], 'sagt medan lånet löper');
        await expire(runId);
      }
      await sweeper.tell();
      // Both teachers, and only what the first step wrote: one of the two subjects, the same for both.
      const first = await told();
      assert.equal(first.length, 2, first.join());
      assert.ok(first[0] === first[1] && !first[0]!.includes(','), first.join(' | '));
      await sweeper.tell();
      assert.equal((await told()).length, 2, 'sagt två gånger');
      await jobs.continueRun(runId, s.admin);
      assert.equal((await settled(s)).status, 'DONE');
      assert.equal((await told()).length, 4, `resten sades inte: ${(await told()).join()}`);
    });
  }

  await cleanSchools();
  await done();
  if (failures > 0) process.exit(1);
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
