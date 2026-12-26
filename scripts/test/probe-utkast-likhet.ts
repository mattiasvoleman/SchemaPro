/**
 * The publication of a draft reads its rows ahead and writes them in sets (g631 F2, src/calendar/hold-lesson-rows.ts) and does what it did lesson by lesson, against
 * a real database, as the API role under RLS (g692 M-2).
 *
 *   WORLDS=30 SEED=1 \
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-utkast-likhet.ts
 *
 * Each world is a small school published for eight weeks and switched to Utkast, with what a school does with published rows (a vikarie, a note, a lesson log, a
 * cancellation, a room for a day, attendance, a second row of a lesson in a week), closures and lov, and a draft changed in every way (a lesson moved, given another
 * teacher or room or weeks, its classes or pupils changed, removed, made again, a new one), sometimes published once from a date and changed back. `carryDraft` is run
 * twice on it, each in a transaction that is rolled back: THE OLD WAY, with the hold and the read ahead replaced by nothing (each lesson then reads, holds and writes
 * by itself, as it did), and the new. What it answers, the rows with their teachers, classes and pupils, the lesson logs, the attendance and the pending removals
 * must be the same, row for row. The worlds as a whole must have adopted, taken and moved rows, or the comparison shows nothing.
 *
 * Its own schools (slug probe-likhet-*), dropped after each world.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { DraftService } from '../../src/publication/draft.service';
import { carryDraft } from '../../src/publication/draft-publish';
import { PublicationsService } from '../../src/publication/publications.service';
import { readDraftMasters } from '../../src/publication/published-grundschema';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';

const MARKER = 'probe-likhet';
const TZ = 'Europe/Stockholm';
const WORLDS = Number(process.env['WORLDS'] ?? '30');
const SEED = Number(process.env['SEED'] ?? '1');
const YEAR_START = '2096-08-13';
const YEAR_END = '2097-06-11';
const PUBLISHED_TO = '2096-10-07';
const SLOTS: [string, string][] = [['08:00', '08:50'], ['09:00', '09:50'], ['10:10', '11:00'], ['11:10', '12:00'], ['13:00', '13:50'], ['14:00', '14:50']];
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};
const clock = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);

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
  const int = (from: number, to: number) => from + Math.floor(next() * (to - from + 1));
  return {
    int,
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    some: <T>(items: readonly T[], count: number): T[] => {
      const copy = [...items];
      for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = int(0, i);
        [copy[i], copy[j]] = [copy[j]!, copy[i]!];
      }
      return copy.slice(0, count);
    },
  };
}

class RolledBack extends Error {
  constructor(readonly value: unknown) {
    super('rolled back');
  }
}

/** Maps, Dates and the order of lists made comparable. */
function plain(value: unknown): unknown {
  if (value instanceof Map) return plain([...value.entries()]);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(plain).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, plain(entry)]));
  return value;
}

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(required('PROBE_OWNER_URL')) });
  const sql = new Client({ connectionString: required('PROBE_OWNER_URL') });
  await sql.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined, notifyLessonChanged: async () => undefined, notifyLessonsChanged: async () => undefined, notifyCoverBoardChanged: () => undefined };
  const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false, enqueue: async () => undefined } as never);
  const calendar = new CalendarService(api);
  const versions = new ScheduleVersionsService(api, notifications);
  const publications = new PublicationsService(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime as never, versions);
  const drafts = new DraftService(api, calendar, versions, realtime as never);
  const reach = new DirectReachService(api);

  // The two ways of the move: the hold and the read ahead taken out of the module (each lesson then reads, holds and writes its own rows, as before), and in.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const holds = require('../../src/calendar/hold-lesson-rows') as Record<string, unknown>;
  const real = { carry: holds['holdRowsForCarry'], read: holds['readRowsAhead'] };
  const oldWay = (old: boolean) => {
    holds['holdRowsForCarry'] = old ? async () => undefined : real.carry;
    holds['readRowsAhead'] = old ? async () => new Map() : real.read;
  };

  const sweep = (slug: string) => owner.school.deleteMany({ where: { slug: { startsWith: slug } } });
  await sweep(`${MARKER}-`);
  const totals = { worlds: 0, adopted: 0, removed: 0, moved: 0, madeAgain: 0, twins: 0, vikaries: 0, pending: 0 };
  let failures = 0;

  try {
    for (let seed = SEED; seed < SEED + WORLDS; seed += 1) {
      const r = rng(seed);
      const slug = `${MARKER}-${seed}`;
      oldWay(true);
      const school = await owner.school.create({ data: { name: slug, slug, timezone: TZ } });
      const S = school.id;
      const person = (key: string, role: string, extra: Record<string, unknown> = {}) =>
        owner.user.create({ data: { schoolId: S, authId: randomUUID(), role: role as never, firstName: key, lastName: 'Likhet', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
      const adminRow = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
      const admin: AuthenticatedUser = { authId: adminRow.authId, userId: adminRow.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
      const teachers: string[] = [];
      for (let t = 1; t <= 4; t += 1) teachers.push((await person(`T${t}`, 'TEACHER')).id);
      const rooms: string[] = [];
      for (let i = 1; i <= 3; i += 1) rooms.push((await owner.room.create({ data: { schoolId: S, name: `${slug} sal ${i}`, capacity: 40 } })).id);
      const year = await owner.academicYear.create({ data: { schoolId: S, name: slug, startDate: new Date(YEAR_START), endDate: new Date(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
      const subjects: string[] = [];
      for (const name of ['Sv', 'Ma', 'En']) subjects.push((await owner.subject.create({ data: { schoolId: S, name: `${name} ${slug}` } })).id);
      const classes: string[] = [];
      for (const name of ['7A', '7B', '7C']) classes.push((await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: `${slug} ${name}`, kind: 'CLASS', gradeLevel: 7 } })).id);
      const teaching = (await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: `${slug} Ma7`, kind: 'TEACHING_GROUP', gradeLevel: 7 } })).id;
      const pupils: string[] = [];
      for (const [c, cls] of classes.entries()) for (let p = 0; p < 3; p += 1) pupils.push((await person(`P${c}${p}`, 'STUDENT', { studentGroupId: cls })).id);
      for (const pupil of r.some(pupils, 3)) await owner.studentGroupMember.create({ data: { schoolId: S, studentGroupId: teaching, studentId: pupil } });

      const used = new Set<string>();
      const freeSlot = (group: string): [number, number] | null => {
        for (let tries = 0; tries < 30; tries += 1) {
          const [day, slot] = [r.int(1, 5), r.int(0, SLOTS.length - 1)];
          if (!used.has(`${group}:${day}:${slot}`)) {
            used.add(`${group}:${day}:${slot}`);
            return [day, slot];
          }
        }
        return null;
      };
      const makeMaster = async () => {
        const group = r.pick(classes);
        const where = freeSlot(group);
        if (!where) return;
        await owner.masterLesson
          .create({
            data: {
              schoolId: S, academicYearId: year.id, subjectId: r.pick(subjects), studentGroupId: group, teacherId: r.pick(teachers), roomId: r.chance(0.5) ? r.pick(rooms) : null,
              dayOfWeek: where[0], startTime: clock(SLOTS[where[1]]![0]), endTime: clock(SLOTS[where[1]]![1]),
              extraGroups: { create: r.chance(0.25) ? [{ studentGroupId: teaching }] : [] },
              participants: { create: r.chance(0.2) ? r.some(pupils, 1).map((studentId) => ({ studentId })) : [] },
            },
          })
          // D1 refuses a teacher or a room twice at one time: such a lesson is left out.
          .catch(() => undefined);
      };
      for (let m = r.int(8, 12); m > 0; m -= 1) await makeMaster();

      await publications.legacyPublish({ academicYearId: year.id, fromDate: YEAR_START, toDate: PUBLISHED_TO } as never, admin);
      await reach.acknowledge(admin);
      await drafts.switchMode('DRAFT', admin);

      // What the school did with the published rows. In an order the seed alone decides (a class has one lesson at a time), never by id: the ids are random, and a world that
      // differs from run to run is a check that fails some runs.
      const rows = (await sql.query<{ id: string; date: string }>(`SELECT c.id, c.date::text AS date FROM "CalendarLessons" c JOIN "StudentGroups" g ON g.id = c."studentGroupId" WHERE c."schoolId" = $1 ORDER BY c.date, c."startsAt", g.name`, [S])).rows;
      for (const row of rows) {
        if (!r.chance(0.22)) continue;
        const kind = r.pick([0, 1, 2, 3, 3, 4, 5, 6, 6]);
        if (kind === 0) {
          await sql.query(`DELETE FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = $1`, [row.id]);
          await sql.query(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, 'SUBSTITUTE')`, [S, row.id, r.pick(teachers)]);
          totals.vikaries += 1;
        } else if (kind === 1) await sql.query(`UPDATE "CalendarLessons" SET note = 'Prov', "updatedAt" = now() WHERE id = $1`, [row.id]);
        else if (kind === 2) await sql.query(`INSERT INTO "LessonLogs" ("schoolId", "calendarLessonId", topic, "updatedAt") VALUES ($1, $2, 'Bråk', now())`, [S, row.id]);
        else if (kind === 3) await sql.query(`UPDATE "CalendarLessons" SET status = 'CANCELLED', "updatedAt" = now() WHERE id = $1`, [row.id]);
        else if (kind === 4) await sql.query(`UPDATE "CalendarLessons" SET "roomId" = $2, "updatedAt" = now() WHERE id = $1`, [row.id, r.pick(rooms)]);
        else if (kind === 5) await sql.query(`INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES ($1, $2, $3, 'PRESENT', now())`, [S, row.id, r.pick(pupils)]);
        else {
          // A second row of the lesson in its week, a day later (NO TWIN: the rows that stay and the rows that compete for a day), sometimes cancelled.
          const copy = await sql.query<{ id: string }>(
            `INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", "date", "startsAt", "endsAt", status, "updatedAt")
             SELECT "schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", "date" + 1, "startsAt" + interval '1 day', "endsAt" + interval '1 day', $2::"LessonStatus", now()
               FROM "CalendarLessons" WHERE id = $1 AND extract(isodow FROM "date") < 5 RETURNING id`,
            [row.id, r.chance(0.5) ? 'CANCELLED' : 'SCHEDULED'],
          );
          if (copy.rows[0]) totals.twins += 1;
        }
      }
      const someDate = () => r.pick(rows).date;
      for (let k = r.int(0, 2); k > 0; k -= 1) {
        const teacher = r.chance(0.5);
        await owner.availabilityConstraint.create({ data: { schoolId: S, resourceType: teacher ? 'TEACHER' : 'ROOM', userId: teacher ? r.pick(teachers) : null, roomId: teacher ? null : r.pick(rooms), date: new Date(`${someDate()}T00:00:00Z`), startTime: clock('07:00'), endTime: clock('17:00'), type: 'UNAVAILABLE' } });
      }
      if (r.chance(0.4)) {
        const from = someDate();
        await owner.schoolBreak.create({ data: { schoolId: S, academicYearId: year.id, name: 'Lov', startDate: new Date(from), endDate: new Date(Date.parse(from) + r.int(0, 3) * 86_400_000) } });
      }

      // The draft is changed.
      const inOrder = [{ dayOfWeek: 'asc' as const }, { startTime: 'asc' as const }, { studentGroup: { name: 'asc' as const } }];
      const before = await owner.masterLesson.findMany({ where: { schoolId: S }, include: { extraGroups: true, participants: true }, orderBy: inOrder });
      const originalDay = new Map(before.map((m) => [m.id, m.dayOfWeek]));
      const change = (id: string, data: Record<string, unknown>) => owner.masterLesson.update({ where: { id }, data }).catch(() => undefined);
      for (const m of before) {
        const kind = r.int(0, 9);
        if (kind === 0) await change(m.id, { dayOfWeek: (m.dayOfWeek % 5) + 1 });
        else if (kind === 1) await change(m.id, { teacherId: r.pick(teachers.filter((t) => t !== m.teacherId)) });
        else if (kind === 2) await change(m.id, { teacherId: r.pick(teachers.filter((t) => t !== m.teacherId)), dayOfWeek: (m.dayOfWeek % 5) + 1 });
        else if (kind === 3) await change(m.id, { roomId: r.pick(rooms), startTime: clock(SLOTS[5]![0]), endTime: clock(SLOTS[5]![1]) });
        else if (kind === 4) await change(m.id, r.chance(0.5) ? { recurrence: 'ODD_WEEKS' } : { endDate: new Date(`${someDate()}T00:00:00Z`) });
        else if (kind === 5) {
          if (m.extraGroups.length > 0) await owner.masterLessonGroup.delete({ where: { id: m.extraGroups[0]!.id } });
          else await owner.masterLessonGroup.create({ data: { schoolId: S, masterLessonId: m.id, studentGroupId: teaching } }).catch(() => undefined);
          const pupil = r.pick(pupils);
          if (!m.participants.some((p) => p.studentId === pupil)) await owner.masterLessonStudent.create({ data: { schoolId: S, masterLessonId: m.id, studentId: pupil } }).catch(() => undefined);
        } else if (kind === 6) await owner.masterLesson.delete({ where: { id: m.id } });
        else if (kind === 7) {
          // Made again under a new id, in ONE transaction (D1 judges at COMMIT): the same, or in another room. Its rows are adopted or taken.
          const { id: _id, createdAt: _c, updatedAt: _u, trayRows: _t, extraGroups, participants, ...data } = m;
          await owner
            .$transaction([
              owner.masterLesson.delete({ where: { id: m.id } }),
              owner.masterLesson.create({
                data: {
                  ...data,
                  roomId: r.chance(0.7) ? m.roomId : r.pick(rooms),
                  extraGroups: { create: extraGroups.map((e) => ({ studentGroupId: e.studentGroupId })) },
                  participants: { create: participants.map((p) => ({ studentId: p.studentId })) },
                },
              }),
            ])
            .then(() => (totals.madeAgain += 1))
            .catch(() => undefined);
        }
      }
      for (let k = r.int(0, 2); k > 0; k -= 1) await makeMaster();

      // Sometimes the draft has been published once from a date already (two segments), and lessons moved then are moved back, onto rows that stayed (NO TWIN).
      const future = [...new Set(rows.map((row) => row.date))].filter((date) => date > YEAR_START);
      if (r.chance(0.5)) {
        await publications.publish({ academicYearId: year.id, acknowledgeWarnings: true, validFrom: r.pick(future) } as never, admin);
        for (const m of await owner.masterLesson.findMany({ where: { schoolId: S }, select: { id: true, dayOfWeek: true }, orderBy: inOrder })) {
          const original = originalDay.get(m.id);
          const to = original !== undefined && original !== m.dayOfWeek && r.chance(0.7) ? original : r.chance(0.3) ? (m.dayOfWeek % 5) + 1 : null;
          if (to !== null) await change(m.id, { dayOfWeek: to });
        }
      }
      const validFrom = r.chance(0.5) ? r.pick(future) : YEAR_START;
      const now = new Date();

      /** carryDraft in a transaction that is rolled back: what it answers, and the school's rows as it left them. */
      const run = async (old: boolean) => {
        oldWay(old);
        try {
          await api.withRls(
            admin,
            async (tx) => {
              const carry = await carryDraft(tx, { schoolId: S, academicYearId: year.id, timezone: TZ, validFrom, validTo: YEAR_END, yearEnd: YEAR_END, masters: await readDraftMasters(tx, year.id), now });
              const state = await tx.$queryRawUnsafe(
                `SELECT c."id", to_jsonb(c) - 'id' - 'createdAt' - 'updatedAt' AS "row",
                   (SELECT coalesce(jsonb_agg(jsonb_build_object('teacher', t."teacherId", 'role', t."role") ORDER BY t."teacherId", t."role"), '[]') FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c."id") AS "teachers",
                   (SELECT coalesce(jsonb_agg(g."studentGroupId" ORDER BY g."studentGroupId"), '[]') FROM "CalendarLessonGroups" g WHERE g."calendarLessonId" = c."id") AS "groups",
                   (SELECT coalesce(jsonb_agg(jsonb_build_object('pupil', p."studentId", 'move', p."moveId") ORDER BY p."studentId"), '[]') FROM "CalendarLessonStudents" p WHERE p."calendarLessonId" = c."id") AS "pupils",
                   (SELECT count(*)::int FROM "LessonLogs" l WHERE l."calendarLessonId" = c."id") AS "logs",
                   (SELECT count(*)::int FROM "AttendanceRecords" a WHERE a."calendarLessonId" = c."id") AS "attendance"
                 FROM "CalendarLessons" c WHERE c."schoolId" = $1::uuid ORDER BY c."id"`,
                S,
              );
              const pending = await tx.$queryRawUnsafe(`SELECT "calendarLessonId", "masterLessonId" FROM "PublicationPendingRemovals" WHERE "academicYearId" = $1::uuid ORDER BY 1`, year.id);
              throw new RolledBack({ carry: plain(carry), state, pending });
            },
            { timeoutMs: 60_000 },
          );
        } catch (error) {
          if (error instanceof RolledBack) return error.value as { carry: Record<string, unknown>; state: unknown[]; pending: unknown[] };
          throw error;
        }
        throw new Error('the transaction did not roll back');
      };

      try {
        const old = await run(true);
        const now_ = await run(false);
        assert.deepEqual(now_.carry, old.carry, 'what carryDraft answers');
        assert.deepEqual(JSON.parse(JSON.stringify(now_.state)), JSON.parse(JSON.stringify(old.state)), 'the rows, with their teachers, classes, pupils, logs and attendance');
        assert.deepEqual(now_.pending, old.pending, 'the pending removals');
        totals.worlds += 1;
        totals.adopted += Number(old.carry['adopted']);
        totals.removed += Number(old.carry['removed']);
        totals.moved += Number(old.carry['moved']);
        totals.pending += rows.length;
      } catch (error) {
        failures += 1;
        console.error(`FAIL seed ${seed}: ${error instanceof Error ? error.message.slice(0, 2_000) : String(error)}`);
      } finally {
        oldWay(true);
        await sweep(slug);
      }
    }
    console.log(`  ${totals.worlds} worlds the same: moved ${totals.moved}, taken ${totals.removed}, adopted ${totals.adopted}, lessons made again ${totals.madeAgain}, second rows ${totals.twins}, vikaries ${totals.vikaries}`);
    // The comparison shows nothing if the worlds never adopt, take or move a row, or never have a row beside another.
    assert.ok(totals.adopted > 0 && totals.removed > 0 && totals.moved > 0 && totals.twins > 0 && totals.vikaries > 0, 'the worlds adopt, take and move rows, with second rows and vikaries');
    if (failures === 0) console.log('  ok  the publication reads its rows ahead and writes the same as it did lesson by lesson');
  } finally {
    holds['holdRowsForCarry'] = real.carry;
    holds['readRowsAhead'] = real.read;
    await sweep(`${MARKER}-`);
    await api.$disconnect();
    await owner.$disconnect();
    await sql.end();
  }
  if (failures > 0) {
    console.error(`${failures} world(s) differ.`);
    process.exit(1);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
