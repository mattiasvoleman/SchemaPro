/**
 * Hela skolans data against a real database, as the API role under RLS,
 * through the real services (round 9, K5).
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-school-export.ts
 *
 * The jest specs cover the rules with the database faked; this is what they
 * cannot see: row security on every read the build makes, the unique key that
 * allows one order in hand, the job's lease, the pieces stored and read back,
 * the läslogg row a fetch writes, and a zip the system's unzip accepts.
 *
 * TWO SCHOOLS. A and B are built here, each with its own people, groups,
 * lessons, attendance, absence, leave and notices, and B has the same e-mail
 * address as one of A's. An export ordered at A is built, fetched and read:
 *
 *   (k-a)  it holds A's rows and not one of B's: every id and every address
 *          of B is searched for in every file of the archive, and every row
 *          of every table of B is counted against A's file;
 *   (k-b)  the archive is a zip the system's unzip accepts, the manifest's
 *          SHA-256 of each file is the file's, and the stored pieces are the
 *          file the row says;
 *   (k-c)  a marked person (skyddad identitet) is in no file, nor any row
 *          about them, and a protected recorder is a blank cell, counted;
 *   (k-d)  who may order: rektor and a full administrator; a schemaläggare,
 *          the expedition and a läsare are refused by the gateway, and their
 *          own insert is refused by the row-level security;
 *   (k-e)  one order in hand per school, and no fourth in a day;
 *   (k-f)  the fetch is recorded in the läslogg before the first byte, per
 *          kind, and is time-limited: past its expiry the pieces cannot be
 *          read, the job deletes them, and the order says EXPIRED;
 *   (k-g)  an order whose person has been demoted since is FAILED, and an
 *          export withdrawn while it runs stops writing;
 *   (k-h)  a RUNNING export whose heartbeat is stale is taken over and
 *          built again from nothing;
 *   (k-i)  a registerutdrag of a pupil with their guardian is the same files for two persons: the
 *          pupil's rows and the guardian's and no other pupil's, none of B's, a protected related
 *          person held out and counted, a protected person's own extract with no one else, a
 *          teacher's with the post and the lessons, and each recorded in the läslogg;
 *   (k-j)  who may ask for one: the same two profiles, and not across schools;
 *   (k-l)  a protected person's extract names nobody else: the id and the address of every
 *          other user of the school is searched for in every file, with and without the
 *          guardians asked for, for a protected pupil and a protected teacher;
 *   (k-m)  a teacher who decided a pupil's leave gets the decision, not the pupil's id, address
 *          or reason, nor the guardian's; a guardian alone, the same for the child; a teacher who
 *          marked pupils found in a drill gets the act in the crisis tables and not the pupils, nor
 *          a note that names one, a teacher who ticked a pupil's instruction and a mentor who wrote
 *          down what a guardian decided get the act in the Checklistor tables and not the pupil, the
 *          note, the answer or the guardian's name, and no file of the extract holds any pupil or
 *          guardian (the pupil's own extract holds both whole);
 *   (k-n)  free text that names a protected person, by id or full name, is empty in the
 *          school's file and in another person's extract, and counted;
 *   (k-o)  the history that keeps a person without a key to Users (a guardian link that was
 *          cut, who set a mark) is in the extract, and the catalogue holds no person column
 *          without a key that the extract has not decided;
 *   (k-v)  a publication's stored checks name a colleague for the limits of their post: the extract of the
 *          administrator who published holds the publication and no file holds the colleague's name, id or address;
 *   (k-r)  a teacher named only in the json of a Generera run is in her extract with her own entries of it and a
 *          colleague's note about a limit on teaching in a row is not;
 *   (k-s)  a rektor who assessed teachers and an administrator who changed their posts get the act in their extract
 *          (which row, who decided, when) and not the colleague, the level, the exception, the day, the note or the
 *          post before and after; the colleague's own extract has the row whole, and the rektor who assessed
 *          themself keeps their own (g409-L-5, K7);
 *   (k-t)  an expedition clerk who registered teachers' absences, took one back and decided cover for them gets the act in
 *          their extract (who registered, who took back, when; the lesson, the decision, the substitute) and not the
 *          teacher, the period, the category, the absence, the lesson's note or the pass; a teacher who reported or took
 *          back their own absence is empty in that column of the clerk's row too; the absent teacher's own extract has
 *          every row whole, and a substitute's has the cover without the teacher (K7b);
 *   (k-p)  a lesson held by someone who is neither teacher nor administrator by role is in the
 *          grundschema with the holder named, and with a protected holder it is without them in
 *          every file of the school's export, said in the README, the manifest and the order.
 *
 * Cleans up after itself: the two schools (everything in them goes with them).
 * The läslogg rows a fetch leaves are append-only and go with their school.
 */
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { recordRead } from '../../src/access-log/access-log';
import { CalendarService } from '../../src/calendar/calendar.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { FamilyReadsService } from '../../src/family/family-reads.service';
import type { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { PublicationsService } from '../../src/publication/publications.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';
import { ScheduleExchangeService } from '../../src/schedule-exchange/exchange.service';
import { SchoolExportJob } from '../../src/school-export/school-export.job';
import { SubjectAccessService } from '../../src/school-export/subject-access.service';
import { NAMED_IN_JSON, NOT_A_USER, SUBJECT_ACCESS, WITHOUT_KEY, WITHOUT_SCHOOL_COLUMN, tableFiles } from '../../src/school-export/person-tables';
import { MAX_ORDERS_PER_DAY, SchoolExportService } from '../../src/school-export/school-export.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';

type Owner = PrismaClient;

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

const time = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00.000Z`);

interface Built {
  schoolId: string;
  slug: string;
  yearId: string;
  admins: Record<'FULL' | 'REKTOR' | 'SCHEMALAGGARE' | 'EXPEDITION' | 'LASARE', AuthenticatedUser>;
  teacher: string;
  students: Array<{ id: string; email: string }>;
  guardians: Array<{ id: string; email: string }>;
  /** Every id and address a file of the other school must never contain. */
  tokens: string[];
  counts: { attendance: number; absences: number; leaves: number; notices: number };
}

const PROFILES = ['FULL', 'REKTOR', 'SCHEMALAGGARE', 'EXPEDITION', 'LASARE'] as const;

/** A school with a class, people, lessons a fortnight back and the rows the export holds. */
async function makeSchool(owner: Owner, label: 'A' | 'B', tag: string, students: number): Promise<Built> {
  const slug = `k5-${label.toLowerCase()}-${tag}`;
  const school = await owner.school.create({ data: { name: `Probeskola ${label} ${tag}`, slug, timezone: 'Europe/Stockholm' } });
  const year = await owner.academicYear.create({
    data: { schoolId: school.id, name: `2026/27-${label}`, startDate: new Date('2026-08-17'), endDate: new Date('2027-06-11'), gradeNumbering: 'NIOARIG', isActive: true },
  });
  const email = (name: string) => `${name}@${slug}.example.com`;
  const person = (name: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT' | 'GUARDIAN', extra: Record<string, unknown> = {}) =>
    owner.user.create({
      data: { schoolId: school.id, authId: randomUUID(), role, firstName: name, lastName: `Efternamn${label}`, email: email(name.toLowerCase()), ...extra },
    });

  const admins = {} as Built['admins'];
  const tokens: string[] = [slug];
  for (const profile of PROFILES) {
    const row = await person(`Admin${profile}`, 'SCHOOL_ADMIN', { adminProfile: profile, hrRead: profile === 'FULL' || profile === 'REKTOR' });
    admins[profile] = { authId: row.authId, role: Role.SCHOOL_ADMIN, userId: row.id, schoolId: school.id, adminProfile: profile, hrRead: row.hrRead, channel: 'OTHER' };
    tokens.push(row.id, row.email!);
  }
  const roomType = await owner.roomType.create({ data: { schoolId: school.id, name: `Klassrum ${label}` } });
  const subject = await owner.subject.create({ data: { schoolId: school.id, name: `Matematik ${label}`, code: `MA${label}`, requiredRoomTypeId: roomType.id } });
  const group = await owner.studentGroup.create({
    data: { schoolId: school.id, academicYearId: year.id, name: `7${label}`, kind: 'CLASS', gradeLevel: 7 },
  });
  const teacher = await person('Lärare', 'TEACHER');
  await owner.teacherEmployment.create({
    data: { schoolId: school.id, userId: teacher.id, academicYearId: year.id, employmentPercent: 100, reductionPercent: 0, contractKind: 'FERIE', signature: `LA${label}` },
  });
  tokens.push(teacher.id, teacher.email!);

  const kids: Built['students'] = [];
  const guardians: Built['guardians'] = [];
  for (let i = 1; i <= students; i += 1) {
    // School B's first pupil has the SAME address as school A's: the address key is per school.
    const row = await person(`Elev${i}`, 'STUDENT', { studentGroupId: group.id });
    const guardian = await person(`Vardnadshavare${i}`, 'GUARDIAN');
    await owner.guardianStudent.create({ data: { schoolId: school.id, guardianId: guardian.id, studentId: row.id } });
    kids.push({ id: row.id, email: row.email! });
    guardians.push({ id: guardian.id, email: guardian.email! });
    tokens.push(row.id, guardian.id);
  }
  await owner.studentGroupMember.createMany({ data: kids.map((kid) => ({ schoolId: school.id, studentGroupId: group.id, studentId: kid.id })) });
  await owner.teachingRequirement.create({
    data: { schoolId: school.id, academicYearId: year.id, studentGroupId: group.id, subjectId: subject.id, teacherId: teacher.id, lessonsPerWeek: 2, minutesPerLesson: 60 },
  });

  let attendance = 0;
  const days = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'];
  const statuses = ['PRESENT', 'ABSENT', 'LATE', 'EXCUSED'] as const;
  for (const day of days) {
    const lesson = await owner.calendarLesson.create({
      data: { schoolId: school.id, subjectId: subject.id, studentGroupId: group.id, date: new Date(day), startsAt: time(day, '07:00'), endsAt: time(day, '08:00') },
    });
    tokens.push(lesson.id);
    await owner.attendanceRecord.createMany({
      data: kids.map((kid, index) => ({
        schoolId: school.id, calendarLessonId: lesson.id, studentId: kid.id, status: statuses[(index + days.indexOf(day)) % 4]!,
        recordedById: teacher.id, recordedAt: time(day, '07:05'), note: index === 0 ? `Anteckning ${label}` : null,
      })),
    });
    attendance += kids.length;
  }
  for (const [index, kid] of kids.entries()) {
    await owner.absenceReport.create({
      data: { schoolId: school.id, studentId: kid.id, reportedById: guardians[index]!.id, date: new Date('2026-10-05'), type: 'SICK', note: `Sjuk ${label}${index}` },
    });
  }
  await owner.leaveRequest.create({
    data: {
      schoolId: school.id, studentId: kids[0]!.id, requestedById: guardians[0]!.id, startDate: new Date('2026-11-02'), endDate: new Date('2026-11-03'),
      reason: `Släktbesök ${label}`, status: 'APPROVED', decidedById: admins.FULL.userId!, decidedAt: time('2026-10-20', '09:00'), decidedAs: 'ADMIN',
    },
  });
  for (const guardian of guardians) {
    await owner.notification.create({ data: { schoolId: school.id, userId: guardian.id, type: 'LEAVE_DECIDED', meta: { note: `Notis ${label}` } } });
  }
  return {
    schoolId: school.id, slug, yearId: year.id, admins, teacher: teacher.id, students: kids, guardians,
    tokens: [...tokens, ...kids.map((kid) => kid.email), ...guardians.map((g) => g.email)],
    counts: { attendance, absences: kids.length, leaves: 1, notices: guardians.length },
  };
}

/** Reads every file of a zip into memory with the system's unzip (which checks every CRC). */
function unzip(bytes: Buffer): { dir: string; files: Map<string, Buffer> } {
  const dir = mkdtempSync(join(tmpdir(), 'k5-probe-'));
  writeFileSync(join(dir, 'x.zip'), bytes);
  const test = execFileSync('unzip', ['-t', join(dir, 'x.zip')], { encoding: 'utf8' });
  assert.match(test, /No errors detected/, 'the system unzip accepts the archive');
  execFileSync('unzip', ['-o', '-q', join(dir, 'x.zip'), '-d', join(dir, 'out')]);
  const files = new Map<string, Buffer>();
  const walk = (base: string, prefix: string) => {
    for (const name of readdirSync(base)) {
      const path = join(base, name);
      if (statSync(path).isDirectory()) walk(path, `${prefix}${name}/`);
      else files.set(`${prefix}${name}`, readFileSync(path));
    }
  };
  walk(join(dir, 'out'), '');
  return { dir, files };
}

async function fetchFile(service: SchoolExportService, id: string, user: AuthenticatedUser): Promise<Buffer> {
  const opened = await service.openFile(id, user);
  const parts: Buffer[] = [];
  for await (const piece of opened.pieces()) parts.push(piece);
  const bytes = Buffer.concat(parts);
  assert.equal(bytes.length, opened.byteSize, 'the pieces add up to the length the row says');
  assert.equal(createHash('sha256').update(bytes).digest('hex'), opened.sha256, "the SHA-256 is the file's");
  return bytes;
}

async function runJobUntilIdle(job: SchoolExportJob): Promise<void> {
  for (let pass = 0; pass < 4; pass += 1) await job.tick();
}

const csvLines = (buffer: Buffer | undefined): string[] =>
  (buffer?.toString('utf8') ?? '').replace(/^﻿/, '').split('\r\n').filter((line) => line !== '');

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(requiredEnv('PROBE_OWNER_URL')) });
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  const realtime = { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
  const masterLessons = new MasterLessonsService(api, realtime, {} as NotificationsService);
  const exchange = new ScheduleExchangeService(api, realtime, masterLessons);
  const family = new FamilyReadsService(api);
  const service = new SchoolExportService(api);
  const job = new SchoolExportJob(api, family, exchange);
  const access = new SubjectAccessService(api);

  const tag = randomUUID().slice(0, 8);
  const cleanup: Array<() => Promise<void>> = [];
  try {
    const a = await makeSchool(owner, 'A', tag, 6);
    const b = await makeSchool(owner, 'B', tag, 4);
    cleanup.push(async () => void (await owner.school.deleteMany({ where: { id: { in: [a.schoolId, b.schoolId] } } })));
    // The same address in both schools: the key is per school. B's person is not A's, so A's file holds the address
    // for A's person only, and B's id for it is searched for like any other of B's tokens.
    await owner.user.update({ where: { id: b.students[0]!.id }, data: { email: a.students[0]!.email } });

    // A's pupil 2 has a protected identity; its recorder is a protected teacher in an extra lesson.
    const protectedPupil = a.students[1]!;
    await owner.personProtection.create({ data: { userId: protectedPupil.id, schoolId: a.schoolId, source: 'MANUAL' } });
    const protectedTeacher = await owner.user.create({
      data: { schoolId: a.schoolId, authId: randomUUID(), role: 'TEACHER', firstName: 'Skyddad', lastName: 'Lärare', email: `skyddad@${a.slug}.example.com` },
    });
    await owner.personProtection.create({ data: { userId: protectedTeacher.id, schoolId: a.schoolId, source: 'MANUAL' } });
    const someAttendance = await owner.attendanceRecord.findFirstOrThrow({ where: { schoolId: a.schoolId, studentId: a.students[2]!.id } });
    await owner.attendanceRecord.update({ where: { id: someAttendance.id }, data: { recordedById: protectedTeacher.id } });

    let first!: { id: string; bytes: Buffer; files: Map<string, Buffer> };

    await check('(k-a) an order by a full administrator is built into a file of A and not one row of B', async () => {
      const order = await service.order(a.admins.FULL);
      assert.equal(order.status, 'QUEUED');
      await runJobUntilIdle(job);
      const [row] = (await service.list(a.admins.FULL)).filter((o) => o.id === order.id);
      assert.equal(row!.status, 'READY', `the export is READY (was ${row!.status} ${row!.errorClass ?? ''})`);
      assert.equal(row!.fetchable, true);
      const bytes = await fetchFile(service, order.id, a.admins.FULL);
      const { dir, files } = unzip(bytes);
      cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));
      first = { id: order.id, bytes, files };
      if (process.env['PROBE_KEEP_ZIP']) writeFileSync(process.env['PROBE_KEEP_ZIP'], bytes);
      for (const [name, content] of files) {
        const text = content.toString('utf8');
        for (const token of b.tokens) assert.ok(!text.includes(token), `${name} holds B's ${token}`);
      }
      // A's rows, all of them, as the tables hold them.
      assert.equal(csvLines(files.get('data/narvaro.csv')).length - 1, a.counts.attendance - 5 /* the protected pupil's five */);
      assert.equal(csvLines(files.get('data/franvaroanmalningar.csv')).length - 1, a.counts.absences - 1);
      assert.equal(csvLines(files.get('data/ledigheter.csv')).length - 1, 1);
      assert.equal(csvLines(files.get('data/notiser.csv')).length - 1, a.counts.notices);
      for (const name of ['csv/amnen.csv', 'csv/elever.csv', 'csv/larare.csv', 'csv/klasser.csv', 'csv/salstyper.csv', 'csv/timplansposter.csv', 'README.txt', 'FORMAT.md', 'manifest.json']) {
        assert.ok(files.has(name), `the archive holds ${name}`);
      }
    });

    await check("(k-b) the manifest's SHA-256 is each file's, and the export's row says what the archive holds", async () => {
      const manifest = JSON.parse(first.files.get('manifest.json')!.toString('utf8')) as { files: Array<{ path: string; sha256: string; byte: number }> };
      for (const entry of manifest.files) {
        const content = first.files.get(entry.path);
        assert.ok(content, `${entry.path} is in the archive`);
        assert.equal(createHash('sha256').update(content).digest('hex'), entry.sha256, `${entry.path}'s SHA-256`);
        assert.equal(content.length, entry.byte, `${entry.path}'s length`);
      }
      const row = await owner.schoolExport.findUniqueOrThrow({ where: { id: first.id } });
      assert.equal(Number(row.byteSize), first.bytes.length);
      assert.equal(await owner.schoolExportChunk.count({ where: { exportId: first.id } }), row.chunkCount);
    });

    await check('(k-c) a marked person is in no file, and a protected recorder is a counted blank', async () => {
      for (const [name, content] of first.files) {
        const text = content.toString('utf8');
        assert.ok(!text.includes(protectedPupil.id) && !text.includes(protectedPupil.email), `${name} names the protected pupil`);
        assert.ok(!text.includes(protectedTeacher.id) && !text.includes(protectedTeacher.email!), `${name} names the protected teacher`);
      }
      const manifest = JSON.parse(first.files.get('manifest.json')!.toString('utf8')) as {
        heldOut: { skyddadIdentitetPersoner: number; kopplingar: number };
        files: Array<{ path: string; utelamnadeRader?: number; tommaCeller?: number }>;
      };
      assert.equal(manifest.heldOut.skyddadIdentitetPersoner, 2);
      assert.equal(manifest.heldOut.kopplingar, 1, "the protected pupil's guardian link");
      const narvaro = manifest.files.find((f) => f.path === 'data/narvaro.csv')!;
      assert.equal(narvaro.utelamnadeRader, 5);
      assert.equal(narvaro.tommaCeller, 1, 'one mark recorded by the protected teacher');
      const row = await owner.schoolExport.findUniqueOrThrow({ where: { id: first.id } });
      assert.deepEqual(row.heldOut, { people: 2, links: 1 });
    });

    await check('(k-d) a schemaläggare, the expedition and a läsare cannot order; rektor can', async () => {
      for (const profile of ['SCHEMALAGGARE', 'EXPEDITION', 'LASARE'] as const) {
        await assert.rejects(() => service.order(a.admins[profile]), /Hela skolans data hämtas/, `${profile} is refused by the service`);
        await assert.rejects(() => service.list(a.admins[profile]), /Hela skolans data hämtas/);
        // And by the row security alone, past the gateway:
        await assert.rejects(
          () => api.withRls(a.admins[profile], (tx) => tx.schoolExport.create({ data: { schoolId: a.schoolId, requestedById: a.admins[profile].userId! } })),
          `${profile}'s own insert is refused by the arms`,
        );
        const seen = await api.withRls(a.admins[profile], (tx) => tx.schoolExport.count());
        assert.equal(seen, 0, `${profile} reads no export`);
        const pieces = await api.withRls(a.admins[profile], (tx) => tx.schoolExportChunk.count());
        assert.equal(pieces, 0, `${profile} reads no piece`);
      }
      // Rektor decides: may order, and may fetch the full administrator's file.
      const bytes = await fetchFile(service, first.id, a.admins.REKTOR);
      assert.equal(bytes.length, first.bytes.length);
      // Not B's administrator: B sees none of A's.
      assert.equal((await service.list(b.admins.FULL)).length, 0, "B's administrator lists none of A's orders");
      await assert.rejects(() => service.openFile(first.id, b.admins.FULL), /finns inte/);
    });

    await check('(k-e) one order in hand per school, and no fourth in a day', async () => {
      const second = await service.order(a.admins.REKTOR);
      await assert.rejects(() => service.order(a.admins.FULL), /pågår redan/);
      await runJobUntilIdle(job);
      const third = await service.order(a.admins.FULL);
      await runJobUntilIdle(job);
      assert.ok(third.id && second.id);
      await assert.rejects(() => service.order(a.admins.FULL), (error: { status?: number }) => error.status === 429);
      assert.equal(MAX_ORDERS_PER_DAY, 3);
    });

    await check('(k-f) a fetch is recorded in the läslogg before the first byte, and the file is time-limited', async () => {
      const before = await owner.personalDataAccess.count({ where: { schoolId: a.schoolId, actorId: a.admins.REKTOR.userId! } });
      const second = (await service.list(a.admins.FULL)).find((o) => o.id !== first.id && o.fetchable)!;
      const opened = await service.openFile(second.id, a.admins.REKTOR);
      const rows = await owner.personalDataAccess.findMany({ where: { schoolId: a.schoolId, actorId: a.admins.REKTOR.userId! } });
      assert.ok(rows.length > before, 'the open itself wrote läslogg rows, before any piece was read');
      const kinds = new Set(rows.map((row) => row.kind));
      for (const kind of ['PEOPLE', 'ATTENDANCE', 'ABSENCE_REPORTS', 'LEAVE_REQUESTS', 'GUARDIANS']) assert.ok(kinds.has(kind as never), `${kind} is recorded`);
      const attendanceRow = rows.find((row) => row.kind === 'ATTENDANCE')!;
      assert.ok(!attendanceRow.subjectIds.includes(protectedPupil.id), 'a marked person is not named in the record');
      assert.ok(attendanceRow.subjectIds.includes(a.students[0]!.id), 'an unmarked pupil is');
      void opened;
      // Past its time: the pieces cannot be read, even before the job runs.
      await owner.$executeRaw`UPDATE "SchoolExports" SET "expiresAt" = clock_timestamp() - interval '1 minute' WHERE "id" = ${second.id}::uuid`;
      await assert.rejects(() => service.openFile(second.id, a.admins.FULL), /gått ut/);
      const readable = await api.withRls(a.admins.FULL, (tx) => tx.schoolExportChunk.count({ where: { exportId: second.id } }));
      assert.equal(readable, 0, 'the row security hides the pieces of an expired file');
      assert.ok((await owner.schoolExportChunk.count({ where: { exportId: second.id } })) > 0, 'still stored until the job runs');
      await job.tick();
      assert.equal(await owner.schoolExportChunk.count({ where: { exportId: second.id } }), 0, 'the job deleted the pieces');
      const row = await owner.schoolExport.findUniqueOrThrow({ where: { id: second.id } });
      assert.equal(row.status, 'EXPIRED');
      assert.equal(row.readAbout, null, 'and the list of persons');
    });

    await check('(k-g) an order by someone demoted since fails; an export withdrawn while it runs stops', async () => {
      // Make room under the day's limit without touching the others: delete the oldest finished orders as the owner.
      await owner.schoolExport.deleteMany({ where: { schoolId: a.schoolId, id: { not: first.id } } });
      const order = await service.order(a.admins.REKTOR);
      await owner.user.update({ where: { id: a.admins.REKTOR.userId! }, data: { adminProfile: 'EXPEDITION' } });
      await runJobUntilIdle(job);
      const row = await owner.schoolExport.findUniqueOrThrow({ where: { id: order.id } });
      assert.equal(row.status, 'FAILED');
      assert.equal(row.errorClass, 'RequesterGone');
      assert.equal(await owner.schoolExportChunk.count({ where: { exportId: order.id } }), 0);
      await owner.user.update({ where: { id: a.admins.REKTOR.userId! }, data: { adminProfile: 'REKTOR' } });

      // Withdrawn while running: the heartbeat finds the row gone.
      await owner.schoolExport.deleteMany({ where: { schoolId: a.schoolId, id: { not: first.id } } });
      const withdrawn = await service.order(a.admins.FULL);
      const [claim] = await owner.$queryRaw<Array<{ export_id: string; school_id: string; user_id: string; auth_id: string; admin_profile: 'FULL'; hr_read: boolean; attempt: number }>>`
        SELECT * FROM app.school_export_claim(interval '3 minutes')`;
      assert.equal(claim!.export_id, withdrawn.id);
      await service.withdraw(withdrawn.id, a.admins.FULL);
      await assert.rejects(() => job.build(claim!), /no longer this job/);
      assert.equal(await owner.schoolExportChunk.count({ where: { exportId: withdrawn.id } }), 0);
    });

    await check("(k-h) a RUNNING export whose heartbeat is stale is taken over and built again", async () => {
      await owner.schoolExport.deleteMany({ where: { schoolId: a.schoolId, id: { not: first.id } } });
      const order = await service.order(a.admins.FULL);
      const [claim] = await owner.$queryRaw<Array<{ export_id: string }>>`SELECT * FROM app.school_export_claim(interval '3 minutes')`;
      assert.equal(claim!.export_id, order.id);
      await owner.$executeRaw`SELECT app.school_export_put(${order.id}::uuid, 0, ${Buffer.from('half a file')}::bytea)`;
      // Fresh heartbeat: nobody else takes it. Stale: the next claim does, and starts from nothing.
      const [none] = await owner.$queryRaw<Array<{ export_id: string }>>`SELECT * FROM app.school_export_claim(interval '3 minutes')`;
      assert.equal(none, undefined);
      await owner.$executeRaw`UPDATE "SchoolExports" SET "heartbeatAt" = clock_timestamp() - interval '10 minutes' WHERE "id" = ${order.id}::uuid`;
      await runJobUntilIdle(job);
      const row = await owner.schoolExport.findUniqueOrThrow({ where: { id: order.id } });
      assert.equal(row.status, 'READY');
      assert.equal(row.attempts, 2);
      const bytes = await fetchFile(service, order.id, a.admins.FULL);
      assert.ok(!bytes.includes(Buffer.from('half a file')));
    });

    await check('(k-i0) every table an extract dumps exists, has a schoolId unless listed, and an administrator reads it', async () => {
      const rows = await owner.$queryRaw<Array<{ table: string; school: boolean; grant: boolean }>>`
        SELECT c.relname AS "table", bool_or(a.attname = 'schoolId') AS school,
               has_table_privilege('app_authenticated', c.oid, 'SELECT') AS "grant"
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
          JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
         WHERE c.relname = ANY(${tableFiles().map((file) => file.table)}::text[]) AND c.relkind = 'r'
         GROUP BY c.relname, c.oid`;
      const have = new Map(rows.map((row) => [row.table, row]));
      for (const file of tableFiles()) {
        const row = have.get(file.table);
        assert.ok(row, `${file.table} is a table`);
        assert.ok(row.grant, `the API role reads ${file.table}`);
        assert.equal(row.school, !WITHOUT_SCHOOL_COLUMN.has(file.table), `${file.table}'s schoolId column against WITHOUT_SCHOOL_COLUMN`);
        // The columns the dump asks for are columns.
        const columns = await owner.$queryRaw<Array<{ name: string }>>`
          SELECT attname AS name FROM pg_attribute WHERE attrelid = ${`public."${file.table}"`}::regclass AND attnum > 0 AND NOT attisdropped`;
        const names = new Set(columns.map((column) => column.name));
        for (const column of [...file.dump.columns, ...(file.dump.inside ?? [])]) assert.ok(names.has(column), `${file.table}.${column} is a column`);
        for (const [column, parent, parentColumn] of file.dump.through ?? []) {
          assert.ok(names.has(column), `${file.table}.${column} is a column`);
          const parentNames = await owner.$queryRaw<Array<{ name: string }>>`
            SELECT attname AS name FROM pg_attribute WHERE attrelid = ${`public."${parent}"`}::regclass AND attnum > 0 AND NOT attisdropped`;
          assert.ok(parentNames.some((p) => p.name === parentColumn), `${parent}.${parentColumn} is a column`);
        }
      }
    });

    await check('(k-i1) no person column without a key to Users is undecided: the catalogue against WITHOUT_KEY and the dumps', async () => {
      const found = await owner.$queryRaw<Array<{ tbl: string; col: string }>>`
        SELECT c.relname AS tbl, a.attname AS col
          FROM pg_attribute a
          JOIN pg_class c ON c.oid = a.attrelid AND c.relkind = 'r'
          JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
         WHERE a.attnum > 0 AND NOT a.attisdropped
           AND a.atttypid IN ('uuid'::regtype, '_uuid'::regtype, 'jsonb'::regtype)
           AND (a.attname ~* '(user|teacher|student|guardian|actor|author|substitute|person|mentor|owner|reviewer|assignee|creator|approver|decider|reporter|requester|recorder|writer|sender|recipient|member|holder|supervisor|principal)ids?$|by(user)?id$|teachers$'
             -- A json column says what it holds in words rather than in a suffix ("teachersWhenLeft"): one that names a kind of person anywhere in its name is asked about too.
             OR a.atttypid = 'jsonb'::regtype AND a.attname ~* '(teacher|student|guardian|substitute|mentor|assignee)')
           AND a.attname !~* 'group'
           AND NOT EXISTS (
             SELECT 1 FROM pg_constraint k
              WHERE k.conrelid = c.oid AND k.contype = 'f' AND k.confrelid = '"Users"'::regclass AND a.attnum = ANY (k.conkey))`;
      const decided = new Set<string>();
      for (const [table, decision] of Object.entries(SUBJECT_ACCESS)) {
        if ('dump' in decision) for (const column of [...decision.dump.columns, ...(decision.dump.inside ?? []), ...(decision.dump.through ?? []).map(([c]) => c)]) decided.add(`${table}.${column}`);
      }
      for (const [table, columns] of Object.entries(WITHOUT_KEY)) for (const column of columns) decided.add(`${table}.${column}`);
      const undecided = found.map((row) => `${row.tbl}.${row.col}`).filter((name) => !decided.has(name) && !(name in NOT_A_USER));
      assert.deepEqual(undecided, [], 'a person column with no key to Users that the extract has not decided (add it to WITHOUT_KEY and SUBJECT_ACCESS)');
      // And the list is no longer than the catalogue: every column named exists and still has no key.
      const present = new Set(found.map((row) => `${row.tbl}.${row.col}`));
      for (const [table, columns] of Object.entries(WITHOUT_KEY)) {
        for (const column of columns) assert.ok(present.has(`${table}.${column}`), `${table}.${column} is a person column without a key (remove it from WITHOUT_KEY if it has one now)`);
      }
      for (const name of Object.keys(NOT_A_USER)) assert.ok(present.has(name), `${name} is in the catalogue`);
      // A table that names a person only in json (g431 uppföljning 2): no person column for the scan above to find, so the list is held to the
      // catalogue the other way round: each column exists, is json, and the table has no key to Users and no person column of its own.
      for (const [table, columns] of Object.entries(NAMED_IN_JSON)) {
        const have = await owner.$queryRaw<Array<{ col: string; type: string }>>`
          SELECT a.attname AS col, format_type(a.atttypid, a.atttypmod) AS type
            FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid AND c.relkind = 'r'
           WHERE c.relname = ${table} AND a.attnum > 0 AND NOT a.attisdropped`;
        for (const column of columns) assert.equal(have.find((row) => row.col === column)?.type, 'jsonb', `${table}.${column} is a json column`);
        // Notifications keeps its recipient in a column and is written by data/notiser.csv: the rest is about the tables that are dumped by their json.
        if (table === 'Notifications') continue;
        const keys = await owner.$queryRaw<Array<{ n: number }>>`
          SELECT count(*)::int AS n FROM pg_constraint k WHERE k.conrelid = ${`"${table}"`}::regclass AND k.contype = 'f' AND k.confrelid = '"Users"'::regclass`;
        assert.equal(keys[0]!.n, 0, `${table} has no key to Users (it would be in the removal's inventory)`);
        assert.ok(!(table in WITHOUT_KEY), `${table} is listed in one place`);
      }
    });

    await check('(k-i) a registerutdrag is the same files for the person, and a protected person is held out', async () => {
      const readLines = (files: Map<string, Buffer>, name: string) => csvLines(files.get(name));
      const extract = async (who: AuthenticatedUser, personId: string, withRelated: boolean) => {
        const answer = await access.extract(who, personId, withRelated);
        const { dir, files } = unzip(Buffer.from(answer.contentBase64, 'base64'));
        cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));
        return { answer, files };
      };
      // Pupil 1 with their guardian.
      const pupil = a.students[0]!;
      const guardian = a.guardians[0]!;
      const one = await extract(a.admins.FULL, pupil.id, true);
      assert.equal(one.answer.relatedIncluded, 1);
      assert.equal(one.answer.subjectIsMarked, false);
      assert.deepEqual(readLines(one.files, 'data/personer.csv').slice(1).map((line) => line.split(';')[0]).sort(), [guardian.id, pupil.id].sort());
      assert.equal(readLines(one.files, 'data/narvaro.csv').length - 1, 5, "the pupil's five marks");
      assert.equal(readLines(one.files, 'data/kopplingar.csv').length - 1, 1);
      assert.equal(readLines(one.files, 'data/ledigheter.csv').length - 1, 1, 'the leave the guardian asked for');
      assert.equal(readLines(one.files, 'data/notiser.csv').length - 1, 1, "the guardian's notice");
      assert.ok(one.files.has('data/person/studentgroupmembers.csv'), "the pupil's membership is a table of its own");
      for (const [name, content] of one.files) {
        const text = content.toString('utf8');
        for (const token of b.tokens) assert.ok(!text.includes(token), `${name} holds B's ${token}`);
        for (const other of a.students.slice(2)) assert.ok(!text.includes(other.id), `${name} holds another pupil of A: ${other.id}`);
      }
      // Without the guardian: one person.
      const alone = await extract(a.admins.REKTOR, pupil.id, false);
      assert.equal(alone.answer.relatedIncluded, 0);
      assert.equal(readLines(alone.files, 'data/personer.csv').length - 1, 1);

      // A protected pupil's own extract: their rows, no guardian, no one else, and it says so.
      const own = await extract(a.admins.FULL, protectedPupil.id, true);
      assert.equal(own.answer.subjectIsMarked, true);
      assert.equal(own.answer.relatedIncluded, 0);
      assert.equal(readLines(own.files, 'data/personer.csv').length - 1, 1);
      assert.equal(readLines(own.files, 'data/narvaro.csv').length - 1, 5, "the protected pupil's own marks are theirs");
      assert.match(own.files.get('README.txt')!.toString('utf8'), /Personen har en markering för skyddad identitet/);
      assert.ok(own.files.has('data/person/personprotections.csv'), 'the mark itself is data about them');

      // A marked guardian is held out of the pupil's extract and counted.
      const pupil4 = a.students[3]!;
      const guardian4 = a.guardians[3]!;
      await owner.personProtection.create({ data: { userId: guardian4.id, schoolId: a.schoolId, source: 'MANUAL' } });
      cleanup.push(async () => void (await owner.personProtection.deleteMany({ where: { userId: guardian4.id } })));
      const held = await extract(a.admins.FULL, pupil4.id, true);
      assert.equal(held.answer.relatedHeldOut, 1);
      assert.equal(held.answer.relatedIncluded, 0);
      for (const [name, content] of held.files) assert.ok(!content.toString('utf8').includes(guardian4.id), `${name} names the protected guardian`);

      // A teacher's extract holds the post and the requirement.
      const teacher = await extract(a.admins.FULL, a.teacher, false);
      assert.ok(teacher.files.has('data/person/teacheremployments.csv'));
      assert.ok(teacher.files.has('data/person/teachingrequirements.csv'));
      assert.match(teacher.files.get('data/person/teacheremployments.csv')!.toString('utf8'), /employmentPercent/);
      const rowsAbout = await owner.personalDataAccess.count({ where: { schoolId: a.schoolId, actorId: a.admins.FULL.userId!, kind: 'EMPLOYMENT', subjectIds: { has: a.teacher } } });
      assert.ok(rowsAbout >= 1, "the extract of the teacher's post is recorded as a read of EMPLOYMENT about them");
    });

    // ---- the third parties of an extract (the review of #269) ------------------------------------------------------
    const extractZip = async (who: AuthenticatedUser, personId: string, withRelated: boolean) => {
      const answer = await access.extract(who, personId, withRelated);
      const { dir, files } = unzip(Buffer.from(answer.contentBase64, 'base64'));
      cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));
      const manifest = JSON.parse(files.get('manifest.json')!.toString('utf8')) as { files: Array<{ path: string; tommaCeller?: number }> };
      return { answer, files, emptied: (path: string) => manifest.files.find((file) => file.path === path)?.tommaCeller ?? 0 };
    };
    /** Every file of the archive, searched for the id and the address of each user of school A who is not `allowed`. */
    const assertNames = async (files: Map<string, Buffer>, allowed: string[], label: string) => {
      const others = await owner.user.findMany({ where: { schoolId: a.schoolId, id: { notIn: allowed } }, select: { id: true, email: true } });
      assert.ok(others.length > 10, 'there are users to look for');
      for (const [name, content] of files) {
        const text = content.toString('utf8').toLowerCase();
        for (const other of others) {
          assert.ok(!text.includes(other.id), `${label}: ${name} holds the id of ${other.id}`);
          assert.ok(!text.includes(other.email!.toLowerCase()), `${label}: ${name} holds the address ${other.email}`);
        }
      }
    };
    const lineWith = (files: Map<string, Buffer>, name: string, needle: string): string[] | undefined =>
      csvLines(files.get(name)).slice(1).map((line) => line.split(';')).find((cells) => cells.includes(needle));

    // The rows these checks are about: leaves a teacher decided, history that outlives its keys, a note that names.
    const pupilE = a.students[4]!;
    const guardianE = a.guardians[4]!;
    const pupilF = a.students[5]!;
    const guardianF = a.guardians[5]!;
    const sibling = a.students[2]!;
    const siblingGuardian = a.guardians[2]!;
    const leave = (data: Record<string, unknown>) =>
      owner.leaveRequest.create({
        data: { schoolId: a.schoolId, startDate: new Date('2026-11-09'), endDate: new Date('2026-11-10'), status: 'APPROVED', decidedAt: time('2026-10-21', '09:00'), ...data } as never,
      });
    await leave({ studentId: pupilE.id, requestedById: guardianE.id, decidedById: a.teacher, decidedAs: 'MENTOR', reason: 'Känsligt läkarbesök E4', decisionNote: 'Tala med mamma E4', contactName: 'Kontakt Farmor E4', contactPhone: '070-5550404', contactRelation: 'Farmor E4' });
    await leave({ studentId: pupilF.id, requestedById: guardianF.id, decidedById: protectedTeacher.id, decidedAs: 'MENTOR', reason: 'Orsak E5' });
    await leave({ studentId: protectedPupil.id, requestedById: a.guardians[1]!.id, decidedById: a.admins.FULL.userId!, decidedAs: 'ADMIN', reason: 'Orsak skyddad' });
    // The history of a cut guardian link is written by the database, when the link is deleted.
    const formerGuardian = await owner.user.create({
      data: { schoolId: a.schoolId, authId: randomUUID(), role: 'GUARDIAN', firstName: 'Tidigare', lastName: 'Vardnadshavare', email: `tidigare@${a.slug}.example.com` },
    });
    for (const kid of [protectedPupil, a.students[0]!]) {
      const link = await owner.guardianStudent.create({ data: { schoolId: a.schoolId, guardianId: formerGuardian.id, studentId: kid.id } });
      await owner.guardianStudent.delete({ where: { id: link.id } });
    }

    // A drill the teacher ran: the teacher marked one pupil found and the protected pupil too, and ended it with a note that names a pupil.
    const crisisGroup = await owner.studentGroup.findFirstOrThrow({ where: { schoolId: a.schoolId, academicYearId: a.yearId } });
    const alarm = await owner.crisisAlarm.create({ data: { schoolId: a.schoolId, kind: 'EVACUATION', mode: 'DRILL', startedByUserId: a.teacher } });
    const call = await owner.crisisCall.create({
      data: { schoolId: a.schoolId, alarmId: alarm.id, basis: 'NO_LESSON', groupName: crisisGroup.name, subjectName: 'Matematik', lessonStartsAt: time('2026-10-06', '07:00'), lessonEndsAt: time('2026-10-06', '08:00') },
    });
    await owner.crisisCallTeacher.create({ data: { schoolId: a.schoolId, callId: call.id, teacherId: a.teacher } });
    for (const pupil of [pupilE, protectedPupil]) {
      await owner.crisisPupil.create({ data: { schoolId: a.schoolId, alarmId: alarm.id, callId: call.id, studentId: pupil.id } });
      await owner.crisisReport.create({
        data: { id: randomUUID(), schoolId: a.schoolId, alarmId: alarm.id, callId: call.id, studentId: pupil.id, state: 'FOUND', at: new Date(), byUserId: a.teacher },
      });
    }
    await owner.crisisAlarm.update({ where: { id: alarm.id }, data: { endedAt: new Date(), endedByUserId: a.teacher, endNote: 'Övning klar, Elev5 EfternamnA kom sist' } });

    // Checklistor: the teacher ticked a pupil's instruction (and voided a tick), and as the pupil's mentor wrote down what the guardian decided and who
    // said it. Planted as the owner, which the stamps leave as given.
    const template = await owner.instructionTemplate.create({ data: { schoolId: a.schoolId, title: 'Cirkelsågen (probe)' } });
    await owner.instructionProof.create({
      data: { schoolId: a.schoolId, templateId: template.id, studentId: pupilE.id, instructedOn: new Date('2026-10-20'), instructorId: a.teacher, recordedById: a.teacher, note: 'Eleven var orolig och behövde extra stöd' },
    });
    // A proof is born unvoided whoever writes it (the stamp), so the void is a second step, as app.checklist_void_proof makes it.
    const voided = await owner.instructionProof.create({
      data: { schoolId: a.schoolId, templateId: template.id, studentId: pupilE.id, instructedOn: new Date('2026-10-21'), instructorId: a.teacher, recordedById: a.teacher },
    });
    await owner.instructionProof.update({
      where: { id: voided.id },
      data: { voidedAt: new Date('2026-10-22T08:00:00Z'), voidedById: a.teacher, voidReason: 'Fel elev, rättad av läraren' },
    });
    const consentList = await owner.consentList.create({ data: { schoolId: a.schoolId, studentGroupId: crisisGroup.id, title: 'Fotografering (probe)', body: 'Jag samtycker.', createdById: a.teacher } });
    await owner.consentEntry.create({
      data: {
        schoolId: a.schoolId, listId: consentList.id, studentId: pupilE.id, kind: 'DECLINED', givenOn: new Date('2026-10-23'), givenBy: 'pappa Bertil', note: 'Vill inte ha bild på nätet', recordedById: a.teacher,
      },
    });

    await check("(k-l) a protected person's extract names nobody else: not the guardian, the teacher, the reader or the decider", async () => {
      for (const withRelated of [true, false]) {
        const pupil = await extractZip(a.admins.FULL, protectedPupil.id, withRelated);
        await assertNames(pupil.files, [protectedPupil.id], `protected pupil, withRelated=${withRelated}`);
        // What the person is entitled to is still there, with the other party empty and counted.
        const link = lineWith(pupil.files, 'data/kopplingar.csv', protectedPupil.id)!;
        assert.ok(link, 'the link is the pupil\'s own row');
        assert.equal(link[1], '', "the guardian's id is empty");
        assert.equal(link[2], '', "the guardian's address is empty");
        assert.ok(pupil.emptied('data/kopplingar.csv') >= 1 && pupil.emptied('data/narvaro.csv') >= 1 && pupil.emptied('data/franvaroanmalningar.csv') >= 1, 'counted');
        assert.ok(pupil.emptied('data/ledigheter.csv') >= 2, 'the requester and the decider of the leave');
        assert.ok(csvLines(pupil.files.get('data/laslogg.csv')).length > 1, 'the readers are in the läslogg, unnamed');
        assert.ok(csvLines(pupil.files.get('data/laslogg.csv')).slice(1).every((line) => line.split(';')[2] === '' && line.split(';')[3] === ''), 'no reader is named');
        assert.match(pupil.files.get('README.txt')!.toString('utf8'), /ingen annan person pekas ut i det/);
      }
      const teacher = await extractZip(a.admins.FULL, protectedTeacher.id, true);
      await assertNames(teacher.files, [protectedTeacher.id], 'protected teacher');
    });

    await check("(k-m) a teacher who decided a leave gets the decision and not the pupil's id, address or reason; a guardian alone, the same for the child", async () => {
      const teacher = await extractZip(a.admins.FULL, a.teacher, false);
      const decided = lineWith(teacher.files, 'data/ledigheter.csv', a.teacher)!;
      assert.ok(decided, "the leave the teacher decided is in the teacher's extract");
      assert.equal(decided[1], '', "the pupil's id is empty");
      assert.equal(decided[2], '', "the pupil's address is empty");
      assert.equal(decided[3], '', "the guardian's id is empty");
      assert.equal(decided[7], '', 'the reason is empty');
      assert.equal(decided[12], '', "the decision's note is empty");
      assert.ok(decided[8] === 'APPROVED' && decided[13] === 'MENTOR', 'the decision itself stays');
      assert.ok(teacher.emptied('data/ledigheter.csv') >= 4);
      for (const [name, content] of teacher.files) {
        const text = content.toString('utf8');
        for (const secret of [pupilE.id, pupilE.email, guardianE.id, guardianE.email, 'Känsligt läkarbesök E4', 'Tala med mamma E4', 'Kontakt Farmor E4', '070-5550404']) assert.ok(!text.includes(secret), `${name} holds ${secret} in the teacher's extract`);
      }
      // The drill: the teacher's act is there, the pupils and their state are not, and neither is a note that names a pupil.
      const marked = teacher.files.get('data/person/crisispupils.csv');
      const reports = teacher.files.get('data/person/crisisreports.csv');
      assert.ok(marked && reports, 'the crisis tables are in the extract of the teacher who marked pupils found');
      for (const [name, file] of [['crisispupils', marked], ['crisisreports', reports]] as const) {
        const [header, ...rows] = csvLines(file).map((line) => line.split(';'));
        assert.ok(rows.length >= 2, `${name} holds the act of marking`);
        for (const row of rows) {
          assert.equal(row[header!.indexOf('studentId')], '', `${name}: the pupil is empty`);
          assert.equal(row[header!.indexOf('state')], '', `${name}: the pupil's state is empty`);
          assert.ok(row.includes(a.teacher), `${name}: the teacher's own act stays`);
        }
      }
      assert.ok(teacher.emptied('data/person/crisispupils.csv') >= 4 && teacher.emptied('data/person/crisisreports.csv') >= 4, 'counted');
      const alarmFile = teacher.files.get('data/person/crisisalarms.csv')!.toString('utf8');
      assert.ok(alarmFile.includes(a.teacher) && !alarmFile.includes('Övning klar'), 'the teacher started the drill, and the note that names a pupil is empty');
      // Checklistor: the teacher's act is there (who ticked, which template, which day, who voided), the pupil, the note and the reason are not; the same for
      // the mentor's answer (the list and the day it was written stay; the pupil, what the guardian decided, who said it and the note do not).
      const cells = (files: Map<string, Buffer>, name: string) => {
        const [header, ...rows] = csvLines(files.get(name)).map((line) => line.split(';'));
        return rows.map((row) => Object.fromEntries(header!.map((column, index) => [column, row[index] ?? ''])));
      };
      const proofRows = cells(teacher.files, 'data/person/instructionproofs.csv');
      assert.equal(proofRows.length, 2, "both ticks are the teacher's act");
      for (const row of proofRows) {
        assert.equal(row.studentId, '', 'the pupil of the tick is empty');
        assert.equal(row.note, '', "the tick's note is empty");
        assert.equal(row.voidReason, '', "the voided tick's reason is empty");
        assert.ok(row.instructorId === a.teacher && row.recordedById === a.teacher && row.templateId === template.id && row.instructedOn !== '', "the act stays: who ticked, which template, which day");
      }
      assert.ok(proofRows.some((row) => row.voidedById === a.teacher), 'and who voided');
      const answerRows = cells(teacher.files, 'data/person/consententries.csv');
      assert.equal(answerRows.length, 1);
      assert.deepEqual([answerRows[0]!.studentId, answerRows[0]!.kind, answerRows[0]!.givenOn, answerRows[0]!.givenBy, answerRows[0]!.note], ['', '', '', '', ''], "the pupil, the guardian's decision, the day, who said it and the note are empty");
      assert.ok(answerRows[0]!.recordedById === a.teacher && answerRows[0]!.listId === consentList.id && answerRows[0]!.source === 'REGISTERED', 'the act stays: who wrote, on which list');
      assert.ok(teacher.emptied('data/person/instructionproofs.csv') >= 4 && teacher.emptied('data/person/consententries.csv') >= 5, 'counted: two pupils and the note and the reason; the pupil, the decision, the day, the guardian and the note');
      for (const [name, content] of teacher.files) {
        const text = content.toString('utf8');
        for (const secret of ['Eleven var orolig', 'Fel elev, rättad', 'pappa Bertil', 'Vill inte ha bild']) assert.ok(!text.includes(secret), `${name} holds '${secret}' in the teacher's extract`);
      }
      // The pupil's own extract holds both whole, and is recorded as a read about the pupil.
      const own = await extractZip(a.admins.FULL, pupilE.id, false);
      const ownProofs = cells(own.files, 'data/person/instructionproofs.csv');
      assert.ok(ownProofs.length === 2 && ownProofs.every((row) => row.studentId === pupilE.id), "the pupil's ticks are theirs, whole");
      assert.ok(ownProofs.some((row) => row.note === 'Eleven var orolig och behövde extra stöd') && ownProofs.some((row) => row.voidReason === 'Fel elev, rättad av läraren'));
      const ownAnswer = cells(own.files, 'data/person/consententries.csv')[0]!;
      assert.deepEqual([ownAnswer.studentId, ownAnswer.kind, ownAnswer.givenBy, ownAnswer.note], [pupilE.id, 'DECLINED', 'pappa Bertil', 'Vill inte ha bild på nätet'], "the pupil's own answer is whole");
      // No file of the teacher's extract holds any pupil or guardian of the school: id, address or full name (R4-L1).
      const strangers = await owner.user.findMany({ where: { schoolId: a.schoolId, role: { in: ['STUDENT', 'GUARDIAN'] } }, select: { id: true, email: true, firstName: true, lastName: true } });
      assert.ok(strangers.length > 10);
      for (const [name, content] of teacher.files) {
        const text = content.toString('utf8').toLowerCase();
        for (const other of strangers) {
          for (const needle of [other.id, other.email!.toLowerCase(), `${other.firstName} ${other.lastName}`.toLowerCase()]) assert.ok(!text.includes(needle), `${name} holds ${needle} in the teacher's extract`);
        }
      }
      // The guardian alone: the leave she asked for, the absence she reported, and nothing of the child's.
      const alone = await extractZip(a.admins.FULL, guardianE.id, false);
      for (const [name, content] of alone.files) {
        const text = content.toString('utf8');
        for (const secret of [a.teacher, 'Känsligt läkarbesök E4', 'Tala med mamma E4', 'Sjuk A4', 'Kontakt Farmor E4', '070-5550404']) assert.ok(!text.includes(secret), `${name} holds ${secret} in the guardian's extract`);
        // Whose guardian she is stays in the link; nothing else of the child's.
        if (name !== 'data/kopplingar.csv') for (const secret of [pupilE.id, pupilE.email]) assert.ok(!text.includes(secret), `${name} holds ${secret} in the guardian's extract`);
      }
      assert.ok(lineWith(alone.files, 'data/ledigheter.csv', 'APPROVED'), 'the leave is still there, as her own act');
      assert.ok(csvLines(alone.files.get('data/franvaroanmalningar.csv')).length > 1, 'and the absence she reported');
      // With the child asked for, the rows are about the child and whole.
      const both = await extractZip(a.admins.FULL, guardianE.id, true);
      const whole = lineWith(both.files, 'data/ledigheter.csv', pupilE.id)!;
      assert.ok(whole && whole.includes('Känsligt läkarbesök E4') && whole.includes('Tala med mamma E4') && whole.includes('Kontakt Farmor E4') && whole.includes('070-5550404'), 'the child\'s own leave is whole in the child\'s extract, contact included');
    });

    await check('(k-n) free text that names a protected person is empty, in the school\'s file and in another person\'s extract, and counted', async () => {
      const name = 'Elev2 EfternamnA';
      const teacherName = 'Skyddad Lärare';
      const records = await owner.attendanceRecord.findMany({ where: { schoolId: a.schoolId, studentId: sibling.id }, orderBy: { recordedAt: 'asc' }, take: 3 });
      await owner.attendanceRecord.update({ where: { id: records[0]!.id }, data: { note: `Syskon till ${name} ringde` } });
      await owner.attendanceRecord.update({ where: { id: records[1]!.id }, data: { note: `Se ${protectedTeacher.id}` } });
      await owner.attendanceRecord.update({ where: { id: records[2]!.id }, data: { note: 'Kom sent, bussen' } });
      await owner.absenceReport.updateMany({ where: { schoolId: a.schoolId, studentId: sibling.id }, data: { note: `Anmäld via ${teacherName}` } });
      await leave({ studentId: sibling.id, requestedById: siblingGuardian.id, decidedById: a.admins.FULL.userId!, decidedAs: 'ADMIN', reason: `Följer med ${teacherName} på läger`, decisionNote: `Hänvisad till ${protectedTeacher.id}` });
      const needles = [name.toLowerCase(), teacherName.toLowerCase(), protectedTeacher.id, protectedPupil.id];
      // The other forms free text takes (R2-L2): each in a cell of its own, led by a marker that stays only if the cell does.
      const forms = ['NOTEA', 'NOTEB', 'NOTEC', 'NOTED', 'NOTEE', 'NOTEF'];
      const pupilZero = await owner.attendanceRecord.findMany({ where: { schoolId: a.schoolId, studentId: a.students[0]!.id }, orderBy: { recordedAt: 'asc' }, take: 5 });
      const planted = [
        'NOTEA Ring EfternamnA,  Elev2 (föräldern)', // reverse order, comma, two spaces
        'NOTEB Elev2\u00a0\u00a0EfternamnA ringde', // hard spaces
        'NOTEC Elev2-EfternamnA ringde', // hyphen between the names
        `NOTED ${protectedPupil.id.toUpperCase()}`, // upper-case id
        `NOTEE ${protectedPupil.id.replace(/-/g, '')}`, // id without hyphens
      ];
      for (const [index, note] of planted.entries()) await owner.attendanceRecord.update({ where: { id: pupilZero[index]!.id }, data: { note } });
      await owner.absenceReport.updateMany({ where: { schoolId: a.schoolId, studentId: a.students[0]!.id }, data: { note: `NOTEF ${protectedTeacher.email!.toUpperCase()}` } });

      await owner.schoolExport.deleteMany({ where: { schoolId: a.schoolId, id: { not: first.id } } });
      const order = await service.order(a.admins.FULL);
      await runJobUntilIdle(job);
      const bytes = await fetchFile(service, order.id, a.admins.FULL);
      const school = unzip(bytes);
      cleanup.push(async () => rmSync(school.dir, { recursive: true, force: true }));
      const manifest = JSON.parse(school.files.get('manifest.json')!.toString('utf8')) as { files: Array<{ path: string; tommaCeller?: number }> };
      const emptied = (path: string) => manifest.files.find((file) => file.path === path)?.tommaCeller ?? 0;
      for (const [file, content] of school.files) {
        const text = content.toString('utf8').toLowerCase();
        for (const needle of needles) assert.ok(!text.includes(needle), `${file} names ${needle} in the school's file`);
      }
      assert.ok(emptied('data/narvaro.csv') >= 3, 'two notes and the protected recorder');
      assert.ok(emptied('data/franvaroanmalningar.csv') >= 1 && emptied('data/ledigheter.csv') >= 2, 'the absence note, the reason and the decision note');
      assert.ok(csvLines(school.files.get('data/narvaro.csv')).join('\n').includes('Kom sent, bussen'), 'a note that names nobody stays');
      for (const [file, content] of school.files) {
        const text = content.toString('utf8');
        for (const marker of forms) assert.ok(!text.includes(marker), `${file} keeps a note of form ${marker}: it names a protected person`);
      }
      assert.ok(emptied('data/narvaro.csv') >= 8 && emptied('data/franvaroanmalningar.csv') >= 2, 'every form counted');
      assert.match(school.files.get('README.txt')!.toString('utf8'), /med id, fullständigt namn \(i båda ordningarna\) eller e-postadress är tom/);

      const person = await extractZip(a.admins.FULL, sibling.id, false);
      for (const [file, content] of person.files) {
        const text = content.toString('utf8').toLowerCase();
        for (const needle of needles) assert.ok(!text.includes(needle), `${file} names ${needle} in another person's extract`);
      }
      assert.ok(csvLines(person.files.get('data/narvaro.csv')).join('\n').includes('Kom sent, bussen'));
      const pupilOne = await extractZip(a.admins.FULL, a.students[0]!.id, false);
      for (const [file, content] of pupilOne.files) {
        const text = content.toString('utf8');
        for (const marker of forms) assert.ok(!text.includes(marker), `${file} keeps a note of form ${marker} in another person's extract`);
      }
    });

    await check('(k-o) history that outlives its keys is in the extract, with the other parties held out for a protected person', async () => {
      const pupil = await extractZip(a.admins.FULL, a.students[0]!.id, false);
      const history = pupil.files.get('data/person/guardianstudenthistory.csv');
      assert.ok(history && history.toString('utf8').includes(a.students[0]!.id) && history.toString('utf8').includes(formerGuardian.id), 'a cut guardian link is data about the pupil');
      const own = await extractZip(a.admins.FULL, protectedPupil.id, false);
      const cut = own.files.get('data/person/guardianstudenthistory.csv');
      assert.ok(cut && cut.toString('utf8').includes(protectedPupil.id), "the protected pupil's own cut link is in it");
      assert.ok(!cut.toString('utf8').includes(formerGuardian.id), 'without the guardian who was cut');
      const events = own.files.get('data/person/personprotectionevents.csv');
      assert.ok(events && events.toString('utf8').includes(protectedPupil.id), 'that the person was marked, and when, is theirs to know (the database wrote the event)');
      assert.match(own.files.get('README.txt')!.toString('utf8'), /PublishedLessons: En kopia av lektionerna/, 'a table left out says why');
    });

    await check('(k-p) a lesson held by a guardian is named in the grundschema; a protected holder is in no file, and the export says so', async () => {
      const group = await owner.studentGroup.findFirstOrThrow({ where: { schoolId: a.schoolId, academicYearId: a.yearId } });
      const subject = await owner.subject.findFirstOrThrow({ where: { schoolId: a.schoolId } });
      const open = a.guardians[5]!;
      const closed = a.guardians[3]!; // marked in (k-i)
      const lesson = (teacherId: string, dayOfWeek: number) =>
        owner.masterLesson.create({
          data: { schoolId: a.schoolId, academicYearId: a.yearId, subjectId: subject.id, studentGroupId: group.id, teacherId, dayOfWeek, startTime: time('1970-01-01', '08:10'), endTime: time('1970-01-01', '09:10') },
        });
      await lesson(open.id, 2);
      await lesson(closed.id, 3);
      await owner.schoolExport.deleteMany({ where: { schoolId: a.schoolId, id: { not: first.id } } });
      const order = await service.order(a.admins.FULL);
      await runJobUntilIdle(job);
      const school = unzip(await fetchFile(service, order.id, a.admins.FULL));
      cleanup.push(async () => rmSync(school.dir, { recursive: true, force: true }));
      const schema = school.files.get('schema/grundschema.csv');
      assert.ok(schema, 'the grundschema is in the file');
      assert.ok(schema.toString('utf8').includes(open.email), "an unprotected holder is named: the lesson is theirs");
      for (const [name, content] of school.files) {
        const text = content.toString('utf8').toLowerCase();
        assert.ok(!text.includes(closed.id) && !text.includes(closed.email.toLowerCase()), `${name} names the protected holder`);
      }
      const note = '1 lektion hålls av en person med skyddad identitet som inte är lärare eller administratör';
      const manifest = JSON.parse(school.files.get('manifest.json')!.toString('utf8')) as { anmarkningar?: string[] };
      assert.ok(manifest.anmarkningar?.some((line) => line.includes(note)), 'the manifest says it');
      const readme = school.files.get('README.txt')!.toString('utf8');
      assert.ok(readme.includes('Delar som saknas') && readme.includes(note), 'the README says it first');
      const row = await owner.schoolExport.findUniqueOrThrow({ where: { id: order.id } });
      assert.ok(((row.heldOut as { notes?: string[] }).notes ?? []).some((line) => line.includes(note)), "and the order's row, which the card shows");
    });

    await check('(k-q) a guardian\'s answer to a request for consent is in the school\'s file and in the guardian\'s own extract, in nobody else\'s, and a protected person\'s is in neither', async () => {
      // Ledighetspolicy (the review of #292, MEDEL-3): no role reads LeaveConsents, so the file asks app.leave_consents_export.
      const asked = a.guardians[5]!; // F: asked about pupil E's leave, answered yes
      const waiting = a.guardians[2]!; // asked, has not answered
      const markedAsked = a.guardians[3]!; // marked in (k-i): asked, answered no
      const leaveE = await owner.leaveRequest.findFirstOrThrow({ where: { schoolId: a.schoolId, studentId: pupilE.id } });
      const leaveProtected = await owner.leaveRequest.findFirstOrThrow({ where: { schoolId: a.schoolId, studentId: protectedPupil.id } });
      const row = (leaveId: string, guardianId: string, consented: boolean | null) =>
        owner.$executeRaw`INSERT INTO "LeaveConsents" ("leaveRequestId", "schoolId", "guardianId", "consented", "answeredAt", "remindedAt")
          VALUES (${leaveId}::uuid, ${a.schoolId}::uuid, ${guardianId}::uuid, ${consented}, ${consented === null ? null : new Date('2026-10-22T08:00:00Z')}::timestamptz, ${consented === null ? new Date('2026-10-23T08:00:00Z') : null}::timestamptz)`;
      await row(leaveE.id, asked.id, true);
      await row(leaveE.id, waiting.id, null);
      await row(leaveE.id, markedAsked.id, false);
      await row(leaveProtected.id, asked.id, true);
      cleanup.push(async () => void (await owner.$executeRaw`DELETE FROM "LeaveConsents" WHERE "schoolId" = ${a.schoolId}::uuid`));

      const own = await extractZip(a.admins.FULL, asked.id, false);
      const ownLines = csvLines(own.files.get('data/samtycken.csv'));
      assert.equal(ownLines.length - 1, 1, "the guardian's own extract holds exactly their answer about the pupil that is not protected");
      const cells = ownLines[1]!.split(';');
      assert.equal(cells[0], leaveE.id);
      assert.equal(cells[1], asked.id);
      assert.equal(cells[4], 'true');
      assert.ok(cells[5]!.startsWith('2026-10-22'), 'when they answered');
      // The child is an id in the request and nothing else: the pupil\'s id is empty in the guardian\'s extract.
      assert.ok(!ownLines.join('\n').includes(pupilE.id), "the child is not named in the guardian's own answers");
      assert.ok(!ownLines.join('\n').includes(protectedPupil.id));
      // Nobody else\'s answer, in the guardian\'s extract or the teacher\'s or the pupil\'s.
      for (const files of [own.files, (await extractZip(a.admins.FULL, a.teacher, false)).files, (await extractZip(a.admins.FULL, pupilE.id, false)).files]) {
        const text = files.get('data/samtycken.csv')!.toString('utf8');
        assert.ok(!text.includes(waiting.id) && !text.includes(markedAsked.id), 'the answer of another guardian is in an extract that is not theirs');
      }
      assert.equal(csvLines((await extractZip(a.admins.FULL, a.teacher, false)).files.get('data/samtycken.csv')).length, 1, "a teacher's extract has the header and no answer");

      // The school\'s file: every answer but the one about the protected pupil, the marked guardian\'s id and address blanked and counted.
      await owner.schoolExport.deleteMany({ where: { schoolId: a.schoolId, id: { not: first.id } } });
      const order = await service.order(a.admins.FULL);
      await runJobUntilIdle(job);
      const school = unzip(await fetchFile(service, order.id, a.admins.FULL));
      cleanup.push(async () => rmSync(school.dir, { recursive: true, force: true }));
      const text = school.files.get('data/samtycken.csv')!.toString('utf8');
      const lines = csvLines(school.files.get('data/samtycken.csv'));
      assert.equal(lines.length - 1, 3, 'the three answers about pupils that are not protected');
      assert.ok(text.includes(asked.id) && text.includes(waiting.id), 'the answers of unprotected guardians are there');
      assert.ok(!text.includes(markedAsked.id) && !text.includes(markedAsked.email), 'a protected guardian\'s id and address are not');
      assert.ok(!text.includes(protectedPupil.id), 'nor the request about a protected pupil');
      const manifest = JSON.parse(school.files.get('manifest.json')!.toString('utf8')) as { files: Array<{ path: string; tommaCeller?: number }> };
      assert.ok((manifest.files.find((file) => file.path === 'data/samtycken.csv')?.tommaCeller ?? 0) >= 1, 'the blanked cell is counted');
      // The other school\'s administrator, or one who does not decide, is given nothing by the function.
      const none = await api.withRls(b.admins.FULL, (tx) => tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM app.leave_consents_export(NULL, NULL, 100, NULL, NULL, NULL)`);
      assert.equal(none[0]!.n, 0, "another school's administrator reads none of A's answers");
      const planner = await api.withRls(a.admins.SCHEMALAGGARE, (tx) => tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM app.leave_consents_export(NULL, NULL, 100, NULL, NULL, NULL)`);
      assert.equal(planner[0]!.n, 0, 'an administrator who does not decide reads none');

      // The review of #292 round two, LÅG-1: the persons who come along with an extract do not bring their answers. Pupil E's own guardian
      // (E4) has said no to the pupil's leave; a no that one guardian gave is not for the other, who might be in the same archive.
      await row(leaveE.id, guardianE.id, false);
      const withGuardians = await extractZip(a.admins.FULL, pupilE.id, true);
      assert.ok(csvLines(withGuardians.files.get('data/personer.csv')).join('\n').includes(guardianE.id), "the pupil's guardian comes with the pupil's extract");
      assert.equal(csvLines(withGuardians.files.get('data/samtycken.csv')).length, 1, "the pupil's extract with the guardians has the header and none of the guardians' answers");
      assert.ok(!withGuardians.files.get('data/samtycken.csv')!.toString('utf8').includes(guardianE.id), "the guardian's id is not in the pupil's samtycken.csv");
      // The guardian's own extract, with the child along, holds their answer and not the child's id.
      const guardianWithChild = await extractZip(a.admins.FULL, guardianE.id, true);
      const guardianLines = csvLines(guardianWithChild.files.get('data/samtycken.csv'));
      assert.equal(guardianLines.length - 1, 1, "the guardian's extract with the child holds the guardian's one answer");
      assert.equal(guardianLines[1]!.split(';')[4], 'false');
    });

    await check('(k-r) a teacher named only in the json of a Generera run is in her extract with her own entries, and a colleague\'s limit on teaching in a row is not', async () => {
      // The review of #431: the extract reads a run by the json that names the person (OptimizationJobs.notes, conflicts, ...), and a run
      // names the school. The limit on teaching in a row is HR data, shown by the page only to a reader with HR-läs (work-days.ts), and what a
      // colleague's extract is handed to the colleague with must not carry it (GDPR art. 15.4).
      const colleague = await owner.user.create({
        data: { schoolId: a.schoolId, authId: randomUUID(), role: 'TEACHER', firstName: 'Kollega', lastName: 'EfternamnA', email: `kollega@${a.slug}.example.com` },
      });
      const note = (code: string, who: string, params: Record<string, number>) => ({
        category: 'AVAILABILITY', code, params, message: 'a sentence', resourceNames: [], subjectIds: [who],
      });
      const run = await owner.optimizationJob.create({
        data: {
          schoolId: a.schoolId, academicYearId: a.yearId, actorId: a.admins.FULL.userId!, status: 'SUCCEEDED', solverStatus: 'INFEASIBLE',
          notes: [note('TEACHER_FREE_DAY_WISH_NOT_KEPT', a.teacher, { day: 3 }), note('TEACHER_CONSECUTIVE_TEACHING_NOT_KEPT', colleague.id, { day: 4, minutes: 180 })],
          conflicts: [{ ...note('TEACHER_TRAVEL_CANNOT_BE_KEPT', colleague.id, { day: 2 }), subjectIds: [colleague.id, a.teacher] }],
        },
      });
      cleanup.push(async () => void (await owner.optimizationJob.deleteMany({ where: { id: run.id } })));
      cleanup.push(async () => void (await owner.user.deleteMany({ where: { id: colleague.id } })));

      const mine = await extractZip(a.admins.FULL, a.teacher, false);
      const lines = csvLines(mine.files.get('data/person/optimizationjobs.csv'));
      assert.equal(lines.length - 1, 1, 'the run that names her only in its json is in her extract');
      const text = lines.join('\n');
      assert.ok(text.includes('TEACHER_FREE_DAY_WISH_NOT_KEPT') && text.includes(a.teacher), 'her own wish is');
      assert.ok(text.includes('TEACHER_TRAVEL_CANNOT_BE_KEPT'), 'the walk that names her is');
      assert.ok(!text.includes('TEACHER_CONSECUTIVE_TEACHING_NOT_KEPT'), "a colleague's limit on teaching in a row is not");
      assert.ok(!text.includes(colleague.id), "the colleague's id is in no cell");

      const theirs = await extractZip(a.admins.FULL, colleague.id, false);
      const theirText = csvLines(theirs.files.get('data/person/optimizationjobs.csv')).join('\n');
      assert.ok(theirText.includes('TEACHER_CONSECUTIVE_TEACHING_NOT_KEPT') && theirText.includes(colleague.id), "the colleague's own extract has their note");
      assert.ok(!theirText.includes('TEACHER_FREE_DAY_WISH_NOT_KEPT'), "and not hers");
    });

    await check("(k-r2) a teacher named only in a run the rektor started does not get the rektor's id, and a candidate that names her is in her extract without its lessons (g431)", async () => {
      // g431-L-5: the run's row is hers by the json; the id of whoever started it is the rektor's. g431 uppföljning 2: a candidate of a
      // run of candidates holds the same json and has no person column at all.
      const rektorId = a.admins.FULL.userId!;
      const note = (code: string, who: string, params: Record<string, number>) => ({
        category: 'AVAILABILITY', code, params, message: 'a sentence', resourceNames: [], subjectIds: [who],
      });
      const run = await owner.optimizationJob.create({
        data: {
          schoolId: a.schoolId, academicYearId: a.yearId, actorId: rektorId, status: 'SUCCEEDED', solverStatus: 'INFEASIBLE',
          notes: [note('TEACHER_FREE_DAY_WISH_NOT_KEPT', a.teacher, { day: 3 })],
        },
      });
      cleanup.push(async () => void (await owner.optimizationJob.deleteMany({ where: { id: run.id } })));
      const candidateRun = await owner.scheduleCandidateRun.create({
        data: { schoolId: a.schoolId, academicYearId: a.yearId, createdById: rektorId, status: 'SUCCEEDED', requested: 2, progress: 1 },
      });
      cleanup.push(async () => void (await owner.scheduleCandidateRun.deleteMany({ where: { id: candidateRun.id } })));
      const candidate = await owner.scheduleCandidate.create({
        data: {
          runId: candidateRun.id, schoolId: a.schoolId, ordinal: 1, variant: 'KEEP', solverStatus: 'FEASIBLE',
          lessons: [{ requirementId: randomUUID(), roomId: randomUUID(), dayOfWeek: 1, startTime: '08:00', endTime: '08:40' }],
          notes: [note('TEACHER_FREE_DAY_WISH_NOT_KEPT', a.teacher, { day: 3 })],
        },
      });

      const mine = await extractZip(a.admins.FULL, a.teacher, false);
      // The row of this check's own run (an earlier check's run names her too): the first cell is the row's id.
      const cells = (path: string, id: string) => {
        const lines = csvLines(mine.files.get(path));
        const header = lines[0]!.split(';');
        const row = lines.slice(1).map((line) => line.split(';')).find((cell) => cell[header.indexOf('id')] === id);
        assert.ok(row, `${path}: the row that names her`);
        return (column: string) => row![header.indexOf(column)];
      };
      const jobs = cells('data/person/optimizationjobs.csv', run.id);
      assert.equal(jobs('actorId'), '', "the rektor's id is not in the run's row");
      assert.ok(csvLines(mine.files.get('data/person/optimizationjobs.csv')).join('\n').includes('TEACHER_FREE_DAY_WISH_NOT_KEPT'), 'her entry is');
      assert.ok(mine.emptied('data/person/optimizationjobs.csv') >= 1, 'and the manifest counts the cell');
      const candidates = cells('data/person/schedulecandidates.csv', candidate.id);
      assert.ok(csvLines(mine.files.get('data/person/schedulecandidates.csv')).join('\n').includes(a.teacher), 'the candidate that names her is in her extract');
      assert.equal(candidates('lessons'), '', "the candidate's lessons are not");
      assert.ok(mine.emptied('data/person/schedulecandidates.csv') >= 1);
      assert.ok(!csvLines(mine.files.get('data/person/schedulecandidates.csv')).join('\n').includes(rektorId), "the rektor's id is in no cell of it");
      assert.ok(!csvLines(mine.files.get('data/person/optimizationjobs.csv')).join('\n').includes(rektorId), "nor in the run's");

      // The one who started the run keeps the id in their own extract.
      const theirs = await extractZip(a.admins.FULL, rektorId, false);
      const own = csvLines(theirs.files.get('data/person/optimizationjobs.csv'));
      assert.ok(own.join('\n').includes(rektorId), 'the asker is in the run they started');
    });

    await check("(k-r3) a candidate that names her in any one of its json columns is hers, a search keeps only her move and no stranger's id, and the manifest counts the cells that held something (g431)", async () => {
      // Review of #670: k-r2 names her in `notes` only, and the unit test reads the columns from the same list the dump is made from. One
      // candidate for each of the other columns (`conflicts`, `deviations`, `errorParams`), one that names nobody she is, a search in the
      // shape the service writes (changes with a lead's id on each side), and the cells counted by what they held.
      const rektorId = a.admins.FULL.userId!;
      const stranger = await owner.user.create({
        data: { schoolId: a.schoolId, authId: randomUUID(), role: 'TEACHER', firstName: 'Främling', lastName: 'EfternamnA', email: `framling@${a.slug}.example.com` },
      });
      cleanup.push(async () => void (await owner.user.deleteMany({ where: { id: stranger.id } })));
      const entry = (code: string, who: string[]) => ({ category: 'AVAILABILITY', code, params: { day: 3 }, message: 'a sentence', resourceNames: [], subjectIds: who });
      const candidateRun = await owner.scheduleCandidateRun.create({
        data: {
          schoolId: a.schoolId, academicYearId: a.yearId, createdById: rektorId, status: 'SUCCEEDED', requested: 4, progress: 4, startedAt: new Date(Date.now() - 60_000), finishedAt: new Date(),
          // The free-day wishes the draft breaks (g670 L1): hers, the stranger's, and one that names both.
          draftNotes: [entry('DRAFT_WISH_HERS', [a.teacher]), entry('DRAFT_WISH_STRANGERS', [stranger.id]), entry('DRAFT_WISH_BOTH', [stranger.id, a.teacher])],
        },
      });
      cleanup.push(async () => void (await owner.scheduleCandidateRun.deleteMany({ where: { id: candidateRun.id } })));
      const base = { runId: candidateRun.id, schoolId: a.schoolId, variant: 'KEEP', solverStatus: 'FEASIBLE' };
      const roster = [{ requirementId: randomUUID(), roomId: randomUUID(), dayOfWeek: 1, startTime: '08:00', endTime: '08:40' }];
      const byConflicts = await owner.scheduleCandidate.create({ data: { ...base, ordinal: 1, conflicts: [entry('ONLY_IN_CONFLICTS', [a.teacher, stranger.id])], lessons: roster } });
      const byDeviations = await owner.scheduleCandidate.create({ data: { ...base, ordinal: 2, deviations: [entry('ONLY_IN_DEVIATIONS', [stranger.id, a.teacher])], lunches: [{ studentGroupId: randomUUID(), dayOfWeek: 1, startTime: '11:00', endTime: '11:30' }] } });
      const byErrorParams = await owner.scheduleCandidate.create({ data: { ...base, ordinal: 3, errorCode: 'X', errorParams: { subjectIds: [stranger.id, a.teacher], n: 2 } } });
      const nobody = await owner.scheduleCandidate.create({ data: { ...base, ordinal: 4, notes: [entry('ONLY_THE_STRANGER', [stranger.id])], deviations: [entry('ALSO_ONLY_THE_STRANGER', [stranger.id])] } });
      const requirementId = randomUUID();
      const named = await owner.staffingSearchRun.create({
        data: {
          schoolId: a.schoolId, academicYearId: a.yearId, createdById: rektorId, status: 'SUCCEEDED', staffingBasis: 'a'.repeat(64), weekBasis: 'b'.repeat(64),
          startedAt: new Date(Date.now() - 60_000), finishedAt: new Date(),
          checkpoint: {
            changes: [
              { requirementId, fromTeacherId: stranger.id, toTeacherId: a.teacher },
              { requirementId: randomUUID(), fromTeacherId: stranger.id, toTeacherId: stranger.id },
            ],
            tally: { better: 2, notBetter: 0, worse: 0, refused: 0, unranked: 0 },
          },
        },
      });
      cleanup.push(async () => void (await owner.staffingSearchRun.deleteMany({ where: { id: named.id } })));

      const mine = await extractZip(a.admins.FULL, a.teacher, false);
      const cells = (path: string) => {
        const lines = csvLines(mine.files.get(path));
        const header = lines[0]?.split(';') ?? [];
        return lines.slice(1).map((line) => Object.fromEntries(line.split(';').map((cell, index) => [header[index]!, cell])));
      };
      const candidates = cells('data/person/schedulecandidates.csv').filter((row) => [byConflicts.id, byDeviations.id, byErrorParams.id, nobody.id].includes(row['id']!));
      assert.deepEqual(
        candidates.map((row) => row['id']).sort(),
        [byConflicts.id, byDeviations.id, byErrorParams.id].sort(),
        'a candidate is hers by conflicts, by deviations or by errorParams, and one that names only a stranger is not in her extract',
      );
      const candidateText = candidates.map((row) => Object.values(row).join(';')).join('\n');
      assert.ok(!candidateText.includes(stranger.id) && !candidateText.includes(rektorId), "no stranger's id and not the rektor's in a candidate");
      assert.ok(candidateText.includes(a.teacher), 'her own id is');
      // The cells that held something are the ones counted: every candidate holds a list of lessons (an empty one too), and one of them a sitting;
      // the lunches that are null held nothing and are not counted (a mutant that counts them makes this one fail).
      const everyCandidate = cells('data/person/schedulecandidates.csv');
      assert.equal(mine.emptied('data/person/schedulecandidates.csv'), everyCandidate.length + 1, 'lessons of every row and the one sitting, and nothing for a null');

      // The run of candidates is hers by draftNotes alone (g670 L1): her wishes, nothing of the stranger's, and the rektor's id is empty.
      const runs = cells('data/person/schedulecandidateruns.csv').filter((row) => row['id'] === candidateRun.id);
      assert.equal(runs.length, 1, 'the run of candidates that names her in draftNotes is in her extract');
      assert.equal(runs[0]!['createdById'], '', "the rektor's id is not in the run's row");
      assert.ok(runs[0]!['draftNotes']!.includes('DRAFT_WISH_HERS') && runs[0]!['draftNotes']!.includes('DRAFT_WISH_BOTH'), 'her wishes are');
      assert.ok(!runs[0]!['draftNotes']!.includes('DRAFT_WISH_STRANGERS'), 'a wish that names only a stranger is not');
      assert.ok(!runs[0]!['draftNotes']!.includes(stranger.id) && !runs[0]!['draftNotes']!.includes(rektorId), "no stranger's id and not the rektor's");
      // The one who asked for the candidates is in their own extract with their id, and the others' wishes are not.
      const asked = await extractZip(a.admins.FULL, rektorId, false);
      const askedRuns = csvLines(asked.files.get('data/person/schedulecandidateruns.csv'));
      const askedHeader = askedRuns[0]!.split(';');
      const askedRow = askedRuns.slice(1).map((line) => line.split(';')).find((cell) => cell[askedHeader.indexOf('id')] === candidateRun.id);
      assert.ok(askedRow, 'the rektor has the run they asked for');
      assert.equal(askedRow![askedHeader.indexOf('createdById')], rektorId, "and their own id in it");
      assert.ok(!askedRow!.join(';').includes('DRAFT_WISH') && !askedRow!.join(';').includes(a.teacher), "and not the teachers' wishes");

      const searches = cells('data/person/staffingsearchruns.csv').filter((row) => row['id'] === named.id);
      assert.equal(searches.length, 1, 'the search that names her is in her extract');
      assert.equal(searches[0]!['createdById'], '', "the rektor's id is not in the search's row");
      const checkpoint = searches[0]!['checkpoint']!;
      assert.ok(checkpoint.includes(requirementId) && checkpoint.includes(a.teacher), 'her move is');
      assert.ok(checkpoint.includes('(annan person)'), "the stranger on the other side of her move is a stranger");
      assert.ok(!checkpoint.includes(stranger.id), "no stranger's id, and a move that names only strangers is not in it");
      assert.equal((checkpoint.match(/requirementId/g) ?? []).length, 1, 'one move');
    });

    await check("(k-s) a rektor's extract has the act of an assessment and of a change to a post, and not the colleague's level, exception, note or post", async () => {
      // g409-L-5 and K7. The rektor decides about teachers, the administrator who writes a post changes it, and both are written by the
      // database from the session: the rows are made the way the application makes them, as the API role under row-level security.
      const rektor = a.admins.REKTOR;
      const colleague = await owner.user.create({
        data: { schoolId: a.schoolId, authId: randomUUID(), role: 'TEACHER', firstName: 'Kollegas', lastName: 'Kollegaefternamn', email: `kollegas@${a.slug}.example.com` },
      });
      cleanup.push(async () => void (await owner.user.deleteMany({ where: { id: colleague.id } })));
      const noteText = 'Hen vill undervisa mindre efter tjänstledigheten';
      const postNote = 'Nedsatt för föräldraledighet';
      await api.withRls(rektor, async (tx) => {
        await tx.teacherEmployment.create({
          data: {
            schoolId: a.schoolId, userId: colleague.id, academicYearId: a.yearId, employmentPercent: 80, reductionPercent: 20,
            contractKind: 'FERIE', signature: `KO${tag.slice(0, 2)}`, note: postNote,
          },
        });
        await tx.assignmentScopeAssessment.create({
          data: {
            schoolId: a.schoolId, userId: colleague.id, academicYearId: a.yearId, teachingLevelHours: 561, exceptionKind: 'OWN_INITIATIVE',
            ownInitiativeOn: new Date('2026-10-14'), note: noteText,
          },
        });
        await tx.assignmentScopeAssessment.create({
          data: { schoolId: a.schoolId, userId: a.teacher, academicYearId: a.yearId, teachingLevelHours: 572, note: 'Mentor för åk 7' },
        });
      });
      const ask = async (who: AuthenticatedUser, personId: string) => {
        const answer = await access.extract(who, personId, false);
        const { dir, files } = unzip(Buffer.from(answer.contentBase64, 'base64'));
        cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));
        return { files, manifest: JSON.parse(files.get('manifest.json')!.toString('utf8')) as { files: Array<{ path: string; rader?: number; tommaCeller?: number }> } };
      };

      const theirs = await ask(a.admins.FULL, rektor.userId!);
      const assessments = csvLines(theirs.files.get('data/person/assignmentscopeassessments.csv'));
      assert.equal(assessments.length - 1, 2, "the two assessments the rektor made are in the rektor's extract");
      const header = assessments[0]!.split(';');
      const col = (line: string, name: string) => line.split(';')[header.indexOf(name)];
      for (const line of assessments.slice(1)) {
        assert.equal(col(line, 'decidedById'), rektor.userId, 'who decided is the act');
        assert.ok(col(line, 'decidedAt'), 'and when');
        for (const hidden of ['userId', 'teachingLevelHours', 'exceptionKind', 'ownInitiativeOn', 'note']) assert.equal(col(line, hidden), '', `${hidden} is empty`);
      }
      const logs = csvLines(theirs.files.get('data/person/teacheremploymentlogs.csv'));
      assert.ok(logs.length - 1 >= 1, 'the change to the post is in it as an act');
      const logHeader = logs[0]!.split(';');
      for (const line of logs.slice(1)) {
        assert.equal(line.split(';')[logHeader.indexOf('actorId')], rektor.userId);
        for (const hidden of ['userId', 'entityId', 'version', 'before', 'after']) assert.equal(line.split(';')[logHeader.indexOf(hidden)], '', `${hidden} is empty in the log`);
      }
      for (const [name, content] of theirs.files) {
        const text = content.toString('utf8');
        for (const token of [colleague.id, a.teacher, noteText, postNote, 'OWN_INITIATIVE', 'Mentor för åk 7', 'employmentPercent', 'reductionPercent', 'Kollegas', 'Kollegaefternamn', `kollegas@${a.slug}`]) {
          assert.ok(!text.includes(token), `${name} holds a colleague's ${token}`);
        }
        // A level in hours is three digits, and three digits are in any hash, byte count or microsecond of a timestamp: the manifest holds
        // a hash for each file and the tables a timestamp for each row, so as a substring 561 or 572 failed this check in about one run in
        // four with nothing wrong. It is looked for as a whole cell of a table, which is where the level would stand.
        if (name.endsWith('.csv')) {
          const cells = new Set(text.split(/\r?\n/).flatMap((line) => line.split(';')).map((cell) => cell.replace(/^"|"$/g, '')));
          for (const level of ['561', '572']) assert.ok(!cells.has(level), `${name} has a colleague's level ${level} as a cell`);
        }
      }
      const blanked = theirs.manifest.files.find((file) => file.path === 'data/person/assignmentscopeassessments.csv');
      assert.ok((blanked?.tommaCeller ?? 0) >= 8, 'the manifest counts the cells it emptied');

      // The colleague's own extract has the row whole, and who decided it.
      const own = await ask(a.admins.FULL, colleague.id);
      const ownText = csvLines(own.files.get('data/person/assignmentscopeassessments.csv')).join('\n');
      for (const token of ['561', 'OWN_INITIATIVE', noteText, rektor.userId!, colleague.id]) assert.ok(ownText.includes(token), `the colleague's own row has ${token}`);
      const ownLogs = csvLines(own.files.get('data/person/teacheremploymentlogs.csv')).join('\n');
      assert.ok(ownLogs.includes('""employmentPercent"":80') && ownLogs.includes('""reductionPercent"":20') && ownLogs.includes(colleague.id), "and the history of their own post, before and after");

      // A rektor who assessed themself keeps their own row.
      await api.withRls(rektor, async (tx) => {
        await tx.assignmentScopeAssessment.create({ data: { schoolId: a.schoolId, userId: rektor.userId!, academicYearId: a.yearId, teachingLevelHours: 540, note: 'Egen bedömning' } });
      });
      const self = await ask(a.admins.FULL, rektor.userId!);
      const selfLines = csvLines(self.files.get('data/person/assignmentscopeassessments.csv'));
      assert.equal(selfLines.length - 1, 3);
      assert.ok(selfLines.join('\n').includes('Egen bedömning') && selfLines.join('\n').includes('540'), "the rektor's assessment of themself is whole");
    });

    await check("(k-s2) a colleague asking for their own extract by an upper-case id (the API accepts both spellings) has the row whole", async () => {
      const colleague = await owner.user.create({
        data: { schoolId: a.schoolId, authId: randomUUID(), role: 'TEACHER', firstName: 'Versal', lastName: 'EfternamnB', email: `versal@${a.slug}.example.com` },
      });
      cleanup.push(async () => void (await owner.user.deleteMany({ where: { id: colleague.id } })));
      const noteText = 'Egen anteckning om versalt id';
      await api.withRls(a.admins.REKTOR, async (tx) => {
        await tx.assignmentScopeAssessment.create({
          data: { schoolId: a.schoolId, userId: colleague.id, academicYearId: a.yearId, teachingLevelHours: 561, note: noteText },
        });
      });
      for (const id of [colleague.id, colleague.id.toUpperCase()]) {
        const answer = await access.extract(a.admins.FULL, id, false);
        const { dir, files } = unzip(Buffer.from(answer.contentBase64, 'base64'));
        cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));
        const text = csvLines(files.get('data/person/assignmentscopeassessments.csv')).join('\n');
        for (const token of ['561', noteText, colleague.id]) assert.ok(text.includes(token), `the row asked for as ${id} has ${token}`);
      }
      // The same id in capitals for a protected person: the extract is still the protected person's own and brings no one else.
      const shielded = await access.extract(a.admins.FULL, protectedPupil.id.toUpperCase(), true);
      assert.equal(shielded.subjectIsMarked, true, 'a protected person asked for in capitals is still protected');
      assert.equal(shielded.relatedIncluded, 0, 'and brings no guardian');
    });

    await check("(k-u) what gallring remembers of a login that stuck is in the extract of the person it is about, and of nobody else (20270330090000)", async () => {
      // The table has a read policy for the school's administrators and a key to Users: the extract takes the person's own row, as the owner planted it
      // (the nightly gallring's two functions are the only writers, and they are probe-gallring's).
      const left = await owner.user.create({
        data: { schoolId: a.schoolId, authId: randomUUID(), role: 'TEACHER', firstName: 'Fastnad', lastName: 'EfternamnC', email: `fastnad@${a.slug}.example.com`, isActive: false },
      });
      const other = await owner.user.create({
        data: { schoolId: a.schoolId, authId: randomUUID(), role: 'TEACHER', firstName: 'Annan', lastName: 'EfternamnD', email: `annan-fastnad@${a.slug}.example.com`, isActive: false },
      });
      for (const person of [left, other]) cleanup.push(async () => void (await owner.user.deleteMany({ where: { id: person.id } })));
      await owner.gallringLoginFailure.create({
        data: { userId: left.id, schoolId: a.schoolId, failures: 8, lastFailedOn: new Date('2027-03-01T00:00:00Z'), parkedOn: new Date('2027-02-20T00:00:00Z') },
      });
      await owner.gallringLoginFailure.create({ data: { userId: other.id, schoolId: a.schoolId, failures: 3, lastFailedOn: new Date('2027-03-02T00:00:00Z') } });
      const answer = await access.extract(a.admins.FULL, left.id, false);
      const { dir, files } = unzip(Buffer.from(answer.contentBase64, 'base64'));
      cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));
      const text = csvLines(files.get('data/person/gallringloginfailures.csv')).join('\n');
      for (const token of [left.id, '8', '2027-03-01', '2027-02-20']) assert.ok(text.includes(token), `the person's row has ${token}: ${text}`);
      assert.ok(!text.includes(other.id) && !text.includes('2027-03-02'), `another person's row is in the extract: ${text}`);
    });

    await check("(k-t) an expedition clerk's extract has the act of the absences they registered and decided cover for, and not the teachers, the periods, the category, the notes or the passes", async () => {
      // K7b. The clerk registers a teacher's absence (the admin arm, area DRIFT, as the application does: createdByUserId is set by the
      // service), a teacher reports or takes back their own, and the board decides cover for the lessons and the passes. The cover tables have
      // no trigger that writes the decider, so those rows are made as the owner with the same columns the service writes.
      const clerk = a.admins.EXPEDITION;
      const mk = (name: string) =>
        owner.user.create({ data: { schoolId: a.schoolId, authId: randomUUID(), role: 'TEACHER', firstName: name, lastName: 'EfternamnA', email: `${name.toLowerCase()}@${a.slug}.example.com` } });
      const away = await mk('Franvarande');
      const selfReporter = await mk('Sjalvanmalare');
      const vikarie = await mk('Vikarie');
      for (const person of [away, selfReporter, vikarie]) cleanup.push(async () => void (await owner.user.deleteMany({ where: { id: person.id } })));
      const sick = await owner.teacherAbsenceReason.create({ data: { schoolId: a.schoolId, builtin: 'SICK' } });
      cleanup.push(async () => void (await owner.teacherAbsenceReason.deleteMany({ where: { id: sick.id } })));

      const abs = await api.withRls(clerk, async (tx) => {
        const registered = await tx.teacherAbsence.create({
          data: { schoolId: a.schoolId, userId: away.id, startsAt: new Date('2027-03-14T23:00:00Z'), endsAt: new Date('2027-03-17T23:00:00Z'), reasonId: sick.id, createdByUserId: clerk.userId },
        });
        // Registered by the clerk and taken back by the teacher themself.
        const takenBackByThem = await tx.teacherAbsence.create({
          data: {
            schoolId: a.schoolId, userId: away.id, startsAt: new Date('2027-04-11T22:00:00Z'), endsAt: new Date('2027-04-12T22:00:00Z'), createdByUserId: clerk.userId,
            status: 'WITHDRAWN', withdrawnAt: new Date('2027-04-10T08:00:00Z'), withdrawnByUserId: away.id,
          },
        });
        // Reported by the teacher themself and taken back by the clerk.
        const reportedByThem = await tx.teacherAbsence.create({
          data: {
            schoolId: a.schoolId, userId: selfReporter.id, startsAt: new Date('2027-03-21T23:00:00Z'), endsAt: new Date('2027-03-22T23:00:00Z'), reasonId: sick.id,
            createdByUserId: selfReporter.id, status: 'WITHDRAWN', withdrawnAt: new Date('2027-03-21T07:30:00Z'), withdrawnByUserId: clerk.userId,
          },
        });
        return { registered, takenBackByThem, reportedByThem };
      });

      // The clerk read the register of absences (the läslogg names the teachers read), and the läslogg is a file of the extract too.
      await api.withRls(clerk, (tx) => recordRead(tx, 'STAFF_ABSENCES', [away.id, selfReporter.id], 'WEB'));
      // The notice the self-report path sends every administrator (TeacherAbsencesService.tellAdmins: who, the period, whether whole days, and
      // never why), as it writes it: the clerk is one of the recipients, and a notice is in the extract of the person it was sent to.
      await owner.notification.create({
        data: {
          schoolId: a.schoolId, userId: clerk.userId!, type: 'TEACHER_ABSENCE_REPORTED',
          meta: {
            absenceId: abs.reportedByThem.id, userId: selfReporter.id, teacherName: `${selfReporter.firstName} ${selfReporter.lastName}`,
            startsAt: '2027-03-21T23:00:00.000Z', endsAt: '2027-03-22T23:00:00.000Z', wholeDays: true,
          },
        },
      });
      // ...and one about the clerk's own absence, which is the clerk's to be given whole.
      await owner.notification.create({
        data: {
          schoolId: a.schoolId, userId: clerk.userId!, type: 'TEACHER_ABSENCE_REPORTED',
          meta: { absenceId: randomUUID(), userId: clerk.userId, teacherName: 'Expeditionen Eget', startsAt: '2027-05-03T22:00:00.000Z', endsAt: '2027-05-04T22:00:00.000Z', wholeDays: true },
        },
      });

      const model = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: a.schoolId } });
      const lessonAt = (day: string) =>
        owner.calendarLesson.create({
          data: { schoolId: a.schoolId, subjectId: model.subjectId, studentGroupId: model.studentGroupId, date: new Date(day), startsAt: time(day, '09:00'), endsAt: time(day, '10:00') },
        });
      const lessonA = await lessonAt('2027-03-15');
      const lessonB = await lessonAt('2027-03-16');
      const lessonNote = 'Se uppgiften på tavlan, jag är hos läkaren på måndag';
      const removed = [{ teacherId: away.id, role: 'LEAD' }];
      await owner.teacherAbsenceCover.create({
        data: {
          schoolId: a.schoolId, absenceId: abs.registered.id, calendarLessonId: lessonA.id, absentTeacherId: away.id, removedTeachers: removed,
          decision: 'SUBSTITUTE', substituteId: vikarie.id, decidedByUserId: clerk.userId!, decidedAt: time('2027-03-14', '15:00'),
        },
      });
      await owner.teacherAbsenceCover.create({
        data: {
          schoolId: a.schoolId, absenceId: abs.registered.id, calendarLessonId: lessonB.id, absentTeacherId: away.id, removedTeachers: removed,
          decision: 'SUPERVISED_STUDY', previousNote: lessonNote, decidedByUserId: clerk.userId!, decidedAt: time('2027-03-14', '15:01'),
        },
      });
      const area = await owner.supervisionArea.create({ data: { schoolId: a.schoolId, name: `Skolgården ${tag}` } });
      const shift = await owner.supervisionShift.create({
        data: {
          schoolId: a.schoolId, academicYearId: a.yearId, areaId: area.id, userId: away.id, dayOfWeek: 2,
          startTime: new Date('1970-01-01T10:20:00Z'), endTime: new Date('1970-01-01T10:40:00Z'),
        },
      });
      await owner.supervisionCover.create({
        data: {
          schoolId: a.schoolId, shiftId: shift.id, date: new Date('2027-03-16'), areaId: area.id, startsAt: time('2027-03-16', '10:20'), endsAt: time('2027-03-16', '10:40'),
          absenceId: abs.registered.id, absentTeacherId: away.id, decision: 'SUBSTITUTE', substituteId: vikarie.id, decidedByUserId: clerk.userId!,
        },
      });
      // A pool member the clerk added: whole, K7b (nothing in the row is the colleague's state).
      await owner.substitutePoolMember.create({ data: { schoolId: a.schoolId, userId: vikarie.id, createdByUserId: clerk.userId } });

      const ask = async (who: AuthenticatedUser, personId: string) => {
        const answer = await access.extract(who, personId, false);
        const { dir, files } = unzip(Buffer.from(answer.contentBase64, 'base64'));
        cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));
        return { files, manifest: JSON.parse(files.get('manifest.json')!.toString('utf8')) as { files: Array<{ path: string; rader?: number; tommaCeller?: number }> } };
      };
      const table = (files: Map<string, Buffer>, name: string) => {
        const lines = csvLines(files.get(`data/person/${name}.csv`));
        const header = (lines[0] ?? '').split(';');
        return lines.slice(1).map((line) => {
          const cells = line.split(';');
          return Object.fromEntries(header.map((column, index) => [column, cells[index] ?? '']));
        });
      };
      const everyFileHolds = (files: Map<string, Buffer>, token: string) => [...files].filter(([, content]) => content.toString('utf8').includes(token)).map(([name]) => name);

      // The clerk: the act, and none of the three teachers' state.
      const theirs = await ask(a.admins.FULL, clerk.userId!);
      const absences = table(theirs.files, 'teacherabsences');
      assert.equal(absences.length, 3, 'the three registrations the clerk took part in are in their extract');
      for (const row of absences) {
        for (const hidden of ['userId', 'startsAt', 'endsAt', 'wholeDays', 'reasonId']) assert.equal(row[hidden], '', `${hidden} of an absence is empty`);
        assert.ok(row['id'] && row['status'] && row['createdAt'], 'the registration itself, its status and when stay');
      }
      const byId = (id: string) => absences.find((row) => row['id'] === id)!;
      assert.equal(byId(abs.registered.id)['createdByUserId'], clerk.userId, 'who registered it stays');
      assert.equal(byId(abs.takenBackByThem.id)['createdByUserId'], clerk.userId);
      assert.equal(byId(abs.takenBackByThem.id)['withdrawnByUserId'], '', "the teacher who took their own registration back is not in the clerk's row");
      assert.ok(byId(abs.takenBackByThem.id)['withdrawnAt'], 'but that it was taken back, and when, stays');
      assert.equal(byId(abs.reportedByThem.id)['createdByUserId'], '', "the teacher who reported their own absence is not in the clerk's row");
      assert.equal(byId(abs.reportedByThem.id)['withdrawnByUserId'], clerk.userId, 'who took it back stays');
      const covers = table(theirs.files, 'teacherabsencecovers');
      assert.equal(covers.length, 2);
      for (const row of covers) {
        for (const hidden of ['absenceId', 'absentTeacherId', 'removedTeachers', 'previousNote']) assert.equal(row[hidden], '', `${hidden} of a cover is empty`);
        assert.equal(row['decidedByUserId'], clerk.userId);
        assert.ok(row['calendarLessonId'] && row['decision'], 'the lesson and what was decided stay');
      }
      assert.deepEqual(covers.map((row) => row['decision']).sort(), ['SUBSTITUTE', 'SUPERVISED_STUDY']);
      assert.equal(covers.find((row) => row['decision'] === 'SUBSTITUTE')!['substituteId'], vikarie.id);
      const passes = table(theirs.files, 'supervisioncovers');
      assert.equal(passes.length, 1);
      for (const hidden of ['shiftId', 'absenceId', 'absentTeacherId']) assert.equal(passes[0]![hidden], '', `${hidden} of a pass is empty`);
      assert.ok(passes[0]!['areaId'] && passes[0]!['date'] && passes[0]!['startsAt'] && passes[0]!['decision'], 'the occurrence and the decision stay');
      assert.equal(passes[0]!['decidedByUserId'], clerk.userId);
      for (const token of [away.id, selfReporter.id, sick.id, shift.id, lessonNote, '2027-03-14T23:00', '2027-04-11T22:00', selfReporter.firstName, '2027-03-21T23:00']) {
        assert.deepEqual(everyFileHolds(theirs.files, token), [], `no file of the clerk's extract holds ${token}`);
      }
      // A registration's own id is the act (which row): it is in teacherabsences.csv and in no other file, so no cover names the absence.
      for (const absence of [abs.registered, abs.takenBackByThem, abs.reportedByThem]) {
        assert.deepEqual(everyFileHolds(theirs.files, absence.id), ['data/person/teacherabsences.csv'], 'the absence is named by its own row only');
      }
      const blanked = (path: string) => theirs.manifest.files.find((file) => file.path === path)?.tommaCeller ?? 0;
      // 5 (the first registration), 4 + the teacher's own withdrawal (a category-less registration they took back) and 5 + the teacher's own report.
      assert.equal(blanked('data/person/teacherabsences.csv'), 16, 'the manifest counts the absence cells it emptied');
      // 3 (the absence, the teacher, the json that names them) + 4 (and the note that was on the lesson).
      assert.equal(blanked('data/person/teacherabsencecovers.csv'), 7);
      assert.equal(blanked('data/person/supervisioncovers.csv'), 3);
      // The pool is whole: the clerk added the vikarie, and nothing in the row is the vikarie's state.
      assert.equal(table(theirs.files, 'substitutepoolmembers')[0]!['userId'], vikarie.id);
      // The notice of a colleague's own report is empty (it names the teacher, the period and whether it was whole days, as the absence's row
      // does), counted in the manifest, and the notice about the clerk's own absence is the clerk's and stays whole.
      const clerkNotices = theirs.files.get('data/notiser.csv')!.toString('utf8');
      assert.ok(clerkNotices.includes('Expeditionen Eget'), "the notice about the clerk's own absence is theirs");
      assert.equal(blanked('data/notiser.csv'), 1, 'the manifest counts the notice it emptied');

      // The teacher who was away: every row whole, with who registered it, the category and the lesson's note as it was.
      const own = await ask(a.admins.FULL, away.id);
      const ownAbsences = table(own.files, 'teacherabsences');
      const ownRegistered = ownAbsences.find((row) => row['id'] === abs.registered.id)!;
      assert.equal(ownRegistered['userId'], away.id);
      assert.equal(ownRegistered['reasonId'], sick.id);
      assert.equal(ownRegistered['createdByUserId'], clerk.userId);
      assert.ok(ownRegistered['startsAt']?.startsWith('2027-03-14T23:00') && ownRegistered['wholeDays'] === 'true', 'the period is theirs');
      assert.equal(ownAbsences.find((row) => row['id'] === abs.takenBackByThem.id)!['withdrawnByUserId'], away.id, 'and that they took one back themself');
      const ownCovers = table(own.files, 'teacherabsencecovers');
      assert.equal(ownCovers.length, 2);
      assert.ok(ownCovers.every((row) => row['absentTeacherId'] === away.id && row['absenceId'] === abs.registered.id), 'the covers name them');
      assert.ok(ownCovers.some((row) => row['previousNote'] === lessonNote), "with the lesson's note as it was");
      const ownPass = table(own.files, 'supervisioncovers');
      assert.equal(ownPass.length, 1);
      assert.equal(ownPass[0]!['absentTeacherId'], away.id);
      assert.equal(ownPass[0]!['shiftId'], shift.id);
      assert.equal(blanked('data/person/teacherabsences.csv') > 0, true);
      assert.equal(own.manifest.files.find((file) => file.path === 'data/person/teacherabsences.csv')?.tommaCeller ?? 0, 0, 'nothing is emptied in their own extract');
      // The API takes a personId in either case (the review of #494, M-2): the same rows come back, whole for the teacher and emptied for the clerk.
      const ownUpper = await ask(a.admins.FULL, away.id.toUpperCase());
      assert.deepEqual(table(ownUpper.files, 'teacherabsences'), ownAbsences, 'the absent teacher asked for by an upper-case id has every row whole');
      assert.deepEqual(table(ownUpper.files, 'teacherabsencecovers'), ownCovers, "and the covers with the teacher in them");
      const clerkUpper = await ask(a.admins.FULL, clerk.userId!.toUpperCase());
      assert.deepEqual(table(clerkUpper.files, 'teacherabsences'), absences, 'the clerk asked for by an upper-case id has the same rows, emptied the same');
      assert.deepEqual(table(clerkUpper.files, 'teacherabsencecovers'), covers);
      assert.deepEqual(table(clerkUpper.files, 'supervisioncovers'), passes);

      // The teacher who reported their own absence: the row is theirs, and the clerk who took it back stays as who took it back.
      const reporter = await ask(a.admins.FULL, selfReporter.id);
      const reported = table(reporter.files, 'teacherabsences');
      assert.equal(reported.length, 1);
      assert.equal(reported[0]!['createdByUserId'], selfReporter.id);
      assert.equal(reported[0]!['withdrawnByUserId'], clerk.userId);
      assert.equal(reported[0]!['reasonId'], sick.id);

      // The vikarie: where and when the pass and the lesson were theirs, who decided, and not the teacher they took over from.
      const substitute = await ask(a.admins.FULL, vikarie.id);
      const takenCovers = table(substitute.files, 'teacherabsencecovers');
      assert.equal(takenCovers.length, 1, 'the one lesson cover that names them as the substitute');
      assert.equal(takenCovers[0]!['calendarLessonId'], lessonA.id);
      assert.equal(takenCovers[0]!['decision'], 'SUBSTITUTE');
      assert.equal(takenCovers[0]!['substituteId'], vikarie.id);
      for (const hidden of ['absenceId', 'absentTeacherId', 'removedTeachers', 'previousNote']) assert.equal(takenCovers[0]![hidden], '', `${hidden} is empty in the vikarie's cover`);
      const takenPass = table(substitute.files, 'supervisioncovers');
      assert.equal(takenPass.length, 1);
      assert.ok(takenPass[0]!['areaId'] && takenPass[0]!['date'] && takenPass[0]!['startsAt'] && takenPass[0]!['endsAt'], "the pass is the vikarie's own duty: where and when");
      for (const hidden of ['shiftId', 'absenceId', 'absentTeacherId']) assert.equal(takenPass[0]![hidden], '', `${hidden} is empty in the vikarie's pass`);
      for (const token of [away.id, sick.id, abs.registered.id, shift.id, lessonNote]) assert.deepEqual(everyFileHolds(substitute.files, token), [], `no file of the vikarie's extract holds ${token}`);
    });

    await check("(k-v) a publication's stored checks name a colleague for the limits of their post: the publisher's extract has the publication and no word of the colleague", async () => {
      // L2d, GDPR art. 15.4. TimetablePublications.gates is kept with the names, and a reader without HR-läs is answered without them (gatesFor). The extract is not that answer.
      const colleague = await owner.user.create({
        data: { schoolId: a.schoolId, authId: randomUUID(), role: 'TEACHER', firstName: 'Gransvakt', lastName: 'Kontrollefternamn', email: `gransvakt@${a.slug}.example.com` },
      });
      cleanup.push(async () => void (await owner.user.deleteMany({ where: { id: colleague.id } })));
      // One teaching day a week, an hour in a row and half an hour a day: two lessons back to back on Monday and one on Tuesday pass all three.
      await owner.teacherEmployment.create({
        data: {
          schoolId: a.schoolId, userId: colleague.id, academicYearId: a.yearId, employmentPercent: 60, reductionPercent: 0, contractKind: 'FERIE', signature: `GV${tag.slice(0, 2)}`,
          maxTeachingDaysPerWeek: 1, maxConsecutiveTeachingMinutes: 60, consecutiveBreakMinutes: 30,
        },
      });
      await owner.teacherWorkRule.create({ data: { schoolId: a.schoolId, userId: colleague.id, maxTeachingMinutesPerDay: 30 } });
      const subject = await owner.subject.findFirstOrThrow({ where: { schoolId: a.schoolId } });
      const group = await owner.studentGroup.findFirstOrThrow({ where: { schoolId: a.schoolId } });
      for (const [dayOfWeek, from, to] of [[1, '13:00', '14:00'], [1, '14:00', '15:00'], [2, '13:00', '14:00']] as const) {
        await owner.masterLesson.create({
          data: { schoolId: a.schoolId, academicYearId: a.yearId, subjectId: subject.id, studentGroupId: group.id, teacherId: colleague.id, dayOfWeek, startTime: time('1970-01-01', from), endTime: time('1970-01-01', to) },
        });
      }

      const publisher = a.admins.SCHEMALAGGARE;
      assert.equal(publisher.hrRead, false);
      const quiet = { childrenToName: async () => new Map(), recipientsForLessons: async () => [], recipientsPerLesson: async () => [], notifyUsers: async () => 0 } as unknown as NotificationsService;
      const Publications = PublicationsService as unknown as new (...args: unknown[]) => PublicationsService;
      const publications = new Publications(
        api, new CalendarService(api), new TimplanCoverageService(api), new StaffingLoadService(api), quiet, realtime,
        new ScheduleVersionsService(api, new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService)),
      );
      await publications.publish({ academicYearId: a.yearId, acknowledgeWarnings: true }, publisher);

      // What was stored holds the colleague, or the search below proves nothing.
      const stored = await owner.timetablePublication.findMany({ where: { schoolId: a.schoolId } });
      assert.equal(stored.length, 1);
      const gates = JSON.stringify(stored[0]!.gates);
      for (const token of [colleague.id, 'Kontrollefternamn', 'fler undervisningsdagar', 'undervisning i följd', 'tak för undervisning per dag']) assert.ok(gates.includes(token), `the stored checks hold ${token}: ${gates}`);

      const answer = await access.extract(a.admins.FULL, publisher.userId!, false);
      const { dir, files } = unzip(Buffer.from(answer.contentBase64, 'base64'));
      cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));
      assert.ok(files.get('data/person/timetablepublications.csv')!.toString('utf8').includes(stored[0]!.id), "the publisher's own publication is in the extract");
      for (const [name, content] of files) {
        const text = content.toString('utf8');
        for (const token of [colleague.id, 'Gransvakt', 'Kontrollefternamn', `gransvakt@${a.slug}`]) assert.ok(!text.includes(token), `${name} holds a colleague's ${token}`);
      }
    });

    await check("(k-w) the pupils a guardians' digest names are written as studentId is: as they are, and not at all when one of them has a protected identity", async () => {
      const guardian = a.guardians[0]!;
      const child = a.students[0]!;
      const about = { schoolId: a.schoolId, userId: guardian.id };
      const digest = await owner.notification.create({ data: { ...about, type: 'ABSENCE_WATCH_DIGEST', meta: { group: 'GUARDIAN', pupilIds: [child.id] } } });
      const absence = await owner.notification.create({ data: { ...about, type: 'ABSENCE_UNREPORTED', meta: { studentId: child.id } } });
      const markedDigest = await owner.notification.create({ data: { ...about, type: 'ABSENCE_WATCH_DIGEST', meta: { group: 'GUARDIAN', pupilIds: [child.id, protectedPupil.id] } } });
      const markedAbsence = await owner.notification.create({ data: { ...about, type: 'ABSENCE_UNREPORTED', meta: { studentId: protectedPupil.id } } });
      cleanup.push(async () => void (await owner.notification.deleteMany({ where: { id: { in: [digest.id, absence.id, markedDigest.id, markedAbsence.id] } } })));
      const own = await extractZip(a.admins.FULL, guardian.id, false);
      const line = (id: string) => csvLines(own.files.get('data/notiser.csv')).find((one) => one.startsWith(`${id};`)) ?? assert.fail(`no row for ${id}`);
      for (const written of [digest, absence]) assert.ok(line(written.id).includes(child.id), line(written.id));
      for (const emptied of [markedDigest, markedAbsence]) {
        assert.ok(!line(emptied.id).includes(child.id) && !line(emptied.id).includes(protectedPupil.id), line(emptied.id));
      }
    });

    await check('(k-j) only those who decide ask for one, and only about their own school', async () => {
      for (const profile of ['SCHEMALAGGARE', 'EXPEDITION', 'LASARE'] as const) {
        await assert.rejects(() => access.extract(a.admins[profile], a.students[0]!.id, false), /lämnas ut av rektor/, `${profile} is refused`);
      }
      await assert.rejects(() => access.extract(b.admins.FULL, a.students[0]!.id, false), /finns inte/, "B's administrator cannot see A's person");
      await assert.rejects(() => access.extract(a.admins.FULL, randomUUID(), false), /finns inte/);
    });

    await check('(k-x) the report and the leave a removed guardian filed stay in the pupil’s extract and in the school’s export, the filer’s id and address empty', async () => {
      const pupil = b.students[0]!;
      await owner.user.delete({ where: { id: b.guardians[0]!.id } });
      // No cell of these rows holds a semicolon, so a split gives the columns.
      const filedBy = async (bytes: Buffer) => {
        const { dir, files } = unzip(bytes);
        cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));
        const cells = (name: string, columns: string[]) => {
          const [header, ...rows] = csvLines(files.get(name)).map((line) => line.split(';'));
          return rows.map((row) => columns.map((column) => row[header!.indexOf(column)])).filter((row) => row[0] === pupil.id);
        };
        return {
          leaves: cells('data/ledigheter.csv', ['elev_id', 'begard_av_id', 'begard_av_epost']),
          reports: cells('data/franvaroanmalningar.csv', ['elev_id', 'anmald_av_id', 'anmald_av_epost']),
        };
      };
      const emptied = { leaves: [[pupil.id, '', '']], reports: [[pupil.id, '', '']] };
      const answer = await access.extract(b.admins.FULL, pupil.id, false);
      assert.deepEqual(await filedBy(Buffer.from(answer.contentBase64, 'base64')), emptied, 'the pupil’s extract');
      const order = await service.order(b.admins.FULL);
      await runJobUntilIdle(job);
      assert.deepEqual(await filedBy(await fetchFile(service, order.id, b.admins.FULL)), emptied, 'the school’s export');
    });
  } finally {
    for (const undo of cleanup.reverse()) await undo().catch((error) => console.error('cleanup:', error));
    await owner.$disconnect();
    await api.$disconnect();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nAll school-export checks passed.');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
