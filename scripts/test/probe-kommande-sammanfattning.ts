// Sond: Kommandes dagliga sammanfattning (20270425100000) mot en riktig databas. Beskedet ska stämma med listan: för varje elev i en slumpad värld jämförs
// vilka jobbet säger till med skillnaden mellan två svar från familjens egen lista (FamilyComingService, det GET /api/v1/family/coming svarar).
//
//   cm-a  första körningen efter att skolan slagit på tar bilden och säger inget till någon
//   cm-b  slumpade världar (halvklass, ersättande grupp, nivågrupp, extragrupp, elever som fyllt 18, vårdnadshavare med flera barn): en elev får besked precis
//         när en post i listan är ny, borta, flyttad eller struken och det gamla eller nya datumet ligger inom de 56 dagar listan öppnar med (DEFAULT_DAYS);
//         vårdnadshavaren får det för barn som inte fyllt 18; var och en högst en notis
//   cm-c  en elev som bytt klass mellan körningarna får inget besked för bytet
//   cm-d  avslaget raderas bilden; påslaget igen säger första körningen inget
//   cm-e  en andra körning samma dag skriver inget, inte heller efter av och på; det som lagts till och tagits bort igen mellan två körningar nämns inte
//   cm-g  gränsen: dag 56 (i dag + 55) säger till, dag 57 inte, varken som ny eller struken, och inte när den senare glidit in
//   cm-h  körningar äldre än 60 dagar tas bort av nästa körning
//   cm-i  två samtidiga körningar ger en notis var och en
//   cm-f  en stor skola (1 000 elever): körningen tar under 2 sekunder
//   cm-k  funktionen räknar utan nästlade loopar: annars hänger tiden i cm-f på om tabellerna har statistik (uppmätt över 9 sekunder utan, 0,2 med)
//
// Körs som de andra: DATABASE_URL (app_authenticated) och PROBE_OWNER_URL (ägaren). Skapar egna skolor (probe-sammanfattning-*) och tar bort dem. Dagens
// lektioner och prov ligger i dag och framåt, läxorna också på förflutna lektioner (klasshistoriken flyttas då till läsårets start, som för en elev som
// gått i klassen hela året). WORLDS (40) styr antalet världar.
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { ComingDigestJob } from '../../src/coming/coming-digest.job';
import { PrismaService } from '../../src/database/prisma.service';
import { DEFAULT_DAYS, FamilyComingService } from '../../src/family/family-coming.service';
import type { NotificationsService } from '../../src/notifications/notifications.service';

const MARKER = 'probe-sammanfattning';
const WORLDS = Number(process.env['WORLDS'] ?? 40);

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const plus = (date: string, days: number) => new Date(day(date).getTime() + days * 86_400_000).toISOString().slice(0, 10);

/** A seeded generator, so that a failing world can be run again. */
function random(seed: number) {
  let state = seed * 2654435761 + 1;
  const next = () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
  const int = (below: number) => Math.floor(next() * below);
  return {
    int,
    chance: (p: number) => next() < p,
    pick: <T>(of: readonly T[]): T => of[int(of.length)]!,
    between: (low: number, high: number) => low + int(high - low + 1),
  };
}
type Rng = ReturnType<typeof random>;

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

interface Pupil {
  id: string;
  authId: string;
  klass: string;
  adult: boolean;
}

interface World {
  school: string;
  year: string;
  today: string;
  admin: string;
  subjects: string[];
  classes: string[];
  groups: string[];
  pupils: Pupil[];
  guardians: Array<{ id: string; children: string[] }>;
  rooms: string[];
  roomNext: number;
}

async function main(): Promise<void> {
  const sql = new Client({ connectionString: required('PROBE_OWNER_URL') });
  await sql.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const delivered: number[] = [];
  const job = new ComingDigestJob(api, { deliverCommitted: (entries: unknown[]) => delivered.push(entries.length) } as unknown as NotificationsService);
  const list = new FamilyComingService(api);

  const insert = async (table: string, row: Record<string, unknown>): Promise<string> => {
    const columns = Object.keys(row);
    const result = await sql.query<{ id?: string }>(
      `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
      Object.values(row),
    );
    return result.rows[0]!.id!;
  };
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) => sql.query<T>(text, values).then((r) => r.rows);

  const sweep = () => q(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${MARKER}-%`]);
  await sweep();

  /** A school with the summary on: two classes, a half of the first, a group replacing the first subject, a level group, pupils and guardians. */
  async function world(key: string, rng: Rng, size: { pupils: number; guardians: number }): Promise<World> {
    const slug = `${MARKER}-${key}`;
    const school = await insert('Schools', { name: slug, slug, timezone: 'Europe/Stockholm', updatedAt: new Date() });
    const [{ today }] = (await q<{ today: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date)::text AS today`)) as [{ today: string }];
    const year = await insert('AcademicYears', {
      schoolId: school, name: slug, startDate: plus(today, -120), endDate: plus(today, 245), gradeNumbering: 'NIOARIG', isActive: true, updatedAt: new Date(),
    });
    const subjects: string[] = [];
    for (const [i, name] of ['Svenska', 'Matematik', 'Engelska'].entries()) {
      subjects.push(await insert('Subjects', { schoolId: school, name: `${name} ${slug}`, code: `PS${i}`, updatedAt: new Date() }));
    }
    const group = (name: string, kind: string, extra: Record<string, unknown> = {}) =>
      insert('StudentGroups', { schoolId: school, academicYearId: year, name: `${slug} ${name}`, kind, updatedAt: new Date(), ...extra });
    const a = await group('7A', 'CLASS', { gradeLevel: 7 });
    const b = await group('7B', 'CLASS', { gradeLevel: 7 });
    const half = await group('7A:1', 'TEACHING_GROUP', { halfOfId: a });
    const replacing = await group('SvA', 'TEACHING_GROUP', { replacesSubjectId: subjects[0] });
    const level = await group('Ma fördjupning', 'TEACHING_GROUP');
    const user = async (name: string, role: string, extra: Record<string, unknown> = {}) => {
      const authId = randomUUID();
      const id = await insert('Users', {
        schoolId: school, authId, role, firstName: name, lastName: 'Sammanfattning', email: `${name.toLowerCase()}@${slug}.probe.example.com`, isActive: true, updatedAt: new Date(), ...extra,
      });
      return { id, authId };
    };
    const admin = (await user('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' })).id;
    const pupils: Pupil[] = [];
    for (let i = 0; i < size.pupils; i += 1) {
      const klass = i % 2 === 0 ? a : b;
      const made = await user(`Elev${i}`, 'STUDENT', { studentGroupId: klass });
      const adult = rng.chance(0.1);
      if (adult) await q(`INSERT INTO "PupilAdultDates" ("userId", "schoolId", "adultFrom") VALUES ($1, $2, $3)`, [made.id, school, plus(today, -30)]);
      pupils.push({ ...made, klass, adult });
      const memberships: string[] = [];
      if (klass === a && rng.chance(0.4)) memberships.push(half);
      if (rng.chance(0.2)) memberships.push(replacing);
      if (rng.chance(0.25)) memberships.push(level);
      for (const g of memberships) await insert('StudentGroupMembers', { schoolId: school, studentGroupId: g, studentId: made.id });
    }
    const guardians: World['guardians'] = [];
    for (let i = 0; i < size.guardians; i += 1) {
      const made = await user(`Vh${i}`, 'GUARDIAN');
      const children = [pupils[i % pupils.length]!.id];
      if (rng.chance(0.3)) children.push(rng.pick(pupils).id);
      for (const child of new Set(children)) await insert('GuardianStudents', { schoolId: school, guardianId: made.id, studentId: child });
      guardians.push({ id: made.id, children: [...new Set(children)] });
    }
    // The class history as of the läsår's start, as for a pupil who has been in the class all year: the list asks it for the day of the homework's lesson.
    await q('BEGIN');
    await q(`ALTER TABLE "StudentEnrollments" DISABLE TRIGGER "StudentEnrollments_written_by_trigger"`);
    await q(`UPDATE "StudentEnrollments" SET "validFrom" = $2 WHERE "schoolId" = $1`, [school, plus(today, -120)]);
    await q(`ALTER TABLE "StudentEnrollments" ENABLE TRIGGER "StudentEnrollments_written_by_trigger"`);
    await q('COMMIT');
    await q(`INSERT INTO "ComingTaskSettings" ("schoolId", "weeklyLimit", "dailyDigest") VALUES ($1, NULL, true)`, [school]);
    return { school, year, today, admin, subjects, classes: [a, b], groups: [a, b, half, replacing, level], pupils, guardians, rooms: [], roomNext: 0 };
  }

  const task = (w: World, rng: Rng, date = plus(w.today, rng.between(-3, 75))) =>
    insert('ComingTasks', {
      schoolId: w.school, academicYearId: w.year, studentGroupId: rng.pick(w.groups), subjectId: rng.pick(w.subjects.slice(0, 2)),
      kind: rng.chance(0.5) ? 'EXAM' : 'HAND_IN', title: 'Uppgift', dueDate: date,
    });

  const homework = async (w: World, rng: Rng) => {
    const lessonDay = plus(w.today, rng.between(-6, 10));
    const lesson = await insert('CalendarLessons', {
      schoolId: w.school, subjectId: rng.pick(w.subjects.slice(0, 2)), studentGroupId: rng.pick(w.groups), date: lessonDay,
      startsAt: `${lessonDay}T${String(rng.between(7, 13)).padStart(2, '0')}:00:00Z`, endsAt: `${lessonDay}T14:00:00Z`,
      status: rng.chance(0.15) ? 'CANCELLED' : 'SCHEDULED', updatedAt: new Date(),
    });
    if (rng.chance(0.2)) {
      const [own] = await q<{ studentGroupId: string }>(`SELECT "studentGroupId" FROM "CalendarLessons" WHERE id = $1`, [lesson]);
      const extra = rng.pick(w.classes.filter((g) => g !== own!.studentGroupId));
      await insert('CalendarLessonGroups', { schoolId: w.school, calendarLessonId: lesson, studentGroupId: extra });
    }
    const due = plus(w.today > lessonDay ? w.today : lessonDay, rng.between(-2, 65));
    await insert('LessonLogs', { schoolId: w.school, calendarLessonId: lesson, homework: 'Läxa', homeworkDueDate: due, updatedAt: new Date() });
    return lesson;
  };

  /** A laid exam: an activity in a standing batch, one sitting in a room of its own, the booking approved. */
  const exam = async (w: World, rng: Rng) => {
    const date = plus(w.today, rng.between(0, 70));
    const hour = rng.between(7, 12);
    const room = await insert('Rooms', { schoolId: w.school, name: `Sal ${w.roomNext++}`, updatedAt: new Date() });
    await q(`INSERT INTO "ExamRooms" ("roomId", "schoolId", seats) VALUES ($1, $2, 60)`, [room, w.school]);
    const subject = rng.pick(w.subjects.slice(0, 2));
    const batch = await insert('CancellationBatches', { schoolId: w.school, academicYearId: w.year, name: 'Prov', cause: 'EVENT', fromDate: date, toDate: date, scope: 'SCHOOL' });
    const activity = await insert('ScheduleActivities', { schoolId: w.school, academicYearId: w.year, batchId: batch, replacementSubjectId: subject });
    const id = await insert('Exams', {
      schoolId: w.school, academicYearId: w.year, subjectId: subject, name: 'Prov', lengthMinutes: 60, writers: 1, windowKind: 'WEEK', windowFrom: date, windowTo: date, activityId: activity,
    });
    const groups = new Set([rng.pick(w.groups)]);
    if (rng.chance(0.3)) groups.add(rng.pick(w.groups));
    for (const g of groups) await q(`INSERT INTO "ExamGroups" ("examId", "studentGroupId", "schoolId") VALUES ($1, $2, $3)`, [id, g, w.school]);
    const booking = await insert('RoomBookings', {
      schoolId: w.school, roomId: room, bookedById: w.admin, title: 'Prov', startsAt: `${date}T${String(hour).padStart(2, '0')}:00:00Z`,
      endsAt: `${date}T${String(hour + 1).padStart(2, '0')}:00:00Z`, status: 'APPROVED', updatedAt: new Date(),
    });
    await q(`INSERT INTO "ExamSittings" ("examId", "roomId", "schoolId", writers, "bookingId") VALUES ($1, $2, $3, 1, $4)`, [id, room, w.school, booking]);
    return id;
  };

  /** Changes of every kind the list can show, and some it cannot (a new title, a new text). */
  async function mutate(w: World, rng: Rng): Promise<void> {
    const rate = rng.pick([0.05, 0.2, 0.4]);
    for (const row of await q<{ id: string }>(`SELECT id FROM "ComingTasks" WHERE "schoolId" = $1 ORDER BY "dueDate", id`, [w.school])) {
      if (!rng.chance(rate)) continue;
      const kind = rng.int(6);
      if (kind === 0) await q(`DELETE FROM "ComingTasks" WHERE id = $1`, [row.id]);
      else if (kind === 1) await q(`UPDATE "ComingTasks" SET "dueDate" = $2 WHERE id = $1`, [row.id, plus(w.today, rng.between(-3, 75))]);
      else if (kind === 2) await q(`UPDATE "ComingTasks" SET "cancelledAt" = CASE WHEN "cancelledAt" IS NULL THEN now() END WHERE id = $1`, [row.id]);
      else if (kind === 3) await q(`UPDATE "ComingTasks" SET "studentGroupId" = $2 WHERE id = $1`, [row.id, rng.pick(w.groups)]);
      else if (kind === 4) await q(`UPDATE "ComingTasks" SET "subjectId" = $2 WHERE id = $1`, [row.id, rng.pick(w.subjects)]);
      else await q(`UPDATE "ComingTasks" SET title = 'Ny rubrik' WHERE id = $1`, [row.id]);
    }
    for (const row of await q<{ id: string }>(`SELECT id FROM "LessonLogs" WHERE "schoolId" = $1 ORDER BY "homeworkDueDate", id`, [w.school])) {
      if (!rng.chance(rate)) continue;
      const kind = rng.int(4);
      if (kind === 0) await q(`UPDATE "LessonLogs" SET "homeworkDueDate" = NULL WHERE id = $1`, [row.id]);
      else if (kind === 1) await q(`UPDATE "LessonLogs" SET "homeworkDueDate" = $2 WHERE id = $1`, [row.id, plus(w.today, rng.between(-2, 75))]);
      else if (kind === 2) await q(`UPDATE "CalendarLessons" SET status = 'CANCELLED' WHERE id = (SELECT "calendarLessonId" FROM "LessonLogs" WHERE id = $1)`, [row.id]);
      else await q(`UPDATE "LessonLogs" SET homework = 'Ny text' WHERE id = $1`, [row.id]);
    }
    for (const row of await q<{ id: string; booking: string; activity: string }>(
      `SELECT e.id, s."bookingId" AS booking, e."activityId" AS activity FROM "Exams" e JOIN "ExamSittings" s ON s."examId" = e.id WHERE e."schoolId" = $1 ORDER BY e."windowFrom", e.id`,
      [w.school],
    )) {
      if (!rng.chance(rate)) continue;
      const kind = rng.int(5);
      if (kind === 0) await q(`UPDATE "RoomBookings" SET "startsAt" = "startsAt" + interval '1 hour', "endsAt" = "endsAt" + interval '1 hour' WHERE id = $1`, [row.booking]);
      else if (kind === 1) await q(`UPDATE "RoomBookings" SET "startsAt" = "startsAt" + make_interval(days => $2), "endsAt" = "endsAt" + make_interval(days => $2) WHERE id = $1`, [row.booking, rng.between(1, 40)]);
      else if (kind === 2) await q(`UPDATE "RoomBookings" SET status = CASE WHEN status = 'APPROVED' THEN 'PENDING' ELSE 'APPROVED' END::"RoomBookingStatus" WHERE id = $1`, [row.booking]);
      else if (kind === 3) await q(`UPDATE "ScheduleActivities" SET "removedAt" = now() WHERE id = $1`, [row.activity]);
      else await q(`INSERT INTO "ExamGroups" ("examId", "studentGroupId", "schoolId") VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [row.id, rng.pick(w.groups), w.school]);
    }
    for (let i = rng.int(rate > 0.1 ? 4 : 2); i > 0; i -= 1) await task(w, rng);
    for (let i = rng.int(rate > 0.1 ? 3 : 2); i > 0; i -= 1) await homework(w, rng);
    if (rng.chance(rate)) await exam(w, rng);
  }

  /** What the family's list shows each pupil, read as the pupil: the day, the clock and whether it is struck of every item. */
  async function lists(w: World): Promise<Map<string, Map<string, string>>> {
    const out = new Map<string, Map<string, string>>();
    for (const pupil of w.pupils) {
      const user = { authId: pupil.authId, userId: pupil.id, schoolId: w.school, role: Role.STUDENT, hrRead: false, channel: 'OTHER' } as AuthenticatedUser;
      const answer = await list.coming({ studentId: pupil.id, from: w.today, to: plus(w.today, 365) }, user);
      out.set(pupil.id, new Map(answer.items.map((item) => [`${item.type} ${item.id}`, `${item.date} ${item.start ?? ''} ${item.cancelled}`])));
    }
    return out;
  }

  /** The pupils whose two lists differ in an item whose old or new day is within the days the list opens with. */
  function toldPupils(w: World, before: Map<string, Map<string, string>>, after: Map<string, Map<string, string>>): Set<string> {
    const last = plus(w.today, DEFAULT_DAYS - 1);
    const soon = (value: string | undefined) => value !== undefined && value.slice(0, 10) >= w.today && value.slice(0, 10) <= last;
    return new Set(
      w.pupils
        .filter((pupil) => {
          const old = before.get(pupil.id)!;
          const now = after.get(pupil.id)!;
          return [...new Set([...old.keys(), ...now.keys()])].some((item) => old.get(item) !== now.get(item) && (soon(old.get(item)) || soon(now.get(item))));
        })
        .map((pupil) => pupil.id),
    );
  }

  const expected = (w: World, told: Set<string>): string[] => {
    const adults = new Set(w.pupils.filter((pupil) => pupil.adult).map((pupil) => pupil.id));
    const guardians = w.guardians.filter((g) => g.children.some((child) => told.has(child) && !adults.has(child))).map((g) => g.id);
    return [...told, ...guardians].sort();
  };

  const run = (w: World) => job.runSchool(w.school, day(w.today));
  /** Every notice the summary has written in the school, and then none, so that each run is read alone. */
  const take = async (w: World): Promise<string[]> => {
    const rows = await q<{ userId: string }>(`DELETE FROM "Notifications" WHERE "schoolId" = $1 AND type = 'COMING_DIGEST' RETURNING "userId"`, [w.school]);
    return rows.map((row) => row.userId).sort();
  };
  /**
   * The last run was yesterday's: the next one runs. In two steps, far away and back: a school's day is its key, and one statement that
   * takes each run a day back meets the day before it whenever the table holds the later run first.
   */
  const nextDay = async (w: World) => {
    await q(`UPDATE "ComingDigests" SET day = day - 10000 WHERE "schoolId" = $1`, [w.school]);
    await q(`UPDATE "ComingDigests" SET day = day + 9999 WHERE "schoolId" = $1`, [w.school]);
  };

  async function fill(w: World, rng: Rng, n: { tasks: number; homework: number; exams: number }) {
    for (let i = 0; i < n.tasks; i += 1) await task(w, rng);
    for (let i = 0; i < n.homework; i += 1) await homework(w, rng);
    for (let i = 0; i < n.exams; i += 1) await exam(w, rng);
  }

  /** A world of one class test and nothing else, with its picture taken. */
  async function small(key: string, seed: number) {
    const w = await world(key, random(seed), { pupils: 4, guardians: 4 });
    const testIn = (days: number) =>
      insert('ComingTasks', { schoolId: w.school, academicYearId: w.year, studentGroupId: w.classes[0]!, subjectId: w.subjects[1]!, kind: 'EXAM', title: 'Prov', dueDate: plus(w.today, days) });
    return { w, testIn };
  }

  try {
    await check(`(cm-a, cm-b) ${WORLDS} worlds: the first run tells nobody, and then whom a run tells is whose list differs`, async () => {
      let told = 0;
      let asked = 0;
      for (let seed = 1; seed <= WORLDS; seed += 1) {
        const rng = random(seed);
        const w = await world(`v${seed}`, rng, { pupils: 8, guardians: 6 });
        await fill(w, rng, { tasks: rng.between(3, 9), homework: rng.between(1, 5), exams: rng.between(0, 3) });
        assert.equal(await run(w), 0, `world ${seed}: the first run`);
        const before = await lists(w);
        await nextDay(w);
        await mutate(w, rng);
        const after = await lists(w);
        const want = toldPupils(w, before, after);
        await run(w);
        const got = await take(w);
        assert.deepEqual(got, expected(w, want), `world ${seed}: whom it told`);
        told += want.size;
        asked += w.pupils.length;
        await q(`DELETE FROM "Schools" WHERE id = $1`, [w.school]);
      }
      // Both answers occur often enough for the comparison to mean something.
      assert.ok(told > asked * 0.15 && told < asked * 0.95, `${told} of ${asked} pupils told`);
      console.log(`     ${told} of ${asked} pupil answers told something`);
    });

    await check('(cm-c) a pupil who changes class between the runs is told nothing for it', async () => {
      const rng = random(7001);
      const w = await world('byte', rng, { pupils: 4, guardians: 4 });
      for (const [i, group] of w.classes.entries()) {
        await insert('ComingTasks', {
          schoolId: w.school, academicYearId: w.year, studentGroupId: group, subjectId: w.subjects[1]!, kind: 'EXAM', title: 'Prov', dueDate: plus(w.today, 2 + i),
        });
      }
      await run(w);
      const before = await lists(w);
      await nextDay(w);
      const mover = w.pupils.find((pupil) => pupil.klass === w.classes[0])!;
      await q(`UPDATE "Users" SET "studentGroupId" = $2 WHERE id = $1`, [mover.id, w.classes[1]]);
      const after = await lists(w);
      assert.notDeepEqual(after.get(mover.id), before.get(mover.id), 'the list itself did change');
      await run(w);
      assert.deepEqual(await take(w), []);
    });

    await check('(cm-d, cm-e) off drops the picture and on starts anew; a second run of a day writes nothing; what came and went is not named', async () => {
      const rng = random(7002);
      const w = await world('av', rng, { pupils: 4, guardians: 4 });
      const count = async (table: string) => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "${table}" WHERE "schoolId" = $1`, [w.school]))[0]!.n);
      const soonTask = () =>
        insert('ComingTasks', { schoolId: w.school, academicYearId: w.year, studentGroupId: w.classes[0]!, subjectId: w.subjects[1]!, kind: 'EXAM', title: 'Prov', dueDate: plus(w.today, 3) });
      await soonTask();
      await run(w);
      assert.equal(await count('ComingDigestItems'), 1);

      await soonTask();
      assert.equal(await run(w), 0, 'a second run of the day');
      assert.equal(await count('ComingDigestItems'), 1, 'and it leaves the picture');
      await nextDay(w);
      assert.ok((await run(w)) > 0, 'the next day tells what came since the last picture');
      await take(w);
      await q(`UPDATE "ComingTaskSettings" SET "dailyDigest" = false WHERE "schoolId" = $1`, [w.school]);
      await q(`UPDATE "ComingTaskSettings" SET "dailyDigest" = true WHERE "schoolId" = $1`, [w.school]);
      assert.equal(await run(w), 0, 'off and on the same day tells nobody again');
      assert.deepEqual(await take(w), []);

      await nextDay(w);
      const passing = await soonTask();
      await q(`DELETE FROM "ComingTasks" WHERE id = $1`, [passing]);
      assert.equal(await run(w), 0, 'added and removed between two runs');

      await q(`UPDATE "ComingTaskSettings" SET "dailyDigest" = false WHERE "schoolId" = $1`, [w.school]);
      assert.deepEqual([await count('ComingDigestItems'), await count('ComingDigests')], [0, 0]);
      assert.equal(await run(w), 0);
      await q(`UPDATE "ComingTaskSettings" SET "dailyDigest" = true WHERE "schoolId" = $1`, [w.school]);
      await soonTask();
      assert.equal(await run(w), 0, 'the first run after it is turned on again');
      assert.equal(await count('ComingDigestItems'), 3);
    });

    await check('(cm-g) the last day of the eight weeks is told and the day after it is not, nor when it comes nearer', async () => {
      const { w, testIn } = await small('grans', 7004);
      await run(w);
      await nextDay(w);
      const beyond = await testIn(DEFAULT_DAYS);
      assert.equal(await run(w), 0, 'a new test a day beyond');
      await nextDay(w);
      await q(`UPDATE "ComingTasks" SET "cancelledAt" = now() WHERE id = $1`, [beyond]);
      assert.equal(await run(w), 0, 'struck a day beyond');
      // It has come a day nearer, as it does overnight: that is no change.
      await q(`UPDATE "ComingDigestItems" SET day = day - 1 WHERE "itemId" = $1`, [beyond]);
      await q(`UPDATE "ComingTasks" SET "dueDate" = "dueDate" - 1 WHERE id = $1`, [beyond]);
      await nextDay(w);
      assert.equal(await run(w), 0, 'slid into the days');
      await nextDay(w);
      await testIn(DEFAULT_DAYS - 1);
      assert.ok((await run(w)) > 0, 'a new test on the last day');
    });

    await check('(cm-j) a new clock alone is told, an inactive guardian is not, and a level group keeps its pupil from the group that replaces the subject', async () => {
      const w = await world('nere', random(7007), { pupils: 4, guardians: 4 });
      const [, b, , replacing, level] = w.groups as [string, string, string, string, string];
      const [first, second, , fourth] = w.pupils as [Pupil, Pupil, Pupil, Pupil];
      await q(`DELETE FROM "PupilAdultDates" WHERE "schoolId" = $1`, [w.school]);
      for (const pupil of w.pupils) pupil.adult = false;
      // Only the first pupil is in another group: in the one that replaces the first subject, and in the level group.
      await q(`DELETE FROM "StudentGroupMembers" WHERE "schoolId" = $1`, [w.school]);
      for (const g of [replacing, level]) await insert('StudentGroupMembers', { schoolId: w.school, studentGroupId: g, studentId: first.id });
      // The first guardian is inactive, and the second has the first pupil too.
      const [gone, other] = w.guardians as [World['guardians'][number], World['guardians'][number]];
      await q(`UPDATE "Users" SET "isActive" = false WHERE id = $1`, [gone.id]);
      if (!other.children.includes(first.id)) {
        await insert('GuardianStudents', { schoolId: w.school, guardianId: other.id, studentId: first.id });
        other.children.push(first.id);
      }
      // A laid exam of 7B in a subject nobody replaces.
      const sat = await exam(w, random(7008));
      await q(`UPDATE "Exams" SET "subjectId" = $2 WHERE id = $1`, [sat, w.subjects[1]]);
      await q(`UPDATE "ScheduleActivities" SET "replacementSubjectId" = $2 WHERE id = (SELECT "activityId" FROM "Exams" WHERE id = $1)`, [sat, w.subjects[1]]);
      await q(`DELETE FROM "ExamGroups" WHERE "examId" = $1`, [sat]);
      await q(`INSERT INTO "ExamGroups" ("examId", "studentGroupId", "schoolId") VALUES ($1, $2, $3)`, [sat, b, w.school]);
      await q(`UPDATE "RoomBookings" SET "startsAt" = $2, "endsAt" = $3 WHERE id IN (SELECT "bookingId" FROM "ExamSittings" WHERE "examId" = $1)`, [
        sat, `${plus(w.today, 10)}T08:00:00Z`, `${plus(w.today, 10)}T09:00:00Z`,
      ]);
      await run(w);
      await nextDay(w);
      await q(`UPDATE "RoomBookings" SET "startsAt" = "startsAt" + interval '1 hour', "endsAt" = "endsAt" + interval '1 hour' WHERE id IN (SELECT "bookingId" FROM "ExamSittings" WHERE "examId" = $1)`, [sat]);
      await insert('ComingTasks', { schoolId: w.school, academicYearId: w.year, studentGroupId: level, subjectId: w.subjects[0]!, kind: 'EXAM', title: 'Prov', dueDate: plus(w.today, 10) });
      await run(w);
      const told = [first.id, second.id, fourth.id];
      const guardians = w.guardians.filter((g) => g.id !== gone.id && g.children.some((child) => told.includes(child))).map((g) => g.id);
      assert.deepEqual(await take(w), [...told, ...guardians].sort());
    });

    await check('(cm-h) a run older than 60 days is removed by the next one', async () => {
      const { w } = await small('stada', 7005);
      await run(w);
      await q(`DELETE FROM "ComingDigests" WHERE "schoolId" = $1`, [w.school]);
      await q(`INSERT INTO "ComingDigests" ("schoolId", day) SELECT $1, $2::date - n FROM unnest(ARRAY[200, 61, 60, 30]) AS n`, [w.school, w.today]);
      await run(w);
      const left = await q<{ ago: number }>(`SELECT ($2::date - day) AS ago FROM "ComingDigests" WHERE "schoolId" = $1 ORDER BY day`, [w.school, w.today]);
      assert.deepEqual(left.map((row) => row.ago), [60, 30, 0]);
    });

    await check('(cm-i) two runs at once write one notice each person', async () => {
      const { w, testIn } = await small('tva', 7006);
      await run(w);
      await nextDay(w);
      await testIn(3);
      // Both wait behind the school's lock, so that they are under way together.
      await q('BEGIN');
      await q(`SELECT pg_advisory_xact_lock(hashtextextended('coming-digest:' || $1::text, 0))`, [w.school]);
      const both = Promise.all([run(w), run(w)]);
      let waiting = 0;
      for (let tries = 0; tries < 100 && waiting < 2; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        waiting = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`))[0]!.n);
      }
      await q('COMMIT');
      const written = (await both).sort((a, b) => a - b);
      assert.equal(waiting, 2, 'both were waiting');
      assert.equal(written[0], 0);
      const told = await take(w);
      assert.equal(told.length, written[1]);
      assert.ok(told.length > 0 && new Set(told).size === told.length, `${told.length} notices`);
    });

    let big: World | undefined;
    await check('(cm-f) a school of 1 000 pupils is run in under 2 seconds', async () => {
      const rng = random(7003);
      const w = await world('stor', rng, { pupils: 1000, guardians: 1500 });
      big = w;
      for (let i = 2; i < 30; i += 1) {
        const extra = await insert('StudentGroups', { schoolId: w.school, academicYearId: w.year, name: `${MARKER}-stor K${i}`, kind: 'CLASS', gradeLevel: 7, updatedAt: new Date() });
        w.classes.push(extra);
        w.groups.push(extra);
      }
      await q(
        `UPDATE "Users" u SET "studentGroupId" = g.id FROM (SELECT id, row_number() OVER (ORDER BY id) - 1 AS n FROM "StudentGroups" WHERE "schoolId" = $1 AND kind = 'CLASS') g,
           (SELECT id, row_number() OVER (ORDER BY id) - 1 AS n FROM "Users" WHERE "schoolId" = $1 AND role = 'STUDENT') p
          WHERE u.id = p.id AND g.n = p.n % 30 AND NOT EXISTS (SELECT 1 FROM "StudentGroupMembers" m WHERE m."studentId" = u.id)`,
        [w.school],
      );
      await fill(w, rng, { tasks: 1500, homework: 600, exams: 60 });
      await run(w);
      await nextDay(w);
      await q(`UPDATE "ComingTasks" SET "dueDate" = "dueDate" + 1 WHERE "schoolId" = $1 AND id IN (SELECT id FROM "ComingTasks" WHERE "schoolId" = $1 ORDER BY id LIMIT 500)`, [w.school]);
      const [{ now: started }] = (await q<{ now: Date }>('SELECT clock_timestamp() AS now')) as [{ now: Date }];
      const notices = await run(w);
      const [{ now: done }] = (await q<{ now: Date }>('SELECT clock_timestamp() AS now')) as [{ now: Date }];
      const ms = done.getTime() - started.getTime();
      console.log(`     ${notices} notices in ${ms} ms`);
      assert.ok(notices > 1000, `${notices} notices`);
      assert.ok(ms < 2000, `${ms} ms`);
    });

    await check('(cm-k) a school of 1 000 pupils is run in under 2 seconds without statistics of the tables', async () => {
      const w = big;
      assert.ok(w, 'the school of (cm-f)');
      // A table just filled, or a database just restored, has none: with nested loops allowed the same run is cut at the 9 s the job gives it.
      // All of it is taken back, the statistics too.
      await q('BEGIN');
      try {
        await nextDay(w);
        await q(`UPDATE "ComingTasks" SET "dueDate" = "dueDate" + 1 WHERE "schoolId" = $1 AND id IN (SELECT id FROM "ComingTasks" WHERE "schoolId" = $1 ORDER BY id LIMIT 500)`, [w.school]);
        await q(`DELETE FROM pg_statistic WHERE starelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace)`);
        await q(`UPDATE pg_class SET reltuples = -1, relpages = 0 WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'i')`);
        await q(`SET LOCAL statement_timeout = '9s'`);
        const [row] = await q<{ notices: number; ms: number }>(
          `WITH started AS MATERIALIZED (SELECT clock_timestamp() AS at), run AS MATERIALIZED (SELECT count(*)::int AS n FROM started, app.coming_digest($1, $2::date) WHERE started.at IS NOT NULL)
           SELECT run.n AS notices, (extract(epoch FROM clock_timestamp() - started.at) * 1000)::int AS ms FROM run, started`,
          [w.school, w.today],
        );
        console.log(`     ${row!.notices} notices in ${row!.ms} ms`);
        assert.ok(row!.notices > 1000, `${row!.notices} notices`);
        assert.ok(row!.ms < 2000, `${row!.ms} ms`);
      } finally {
        await q('ROLLBACK');
      }
      // What keeps it so, and a CREATE OR REPLACE of the function drops when it does not say it again.
      const [kept] = await q<{ set: string[] | null }>(`SELECT proconfig AS set FROM pg_proc WHERE oid = 'app.coming_digest(uuid, date)'::regprocedure`);
      const settings = kept?.set ?? [];
      assert.ok(settings.includes('enable_nestloop=off'), `the function sets ${settings.join(', ') || 'nothing'}`);
      // The penalty on the loops that stay puts the estimate far over jit_above_cost: a database with JIT would compile the function at every run.
      assert.ok(settings.includes('jit=off'), `the function sets ${settings.join(', ') || 'nothing'}`);
      assert.ok(settings.some((one) => one.startsWith('search_path=')), 'and its search_path');
    });
  } finally {
    await sweep();
    await api.onApplicationShutdown();
    await sql.end();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
