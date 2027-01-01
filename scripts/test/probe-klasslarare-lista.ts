/**
 * Listan över väntande utkast läser skolan en gång för alla utkast och inte en gång för varje (E5a, genomgången av tidsgränserna, rad 9). `ClassTeacherAdminService.drafts` och klasslärarens
 * `check` dömer varje utkast i EN transaktion på 15 s, och dömde dem ett i taget: 29 satser för ett byte av sal eller en flytt av en dag, så omkring 30 utkast tog transaktionen, och listan
 * föll var 45:e sekund när sidan frågade om. `ClassTeacherEngine.scopeFor` läser för alla utkast det varje skulle ha läst för sig (ramen, lektionernas versioner, dagens lektioner, bokningar,
 * stängda tider, lov, ramtider och måltider, klasserna och deras elever, mallens dag) och `evaluate(…, { scope })` tar ur det vad dess utkast skulle ha läst. Probet visar att domarna är desamma:
 *
 *   (ls-a) slumpade världar (WORLDS, 25 här): skolor med klasser, lärare, rum, elever och undervisningsgrupper som delar elever, en mall och dagens lektioner för sex veckor, stängda tider (lärare, rum,
 *          klass, veckovisa och för ett datum), lov, ramtider, måltider, årskursregler, godkända bokningar, och utkast av alla fem slag: rena, krockande, inaktuella, vägrade (en lärare som inte är
 *          klassens, en tid utanför de öppna). Samma utkast dömda på det gamla sättet (ett i taget, utan scope: `OLD_TREE` pekar på en kopia av main:s `src` och då är det main:s egen motor som är facit) och
 *          med scope, för administratören och för klassläraren (som inte får se namnen i ett utkast av ett utkastat grundschema), i skolor som publicerar direkt och i skolor som publicerar genom ett
 *          utkast: **samma dom för varje utkast, med samma skäl, krockar och namn**;
 *   (ls-b) satserna: en lista om 50 och en om 200 blandade utkast är lika många satser, och inte 29 för varje;
 *   (ls-c) inget annat än provets egna skolor rörs (listan skriver ingenting).
 *
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   WORLDS=25 SEED=1 ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-klasslarare-lista.ts
 */
import { withoutTheBookingRule } from './booking-rule';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarLessonsService } from '../../src/calendar/calendar-lessons.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ClassTeacherAdminService } from '../../src/class-teacher/class-teacher-admin.service';
import { ClassTeacherEngine, type ChangeRow } from '../../src/class-teacher/class-teacher-engine';
import { ClassTeacherService } from '../../src/class-teacher/class-teacher.service';
import { PrismaService } from '../../src/database/prisma.service';
import type { NotificationsService } from '../../src/notifications/notifications.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';

const WORLDS = Number(process.env['WORLDS'] ?? '25');
const SEED = Number(process.env['SEED'] ?? '1');
const MARKER = 'probe-klasslarare-lista';
const OLD_TREE = process.env['OLD_TREE'];

const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
let failures = 0;
const check = async (label: string, body: () => Promise<void>): Promise<void> => {
  try {
    await body();
    console.log(`  ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`  FAIL ${label}\n       ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  }
};

/** A tiny seeded generator: the same worlds in every run. */
const randomOf = (seed: number) => {
  let state = (seed * 2654435761) >>> 0;
  return () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
};

const notifications = { childrenToName: async () => new Map(), recipientsForLessons: async () => [], notifyUsers: async () => 0 } as unknown as NotificationsService;
const realtime = {
  notifyMasterTimetableChanged: () => undefined,
  notifyLessonChanged: async () => undefined,
  notifyCoverBoardChanged: () => undefined,
} as unknown as RealtimeService;

interface World {
  schoolId: string;
  admin: AuthenticatedUser;
  classes: Array<{ id: string; name: string; teacher: AuthenticatedUser }>;
  drafts: number;
}

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/**
 * The world is a random state of the school's tables (a teacher, a room or a class drawn twice at one hour), not a timetable: the rule that they are held once at a time (the triggers of
 * 20270331090000, D1) is off while it is planted (booking-rule.ts) and on while the list is asked.
 */
const plant = (api: PrismaService, seed: number, classCount: number, perClass: number, mode: 'DIRECT' | 'DRAFT', label = ''): Promise<World> =>
  withoutTheBookingRule((statement) => owner.query(statement), () => plantRows(api, seed, classCount, perClass, mode, label));

/**
 * One school with `classCount` classes and about `perClass` drafts for each. Deterministic from the seed. Everything is written as the database's owner; the services read it as the API's role.
 */
async function plantRows(api: PrismaService, seed: number, classCount: number, perClass: number, mode: 'DIRECT' | 'DRAFT', label = ''): Promise<World> {
  const roll = randomOf(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(roll() * list.length)]!;
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const slug = `${MARKER}-${seed}${label}`;
  const monday = (await one<{ d: string }>(`SELECT (current_date + 7 + ((8 - extract(isodow FROM current_date + 7)::int) % 7))::text AS d`)).d;
  const plus = async (date: string, days: number) => (await one<{ d: string }>(`SELECT ($1::date + $2::int)::text AS d`, [date, days])).d;
  const school = (await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $1, 'Europe/Stockholm', now()) RETURNING id`, [slug])).id;
  const year = (
    await one<{ id: string }>(
      `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES ($1, 'lista', current_date - 30, current_date + 450, true, 'NIOARIG', now()) RETURNING id`,
      [school],
    )
  ).id;
  await owner.query(`INSERT INTO "PublicationSettings" ("schoolId", "publishMode", "updatedAt") VALUES ($1, $2::"PublishMode", now()) ON CONFLICT ("schoolId") DO UPDATE SET "publishMode" = $2::"PublishMode"`, [school, mode]);
  const subjects: string[] = [];
  for (const [name, code] of [['Matematik', 'LMA'], ['Svenska', 'LSV'], ['Engelska', 'LEN'], ['Idrott', 'LID']] as const) {
    subjects.push((await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, code, "countsTowardTimplan", "updatedAt") VALUES ($1, $2, $3, true, now()) RETURNING id`, [school, name, code])).id);
  }
  const rooms: string[] = [];
  for (let r = 0; r < 6; r += 1) rooms.push((await one<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`, [school, `Sal ${r}`])).id);
  const person = async (role: string, name: string, adminProfile: string | null = null): Promise<AuthenticatedUser> => {
    const authId = randomUUID();
    const row = await one<{ id: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES ($1, $2, $3, 'Lista', $4::"UserRole", $5::"AdminProfile", $6, true, now()) RETURNING id`,
      [school, `${slug}-${name}@example.invalid`, name, role, adminProfile, authId],
    );
    return { authId, role: role as Role, userId: row.id, schoolId: school, channel: 'WEB', ...(role === 'SCHOOL_ADMIN' ? { adminProfile: adminProfile as never, hrRead: false } : {}) } as AuthenticatedUser;
  };
  const admin = await person('SCHOOL_ADMIN', 'sara', 'SCHEMALAGGARE');
  const teachers: AuthenticatedUser[] = [];
  for (let t = 0; t < classCount * 2; t += 1) teachers.push(await person('TEACHER', `t${t}`));

  const classes: World['classes'] = [];
  const pupils = new Map<string, string[]>();
  for (let c = 0; c < classCount; c += 1) {
    const grade = 1 + Math.floor(roll() * 9);
    const id = (
      await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'CLASS', $4, now()) RETURNING id`, [school, year, `${grade}${String.fromCharCode(65 + c)}`, grade])
    ).id;
    const teacher = teachers[c]!;
    await owner.query(`INSERT INTO "ClassTeacherAppointments" ("schoolId", "academicYearId", "studentGroupId", "userId", "appointedByUserId") VALUES ($1, $2, $3, $4, $5)`, [school, year, id, teacher.userId, admin.userId]);
    classes.push({ id, name: `${grade}${String.fromCharCode(65 + c)}`, teacher });
    const list: string[] = [];
    for (let p = 0; p < 5; p += 1) {
      const authId = randomUUID();
      const row = await one<{ id: string }>(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES ($1, $2, $3, 'Elev', 'STUDENT', $4, true, $5, now()) RETURNING id`,
        [school, `${slug}-e${c}-${p}@example.invalid`, `e${c}${p}`, authId, id],
      );
      list.push(row.id);
    }
    pupils.set(id, list);
  }
  // Teaching groups that share pupils with the classes: a pupil is busy in his class and in his group.
  const groups: string[] = [];
  for (let g = 0; g < Math.min(2, classCount); g += 1) {
    const id = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'TEACHING_GROUP', NULL, now()) RETURNING id`, [school, year, `Grupp${g}`])).id;
    groups.push(id);
    for (const c of classes.slice(0, 3)) {
      const first = pupils.get(c.id)![g]!;
      await owner.query(`INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES ($1, $2, $3)`, [school, id, first]);
    }
  }
  await owner.query(`INSERT INTO "ClassTeacherOpenTimes" ("schoolId", "academicYearId", "dayOfWeek", "startTime", "endTime") SELECT $1, $2, d, '08:00', '14:00' FROM generate_series(1, 4) d`, [school, year]);

  // The board: the ramtid (a narrower one for the youngest), meals, a rule on årskurser, a lov.
  await owner.query(`INSERT INTO "FrameTimes" ("schoolId", "minGradeLevel", "maxGradeLevel", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, 1, 3, NULL, '08:30', '14:30', now()), ($1, 4, 9, NULL, '08:00', '16:00', now())`, [school]);
  for (const c of classes) {
    if (roll() < 0.7) {
      const start = pick([660, 690, 720]);
      await owner.query(
        `INSERT INTO "LunchSittings" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "isGenerated", "updatedAt") SELECT $1, $2, $3, d, $4::time, $5::time, false, now() FROM generate_series(1, 5) d`,
        [school, year, c.id, clock(start), clock(start + 30)],
      );
    }
  }
  await owner.query(
    `INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "dayOfWeek", "startTime", "endTime", type, "minGradeLevel", "maxGradeLevel", "updatedAt") VALUES ($1, 'GRADE_LEVEL', 3, '13:00', '14:00', 'UNAVAILABLE', 7, 9, now())`,
    [school],
  );
  // A meal laid for a date (in place of the class's weekly one), and rows on årskurser written for a date.
  for (const c of classes) {
    if (roll() < 0.4) {
      const date = await plus(monday, 7 * Math.floor(roll() * 4) + Math.floor(roll() * 4));
      const start = pick([600, 630, 660, 690, 720]);
      await owner.query(
        `INSERT INTO "CalendarLunches" ("schoolId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt") VALUES ($1, $2, $3::date, ($3::date + $4::time) AT TIME ZONE 'Europe/Stockholm', ($3::date + $5::time) AT TIME ZONE 'Europe/Stockholm', now())`,
        [school, c.id, date, clock(start), clock(start + 40)],
      ).catch(() => undefined);
    }
  }
  for (let k = 0; k < 3; k += 1) {
    const date = await plus(monday, 7 * Math.floor(roll() * 4) + Math.floor(roll() * 4));
    const low = 1 + Math.floor(roll() * 6);
    await owner.query(
      `INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", date, "startTime", "endTime", type, "minGradeLevel", "maxGradeLevel", "updatedAt") VALUES ($1, 'GRADE_LEVEL', $2::date, '09:00', '10:30', 'UNAVAILABLE', $3, $4, now())`,
      [school, date, low, low + 3],
    );
  }
  const breakWeek = await plus(monday, 21);
  await owner.query(`INSERT INTO "SchoolBreaks" ("schoolId", "academicYearId", name, kind, "startDate", "endDate", "minGradeLevel", "maxGradeLevel", "updatedAt") VALUES ($1, $2, 'Lov', 'HOLIDAY', $3::date, ($3::date + 4), NULL, NULL, now())`, [school, year, breakWeek]).catch(async () => {
    // A kind the enum does not have: the first one it has.
    const kind = (await one<{ k: string }>(`SELECT (enum_range(NULL::"SchoolBreakKind"))[1]::text AS k`)).k;
    await owner.query(`INSERT INTO "SchoolBreaks" ("schoolId", "academicYearId", name, kind, "startDate", "endDate", "minGradeLevel", "maxGradeLevel", "updatedAt") VALUES ($1, $2, 'Lov', $4::"SchoolBreakKind", $3::date, ($3::date + 4), NULL, NULL, now())`, [school, year, breakWeek, kind]);
  });

  // The template, and the dates it comes to.
  const masterRows: Array<{ id: string; classId: string; teacher: string; room: string; subject: string; dow: number; start: number; end: number }> = [];
  for (const c of classes) {
    for (let m = 0; m < 9; m += 1) {
      const dow = 1 + (m % 5 === 4 && roll() < 0.7 ? 0 : m % 5);
      const start = 480 + 60 * Math.floor(roll() * 6);
      const end = start + pick([45, 60, 90]);
      const teacher = roll() < 0.8 ? c.teacher : pick(teachers);
      const room = pick(rooms);
      const subject = pick(subjects);
      // A fourth of the lessons end in the fifth week: a change that moves one later in the week lands its last date past the end, and a school that publishes at once would take the date away.
      const endDate = roll() < 0.25 ? await plus(monday, 28 + (dow - 1)) : null;
      const id = (
        await one<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "endDate", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, $7, $8::time, $9::time, $10::date, now()) RETURNING id`,
          [school, year, subject, c.id, teacher.userId, room, dow, clock(start), clock(end), endDate],
        )
      ).id;
      masterRows.push({ id, classId: c.id, teacher: teacher.userId!, room, subject, dow, start, end });
      if (roll() < 0.15) await owner.query(`INSERT INTO "MasterLessonGroups" ("schoolId", "masterLessonId", "studentGroupId") VALUES ($1, $2, $3)`, [school, id, groups.length > 0 ? pick(groups) : c.id]);
    }
  }
  const lessons: Array<{ id: string; classId: string; date: string; master: string; room: string; start: number; end: number }> = [];
  for (let week = 0; week < 6; week += 1) {
    for (const m of masterRows) {
      const date = await plus(monday, 7 * week + (m.dow - 1));
      const status = roll() < 0.05 ? 'CANCELLED' : 'SCHEDULED';
      // A lesson changed for its date: another room, or an hour later than the template says. A change of the template meets it as an exception.
      const changed = roll() < 0.1;
      const room = changed && roll() < 0.5 ? pick(rooms) : m.room;
      const shift = changed && room === m.room ? 60 : 0;
      const id = (
        await one<{ id: string }>(
          `INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", status, "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6::date, ($6::date + $7::time) AT TIME ZONE 'Europe/Stockholm', ($6::date + $8::time) AT TIME ZONE 'Europe/Stockholm', $9::"LessonStatus", now()) RETURNING id`,
          [school, m.id, m.subject, m.classId, room, date, clock(m.start + shift), clock(m.end + shift), status],
        )
      ).id;
      await owner.query(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, 'LEAD')`, [school, id, m.teacher]);
      if (roll() < 0.1) await owner.query(`INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId") VALUES ($1, $2, $3)`, [school, id, pick([...pupils.values()].flat())]);
      lessons.push({ id, classId: m.classId, date, master: m.id, room, start: m.start + shift, end: m.end + shift });
    }
  }
  // A lesson or two that Generera wrote from a förläggning: a change of the template is refused for it by name.
  for (const m of masterRows) if (roll() < 0.05) await owner.query(`UPDATE "MasterLessons" SET "fromPlacement" = true WHERE id = $1`, [m.id]).catch(() => undefined);
  // Closures: the weekly ones of a teacher, a room and a class, and some written for a date; and approved bookings.
  for (let k = 0; k < 6; k += 1) {
    const dow = 1 + Math.floor(roll() * 5);
    const start = 480 + 60 * Math.floor(roll() * 6);
    const target = pick(['TEACHER', 'ROOM', 'STUDENT_GROUP'] as const);
    const column = target === 'TEACHER' ? 'userId' : target === 'ROOM' ? 'roomId' : 'studentGroupId';
    const value = target === 'TEACHER' ? pick(teachers).userId : target === 'ROOM' ? pick(rooms) : pick(classes).id;
    const date = roll() < 0.5 ? await plus(monday, 7 * Math.floor(roll() * 5) + dow - 1) : null;
    await owner.query(
      `INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "${column}", "dayOfWeek", date, "startTime", "endTime", type, "updatedAt") VALUES ($1, $2::"ConstraintResource", $3, $4, $5::date, $6::time, $7::time, 'UNAVAILABLE', now())`,
      [school, target, value, date ? null : dow, date, clock(start), clock(start + 60)],
    );
  }
  for (let k = 0; k < 10; k += 1) {
    const date = await plus(monday, 7 * Math.floor(roll() * 5) + Math.floor(roll() * 4));
    const start = 480 + 60 * Math.floor(roll() * 6);
    await owner.query(
      `INSERT INTO "RoomBookings" ("schoolId", "roomId", "bookedById", title, "startsAt", "endsAt", status, "updatedAt") VALUES ($1, $2, $3, 'Bokat', ($4::date + $5::time) AT TIME ZONE 'Europe/Stockholm', ($4::date + $6::time) AT TIME ZONE 'Europe/Stockholm', 'APPROVED', now())`,
      [school, pick(rooms), admin.userId, date, clock(start), clock(start + 90)],
    ).catch(() => undefined); // a room is held once: the second of two that overlap is not made
  }

  // The versions and snapshots the services would read (the functions answer in the school's own context, not the owner's).
  const stateOf = await api.withRls(admin, async (tx) => {
    const calendar = await tx.$queryRawUnsafe<Array<{ id: string; v: string; s: unknown }>>(
      `SELECT l.id::text AS id, app.class_teacher_calendar_version(l.id) AS v, app.class_teacher_calendar_snapshot(l.id) AS s FROM unnest($1::uuid[]) AS l(id)`,
      lessons.map((lesson) => lesson.id),
    );
    const master = await tx.$queryRawUnsafe<Array<{ id: string; v: string; s: unknown }>>(
      `SELECT l.id::text AS id, app.class_teacher_master_version(l.id) AS v, app.class_teacher_master_snapshot(l.id) AS s FROM unnest($1::uuid[]) AS l(id)`,
      masterRows.map((m) => m.id),
    );
    return new Map([...calendar, ...master].map((row) => [row.id, row]));
  });
  // The drafts. Written as the owner, which states the version it likes: most are the lesson's own, some are old.
  let drafts = 0;
  for (const c of classes) {
    const own = lessons.filter((lesson) => lesson.classId === c.id);
    const ownMasters = masterRows.filter((m) => m.classId === c.id);
    const taken = new Set<string>();
    const count = Math.max(1, perClass + Math.floor(roll() * 3) - 1);
    for (let n = 0; n < count; n += 1) {
      const kind = pick(['OCCASION_CANCEL', 'OCCASION_ROOM', 'OCCASION_MOVE', 'OCCASION_MOVE', 'OCCASION_ROOM', 'TEMPLATE_MOVE', 'TEMPLATE_SPLIT', 'OCCASION_CANCEL'] as const);
      const author = roll() < 0.07 ? pick(teachers) : c.teacher;
      const stale = roll() < 0.08;
      if (kind.startsWith('OCCASION')) {
        // The class teacher's own lessons on a day the class is open, mostly: the frame refuses the rest, and a refusal says nothing of what the scope reads.
        const mine = own.filter((lesson) => masterRows.find((m) => m.id === lesson.master)!.teacher === c.teacher.userId && masterRows.find((m) => m.id === lesson.master)!.dow <= 4);
        const lesson = roll() < 0.85 && mine.length > 0 ? pick(mine) : pick(own);
        if (taken.has(lesson.id)) continue;
        taken.add(lesson.id);
        const week = Math.floor(((await one<{ n: number }>(`SELECT ($1::date - $2::date)::int AS n`, [lesson.date, monday])).n) / 7);
        // Week 6 has no dated lessons: a move there is to a day that is not published, which the list must say as each draft alone does (M25).
        const targetDate = kind === 'OCCASION_MOVE' ? await plus(monday, 7 * Math.min(6, Math.max(0, week + Math.floor(roll() * 3) - 1)) + Math.floor(roll() * 4)) : null;
        const start = 480 + 30 * Math.floor(roll() * 10);
        const state = stateOf.get(lesson.id)!;
        const version = stale ? 'f'.repeat(32) : state.v;
        const snapshot = { s: state.s };
        await owner.query(
          `INSERT INTO "ClassTeacherChanges" ("schoolId", "academicYearId", "studentGroupId", "authorId", kind, "calendarLessonId", "targetDate", "targetStart", "targetEnd", "targetRoomId", "baseVersion", "baseSnapshot", status, rev)
           VALUES ($1, $2, $3, $4, $5::"ClassTeacherChangeKind", $6, $7::date, $8::time, $9::time, $10, $11, $12::jsonb, 'DRAFT', 1)`,
          [
            school, year, c.id, author.userId, kind, lesson.id, targetDate,
            kind === 'OCCASION_MOVE' ? clock(start) : null, kind === 'OCCASION_MOVE' ? clock(start + (lesson.end - lesson.start)) : null,
            kind === 'OCCASION_ROOM' || (kind === 'OCCASION_MOVE' && roll() < 0.3) ? pick(rooms) : null,
            version, JSON.stringify(snapshot.s),
          ],
        );
        drafts += 1;
      } else {
        const mineMasters = ownMasters.filter((m) => m.teacher === c.teacher.userId && m.dow <= 4);
        const master = roll() < 0.85 && mineMasters.length > 0 ? pick(mineMasters) : pick(ownMasters);
        if (taken.has(master.id)) continue;
        taken.add(master.id);
        const dow = 1 + Math.floor(roll() * 4);
        const start = 480 + 30 * Math.floor(roll() * 7);
        const state = stateOf.get(master.id)!;
        const version = stale ? 'e'.repeat(32) : state.v;
        const snapshot = { s: state.s };
        const split = kind === 'TEMPLATE_SPLIT';
        const keep = master.start + 30;
        await owner.query(
          `INSERT INTO "ClassTeacherChanges" ("schoolId", "academicYearId", "studentGroupId", "authorId", kind, "masterLessonId", "targetDayOfWeek", "targetStart", "targetEnd", "targetRoomId", "keepEnd", "baseVersion", "baseSnapshot", status, rev)
           VALUES ($1, $2, $3, $4, $5::"ClassTeacherChangeKind", $6, $7, $8::time, $9::time, $10, $11::time, $12, $13::jsonb, 'DRAFT', 1)`,
          [
            school, year, c.id, author.userId, kind, master.id, dow,
            clock(start), clock(start + (split ? 30 : master.end - master.start)),
            roll() < 0.4 ? pick(rooms) : null, split ? clock(keep) : null, version, JSON.stringify(snapshot.s),
          ],
        );
        drafts += 1;
      }
    }
  }

  // A class with one lesson, the Tuesday after lunch, that ends in the fifth week, and a draft that moves it to the Thursday: in a school that publishes at once, the last date would land past the
  // end and be taken away (the change says how many, and how many carry a log).
  {
    const grade = 5;
    const id = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, '5Z', 'CLASS', $3, now()) RETURNING id`, [school, year, grade])).id;
    const teacher = await person('TEACHER', 'tz');
    await owner.query(`INSERT INTO "ClassTeacherAppointments" ("schoolId", "academicYearId", "studentGroupId", "userId", "appointedByUserId") VALUES ($1, $2, $3, $4, $5)`, [school, year, id, teacher.userId, admin.userId]);
    const room = (await one<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES ($1, 'Sal Z', now()) RETURNING id`, [school])).id;
    const endDate = await plus(monday, 21 + 1);
    const master = (
      await one<{ id: string }>(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "endDate", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, 2, '12:30', '13:15', $7::date, now()) RETURNING id`,
        [school, year, subjects[0], id, teacher.userId, room, endDate],
      )
    ).id;
    for (let week = 0; week < 5; week += 1) {
      const date = await plus(monday, 7 * week + 1);
      const lessonId = (
        await one<{ id: string }>(
          `INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", status, "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6::date, ($6::date + '12:30'::time) AT TIME ZONE 'Europe/Stockholm', ($6::date + '13:15'::time) AT TIME ZONE 'Europe/Stockholm', 'SCHEDULED', now()) RETURNING id`,
          [school, master, subjects[0], id, room, date],
        )
      ).id;
      await owner.query(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, 'LEAD')`, [school, lessonId, teacher.userId]);
      // The last two dates are the ones that are taken away: one has a log and one a note to a substitute, and the change says how many have either.
      if (week === 4) await owner.query(`INSERT INTO "LessonLogs" ("schoolId", "calendarLessonId", topic) VALUES ($1, $2, 'Bråk')`, [school, lessonId]);
      if (week === 3) await owner.query(`INSERT INTO "LessonSubstituteNotes" ("schoolId", "calendarLessonId", body) VALUES ($1, $2, 'Nyckeln ligger i kuvertet')`, [school, lessonId]);
    }
    const state = (
      await api.withRls(admin, (tx) =>
        tx.$queryRawUnsafe<Array<{ v: string; s: unknown }>>(`SELECT app.class_teacher_master_version($1::uuid) AS v, app.class_teacher_master_snapshot($1::uuid) AS s`, master),
      )
    )[0]!;
    await owner.query(
      `INSERT INTO "ClassTeacherChanges" ("schoolId", "academicYearId", "studentGroupId", "authorId", kind, "masterLessonId", "targetDayOfWeek", "targetStart", "targetEnd", "baseVersion", "baseSnapshot", status, rev)
       VALUES ($1, $2, $3, $4, 'TEMPLATE_MOVE', $5, 4, '12:30', '13:15', $6, $7::jsonb, 'DRAFT', 1)`,
      [school, year, id, teacher.userId, master, state.v, JSON.stringify(state.s)],
    );
    classes.push({ id, name: '5Z', teacher });
    drafts += 1;
    // A lesson Generera wrote from a förläggning: the editor refuses every change of it, and so does a draft of the template.
    const placed = (
      await one<{ id: string }>(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, 1, '12:30', '13:15', now()) RETURNING id`,
        [school, year, subjects[1], id, teacher.userId, room],
      )
    ).id;
    await owner.query(`UPDATE "MasterLessons" SET "fromPlacement" = true WHERE id = $1`, [placed]);
    const placedState = (
      await api.withRls(admin, (tx) =>
        tx.$queryRawUnsafe<Array<{ v: string; s: unknown }>>(`SELECT app.class_teacher_master_version($1::uuid) AS v, app.class_teacher_master_snapshot($1::uuid) AS s`, placed),
      )
    )[0]!;
    await owner.query(
      `INSERT INTO "ClassTeacherChanges" ("schoolId", "academicYearId", "studentGroupId", "authorId", kind, "masterLessonId", "targetDayOfWeek", "targetStart", "targetEnd", "baseVersion", "baseSnapshot", status, rev)
       VALUES ($1, $2, $3, $4, 'TEMPLATE_MOVE', $5, 3, '12:30', '13:15', $6, $7::jsonb, 'DRAFT', 1)`,
      [school, year, id, teacher.userId, placed, placedState.v, JSON.stringify(placedState.s)],
    );
    drafts += 1;
  }
  return { schoolId: school, admin, classes, drafts };
}

async function main(): Promise<void> {
  await owner.connect();
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  const sweep = () => owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${MARKER}-%`]);
  await sweep();
  const strangersBefore = async (): Promise<string> =>
    (await owner.query<{ n: string }>(`SELECT ((SELECT count(*) FROM "Users" WHERE "schoolId" NOT IN (SELECT id FROM "Schools" WHERE slug LIKE $1)) + (SELECT count(*) FROM "ClassTeacherChanges" WHERE "schoolId" NOT IN (SELECT id FROM "Schools" WHERE slug LIKE $1)))::text AS n`, [`${MARKER}-%`])).rows[0]!.n;
  const before = await strangersBefore();

  const engine = new ClassTeacherEngine(api, new MasterLessonsService(api, realtime, notifications), new CalendarLessonsService(api, realtime, notifications), notifications, realtime);
  // The facit: the engine of main, when a copy of its src is given, or this one judging a draft alone.
  let facit: ClassTeacherEngine = engine;
  if (OLD_TREE) {
    const old = require(`${OLD_TREE}/src/class-teacher/class-teacher-engine`) as typeof import('../../src/class-teacher/class-teacher-engine');
    const oldMasters = require(`${OLD_TREE}/src/calendar/master-lessons.service`) as typeof import('../../src/calendar/master-lessons.service');
    const oldCalendar = require(`${OLD_TREE}/src/calendar/calendar-lessons.service`) as typeof import('../../src/calendar/calendar-lessons.service');
    facit = new old.ClassTeacherEngine(api, new oldMasters.MasterLessonsService(api, realtime, notifications), new oldCalendar.CalendarLessonsService(api, realtime, notifications), notifications, realtime) as unknown as ClassTeacherEngine;
    console.log(`  (the facit is the engine of ${OLD_TREE})`);
  }

  /** The drafts of a school as the list reads them, judged one at a time (the facit) and with one scope for all of them (the new way). */
  const judge = async (world: World, mode: 'one' | 'scope', forTeacher: boolean) =>
    api.withRls(world.admin, async (tx: PrismaClient) => {
      const rows: ChangeRow[] = await tx.classTeacherChange.findMany({ where: { status: 'DRAFT' }, orderBy: [{ studentGroupId: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] });
      const scope = mode === 'scope' ? await engine.scopeFor(tx, rows) : undefined;
      const out: Array<[string, unknown]> = [];
      for (const row of rows) out.push([row.id, await (mode === 'scope' ? engine : facit).evaluate(tx, row, { ...(forTeacher ? { forTeacher: true } : {}), ...(scope ? { scope } : {}) })]);
      return out;
    });
  /** A verdict with its clashes in a fixed order: the clash rule reads the template with no ORDER BY, and says what it found in the order it found it. A date's lessons are read in one order (DATE_LESSON_ORDER). */
  const normal = (verdict: unknown): unknown => {
    const v = verdict as { state: string; conflicts?: unknown[] };
    return v.conflicts ? { ...v, conflicts: [...v.conflicts].map((c) => JSON.stringify(c)).sort() } : v;
  };

  try {
    await check(`(ls-a) ${WORLDS} random worlds: the same verdict for every draft, one at a time and with one scope for all of them, for the administrator and the class teacher, in both publication modes`, async () => {
      const states = new Map<string, number>();
      const kinds = new Map<string, number>();
      let judged = 0;
      let told = 0;
      for (let world = 1; world <= WORLDS; world += 1) {
        const seed = SEED * 1000 + world;
        const mode = world % 2 === 0 ? 'DRAFT' : 'DIRECT';
        const planted = await plant(api, seed, 3 + (world % 3), 6, mode);
        const rowsOf = new Map((await owner.query<{ id: string; kind: string }>(`SELECT id, kind::text AS kind FROM "ClassTeacherChanges" WHERE "schoolId" = $1`, [planted.schoolId])).rows.map((row) => [row.id, row]));
        for (const forTeacher of [false, true]) {
          const alone = await judge(planted, 'one', forTeacher);
          const together = await judge(planted, 'scope', forTeacher);
          assert.equal(together.length, alone.length, `world ${seed}: the same drafts`);
          for (const [index, [id, verdict]] of alone.entries()) {
            assert.equal(together[index]![0], id, `world ${seed}: the same order`);
            assert.deepEqual(normal(together[index]![1]), normal(verdict), `world ${seed} draft ${id} (${mode}${forTeacher ? ', for the class teacher' : ''}): the verdict`);
            if (forTeacher && mode === 'DRAFT') {
              const v = normal(together[index]![1]) as { state: string; conflicts?: string[] };
              // A school that publishes through a draft shows its draft grundschema to no teacher: a clash of a template lesson is named by its kind alone.
              const row = rowsOf.get(id)!;
              if (v.state === 'CONFLICT' && !row.kind.startsWith('OCCASION')) {
                for (const conflict of v.conflicts ?? []) assert.ok(!('other' in (JSON.parse(conflict) as object)), `world ${seed} draft ${id}: a class teacher is told whose lesson`);
                told += 1;
              }
            }
            if (!forTeacher) {
              const v = verdict as { state: string; conflicts?: Array<{ kind: string }>; removes?: unknown };
              states.set(v.state, (states.get(v.state) ?? 0) + 1);
              for (const conflict of v.conflicts ?? []) kinds.set(conflict.kind, (kinds.get(conflict.kind) ?? 0) + 1);
              if (v.removes) kinds.set('(removes)', (kinds.get('(removes)') ?? 0) + 1);
              judged += 1;
            }
          }
        }
        await owner.query(`DELETE FROM "Schools" WHERE id = $1`, [planted.schoolId]);
      }
      console.log(`       ${judged} drafts: ${[...states].map(([k, v]) => `${k} ${v}`).join(', ')}; clashes: ${[...kinds].map(([k, v]) => `${k} ${v}`).join(', ')}`);
      assert.ok((states.get('OK') ?? 0) > 0 && (states.get('CONFLICT') ?? 0) > 0 && (states.get('STALE') ?? 0) > 0 && (states.get('REFUSED') ?? 0) > 0, 'the drafts are clear, in a clash, old and refused');
      assert.ok((kinds.get('(removes)') ?? 0) > 0, 'a change of the template that takes dates away says how many');
      console.log(`       ${told} clashes of a draft grundschema told to a class teacher by their kind alone`);
      assert.ok(told > 0, 'a draft grundschema has clashes to be told by their kind');
    });

    await check('(ls-b) the statements: 50 drafts and 200 drafts cost the same, and not 29 for each', async () => {
      const count = async (world: World, mode: 'one' | 'scope' = 'scope'): Promise<number> => {
        let sent = 0;
        const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
        const original = prototype.query;
        prototype.query = function (this: Client, ...args: unknown[]) {
          sent += 1;
          return original.apply(this, args);
        };
        try {
          await judge(world, mode, false);
        } finally {
          prototype.query = original;
        }
        return sent;
      };
      const small = await plant(api, SEED * 1000 + 900, 5, 10, 'DIRECT', 'a');
      const big = await plant(api, SEED * 1000 + 901, 10, 20, 'DIRECT', 'b');
      const few = await count(small);
      const many = await count(big);
      const fewAlone = await count(small, 'one');
      const manyAlone = await count(big, 'one');
      console.log(`       ${small.drafts} drafts: ${few} statements (one at a time: ${fewAlone}); ${big.drafts} drafts: ${many} statements, ${(many * 0.02).toFixed(1)} s at 20 ms (one at a time: ${manyAlone}, ${(manyAlone * 0.02).toFixed(0)} s)`);
      assert.ok(many <= 400, `${big.drafts} drafts took ${many} statements: more than 8 s at 20 ms`);
      assert.ok(many <= few * 2, `${big.drafts} drafts took ${many} statements, ${small.drafts} took ${few}: the statements grow with the drafts`);
    });

    await check('(ls-c) the probe touched no row of any other school', async () => {
      await sweep();
      assert.equal(await strangersBefore(), before);
    });
  } finally {
    await sweep().catch((error) => console.error('sweep:', error));
    await api.$disconnect();
    await owner.end();
  }
  if (failures > 0) process.exit(1);
  console.log('probe-klasslarare-lista passed.');
}

void ClassTeacherAdminService;
void ClassTeacherService;

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
