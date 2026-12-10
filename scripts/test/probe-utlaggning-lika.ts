/**
 * Utläggningen skrivs i mängd (E9) against a real database, as the API role under RLS: samma tabeller, rad för rad, som förr.
 *
 *   WORLDS=40 SEED=1 \
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-utlaggning-lika.ts
 *
 * CalendarService.materialise lays a school's grundschema out as dated rows. It used to write each row with a nested create (about four statements a row); it now decides in
 * memory, as before, and writes the rows, their teachers, classes and pupils, the meals and the rasts as set statements (materialise-writes.ts).
 *
 *   (la) the same on random worlds: `materialise` as it was (legacy-calendar-service.ts, a copy of the file) and as it is lay the same world out, each in a transaction that is
 *        rolled back, and the whole tables of the school are compared row by row after each (CalendarLessons with their teachers, extra classes and named pupils, CalendarLunches,
 *        CalendarRasts), with what the function answers (created, cancelled, skipped, the window). A world is a few classes (and a teaching group) with lessons on every
 *        weekday: every-week, odd-week and even-week lessons, lessons with dates, parked ones, a co-teacher, a room, extra classes and named pupils; lov for the whole school and for
 *        some years; closures of a teacher, a room, a class and some years, whole days and hours; meals (with their weeks) and rasts (by year and weekday); rows that are there already
 *        (laid again they would be skipped), meals that are there already (replaced) and rasts that are there already (cleared); a window, and a "not before" of a draft publication;
 *   (lb) the statements do not depend on the number of rows: a school of 1 class (+ a teaching group) and one of 4 send the same statements, and the old function sent about four for each row.
 *
 * Its own school (slug probe-lika-utlaggning-*), swept whole after and before. The rows are in 2096.
 */
import { withoutTheBookingRule } from './booking-rule';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { CalendarServiceLegacy } from './legacy-calendar-service';

const MARKER = 'probe-lika-utlaggning';
const TZ = 'Europe/Stockholm';
const WORLDS = Number(process.env['WORLDS'] ?? '30');
const SEED = Number(process.env['SEED'] ?? '1');
const YEAR_START = '2096-08-13';
const YEAR_END = '2096-12-20';
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};

/** mulberry32: the worlds are the same for the same seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    chance: (p: number) => next() < p,
    int: (from: number, to: number) => from + Math.floor(next() * (to - from + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}

class RolledBack extends Error {}

/** The statements the client sends while `body` runs, counted at the driver. */
async function statementsDuring<T>(body: () => Promise<T>): Promise<{ result: T; sent: string[] }> {
  const sent: string[] = [];
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    sent.push(String(text).replace(/\s+/g, ' ').trim().slice(0, 70));
    return query.apply(this, args);
  };
  try {
    return { result: await body(), sent };
  } finally {
    prototype.query = query;
  }
}

const addDays = (date: string, days: number): string => {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const clock = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const hh = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

async function run(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(required('PROBE_OWNER_URL')) });
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  const sweep = () => owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  await sweep();
  let failures = 0;
  const check = async (label: string, body: () => Promise<void>) => {
    try {
      await body();
      console.log(`ok   ${label}`);
    } catch (error) {
      failures += 1;
      console.error(`FAIL ${label}\n     ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    }
  };
  const created = new CalendarService(api);
  const legacy = new CalendarServiceLegacy(api);

  try {
    const slug = `${MARKER}-a`;
    const school = await owner.school.create({ data: { name: slug, slug, timezone: TZ } });
    const S = school.id;
    const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT', extra: Record<string, unknown> = {}) =>
      owner.user.create({ data: { schoolId: S, authId: randomUUID(), role, firstName: key, lastName: 'Lika', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...(role === 'SCHOOL_ADMIN' ? { adminProfile: 'FULL' as const } : {}), ...extra } });
    const admin = await person('Admin', 'SCHOOL_ADMIN');
    const teachers = (await Promise.all(['T1', 'T2', 'T3', 'T4', 'T5'].map((key) => person(key, 'TEACHER')))).map((user) => user.id);
    const year = await owner.academicYear.create({ data: { schoolId: S, name: slug, startDate: new Date(YEAR_START), endDate: new Date(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
    const subjects = (await Promise.all([1, 2, 3].map((n) => owner.subject.create({ data: { schoolId: S, name: `${slug} ämne ${n}` } })))).map((subject) => subject.id);
    const rooms = (await Promise.all([1, 2, 3].map((n) => owner.room.create({ data: { schoolId: S, name: `${slug} sal ${n}`, capacity: 30 } })))).map((room) => room.id);
    const adminUser: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };

    interface World {
      description: string;
      dto: { academicYearId: string; fromDate?: string; toDate?: string };
      options: { notBefore?: Date };
      lessons: number;
    }

    /** A school's grundschema and what stands round it, and the way it is published. */
    async function buildWorld(seed: number, classCount: number, wide = false): Promise<World> {
      const r = rng(seed);
      // Everything of the last world goes (the rows and what hangs on them go with their lessons, the classes and the rest are made again). Another session's run on the same
      // database can take the version rows these deletes touch (SS12000's), and one of the two is then told to try again.
      const again = async <T>(body: () => Promise<T>): Promise<T> => {
        for (let attempt = 1; ; attempt += 1) {
          try {
            return await body();
          } catch (error) {
            if (attempt >= 5 || !String(error).includes('write conflict or a deadlock')) throw error;
            await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
          }
        }
      };
      await again(() => owner.calendarRast.deleteMany({ where: { schoolId: S } }));
      await again(() => owner.calendarLunch.deleteMany({ where: { schoolId: S } }));
      await again(() => owner.calendarLesson.deleteMany({ where: { schoolId: S } }));
      await again(() => owner.masterLesson.deleteMany({ where: { schoolId: S } }));
      await again(() => owner.lunchSitting.deleteMany({ where: { schoolId: S } }));
      await again(() => owner.rast.deleteMany({ where: { schoolId: S } }));
      await again(() => owner.schoolBreak.deleteMany({ where: { schoolId: S } }));
      await again(() => owner.availabilityConstraint.deleteMany({ where: { schoolId: S } }));
      await again(() => owner.user.deleteMany({ where: { schoolId: S, role: 'STUDENT' } }));
      await again(() => owner.studentGroup.deleteMany({ where: { schoolId: S } }));

      const groups: Array<{ id: string; grade: number | null }> = [];
      for (let index = 0; index < classCount; index += 1) {
        const grade = r.pick([4, 5, 6, 7, 8, 9] as const);
        const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: `${slug} K${index}-${seed}`, kind: 'CLASS', gradeLevel: grade } });
        groups.push({ id: group.id, grade });
      }
      const teaching = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: `${slug} grupp-${seed}`, kind: 'TEACHING_GROUP' } });
      groups.push({ id: teaching.id, grade: null });
      const pupils = await Promise.all([1, 2, 3, 4].map((n) => person(`E${n}-${seed}`, 'STUDENT')));

      const lessonDates: string[] = [];
      let lessons = 0;
      const perClass = wide ? 25 : r.int(2, 5);
      for (const group of groups) {
        for (let n = 0; n < perClass; n += 1) {
          const dayOfWeek = wide ? 1 + (n % 5) : r.int(1, 5);
          const startHour = wide ? 8 + Math.floor(n / 5) : r.int(8, 15);
          const kind = r.next();
          await owner.masterLesson.create({
            data: {
              schoolId: S,
              academicYearId: year.id,
              subjectId: r.pick(subjects),
              studentGroupId: group.id,
              teacherId: wide || r.chance(0.9) ? r.pick(teachers) : null,
              coTeacherId: !wide && r.chance(0.15) ? r.pick(teachers) : null,
              roomId: wide || r.chance(0.7) ? r.pick(rooms) : null,
              dayOfWeek,
              startTime: clock(hh(startHour)),
              endTime: clock(hh(startHour + 1)),
              recurrence: !wide && kind < 0.15 ? 'ODD_WEEKS' : !wide && kind < 0.3 ? 'EVEN_WEEKS' : 'ALL_WEEKS',
              startDate: !wide && r.chance(0.15) ? new Date(`${addDays(YEAR_START, 7 * r.int(1, 4))}T00:00:00.000Z`) : null,
              endDate: !wide && r.chance(0.15) ? new Date(`${addDays(YEAR_START, 7 * r.int(8, 14))}T00:00:00.000Z`) : null,
              isParked: !wide && r.chance(0.08),
              ...(!wide && r.chance(0.2) ? { extraGroups: { create: [{ studentGroupId: r.pick(groups).id }].filter((entry) => entry.studentGroupId !== group.id) } } : {}),
              ...(!wide && r.chance(0.15) ? { participants: { create: [{ studentId: r.pick(pupils).id }] } } : {}),
            },
          });
          lessons += 1;
          lessonDates.push(addDays(YEAR_START, 7 * r.int(0, 14) + (dayOfWeek - 1)));
        }
      }
      if (!wide) {
        // Lov: the whole school for a week, and some years for a few days.
        if (r.chance(0.5)) await owner.schoolBreak.create({ data: { schoolId: S, academicYearId: year.id, name: 'Lov', kind: 'HOLIDAY', startDate: new Date(`${addDays(YEAR_START, 7 * r.int(2, 8))}T00:00:00.000Z`), endDate: new Date(`${addDays(YEAR_START, 7 * r.int(9, 11))}T00:00:00.000Z`) } });
        if (r.chance(0.4)) await owner.schoolBreak.create({ data: { schoolId: S, academicYearId: year.id, name: 'Prao', kind: 'HOLIDAY', startDate: new Date(`${addDays(YEAR_START, 7 * r.int(1, 5))}T00:00:00.000Z`), endDate: new Date(`${addDays(YEAR_START, 7 * r.int(5, 7) + 4)}T00:00:00.000Z`), minGradeLevel: 7, maxGradeLevel: 9 } });
        // Closures: a teacher, a room, a class, some years; whole days and hours.
        for (let n = 0; n < r.int(0, 8); n += 1) {
          const resource = r.pick(['TEACHER', 'ROOM', 'STUDENT_GROUP', 'GRADE_LEVEL'] as const);
          const hours = r.chance(0.5);
          await owner.availabilityConstraint.create({
            data: {
              schoolId: S,
              resourceType: resource,
              userId: resource === 'TEACHER' ? r.pick(teachers) : null,
              roomId: resource === 'ROOM' ? r.pick(rooms) : null,
              studentGroupId: resource === 'STUDENT_GROUP' ? r.pick(groups).id : null,
              minGradeLevel: resource === 'GRADE_LEVEL' ? 4 : null,
              maxGradeLevel: resource === 'GRADE_LEVEL' ? r.pick([6, 9] as const) : null,
              date: new Date(`${r.pick(lessonDates)}T00:00:00.000Z`),
              startTime: clock(hours ? hh(r.int(8, 12)) : '00:00'),
              endTime: clock(hours ? hh(r.int(13, 16)) : '23:59'),
              type: 'UNAVAILABLE',
            },
          });
        }
        // Meals (with their weeks) and rasts (by year and weekday).
        for (const group of groups.filter((entry) => entry.grade !== null)) {
          for (const dayOfWeek of [1, 2, 3, 4, 5]) {
            if (!r.chance(0.6)) continue;
            const early = r.chance(0.5);
            await owner.lunchSitting.create({
              data: {
                schoolId: S,
                academicYearId: year.id,
                studentGroupId: group.id,
                dayOfWeek,
                startTime: clock(early ? '11:00' : '12:00'),
                endTime: clock(early ? '11:30' : '12:30'),
                startDate: r.chance(0.2) ? new Date(`${addDays(YEAR_START, 7 * r.int(1, 6))}T00:00:00.000Z`) : null,
                endDate: r.chance(0.2) ? new Date(`${addDays(YEAR_START, 7 * r.int(7, 14) + 6)}T00:00:00.000Z`) : null,
              },
            });
          }
        }
        for (let n = 0; n < r.int(0, 3); n += 1) {
          const span = r.pick([[0, 6], [0, 12], [4, 9], [7, 9], [7, 12], [4, 12]] as const);
          await owner.rast.create({ data: { schoolId: S, name: `Rast ${n}`, minGradeLevel: span[0], maxGradeLevel: span[1], dayOfWeek: r.chance(0.5) ? null : r.int(1, 5), startTime: clock(`${hh(9 + n)}`.replace(':00', ':20')), endTime: clock(`${hh(9 + n)}`.replace(':00', ':40')) } });
        }
        // Rows that are there already (laid again they would be skipped), meals that are there already (replaced) and rasts (cleared).
        const masters = await owner.masterLesson.findMany({ where: { schoolId: S }, select: { id: true, subjectId: true, studentGroupId: true, dayOfWeek: true, startTime: true, endTime: true } });
        for (const master of masters) {
          if (!r.chance(0.2)) continue;
          const date = addDays(YEAR_START, 7 * r.int(0, 14) + (master.dayOfWeek - 1));
          await owner.calendarLesson.create({
            data: { schoolId: S, masterLessonId: master.id, subjectId: master.subjectId, studentGroupId: master.studentGroupId, date: new Date(`${date}T00:00:00.000Z`), startsAt: new Date(`${date}T0${6 + r.int(0, 3)}:00:00.000Z`), endsAt: new Date(`${date}T10:00:00.000Z`), status: r.pick(['SCHEDULED', 'CANCELLED'] as const) },
          });
        }
        for (const group of groups.filter((entry) => entry.grade !== null).slice(0, 2)) {
          const date = addDays(YEAR_START, 7 * r.int(0, 10) + r.int(0, 4));
          await owner.calendarLunch.create({ data: { schoolId: S, studentGroupId: group.id, date: new Date(`${date}T00:00:00.000Z`), startsAt: new Date(`${date}T08:00:00.000Z`), endsAt: new Date(`${date}T08:15:00.000Z`) } });
          await owner.calendarRast.create({ data: { schoolId: S, studentGroupId: group.id, name: 'Gammal rast', date: new Date(`${date}T00:00:00.000Z`), startsAt: new Date(`${date}T07:00:00.000Z`), endsAt: new Date(`${date}T07:10:00.000Z`) } });
        }
      } else {
        for (const group of groups.filter((entry) => entry.grade !== null)) {
          for (const dayOfWeek of [1, 2, 3, 4, 5]) {
            await owner.lunchSitting.create({ data: { schoolId: S, academicYearId: year.id, studentGroupId: group.id, dayOfWeek, startTime: clock('11:30'), endTime: clock('12:00') } });
          }
        }
        await owner.rast.create({ data: { schoolId: S, name: 'Förmiddagsrast', minGradeLevel: 0, maxGradeLevel: 12, dayOfWeek: null, startTime: clock('09:30'), endTime: clock('09:50') } });
      }

      // The window and the clock of the publication.
      const dto: World['dto'] = { academicYearId: year.id };
      if (!wide && r.chance(0.4)) {
        dto.fromDate = addDays(YEAR_START, 7 * r.int(0, 4));
        dto.toDate = addDays(YEAR_START, 7 * r.int(6, 14) + 6);
      }
      const options: World['options'] = {};
      if (!wide && r.chance(0.3)) options.notBefore = new Date(`${addDays(YEAR_START, 7 * r.int(1, 8))}T09:00:00.000Z`);
      return { description: `seed ${seed}: ${classCount} classes, ${lessons} lessons${dto.fromDate ? `, window ${dto.fromDate}..${dto.toDate}` : ''}${options.notBefore ? ', notBefore' : ''}`, dto, options, lessons };
    }

    /** The whole tables of the school after one run (rolled back), and what the function answered. */
    const runIn = async (service: { materialise: (...args: never[]) => Promise<unknown> }, world: World) => {
      let outcome: unknown;
      try {
        await api.withRls(adminUser, async (tx) => {
          const result = await (service as unknown as CalendarService).materialise(tx, S, world.dto as never, world.options as never);
          const lessons = await tx.$queryRaw<Array<Record<string, unknown>>>`
            SELECT c."masterLessonId", c."date"::text AS "date", c."roomId", c."subjectId", c."studentGroupId", c."startsAt", c."endsAt", c."status"::text AS "status", c."note", c."cancelCause"::text AS "cancelCause",
                   ARRAY(SELECT t."teacherId" || ':' || t."role"::text FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c."id" ORDER BY 1) AS "teachers",
                   ARRAY(SELECT g."studentGroupId"::text FROM "CalendarLessonGroups" g WHERE g."calendarLessonId" = c."id" ORDER BY 1) AS "extraGroups",
                   ARRAY(SELECT p."studentId"::text FROM "CalendarLessonStudents" p WHERE p."calendarLessonId" = c."id" ORDER BY 1) AS "pupils"
              FROM "CalendarLessons" c WHERE c."schoolId" = ${S}::uuid ORDER BY c."masterLessonId", c."date", c."startsAt"`;
          const lunches = await tx.$queryRaw<Array<Record<string, unknown>>>`
            SELECT "studentGroupId", "date"::text AS "date", "startsAt", "endsAt" FROM "CalendarLunches" WHERE "schoolId" = ${S}::uuid ORDER BY "studentGroupId", "date"`;
          const rasts = await tx.$queryRaw<Array<Record<string, unknown>>>`
            SELECT "studentGroupId", "date"::text AS "date", "name", "startsAt", "endsAt" FROM "CalendarRasts" WHERE "schoolId" = ${S}::uuid ORDER BY "studentGroupId", "date", "startsAt", "name"`;
          outcome = { result, lessons, lunches, rasts };
          throw new RolledBack();
        });
      } catch (error) {
        if (!(error instanceof RolledBack)) throw error;
      }
      return JSON.parse(JSON.stringify(outcome)) as { result: unknown; lessons: unknown[]; lunches: unknown[]; rasts: unknown[] };
    };

    await check(`(la) ${WORLDS} random worlds: the same tables, row by row, and the same answers, from materialise as it was and as it is`, async () => {
      let laid = 0;
      let cancelled = 0;
      let meals = 0;
      for (let index = 0; index < WORLDS; index += 1) {
        const r = rng(SEED * 7919 + index);
        const world = await buildWorld(SEED * 1000 + index, r.int(1, 4));
        const old = await runIn(legacy, world).catch((error: unknown) => ({ error: String(error).split('\n')[0] }));
        const now = await runIn(created, world).catch((error: unknown) => ({ error: String(error).split('\n')[0] }));
        assert.deepEqual(now, old, world.description);
        if ('lessons' in old) {
          laid += old.lessons.length;
          cancelled += (old.lessons as Array<{ status: string }>).filter((row) => row.status === 'CANCELLED').length;
          meals += old.lunches.length + old.rasts.length;
        }
      }
      assert.ok(laid > WORLDS * 10, `the worlds lay rows out (${laid}): the comparison is of something`);
      console.log(`        (la) ${laid} rows laid in all (${cancelled} of them cancelled by the world's closures), ${meals} meals and rasts`);
    });

    await check('(lb) the statements do not depend on the number of rows: 1 class and 4 send the same statements (the old function sent about four for each row)', async () => {
      const counts: Record<string, number> = {};
      for (const classCount of [1, 4]) {
        const world = await buildWorld(777, classCount, true);
        for (const [service, who] of [[created, 'new'], [legacy, 'old']] as const) {
          let sent: string[] = [];
          try {
            await api.withRls(
              adminUser,
              async (tx) => {
                sent = (await statementsDuring(() => (service as CalendarService).materialise(tx, S, world.dto as never, world.options as never))).sent;
                throw new RolledBack();
              },
              { timeoutMs: 600_000 },
            );
          } catch (error) {
            if (!(error instanceof RolledBack)) throw error;
          }
          counts[`${who} ${classCount}`] = sent.length;
        }
      }
      console.log(`        (lb) ${JSON.stringify(counts)}`);
      assert.equal(counts['new 1'], counts['new 4'], 'the new function sends as many statements for 4 classes as for 1');
      assert.ok(counts['new 4']! <= 60, `and a handful: ${counts['new 4']}`);
      assert.ok(counts['old 4']! > counts['old 1']! * 2, `the old one sent more for more rows (${counts['old 1']} and ${counts['old 4']})`);
    });
  } finally {
    await sweep().catch((error) => console.error('sweep:', error));
    await api.$disconnect();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nutlaggning-lika probe passed.');
}


/**
 * The worlds are random states of the school's tables, drawn to compare two ways of laying out the year, not timetables. The rule that a teacher, a room and a class are held once at a time (the triggers of 20270331090000, D1) is off for the run (booking-rule.ts).
 */
async function main(): Promise<void> {
  const control = new PrismaClient({ adapter: createPgAdapter(required('PROBE_OWNER_URL')) });
  try {
    await withoutTheBookingRule((statement) => control.$executeRawUnsafe(statement), run);
  } finally {
    await control.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
