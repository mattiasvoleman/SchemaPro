// Sond: en delad lärares dag på den andra skolan (20270421090000) mot en riktig databas. app.shared_teacher_day är det som vikarietavlan, Skolans dag, en
// flyttad lektion och provvakterna frågar. app.shared_teacher_busy, veckoläsningen, delar dess parregel och grundschemaregel och ska svara som före den.
//
// "Här" är skolan som frågar, "där" den andra skolan vars tider läses.
//
//   as-a  veckoläsningen: definitionen från 20261217090000, ordagrant, mot den nya över slumpade världar; samma rader för varje intervall
//   as-b  dagläsningen mot ett eget orakel över slumpade världar: flyttar, vikarier, inställda, medlärare, parkerade, perioder, udda och jämna veckor,
//         lektioner utan grundschema, i lika och olika tidszoner
//   as-c  flytt samma dag, annan dag och tillbaka; två pass som bytt plats; vikarie på en annans flyttade pass vid samma tid som den egna lektionen
//   as-d  udda och jämn vecka över årsskiftet med vecka 53
//   as-e  olika tidszoner, och veckorna då sommartiden börjar olika dag
//   as-f  gatewayens läsning (readElsewhere) genom adaptern: en fråga för flera datum, gångtiden och skolans namn
//   as-g  med 60 klasser där: varje läsning av kalendern går på ett index
//   as-h  vikarietavlans och Ångras frågor som administratören här: parens kolumn, vikarien där, och bara en markerad lärare frågas om
//
// Körs som de andra: DATABASE_URL (app_authenticated) och PROBE_OWNER_URL (ägaren). Skapar egna skolor och en egen huvudman (probe-andra-*) och tar bort dem.
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { readElsewhere } from '../../src/common/other-school-day';
import { zonedTimeToUtc } from '../../src/common/utils/time';
import { pairsStatement, type PairRow } from '../../src/cover/cover-board';
import { askElsewhere, askRestored } from '../../src/cover/cover-elsewhere';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';

const MARKER = 'probe-andra';
const YEAR_START = '2026-08-17';
const YEAR_END = '2027-06-11';
const WORLDS = 40;

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const clock = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const plus = (date: string, days: number) => new Date(day(date).getTime() + days * 86_400_000).toISOString().slice(0, 10);
const isodow = (date: string) => ((day(date).getUTCDay() + 6) % 7) + 1;
/** The ISO week of a date, as Postgres' extract(week) gives it. */
function isoWeek(date: string): number {
  const thursday = day(plus(date, 4 - isodow(date)));
  return Math.floor((thursday.getTime() - Date.UTC(thursday.getUTCFullYear(), 0, 1)) / (7 * 86_400_000)) + 1;
}
const clockIn = (instant: Date, timeZone: string) => new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(instant);
/** A wall clock of `from` on `date`, said as the wall clock of `to`. */
const across = (date: string, hhmm: string, from: string, to: string) => clockIn(zonedTimeToUtc(date, hhmm, from), to);

/** A seeded generator, so that a failing world can be run again. */
function random(seed: number): { int: (below: number) => number; chance: (p: number) => boolean; pick: <T>(of: readonly T[]) => T } {
  let state = seed * 2654435761 + 1;
  const next = () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
  const int = (below: number) => Math.floor(next() * below);
  return { int, chance: (p) => next() < p, pick: (of) => of[int(of.length)]! };
}

let failures = 0;
async function check(label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
    console.log(`ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${label}\n     ${error instanceof Error ? error.message.split('\n').join('\n     ') : String(error)}`);
  }
}

/** The week read as 20261217090000 made it, word for word, in the session's temporary schema. */
const AS_BEFORE = `
CREATE FUNCTION pg_temp.as_before(p_from date, p_to date)
RETURNS TABLE (teacher_id uuid, school_id uuid, day_of_week integer, start_time time, end_time time,
               recurrence "LessonRecurrence", start_date date, end_date date, travel_minutes integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  WITH shared AS (
    -- Both schools' marks, one login (app.shared_teachers()).
    SELECT own."id" AS own_id, other."id" AS other_id, other."schoolId" AS other_school, own."schoolId" AS own_school
      FROM "SharedTeacherMarks" mine
      JOIN "Users" own ON own."id" = mine."teacherId" AND own."schoolId" = mine."schoolId"
      JOIN "Users" other ON other."authId" = own."authId" AND other."schoolId" = mine."withSchoolId"
      JOIN "SharedTeacherMarks" theirs ON theirs."teacherId" = other."id" AND theirs."withSchoolId" = own."schoolId"
     WHERE mine."schoolId" = (select app.current_school_id())
       AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
       AND (select app.current_user_may('SCHEMALAGGNING', false))
       AND own."isActive" AND own."role" IN ('TEACHER', 'SCHOOL_ADMIN')
       AND other."isActive" AND other."role" IN ('TEACHER', 'SCHOOL_ADMIN')
       AND other."schoolId" = ANY ((select app.same_huvudman_school_ids())::uuid[])
       -- The chosen school plans teaching for the teacher.
       AND (EXISTS (SELECT 1 FROM "TeachingRequirements" r
                     WHERE r."schoolId" = own."schoolId" AND (r."teacherId" = own."id" OR r."coTeacherId" = own."id"))
            OR EXISTS (SELECT 1 FROM "TeachingRequirementShares" sh
                        WHERE sh."schoolId" = own."schoolId" AND sh."teacherId" = own."id")
            OR EXISTS (SELECT 1 FROM "MasterLessons" ml
                        WHERE ml."schoolId" = own."schoolId" AND (ml."teacherId" = own."id" OR ml."coTeacherId" = own."id")))
  )
  SELECT sh.own_id, sh.other_school, m."dayOfWeek", m."startTime", m."endTime", m."recurrence",
         coalesce(m."startDate", y."startDate"), coalesce(m."endDate", y."endDate"), tt."minutes"
    FROM shared sh
    JOIN "MasterLessons" m ON m."schoolId" = sh.other_school
                          AND (m."teacherId" = sh.other_id OR m."coTeacherId" = sh.other_id)
    JOIN "AcademicYears" y ON y."id" = m."academicYearId" AND y."schoolId" = m."schoolId"
    LEFT JOIN "SchoolTravelTimes" tt ON tt."schoolAId" = least(sh.own_school, sh.other_school)
                                    AND tt."schoolBId" = greatest(sh.own_school, sh.other_school)
   WHERE NOT m."isParked"
     AND p_from IS NOT NULL AND p_to IS NOT NULL AND p_from <= p_to
     AND coalesce(m."startDate", y."startDate") <= p_to
     AND coalesce(m."endDate", y."endDate") >= p_from
   ORDER BY sh.own_id, sh.other_school, m."dayOfWeek", m."startTime", m."endTime"
$$`;

interface School {
  id: string;
  name: string;
  timezone: string;
  yearId: string;
  subjectId: string;
  classes: string[];
  /** T's row at the school, a colleague's, and the administrator. */
  t: string;
  other: string;
  admin: AuthenticatedUser;
}

interface Master {
  id: string;
  dow: number;
  start: string;
  end: string;
  recurrence: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS';
  from: string | null;
  to: string | null;
  parked: boolean;
  lead: string | null;
  co: string | null;
  klass: string;
}

interface Dated {
  master: Master | null;
  date: string;
  start: string;
  end: string;
  status: 'SCHEDULED' | 'CANCELLED' | 'COMPLETED' | 'RESCHEDULED';
  teachers: string[];
  movedFrom: { date: string; start: string; end: string } | null;
}

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(required('PROBE_OWNER_URL')) });
  const sql = new Client({ connectionString: required('PROBE_OWNER_URL') });
  await sql.connect();
  const api = new PrismaService();
  await api.onModuleInit();

  const sweep = async () => {
    await sql.query(`DELETE FROM "HuvudmanSchools" WHERE "huvudmanId" IN (SELECT id FROM "Huvudmen" WHERE name = $1)`, [MARKER]);
    await sql.query(`DELETE FROM "Huvudmen" WHERE name = $1`, [MARKER]);
    await owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  };
  await sweep();

  try {
    const huvudman = (await sql.query<{ id: string }>(`INSERT INTO "Huvudmen" (name) VALUES ($1) RETURNING id`, [MARKER])).rows[0]!.id;
    const login = randomUUID();

    const school = async (key: string, classes: number): Promise<School> => {
      const slug = `${MARKER}-${key}`;
      const row = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
      await sql.query(`INSERT INTO "HuvudmanSchools" ("schoolId", "huvudmanId") VALUES ($1, $2)`, [row.id, huvudman]);
      const person = (name: string, role: string, extra: Record<string, unknown> = {}) =>
        owner.user.create({ data: { schoolId: row.id, authId: randomUUID(), role: role as never, firstName: name, lastName: 'Andra', email: `${name.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
      const adminRow = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
      const t = await person('Delad', 'TEACHER');
      // One login, one row at each school. A second school takes a login only as the gateway's invitation does, naming the row in the transaction (20261204090000).
      await owner.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.login_join', ${t.id}, true)`;
        await tx.user.update({ where: { id: t.id }, data: { authId: login } });
      });
      const other = await person('Kollega', 'TEACHER');
      const year = await owner.academicYear.create({ data: { schoolId: row.id, name: slug, startDate: day(YEAR_START), endDate: day(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
      const subject = await owner.subject.create({ data: { schoolId: row.id, name: `Ma ${slug}` } });
      const groups: string[] = [];
      for (let index = 0; index < classes; index += 1) {
        const group = await owner.studentGroup.create({ data: { schoolId: row.id, academicYearId: year.id, name: `${slug} ${index}`, kind: 'CLASS', gradeLevel: 7 } });
        groups.push(group.id);
      }
      const admin: AuthenticatedUser = { authId: adminRow.authId, userId: adminRow.id, schoolId: row.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
      return { id: row.id, name: row.name, timezone: 'Europe/Stockholm', yearId: year.id, subjectId: subject.id, classes: groups, t: t.id, other: other.id, admin };
    };
    const here = await school('here', 2);
    const there = await school('there', 60);
    const pair = [here.id, there.id].sort() as [string, string];
    await owner.schoolTravelTime.create({ data: { schoolAId: pair[0], schoolBId: pair[1], minutes: 15, setBySchoolId: here.id } });

    const mark = async (from: School, towards: School) => owner.sharedTeacherMark.create({ data: { schoolId: from.id, teacherId: from.t, withSchoolId: towards.id } });
    const marks = async (hereMarks: boolean, thereMarks: boolean) => {
      await owner.sharedTeacherMark.deleteMany({ where: { schoolId: { in: [here.id, there.id] } } });
      if (hereMarks) await mark(here, there);
      if (thereMarks) await mark(there, here);
    };
    const timezones = async (hereZone: string, thereZone: string) => {
      here.timezone = hereZone;
      there.timezone = thereZone;
      await owner.school.update({ where: { id: here.id }, data: { timezone: hereZone } });
      await owner.school.update({ where: { id: there.id }, data: { timezone: thereZone } });
    };

    const clear = async () => {
      for (const id of [here.id, there.id]) {
        await owner.calendarLesson.deleteMany({ where: { schoolId: id } });
        await owner.masterLesson.deleteMany({ where: { schoolId: id } });
      }
    };
    const master = async (at: School, patch: Partial<Master> & Pick<Master, 'dow' | 'start' | 'end'>): Promise<Master> => {
      const lesson: Omit<Master, 'id'> = { recurrence: 'ALL_WEEKS', from: null, to: null, parked: false, lead: at.t, co: null, klass: at.classes[0]!, ...patch };
      const row = await owner.masterLesson.create({
        data: {
          schoolId: at.id, academicYearId: at.yearId, subjectId: at.subjectId, studentGroupId: lesson.klass, teacherId: lesson.lead, coTeacherId: lesson.co,
          dayOfWeek: lesson.dow, startTime: clock(lesson.start), endTime: clock(lesson.end), recurrence: lesson.recurrence,
          startDate: lesson.from ? day(lesson.from) : null, endDate: lesson.to ? day(lesson.to) : null, isParked: lesson.parked,
        },
      });
      return { ...lesson, id: row.id };
    };
    const instant = (date: string, hhmm: string) => zonedTimeToUtc(date, hhmm, there.timezone);
    const dated = async (row: Dated): Promise<string> => {
      const lesson = await owner.calendarLesson.create({
        data: {
          schoolId: there.id, masterLessonId: row.master?.id ?? null, subjectId: there.subjectId, studentGroupId: row.master?.klass ?? there.classes[0]!,
          date: day(row.date), startsAt: instant(row.date, row.start), endsAt: instant(row.date, row.end), status: row.status,
          movedFromDate: row.movedFrom ? day(row.movedFrom.date) : null,
          movedFromStartsAt: row.movedFrom ? instant(row.movedFrom.date, row.movedFrom.start) : null,
          movedFromEndsAt: row.movedFrom ? instant(row.movedFrom.date, row.movedFrom.end) : null,
        },
      });
      for (const [index, teacherId] of row.teachers.entries()) {
        await owner.calendarLessonTeacher.create({ data: { schoolId: there.id, calendarLessonId: lesson.id, teacherId, role: index === 0 ? 'LEAD' : 'ASSISTANT' } });
      }
      return lesson.id;
    };

    /** app.shared_teacher_day as here's administrator reads it: the shared teacher's times at there, 'HH:MM-HH:MM', sorted. */
    const read = async (date: string): Promise<string[]> => {
      const rows = await api.withRls(here.admin, (tx) =>
        tx.$queryRaw<Array<{ teacher_id: string; school_id: string; start_time: Date; end_time: Date; travel_minutes: number | null }>>`
          SELECT teacher_id, school_id, start_time, end_time, travel_minutes FROM app.shared_teacher_day(${date}::date)`,
      );
      for (const row of rows) assert.deepEqual([row.teacher_id, row.school_id, row.travel_minutes], [here.t, there.id, 15]);
      return rows.map((row) => `${row.start_time.toISOString().slice(11, 16)}-${row.end_time.toISOString().slice(11, 16)}`).sort();
    };

    await marks(true, true);

    await check('(as-a) the week read answers as before this migration, over random worlds, readers and intervals', async () => {
      await sql.query(AS_BEFORE);
      const columns = 'teacher_id::text, school_id::text, day_of_week, start_time::text, end_time::text, recurrence::text, start_date::text, end_date::text, travel_minutes';
      let answered = 0;
      for (let seed = 1; seed <= WORLDS; seed += 1) {
        const r = random(seed);
        await clear();
        await marks(!r.chance(0.1), !r.chance(0.1));
        await owner.user.update({ where: { id: there.t }, data: { isActive: !r.chance(0.1) } });
        const slots = Array.from({ length: 40 }, (_, index) => ({ dow: Math.floor(index / 8) + 1, hour: 8 + (index % 8) }));
        for (let count = r.int(14); count > 0; count -= 1) {
          const slot = slots.splice(r.int(slots.length), 1)[0]!;
          const from = r.chance(0.5) ? plus(YEAR_START, r.int(250)) : null;
          const lead = r.pick([there.t, there.t, there.other, null]);
          await master(there, {
            dow: slot.dow, start: `${String(slot.hour).padStart(2, '0')}:00`, end: `${String(slot.hour).padStart(2, '0')}:50`,
            recurrence: r.pick(['ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'] as const), parked: r.chance(0.15), lead,
            co: lead !== there.t && r.chance(0.3) ? there.t : null,
            from, to: r.chance(0.5) ? plus(from ?? YEAR_START, r.int(120)) : null,
          });
        }
        // Whether here plans the teacher: the week read's own condition.
        if (r.chance(0.85)) {
          const lead = r.chance(0.7) ? here.t : here.other;
          await master(here, { dow: 1, start: '08:00', end: '09:00', lead, co: lead !== here.t && r.chance(0.5) ? here.t : null });
        }
        const intervals: Array<[string | null, string | null]> = [[YEAR_START, YEAR_END], ['2000-01-01', '2100-01-01'], [null, YEAR_END], [YEAR_END, YEAR_START]];
        for (let count = 0; count < 4; count += 1) {
          const from = plus(YEAR_START, r.int(320) - 10);
          intervals.push([from, plus(from, r.int(40))]);
        }
        await sql.query('BEGIN');
        await sql.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: here.admin.authId })]);
        for (const [from, to] of intervals) {
          const before = (await sql.query(`SELECT ${columns} FROM pg_temp.as_before($1, $2)`, [from, to])).rows.map((row) => JSON.stringify(row)).sort();
          const after = (await sql.query(`SELECT ${columns} FROM app.shared_teacher_busy($1, $2)`, [from, to])).rows.map((row) => JSON.stringify(row)).sort();
          assert.deepEqual(after, before, `world ${seed}, ${from}..${to}`);
          answered += before.length;
        }
        await sql.query('ROLLBACK');
        await owner.user.update({ where: { id: there.t }, data: { isActive: true } });
      }
      assert.ok(answered > 150, `the worlds answered ${answered} rows: too few to compare anything`);
      await marks(true, true);
    });

    await check('(as-b) the day read is what an independent account of the rows says, over random worlds in equal and unequal timezones', async () => {
      const zones = ['Europe/Stockholm', 'Europe/Helsinki', 'Europe/London'];
      let busyTimes = 0;
      let removed = 0;
      for (let seed = 1; seed <= WORLDS; seed += 1) {
        const r = random(1000 + seed);
        await clear();
        await timezones(seed % 2 === 0 ? 'Europe/Stockholm' : r.pick(zones), seed % 2 === 0 ? 'Europe/Stockholm' : r.pick(zones));
        // A Monday to Thursday inside the year, and the day after.
        let first = plus(YEAR_START, 7 * (1 + r.int(38)) + r.int(4));
        if (seed === 7) first = '2027-03-25';
        const dates = [first, plus(first, 1)];
        const slots = dates.flatMap((date) => Array.from({ length: 7 }, (_, index) => ({ dow: isodow(date), hour: 8 + index })));
        const masters: Master[] = [];
        for (let count = 3 + r.int(8); count > 0; count -= 1) {
          const slot = slots.splice(r.int(slots.length), 1)[0]!;
          const lead = r.pick([there.t, there.t, there.t, there.other]);
          masters.push(
            await master(there, {
              dow: slot.dow, start: `${String(slot.hour).padStart(2, '0')}:00`, end: `${String(slot.hour).padStart(2, '0')}:50`,
              recurrence: r.pick(['ALL_WEEKS', 'ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'] as const), parked: r.chance(0.1), lead,
              co: lead !== there.t && r.chance(0.4) ? there.t : null,
              from: r.chance(0.15) ? plus(first, r.int(3) - 1) : null, to: r.chance(0.15) ? plus(first, r.int(3)) : null,
            }),
          );
        }
        const rows: Dated[] = [];
        const hhmm = (hour: number, minute: number) => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
        for (const date of dates) {
          for (const lesson of masters.filter((candidate) => candidate.dow === isodow(date) && !candidate.parked)) {
            if (!r.chance(0.7)) continue;
            const state = r.pick(['ordinary', 'cancelled', 'replaced', 'moved', 'moved', 'movedReplaced', 'completed', 'rescheduled'] as const);
            const teachers = [lesson.lead, lesson.co].filter((id): id is string => id !== null);
            const replaced = state === 'replaced' || state === 'movedReplaced';
            const moved = state === 'moved' || state === 'movedReplaced';
            const hour = 8 + r.int(8);
            const row: Dated = {
              master: lesson,
              date: moved && r.chance(0.5) ? r.pick(dates) : date,
              start: moved ? hhmm(hour, 5) : lesson.start,
              end: moved ? hhmm(hour, 55) : lesson.end,
              status: state === 'cancelled' ? 'CANCELLED' : state === 'completed' ? 'COMPLETED' : state === 'rescheduled' ? 'RESCHEDULED' : 'SCHEDULED',
              teachers: replaced ? teachers.map((id) => (id === there.t ? there.other : id)).filter((id, index, all) => all.indexOf(id) === index) : teachers,
              movedFrom: moved ? { date, start: lesson.start, end: lesson.end } : null,
            };
            rows.push(row);
          }
          for (let count = r.int(3); count > 0; count -= 1) {
            const hour = 8 + r.int(8);
            rows.push({
              master: null, date, start: hhmm(hour, 10), end: hhmm(hour, 40), movedFrom: null,
              status: r.pick(['SCHEDULED', 'SCHEDULED', 'COMPLETED', 'CANCELLED'] as const), teachers: [r.pick([there.t, there.other])],
            });
          }
        }
        for (const row of rows) await dated(row);

        for (const date of dates) {
          const said = new Set<string>();
          const add = (start: string, end: string) => said.add(`${across(date, start, there.timezone, here.timezone)}-${across(date, end, there.timezone, here.timezone)}`);
          for (const lesson of masters) {
            if (lesson.lead !== there.t && lesson.co !== there.t) continue;
            if (lesson.parked || lesson.dow !== isodow(date)) continue;
            if (lesson.recurrence !== 'ALL_WEEKS' && (lesson.recurrence === 'ODD_WEEKS') !== (isoWeek(date) % 2 === 1)) continue;
            if ((lesson.from ?? YEAR_START) > date || (lesson.to ?? YEAR_END) < date) continue;
            const away = rows.some(
              (row) =>
                row.master === lesson && row.status !== 'CANCELLED' && row.teachers.includes(there.t) &&
                row.movedFrom?.date === date && row.movedFrom.start === lesson.start && row.movedFrom.end === lesson.end,
            );
            if (away) removed += 1;
            else add(lesson.start, lesson.end);
          }
          for (const row of rows) {
            if (row.date !== date || !row.teachers.includes(there.t) || (row.status !== 'SCHEDULED' && row.status !== 'COMPLETED')) continue;
            add(row.start, row.end);
          }
          const got = await read(date);
          assert.deepEqual(got, [...said].sort(), `world ${seed}, ${date}, here ${here.timezone}, there ${there.timezone}: ${JSON.stringify({ masters, rows })}`);
          busyTimes += got.length;
        }
      }
      assert.ok(busyTimes > 100 && removed > 5, `the worlds gave ${busyTimes} times and ${removed} removed: too few`);
      await timezones('Europe/Stockholm', 'Europe/Stockholm');
    });

    await check('(as-c) moved on the day, to another day and back; two swapped; a vikarie on another\'s moved lesson at the hour of their own', async () => {
      await clear();
      await timezones('Europe/Stockholm', 'Europe/Stockholm');
      const d = '2026-10-13';
      const next = '2026-10-14';
      const own = await master(there, { dow: 2, start: '10:00', end: '11:00' });
      const second = await master(there, { dow: 2, start: '13:00', end: '14:00' });
      const theirs = await master(there, { dow: 2, start: '10:00', end: '11:00', lead: there.other, klass: there.classes[1]! });
      assert.deepEqual(await read(d), ['10:00-11:00', '13:00-14:00']);

      const from = { date: d, start: '10:00', end: '11:00' };
      const row = await dated({ master: own, date: d, start: '15:00', end: '16:00', status: 'SCHEDULED', teachers: [there.t], movedFrom: from });
      assert.deepEqual(await read(d), ['13:00-14:00', '15:00-16:00'], 'moved on the day');
      await owner.calendarLesson.update({ where: { id: row }, data: { date: day(next), startsAt: instant(next, '09:00'), endsAt: instant(next, '10:00') } });
      assert.deepEqual([await read(d), await read(next)], [['13:00-14:00'], ['09:00-10:00']], 'moved to another day');
      await owner.calendarLesson.update({
        where: { id: row },
        data: { date: day(d), startsAt: instant(d, '10:00'), endsAt: instant(d, '11:00'), movedFromDate: null, movedFromStartsAt: null, movedFromEndsAt: null },
      });
      assert.deepEqual([await read(d), await read(next)], [['10:00-11:00', '13:00-14:00'], []], 'moved back');

      // Swapped: each stands on the other's time.
      await owner.calendarLesson.update({
        where: { id: row },
        data: { startsAt: instant(d, '13:00'), endsAt: instant(d, '14:00'), movedFromDate: day(d), movedFromStartsAt: instant(d, '10:00'), movedFromEndsAt: instant(d, '11:00') },
      });
      await dated({ master: second, date: d, start: '10:00', end: '11:00', status: 'SCHEDULED', teachers: [there.t], movedFrom: { date: d, start: '13:00', end: '14:00' } });
      assert.deepEqual(await read(d), ['10:00-11:00', '13:00-14:00'], 'two lessons swapped');

      // T is the vikarie on a colleague's lesson, moved away from 10:00, T's own lesson's hour: T's own stays.
      await owner.calendarLesson.deleteMany({ where: { schoolId: there.id } });
      await dated({ master: theirs, date: d, start: '15:00', end: '16:00', status: 'SCHEDULED', teachers: [there.t], movedFrom: from });
      assert.deepEqual(await read(d), ['10:00-11:00', '13:00-14:00', '15:00-16:00'], 'a vikarie on another\'s moved lesson');
    });

    await check('(as-d) odd and even weeks across the turn of a year of 53 weeks', async () => {
      await clear();
      await master(there, { dow: 4, start: '10:00', end: '11:00', recurrence: 'ODD_WEEKS' });
      await master(there, { dow: 4, start: '13:00', end: '14:00', recurrence: 'EVEN_WEEKS', klass: there.classes[1]! });
      const odd = ['10:00-11:00'];
      const even = ['13:00-14:00'];
      // Weeks 52, 53, 1 and 2: 53 and 1 are both odd.
      assert.deepEqual([await read('2026-12-24'), await read('2026-12-31'), await read('2027-01-07'), await read('2027-01-14')], [even, odd, odd, even]);
    });

    await check('(as-e) another timezone gives the asking school\'s clock, also in the weeks the two change to summer time on different days', async () => {
      await clear();
      await master(there, { dow: 5, start: '14:00', end: '15:00' });
      await timezones('America/New_York', 'Europe/Stockholm');
      // New York changes on 14 March 2027, Stockholm on the 28th.
      assert.deepEqual([await read('2027-03-12'), await read('2027-03-19'), await read('2027-04-02')], [['08:00-09:00'], ['09:00-10:00'], ['08:00-09:00']]);
      await timezones('Europe/Helsinki', 'Europe/Stockholm');
      assert.deepEqual([await read('2027-03-19'), await read('2027-04-02')], [['15:00-16:00'], ['15:00-16:00']]);
      await timezones('Europe/Stockholm', 'Europe/Stockholm');
    });

    await check('(as-f) the gateway\'s read through the adapter: one statement for the dates, the walk on both sides and the school\'s name', async () => {
      await clear();
      await master(there, { dow: 2, start: '10:00', end: '11:00' });
      const spans = await api.withRls(here.admin, (tx) => readElsewhere(tx, ['2026-10-13', '2026-10-14', '2026-10-20'], 'Europe/Stockholm'));
      assert.deepEqual([...spans.keys()].sort(), ['2026-10-13', '2026-10-20']);
      assert.deepEqual(spans.get('2026-10-13')!.get(here.t), [
        { start: Date.parse('2026-10-13T07:45:00Z'), end: Date.parse('2026-10-13T09:15:00Z'), school: there.name },
      ]);
    });

    await check('(as-h) the board\'s and an undo\'s questions as here\'s administrator: the column of the pairs, the vikarie there, and only a marked teacher asked about', async () => {
      await clear();
      await marks(true, true);
      await master(there, { dow: 2, start: '10:00', end: '11:00' });
      const at = (hhmm: string) => zonedTimeToUtc('2026-10-13', hhmm, 'Europe/Stockholm');
      // Kollega is away and has a lesson here: the pair the board lists.
      const absence = await owner.teacherAbsence.create({ data: { schoolId: here.id, userId: here.other, startsAt: at('00:00'), endsAt: at('23:00'), wholeDays: false } });
      const lesson = await owner.calendarLesson.create({ data: { schoolId: here.id, subjectId: here.subjectId, studentGroupId: here.classes[0]!, date: day('2026-10-13'), startsAt: at('10:30'), endsAt: at('11:30') } });
      await owner.calendarLessonTeacher.create({ data: { schoolId: here.id, calendarLessonId: lesson.id, teacherId: here.other, role: 'LEAD' } });
      const pairs = () => api.withRls(here.admin, (tx) => tx.$queryRaw<PairRow[]>(pairsStatement({ schoolId: here.id, kind: 'absences', ids: [absence.id] })));
      assert.deepEqual((await pairs()).map((row) => row.sharesTeachers), [true]);
      const standing = { teacherId: here.t, date: '2026-10-13', startsAt: at('10:30'), endsAt: at('11:30') };
      const found = await api.withRls(here.admin, (tx) => askElsewhere(tx, [{ ...standing, on: lesson.id }], 'Europe/Stockholm'));
      assert.deepEqual([...found], [[lesson.id, [{ teacherId: here.t, schools: there.name }]]]);
      const back = (now = at('08:00')) => api.withRls(here.admin, (tx) => askRestored(tx, here.id, [standing], now));
      assert.deepEqual(await back(), { restoredElsewhere: { schools: there.name, times: 1, first: at('10:30').toISOString(), timezone: 'Europe/Stockholm' } });
      // Once it has ended there is nothing to tell the admin.
      assert.deepEqual(await back(at('11:30')), {});
      await marks(false, true);
      assert.deepEqual((await pairs()).map((row) => row.sharesTeachers), [false]);
      assert.deepEqual(await back(), {});
      await marks(true, true);
    });

    await check('(as-g) with 60 classes there, every read of the calendar uses an index', async () => {
      await clear();
      // Five lessons a day for each of 60 classes over 40 weeks of weekdays, a teacher a class, and T on the first class' first lesson of each day.
      const staff = (
        await sql.query<{ ids: string }>(
          `WITH made AS (
             INSERT INTO "Users" ("schoolId", "authId", role, "firstName", "lastName", email, "updatedAt")
             SELECT $1, gen_random_uuid(), 'TEACHER', 'Klass', n::text, 'klass-' || n || '-there@probe.example.com', now() FROM generate_series(1, 60) n
             RETURNING id)
           SELECT string_agg(id::text, ',') AS ids FROM made`,
          [there.id],
        )
      ).rows[0]!.ids.split(',');
      await sql.query(
        `INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
         SELECT $1, $2, g.id, d::date, (d::date + make_time(8 + p, 0, 0)) AT TIME ZONE 'Europe/Stockholm', (d::date + make_time(8 + p, 50, 0)) AT TIME ZONE 'Europe/Stockholm', now()
           FROM "StudentGroups" g, generate_series($3::date, $3::date + 279, interval '1 day') d, generate_series(0, 4) p
          WHERE g."schoolId" = $1 AND extract(isodow FROM d) < 6`,
        [there.id, there.subjectId, YEAR_START],
      );
      await sql.query(
        `INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role)
         SELECT $1, l.id,
                CASE WHEN l."studentGroupId" = $3::uuid AND extract(hour FROM l."startsAt" AT TIME ZONE 'Europe/Stockholm') = 8 THEN $2::uuid
                     ELSE ($5::uuid[])[array_position($4::uuid[], l."studentGroupId")] END,
                'LEAD'
           FROM "CalendarLessons" l WHERE l."schoolId" = $1`,
        [there.id, there.t, there.classes[0], there.classes, staff],
      );
      await sql.query('ANALYZE "CalendarLessons"');
      await sql.query('ANALYZE "CalendarLessonTeachers"');
      const body = (await sql.query<{ prosrc: string }>(`SELECT prosrc FROM pg_proc WHERE oid = 'app.shared_teacher_day(date)'::regprocedure`)).rows[0]!.prosrc;
      await sql.query('BEGIN');
      await sql.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: here.admin.authId })]);
      const plan = (await sql.query<{ 'QUERY PLAN': unknown }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${body.replace(/\bp_date\b/g, `DATE '2026-10-13'`)}`)).rows[0]!['QUERY PLAN'];
      await sql.query('ROLLBACK');
      const nodes: Array<Record<string, unknown>> = [];
      const walk = (node: Record<string, unknown>) => {
        nodes.push(node);
        for (const child of (node['Plans'] as Array<Record<string, unknown>> | undefined) ?? []) walk(child);
      };
      walk((plan as Array<{ Plan: Record<string, unknown> }>)[0]!.Plan);
      const calendar = nodes.filter((node) => ['CalendarLessons', 'CalendarLessonTeachers'].includes(String(node['Relation Name'])));
      assert.ok(calendar.length > 0, JSON.stringify(plan));
      assert.deepEqual(calendar.filter((node) => String(node['Node Type']) === 'Seq Scan'), [], JSON.stringify(plan));
      assert.deepEqual(await read('2026-10-13'), ['08:00-08:50']);
    });
  } finally {
    await sweep();
    await sql.end();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('probe-andra-skolan: ok');
  process.exit(0);
}

void main();
