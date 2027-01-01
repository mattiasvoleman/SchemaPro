/**
 * D1 Exklusionsregeln på grundschemat: databasen stänger en dubbelbokning av lärare, sal och klass för alla skribenter, mot en riktig databas som API-rollen under
 * RLS, genom de riktiga tjänsterna och med den riktiga felkartan:
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-dubbelbokning.ts
 *
 * Skolan: 7A:s Matematik (A, T1, R1) måndag 09:00 och 7B:s Svenska (B, T2, R2) måndag 10:00. Triggern MasterLessons_a_lesson_is_booked_once (20270331090000) dömer vid
 * COMMIT; ett lopp är därför en skrivning som hålls öppen efter sin skrivning (en `withRls` som väntar innan den bekräftar), medan en annan skrivare sparar det som krockar
 * och bekräftar. Den första ser inte den andras rad när den läser (och när applikationens krockregel frågar), och nekas när den ska bekräftas:
 *
 *   (db-a)  triggerns fel når API:t som det ska: en rad som en modellskrivning lägger mot en annan lärares tid nekas vid COMMIT med ML409, och adapterns fel bär regeln och de
 *           två lektionernas id;
 *   (db-b)  regeln mot rader, 25 fall: lärare, medlärare, sal, klass, extra klass, udda och jämna veckor, datumfönster, veckor utan skola (jullov), delbar sal, parkerad
 *           lektion, intilliggande tider och uppskjutenhet (två lektioner byter plats i en transaktion);
 *   (db-c)  två handredigeringar som vill ha samma lärare, (db-d) samma sal och (db-e) samma klass i samma timme: en sparas, den andra nekas 409 MASTER_LESSON_REFUSED med
 *           regeln och den lektion den krockade med (klass, ämne, dag och tid), och ingenting av den kvarstår;
 *   (db-f)  Ta in:s lektionsskrivning (createIn, det anrop Ta in gör) mot en handredigering: samma;
 *   (db-g)  ett byte (swaps.apply) mot en handredigering: nekas, utan flytt och utan ny version;
 *   (db-h)  Generera:s skrivning (borttagandet av läsårets egna lektioner och de nya) mot en handredigering: körningen slutar GENERATE_WRITE_CONFLICT och ingenting är skrivet;
 *   (db-k)  en återställning av en version och (db-l) Flera på en gång, som håller årets lås exklusivt mot varje handredigering (SCHEDULE_BUSY), mot en skrivning som låset inte möter (en rad i
 *           SQL, filimporten): nekas, och skolan behåller det den hade;
 *   (db-m)  en lektion som redan står i en dubbelbokning (från före regeln): en skrivning som sätter en kolumn till det värde den har dömer inget, en flytt i tid nekas, och att ta den ur dubbelbokningen släpps igenom;
 *   (db-n)  en lektion som står i en dubbelbokning av en art nekas inte för en skrivning av en annan: en sal flyttad (Optimera salar), en sal borttagen (främmande nyckels SET NULL), en klass given;
 *   (db-s)  samma för en dubbelbokning av sal (en lärare byts), av medlärare och av klass (en sal byts), och en flytt i tid av en lektion med en extra klass frågar efter den extra klassen;
 *   (db-q)  en lektion som kommer senare prövas mot en som redan står där, i varje riktning av lärare och medlärare (regeln är bara symmetrisk när båda skrivs på en gång);
 *   (db-p)  en ändring av en enda av kolumnerna regeln läser, som ställer lektionen mot en annan, nekas: triggern går på var och en (lärare, medlärare, sal, klass, dag, tid, veckor, fönster, parkerad, en extra klass flyttad);
 *   (db-o)  två skrivningar som bekräftas i samma ögonblick: årets lås gör att den andra frågar först när den första är bekräftad, och nekas (utan låset bekräftas båda);
 *   (db-r)  lektionen och dess klasser läses om när årets lås är taget: en lektion som flyttas medan en annan skrivning ger den en extra klass (båda hållen), och en parkerad lektion som ställs upp medan den ges en extra klass, nekas för den som frågar sist;
 *   (db-i)  en återställning som lägger den nya lektionen innan den tar bort den gamla bekräftas: det är läget vid COMMIT som döms;
 *   (db-j)  felet blir ett 409 med kod också när anroparen inte är inloggad (filtrets nät): regeln finns, ingen lektion namnges.
 *
 * Ett eget skolspår (slug `probe-dubbelbokning`) som tas bort.
 */
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { lessonExclusionConflict, lessonExclusionOf, refusedByTheDatabase } from '../../src/calendar/lesson-exclusion';
import { MassEditService } from '../../src/calendar/mass-edit.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { PrismaService } from '../../src/database/prisma.service';
import { withoutTheBookingRule } from './booking-rule';
import { runFailureOf } from '../../src/optimization/run-failure';
import { SwapsService } from '../../src/swaps/swaps.service';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-dubbelbokning';
const WORLD: World = {
  classes: [{ key: '7A', grade: 7 }, { key: '7B', grade: 7 }, { key: '8A', grade: 8 }],
  teachers: ['T1', 'T2', 'T3'],
  rooms: ['R1', 'R2', 'R3'],
  subjects: ['Matematik', 'Svenska'],
  lessons: [
    { key: 'A', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 1, start: '09:00', minutes: 60 },
    { key: 'B', class: '7B', subject: 'Svenska', teacher: 'T2', room: 'R2', day: 1, start: '10:00', minutes: 60 },
  ],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '16:00' }],
  meals: [],
};

type Refusal = { status: number; code: string | undefined; params: Record<string, unknown> };

async function main() {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined };
  const notifications = { childrenToName: async () => new Map(), recipientsForLessons: async () => [], notifyUsers: async () => undefined };
  const masters = new MasterLessonsService(api, realtime as never, notifications as never);
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]);
  let failures = 0;
  /** Put the world back as it was planted: set once the school is planted, run after every check, so that one failing check does not make the next ones fail too. */
  let reset: () => Promise<void> = async () => undefined;
  const check = async (label: string, body: () => Promise<void>) => {
    try {
      await body();
      console.log(`  ok  ${label}`);
    } catch (error) {
      failures += 1;
      console.error(`  FAIL  ${label}\n        ${error instanceof Error ? error.message.replace(/\n/g, '\n        ') : String(error)}`);
    } finally {
      await reset().catch((error: unknown) => console.error(`        could not put the world back: ${String(error)}`));
    }
  };
  try {
    const a = await plant(owner, SLUG, WORLD);
    const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;
    const id = (key: string) => a.lessonId.get(key)!;
    const [t1, t2, t3] = ['T1', 'T2', 'T3'].map((key) => a.teacherId.get(key)!) as [string, string, string];
    const [r1, r2, r3] = ['R1', 'R2', 'R3'].map((key) => a.roomId.get(key)!) as [string, string, string];
    const [c7a, c7b, c8a] = ['7A', '7B', '8A'].map((key) => a.classId.get(key)!) as [string, string, string];
    const [mat, sv] = ['Matematik', 'Svenska'].map((key) => a.subjectId.get(key)!) as [string, string];
    const lessonsOf = async (): Promise<number> => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "schoolId" = $1`, [a.school]))[0]!.n);
    const base = await lessonsOf();
    const dto = (over: Record<string, unknown>) => ({ academicYearId: a.year, subjectId: mat, studentGroupId: c8a, dayOfWeek: 3, startTime: '09:00', endTime: '10:00', ...over });
    const refusal = async (promise: Promise<unknown>): Promise<Refusal> => {
      try {
        await promise;
      } catch (error) {
        // What the request would have answered: the interceptor's own mapping of the error that ended the write.
        const mapped = (await refusedByTheDatabase(api, a.caller, error)) ?? error;
        const e = mapped as { getStatus?: () => number; getResponse?: () => { code?: string; params?: Record<string, unknown> } };
        return { status: e.getStatus?.() ?? 500, code: e.getResponse?.()?.code, params: e.getResponse?.()?.params ?? {} };
      }
      throw new Error('the write was not refused');
    };
    const cleanUp = async () => {
      await owner.query(`DELETE FROM "MasterLessons" WHERE "schoolId" = $1 AND "id" <> ALL($2::uuid[])`, [a.school, [id('A'), id('B')]]);
      await owner.query(`DELETE FROM "SchoolBreaks" WHERE "schoolId" = $1`, [a.school]);
      await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = 1, "startTime" = '09:00', "endTime" = '10:00', "roomId" = $2, "teacherId" = $3, "isGenerated" = false WHERE id = $1`, [id('A'), r1, t1]);
      await owner.query(`DELETE FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [a.year]);
    };
    reset = cleanUp;
    /**
     * A write that takes no year lock and judges nothing (what a direct SQL write, the import or Skriv in förläggningarna is, as far as the application's lock goes): the one thing that can
     * meet a restore or a Flera på en gång, which hold the year's exclusive lock against every hand edit (SCHEDULE_BUSY), at the database.
     */
    const foreignWrite = (over: { teacherId: string; classId: string; day: number; from: string; to: string; roomId: string | null }) => async () => {
      await owner.query(
        `INSERT INTO "MasterLessons" ("schoolId","academicYearId","subjectId","studentGroupId","teacherId","roomId","dayOfWeek","startTime","endTime","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())`,
        [a.school, a.year, mat, over.classId, over.teacherId, over.roomId, over.day, over.from, over.to],
      );
    };

    /**
     * A write held open after it has written, with the lock on the year not yet taken (the trigger takes it at COMMIT): `heldApi.withRls` runs the work and then waits for
     * `release()` before it ends. `reached` says the work is done.
     */
    const held = () => {
      let reachedNow!: () => void;
      let releaseNow!: () => void;
      const reached = new Promise<void>((resolve) => (reachedNow = resolve));
      const released = new Promise<void>((resolve) => (releaseNow = resolve));
      const prisma = new Proxy(api, {
        get(target, property) {
          if (property === 'withRls') {
            return (user: unknown, work: (tx: never) => Promise<unknown>) =>
              target.withRls(
                user as never,
                async (tx) => {
                  try {
                    return await work(tx as never);
                  } finally {
                    reachedNow();
                    await released;
                  }
                },
                { timeoutMs: 60_000 },
              );
          }
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }) as unknown as PrismaService;
      return { prisma, reached, release: releaseNow };
    };
    /** `loser` is held after its write; `winner` is a whole hand edit that starts then and ends; the loser is then let go, and its outcome is what the request would answer. */
    const race = async (loser: (prisma: PrismaService) => Promise<unknown>, winner: () => Promise<unknown>): Promise<Refusal> => {
      const h = held();
      const outcome = refusal(loser(h.prisma));
      await h.reached;
      await winner();
      h.release();
      return outcome;
    };

    // (db-a) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    await check('(db-a) a row another writer\'s teacher already has is refused at COMMIT with ML409, and the adapter\'s error carries the rule and the two lessons', async () => {
      let error: unknown;
      try {
        await api.withRls(a.caller, (tx) =>
          tx.masterLesson.create({
            data: { schoolId: a.school, academicYearId: a.year, subjectId: sv, studentGroupId: c8a, teacherId: t1, dayOfWeek: 1, startTime: new Date('1970-01-01T09:30:00Z'), endTime: new Date('1970-01-01T10:30:00Z') },
          }),
        );
      } catch (caught) {
        error = caught;
      }
      assert.ok(error, 'the write was refused');
      const hit = lessonExclusionOf(error);
      assert.ok(hit, `the error is the trigger's: ${String(error)}`);
      assert.equal(hit.kind, 'TEACHER');
      assert.ok(hit.otherLessonId === id('A') || hit.otherLessonId === id('B'), 'the lesson it stood against is one of the school\'s');
      assert.equal(hit.otherLessonId, id('A'));
      assert.ok(hit.lessonId && hit.lessonId !== id('A'), 'and the lesson written is named, rolled back though it is');
      assert.equal(await lessonsOf(), base, 'nothing was left');
    });

    // (db-b) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    const cases: Array<{ label: string; expect: 'ok' | 'TEACHER' | 'ROOM' | 'GROUP'; rows: string[] }> = [];
    const lesson = (cls: string, day: number, from: string, to: string, teacher: string | null, co: string | null, room: string | null, rec = 'ALL_WEEKS', start: string | null = null, end: string | null = null, parked = false): string =>
      `INSERT INTO "MasterLessons" ("schoolId","academicYearId","subjectId","studentGroupId","teacherId","coTeacherId","roomId","dayOfWeek","startTime","endTime","recurrence","startDate","endDate","isParked","updatedAt") ` +
      `VALUES ('${a.school}','${a.year}','${mat}','${cls}',${teacher ? `'${teacher}'` : 'NULL'},${co ? `'${co}'` : 'NULL'},${room ? `'${room}'` : 'NULL'},${day},'${from}','${to}','${rec}',${start ? `'${start}'` : 'NULL'},${end ? `'${end}'` : 'NULL'},${parked},now())`;
    const jullov = `INSERT INTO "SchoolBreaks" ("schoolId","academicYearId",name,"startDate","endDate",kind,"updatedAt") VALUES ('${a.school}','${a.year}','jullov','2026-12-21','2027-01-08','HOLIDAY',now())`;
    const shared = (room: string, mode: string, capacity: number | null, marked = true) =>
      `WITH r AS (UPDATE "Rooms" SET "canBeShared" = ${marked}, capacity = ${capacity ?? 'NULL'} WHERE id = '${room}' RETURNING 1) ` +
      `INSERT INTO "LunchSettings" ("schoolId","lunchEnabled","lunchStartTime","lunchEndTime","lunchMinutes","placementSharedMode","updatedAt") SELECT '${a.school}', false, '11:00', '12:30', 30, '${mode}'::"PlacementRuleMode", now() FROM r ` +
      `ON CONFLICT ("schoolId") DO UPDATE SET "placementSharedMode" = '${mode}'::"PlacementRuleMode"`;
    const extra = (lessonSql: string, cls: string) => `WITH l AS (${lessonSql} RETURNING id) INSERT INTO "MasterLessonGroups" ("schoolId","masterLessonId","studentGroupId") SELECT '${a.school}', id, '${cls}' FROM l`;
    // Tuesday and onwards: the world's own lessons stand on Monday, and a pair is judged against them too.
    cases.push(
      { label: 'the same teacher at overlapping times', expect: 'TEACHER', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, null), lesson(c7b, 2, '09:30', '10:30', t3, null, null)] },
      { label: 'times that meet (10:00 ends, 10:00 starts)', expect: 'ok', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, null), lesson(c7b, 2, '10:00', '11:00', t3, null, null)] },
      { label: 'the same teacher on another day', expect: 'ok', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, null), lesson(c7b, 3, '09:00', '10:00', t3, null, null)] },
      { label: 'a teacher who is the other lesson\'s co-teacher', expect: 'TEACHER', rows: [lesson(c7a, 2, '09:00', '10:00', t2, t3, null), lesson(c7b, 2, '09:00', '10:00', t3, null, null)] },
      { label: 'a co-teacher who is the other lesson\'s co-teacher', expect: 'TEACHER', rows: [lesson(c7a, 2, '09:00', '10:00', null, t3, null), lesson(c7b, 2, '09:00', '10:00', null, t3, null)] },
      { label: 'the same room', expect: 'ROOM', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, r3), lesson(c7b, 2, '09:00', '10:00', t1, null, r3)] },
      { label: 'different rooms', expect: 'ok', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, r3), lesson(c7b, 2, '09:00', '10:00', t1, null, r1)] },
      { label: 'a room the school marked shareable, with a capacity, under a rule for shared rooms that is on (the application counts the seats)', expect: 'ok', rows: [shared(r3, 'SOFT', 60), lesson(c7a, 2, '09:00', '10:00', t3, null, r3), lesson(c7b, 2, '09:00', '10:00', t1, null, r3)] },
      // Under HARD too the database does not count the seats (the application does, and refuses what overflows): the room is exempt under both modes that are on (g675b L-3, N06b).
      { label: 'a room the school marked shareable, with a capacity, under HARD: the same, the seats are the application\'s to count', expect: 'ok', rows: [shared(r3, 'HARD', 60), lesson(c7a, 2, '09:00', '10:00', t3, null, r3), lesson(c7b, 2, '09:00', '10:00', t1, null, r3)] },
      // The mark is what exempts a room, not the rule alone (N08): a room nobody marked is held as every room, whatever the school's rule says and whatever its capacity.
      { label: 'a room that is NOT marked shareable, with a capacity, under a rule that is on: held as every room', expect: 'ROOM', rows: [shared(r3, 'SOFT', 60, false), lesson(c7a, 2, '09:00', '10:00', t3, null, r3), lesson(c7b, 2, '09:00', '10:00', t1, null, r3)] },
      { label: 'a room marked shareable while the school\'s rule for shared rooms is off: held as every room', expect: 'ROOM', rows: [shared(r3, 'OFF', 60), lesson(c7a, 2, '09:00', '10:00', t3, null, r3), lesson(c7b, 2, '09:00', '10:00', t1, null, r3)] },
      { label: 'a room marked shareable that has no capacity, under a rule that is on: held as every room', expect: 'ROOM', rows: [shared(r3, 'SOFT', null), lesson(c7a, 2, '09:00', '10:00', t3, null, r3), lesson(c7b, 2, '09:00', '10:00', t1, null, r3)] },
      { label: 'the same class in a shareable room is a GROUP double, not a ROOM one', expect: 'GROUP', rows: [shared(r3, 'SOFT', 60), lesson(c7a, 2, '09:00', '10:00', t3, null, r3), lesson(c7a, 2, '09:00', '10:00', t1, null, r3)] },
      { label: 'the same class', expect: 'GROUP', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, null), lesson(c7a, 2, '09:30', '10:30', t1, null, null)] },
      { label: 'odd weeks beside even weeks', expect: 'ok', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, r3, 'ODD_WEEKS'), lesson(c7a, 2, '09:00', '10:00', t3, null, r3, 'EVEN_WEEKS')] },
      { label: 'every week beside odd weeks', expect: 'TEACHER', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, null), lesson(c7b, 2, '09:00', '10:00', t3, null, null, 'ODD_WEEKS')] },
      { label: 'windows that do not meet (autumn, spring)', expect: 'ok', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', null, '2026-12-18'), lesson(c7b, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', '2027-01-11', null)] },
      { label: 'windows that meet in a week, and no week without school', expect: 'TEACHER', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', null, '2027-01-08'), lesson(c7b, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', '2027-01-04', null)] },
      { label: 'windows that meet only in the jullov week (a week without school)', expect: 'ok', rows: [jullov, lesson(c7a, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', null, '2027-01-08'), lesson(c7b, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', '2027-01-04', null)] },
      { label: 'windows that meet in a week with school past the jullov', expect: 'TEACHER', rows: [jullov, lesson(c7a, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', null, '2027-01-15'), lesson(c7b, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', '2027-01-04', null)] },
      { label: 'lessons of the whole year across a jullov', expect: 'TEACHER', rows: [jullov, lesson(c7a, 2, '09:00', '10:00', t3, null, null), lesson(c7b, 2, '09:00', '10:00', t3, null, null)] },
      { label: 'the same teacher, room and class at the same hour in another läsår of the school (next year is planned beside this one)', expect: 'ok', rows: [`INSERT INTO "AcademicYears" (id,"schoolId",name,"startDate","endDate","isActive","gradeNumbering","updatedAt") VALUES ('00000000-0000-4000-8000-00000000d1d1','${a.school}','nästa år','2027-08-14','2028-06-11',false,'NIOARIG',now())`, lesson(c7a, 2, '09:00', '10:00', t3, null, r3), lesson(c7a, 2, '09:00', '10:00', t3, null, r3).replace(`'${a.year}'`, `'00000000-0000-4000-8000-00000000d1d1'`)] },
      { label: 'an extra class given to a parked lesson stands nowhere either', expect: 'ok', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, null), extra(lesson(c7b, 2, '09:00', '10:00', t1, null, null, 'ALL_WEEKS', null, null, true), c7a)] },
      { label: 'a parked lesson stands nowhere', expect: 'ok', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, null), lesson(c7b, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', null, null, true)] },
      { label: 'a class that is another lesson\'s extra class', expect: 'GROUP', rows: [extra(lesson(c7a, 2, '09:00', '10:00', t3, null, null), c8a), lesson(c8a, 2, '09:00', '10:00', t1, null, null)] },
      { label: 'two lessons that both have the same extra class', expect: 'GROUP', rows: [extra(lesson(c7a, 2, '09:00', '10:00', t3, null, null), c8a), extra(lesson(c7b, 2, '09:00', '10:00', t1, null, null), c8a)] },
      { label: 'two lessons that change places in one transaction (the state at COMMIT is judged)', expect: 'ok', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, null), lesson(c7b, 2, '10:00', '11:00', t3, null, null), `UPDATE "MasterLessons" SET "startTime" = '10:00', "endTime" = '11:00' WHERE "studentGroupId" = '${c7a}' AND "dayOfWeek" = 2`, `UPDATE "MasterLessons" SET "startTime" = '09:00', "endTime" = '10:00' WHERE "studentGroupId" = '${c7b}' AND "dayOfWeek" = 2`] },
    );
    await check(`(db-b) the rule against rows: ${cases.length} cases, as the clash rule reads them`, async () => {
      const wrong: string[] = [];
      for (const entry of cases) {
        let got = 'ok';
        await owner.query('BEGIN');
        try {
          for (const sql of entry.rows) await owner.query(sql);
          await owner.query('SET CONSTRAINTS ALL IMMEDIATE');
        } catch (error) {
          const e = error as { code?: string; message?: string };
          got = e.code === 'ML409' ? (/ML409 ([A-Z]+):/.exec(e.message ?? '')?.[1] ?? 'ML409') : `ERROR ${e.message}`;
        }
        await owner.query('ROLLBACK');
        if (got !== entry.expect) wrong.push(`${entry.label}: expected ${entry.expect}, got ${got}`);
      }
      assert.deepEqual(wrong, []);
    });

    // (db-c) to (db-e) -------------------------------------------------------------------------------------------------------------------------------------------------
    const winnerOf = (over: Record<string, unknown>) => () => masters.create(dto(over) as never, a.caller);
    const loserOn = (over: Record<string, unknown>) => (prisma: PrismaService) =>
      new MasterLessonsService(prisma, realtime as never, notifications as never).create(dto(over) as never, a.caller);
    for (const [label, reason, loserOver, winnerOver] of [
      ['(db-c) two hand edits that want one teacher in one hour: the one that commits first keeps it, the other is 409 TEACHER and names the lesson', 'TEACHER', { teacherId: t3, studentGroupId: c7b, roomId: r2 }, { teacherId: t3, studentGroupId: c7a, roomId: r1 }],
      ['(db-d) two hand edits that want one room: 409 ROOM', 'ROOM', { teacherId: t1, studentGroupId: c7a, roomId: r3 }, { teacherId: t2, studentGroupId: c7b, roomId: r3 }],
      ['(db-e) two hand edits that want one class: 409 GROUP', 'GROUP', { teacherId: t1, studentGroupId: c8a }, { teacherId: t2, studentGroupId: c8a }],
    ] as const) {
      await check(label, async () => {
        const before = await lessonsOf();
        const refused = await race(loserOn(loserOver), winnerOf(winnerOver));
        assert.equal(refused.status, 409);
        assert.equal(refused.code, 'MASTER_LESSON_REFUSED');
        assert.equal(refused.params['reason'], reason);
        assert.equal(refused.params['otherKind'], 'LESSON');
        assert.equal(refused.params['subjectName'], 'Matematik');
        assert.equal(refused.params['day'], 3);
        assert.equal(refused.params['start'], '09:00');
        assert.equal(refused.params['className'], winnerOver['studentGroupId'] === c7a ? '7A' : winnerOver['studentGroupId'] === c7b ? '7B' : '8A');
        assert.equal(await lessonsOf(), before + 1, 'one of the two is stored, and the refused one left nothing');
        await cleanUp();
      });
    }

    // (db-f) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    await check('(db-f) Ta in\'s lesson write (createIn) against a hand edit of the same teacher and hour: Ta in is refused, 409 TEACHER, and the hand edit stands', async () => {
      const before = await lessonsOf();
      const refused = await race(
        (prisma) => prisma.withRls(a.caller, (tx) => new MasterLessonsService(prisma, realtime as never, notifications as never).createIn(tx, dto({ teacherId: t3, studentGroupId: c7a, roomId: r1 }) as never, a.caller)),
        winnerOf({ teacherId: t3, studentGroupId: c7b, roomId: r2 }),
      );
      assert.deepEqual([refused.status, refused.code, refused.params['reason'], refused.params['className']], [409, 'MASTER_LESSON_REFUSED', 'TEACHER', '7B']);
      assert.equal(await lessonsOf(), before + 1);
      await cleanUp();
    });

    // (db-g) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    await check('(db-g) a swap that moves A to Monday 11:00 against a hand edit that gave T1 that hour meanwhile: the swap is refused, A stays, and no version is kept', async () => {
      const versions = async () => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [a.year]))[0]!.n);
      const before = await versions();
      const refused = await race(
        (prisma) => new SwapsService(prisma, masters, new ScheduleVersionsService(prisma, notifications as never), realtime as never, notifications as never).apply(
          { lessonId: id('A'), moves: [{ lessonId: id('A'), from: { dayOfWeek: 1, startTime: '09:00', endTime: '10:00' }, to: { dayOfWeek: 1, startTime: '11:00', endTime: '12:00' } }] } as never,
          a.caller,
        ),
        winnerOf({ teacherId: t1, studentGroupId: c8a, dayOfWeek: 1, startTime: '11:00', endTime: '12:00', roomId: r3 }),
      );
      assert.deepEqual([refused.status, refused.code, refused.params['reason']], [409, 'MASTER_LESSON_REFUSED', 'TEACHER']);
      const [stored] = await q<{ dayOfWeek: number; startTime: string }>(`SELECT "dayOfWeek", to_char("startTime", 'HH24:MI') AS "startTime" FROM "MasterLessons" WHERE id = $1`, [id('A')]);
      assert.deepEqual(stored, { dayOfWeek: 1, startTime: '09:00' });
      assert.equal(await versions(), before, 'the swap kept no version');
      await cleanUp();
    });

    // (db-h) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    await check('(db-h) Generera\'s write (the year\'s own lessons out, the engine\'s week in) against a hand edit saved while the engine solved: the run ends GENERATE_WRITE_CONFLICT and nothing is written', async () => {
      await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = true WHERE id = $1`, [id('A')]);
      const h = held();
      const run = h.prisma
        .withRls(a.caller, async (tx) => {
          await tx.masterLesson.deleteMany({ where: { academicYearId: a.year, isGenerated: true } });
          await tx.masterLesson.createMany({
            data: [
              { schoolId: a.school, academicYearId: a.year, subjectId: mat, studentGroupId: c7a, teacherId: t3, roomId: r3, dayOfWeek: 4, startTime: new Date('1970-01-01T09:00:00Z'), endTime: new Date('1970-01-01T10:00:00Z'), isGenerated: true },
            ],
          });
        })
        .then(() => null, (error: unknown) => error);
      await h.reached;
      await masters.create(dto({ teacherId: t3, studentGroupId: c7b, dayOfWeek: 4, startTime: '09:00', endTime: '10:00', roomId: r2 }) as never, a.caller);
      h.release();
      const error = await run;
      assert.ok(error, 'the write was refused at COMMIT');
      assert.ok(lessonExclusionOf(error), 'by the trigger');
      assert.deepEqual([runFailureOf(error).code], ['GENERATE_WRITE_CONFLICT']);
      assert.equal(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE id = $1`, [id('A')]))[0]!.n), 1, 'the lesson Generera was to replace is still there');
      assert.equal(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "schoolId" = $1 AND "dayOfWeek" = 4 AND "isGenerated"`, [a.school]))[0]!.n), 0, 'and none of the week it laid');
      await cleanUp();
      await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = false WHERE id = $1`, [id('A')]);
    });

    // (db-k) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    await check('(db-k) a restore of a version, against a write no year lock meets, that gave T1 the hour A is put back to: the restore is refused, 409 TEACHER, and the school keeps what it had', async () => {
      const version = await new ScheduleVersionsService(api, notifications as never).create(a.year, 'D1 före återställningen', a.caller);
      // A is moved to Monday 13:00 after the version was saved: the restore puts it back at 09:00.
      await owner.query(`UPDATE "MasterLessons" SET "startTime" = '13:00', "endTime" = '14:00' WHERE id = $1`, [id('A')]);
      const before = await lessonsOf();
      const refused = await race(
        (prisma) => new ScheduleVersionsService(prisma, notifications as never).restore(version.id, a.caller, { confirmHandChanged: 1_000_000 } as never),
        foreignWrite({ teacherId: t1, classId: c8a, day: 1, from: '09:00', to: '10:00', roomId: r3 }),
      );
      assert.deepEqual([refused.status, refused.code, refused.params['reason']], [409, 'MASTER_LESSON_REFUSED', 'TEACHER']);
      const [stored] = await q<{ startTime: string }>(`SELECT to_char("startTime", 'HH24:MI') AS "startTime" FROM "MasterLessons" WHERE id = $1`, [id('A')]);
      assert.equal(stored!.startTime, '13:00', 'A was not put back');
      assert.equal(await lessonsOf(), before + 1, 'only the hand edit was saved');
    });

    // (db-l) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    await check('(db-l) Flera på en gång, moving A to Monday 11:00, against a write no year lock meets, that gave T1 that hour meanwhile: refused, 409 TEACHER, and A stays', async () => {
      const refused = await race(
        (prisma) =>
          new MassEditService(prisma, new MasterLessonsService(prisma, realtime as never, notifications as never), new ScheduleVersionsService(prisma, notifications as never), new LessonSplitService(prisma, realtime as never, new MasterLessonsService(prisma, realtime as never, notifications as never))).edit(
            { items: [{ lessonId: id('A'), patch: { dayOfWeek: 1, startTime: '11:00', endTime: '12:00' } }] } as never,
            a.caller,
          ),
        foreignWrite({ teacherId: t1, classId: c8a, day: 1, from: '11:00', to: '12:00', roomId: r3 }),
      );
      assert.deepEqual([refused.status, refused.code, refused.params['reason']], [409, 'MASTER_LESSON_REFUSED', 'TEACHER']);
      const [stored] = await q<{ startTime: string }>(`SELECT to_char("startTime", 'HH24:MI') AS "startTime" FROM "MasterLessons" WHERE id = $1`, [id('A')]);
      assert.equal(stored!.startTime, '09:00');
    });

    // (db-m) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    await check('(db-m) a lesson that already stands in a double booking (written before D1): a write that sets a column to the value it has judges nothing, and a move in time is refused', async () => {
      // The double, as a school's data from before the rule may hold it: planted with the rule off.
      const twin = await withoutTheBookingRule(
        (statement) => owner.query(statement),
        async () =>
          (
            await owner.query<{ id: string }>(
              `INSERT INTO "MasterLessons" ("schoolId","academicYearId","subjectId","studentGroupId","teacherId","roomId","dayOfWeek","startTime","endTime","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,1,'09:00','10:00',now()) RETURNING id`,
              [a.school, a.year, mat, c8a, t1, r3],
            )
          ).rows[0]!.id,
      );
      // The same value in the column the rule reads, and the lock beside it: nothing is judged.
      await api.withRls(a.caller, (tx) => tx.masterLesson.update({ where: { id: twin }, data: { teacherId: t1, isLocked: true } }));
      // A move in time asks everything, as findConflicts judges the whole candidate: the double is still there (a change of the room alone asks only about the room, (db-n)).
      const refused = await refusal(
        api.withRls(a.caller, (tx) => tx.masterLesson.update({ where: { id: twin }, data: { startTime: new Date('1970-01-01T09:30:00Z'), endTime: new Date('1970-01-01T10:30:00Z') } })),
      );
      assert.deepEqual([refused.status, refused.code, refused.params['reason']], [409, 'MASTER_LESSON_REFUSED', 'TEACHER']);
      // And taking it out of the double is let through.
      await api.withRls(a.caller, (tx) => tx.masterLesson.update({ where: { id: twin }, data: { dayOfWeek: 2 } }));
    });

    // (db-n) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    await check('(db-n) a lesson that stands in a double of one kind is not refused for a write of another kind: a room moved (Optimera salar), a room or a teacher removed (the keys\' SET NULL), a class given', async () => {
      const [x, y] = await withoutTheBookingRule(
        (statement) => owner.query(statement),
        async () => {
          const rows = await owner.query<{ id: string }>(
            `INSERT INTO "MasterLessons" ("schoolId","academicYearId","subjectId","studentGroupId","teacherId","roomId","dayOfWeek","startTime","endTime","updatedAt") VALUES
               ($1,$2,$3,$4,$5,$6,3,'09:00','10:00',now()), ($1,$2,$3,$7,$5,$8,3,'09:00','10:00',now()) RETURNING id`,
            [a.school, a.year, mat, c7a, t1, r1, c7b, r2],
          );
          return rows.rows.map((row) => row.id) as [string, string];
        },
      );
      // The two stand in a TEACHER double (T1, Wednesday 09:00). Moving X to a free room asks only about the room.
      await api.withRls(a.caller, (tx) => tx.masterLesson.update({ where: { id: x }, data: { roomId: r3 } }));
      // A room that is removed takes itself off the lesson (ON DELETE SET NULL): nothing is asked, and the removal is not refused for the teacher double.
      const gone = (await owner.query<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES ($1, 'RX', now()) RETURNING id`, [a.school])).rows[0]!.id;
      await api.withRls(a.caller, (tx) => tx.masterLesson.update({ where: { id: y }, data: { roomId: gone } }));
      await owner.query(`DELETE FROM "Rooms" WHERE id = $1`, [gone]);
      assert.equal((await q<{ roomId: string | null }>(`SELECT "roomId" FROM "MasterLessons" WHERE id = $1`, [y]))[0]!.roomId, null);
      // What the write gives is asked: a class that the other lesson holds at that hour is a GROUP double, and a move in time asks everything and is refused as before.
      const gave = await refusal(api.withRls(a.caller, (tx) => tx.masterLesson.update({ where: { id: x }, data: { studentGroupId: c7b } })));
      assert.deepEqual([gave.status, gave.code, gave.params['reason']], [409, 'MASTER_LESSON_REFUSED', 'GROUP']);
      const moved = await refusal(api.withRls(a.caller, (tx) => tx.masterLesson.update({ where: { id: x }, data: { startTime: new Date('1970-01-01T09:30:00Z'), endTime: new Date('1970-01-01T10:30:00Z') } })));
      assert.deepEqual([moved.status, moved.code, moved.params['reason']], [409, 'MASTER_LESSON_REFUSED', 'TEACHER']);
      // The teacher removed from both: the double is gone, and nobody was refused for taking it away.
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [[x, y]]);
    });

    // (db-s) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    await check('(db-s) a lesson in a double of a room, of a co-teacher or of a class is not refused for a write of another kind (a teacher changed, a room changed), and a move in time of a lesson that has an extra class asks about the extra class', async () => {
      const plantLesson = async (cls: string, teacher: string | null, co: string | null, room: string | null, day: number, from: string, to: string): Promise<string> =>
        (
          await owner.query<{ id: string }>(
            `INSERT INTO "MasterLessons" ("schoolId","academicYearId","subjectId","studentGroupId","teacherId","coTeacherId","roomId","dayOfWeek","startTime","endTime","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()) RETURNING id`,
            [a.school, a.year, mat, cls, teacher, co, room, day, from, to],
          )
        ).rows[0]!.id;
      const planted = await withoutTheBookingRule(
        (statement) => owner.query(statement),
        async () => {
          const x = await plantLesson(c7a, t3, null, r3, 4, '09:00', '10:00');
          const y = await plantLesson(c7b, t2, null, r3, 4, '09:00', '10:00'); // x and y stand in a ROOM double (r3, Thursday 09:00)
          const x2 = await plantLesson(c8a, t3, t2, r1, 5, '09:00', '10:00');
          const y2 = await plantLesson(c7b, t2, null, r2, 5, '09:00', '10:00'); // x2's co-teacher is y2's teacher (t2, Friday 09:00): a TEACHER double
          const x3 = await plantLesson(c7a, t3, null, r3, 2, '09:00', '10:00');
          const z3 = await plantLesson(c8a, t1, null, r1, 2, '10:00', '11:00');
          await owner.query(`INSERT INTO "MasterLessonGroups" ("schoolId","masterLessonId","studentGroupId") VALUES ($1,$2,$3)`, [a.school, x3, c8a]); // x3 has 8A as an extra class; z3 is 8A's lesson at 10:00
          const x4 = await plantLesson(c7a, t3, null, r3, 3, '09:00', '10:00');
          const y4 = await plantLesson(c7a, t2, null, r2, 3, '09:00', '10:00'); // x4 and y4 stand in a GROUP double (7A, Wednesday 09:00)
          return [x, y, x2, y2, x3, z3, x4, y4] as const;
        },
      );
      const [x, , x2, , x3, , x4] = planted;
      try {
        // The teacher of a lesson in a room double is changed to one who is free: the room is not asked about.
        await api.withRls(a.caller, (tx) => tx.masterLesson.update({ where: { id: x }, data: { teacherId: t1 } }));
        // The room of a lesson whose co-teacher stands in a double is changed to a free one: the co-teacher is not asked about.
        await api.withRls(a.caller, (tx) => tx.masterLesson.update({ where: { id: x2 }, data: { roomId: r3 } }));
        // The room of a lesson in a class double is changed to a free one: the class is not asked about.
        await api.withRls(a.caller, (tx) => tx.masterLesson.update({ where: { id: x4 }, data: { roomId: r1 } }));
        // x3 moved to 10:00 stands with 8A (its extra class) against z3, which is 8A's: a move in time asks about every class on the lesson.
        const moved = await refusal(api.withRls(a.caller, (tx) => tx.masterLesson.update({ where: { id: x3 }, data: { startTime: new Date('1970-01-01T10:00:00Z'), endTime: new Date('1970-01-01T11:00:00Z') } })));
        assert.deepEqual([moved.status, moved.code, moved.params['reason']], [409, 'MASTER_LESSON_REFUSED', 'GROUP']);
      } finally {
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [[...planted]]);
      }
    });

    // (db-q) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    await check('(db-q) a lesson that comes later is asked against one that is already there, in every direction of teacher and co-teacher (the rule is symmetric only when both are written at once)', async () => {
      const there = (
        await owner.query<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId","academicYearId","subjectId","studentGroupId","teacherId","coTeacherId","roomId","dayOfWeek","startTime","endTime","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,3,'09:00','10:00',now()) RETURNING id`,
          [a.school, a.year, mat, c8a, t2, t3, r3],
        )
      ).rows[0]!.id;
      try {
        const missed: string[] = [];
        for (const [label, over] of [
          ['its teacher is the other\'s co-teacher', { teacherId: t3 }],
          ['its co-teacher is the other\'s teacher', { coTeacherId: t2 }],
          ['its co-teacher is the other\'s co-teacher', { coTeacherId: t3 }],
          ['its teacher is the other\'s teacher', { teacherId: t2 }],
        ] as const) {
          const outcome = await refusal(
            api.withRls(a.caller, (tx) =>
              tx.masterLesson.create({ data: { schoolId: a.school, academicYearId: a.year, subjectId: mat, studentGroupId: c7a, dayOfWeek: 3, startTime: new Date('1970-01-01T09:30:00Z'), endTime: new Date('1970-01-01T10:30:00Z'), ...over } }),
            ),
          ).catch(() => ({ status: 0, code: 'was not refused', params: {} as Record<string, unknown> }));
          if (outcome.params['reason'] !== 'TEACHER') missed.push(`${label}: ${outcome.code} ${String(outcome.params['reason'])}`);
        }
        assert.deepEqual(missed, []);
      } finally {
        await owner.query(`DELETE FROM "MasterLessons" WHERE "schoolId" = $1 AND "dayOfWeek" = 3`, [a.school]);
      }
      void there;
    });

    // (db-p) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    await check('(db-p) an update of any one column the rule reads, that makes a lesson stand against another, is refused: the trigger fires on each (teacher, co-teacher, room, class, day, clock, weeks, window, parked, an extra class moved)', async () => {
      const lessonSql = (o: { cls: string; teacher: string | null; room?: string | null; day: number; from: string; to: string; rec?: string; start?: string | null; end?: string | null; parked?: boolean }) =>
        `INSERT INTO "MasterLessons" ("schoolId","academicYearId","subjectId","studentGroupId","teacherId","roomId","dayOfWeek","startTime","endTime","recurrence","startDate","endDate","isParked","updatedAt") ` +
        `VALUES ('${a.school}','${a.year}','${mat}','${o.cls}',${o.teacher ? `'${o.teacher}'` : 'NULL'},${o.room ? `'${o.room}'` : 'NULL'},${o.day},'${o.from}','${o.to}','${o.rec ?? 'ALL_WEEKS'}',${o.start ? `'${o.start}'` : 'NULL'},${o.end ? `'${o.end}'` : 'NULL'},${o.parked ?? false},now()) RETURNING id`;
      const at = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00Z`);
      type Case = { column: string; plant: Parameters<typeof lessonSql>[0]; beside?: Parameters<typeof lessonSql>[0]; data: Record<string, unknown>; reason: string };
      // A (T1, R1, 7A, Monday 09:00) is the world's own. A lesson X stands beside it at no clash; one column is then given the value that makes it stand against something.
      const cases: Case[] = [
        { column: 'teacherId', plant: { cls: c8a, teacher: t3, room: r3, day: 1, from: '09:00', to: '10:00' }, data: { teacherId: t1 }, reason: 'TEACHER' },
        { column: 'coTeacherId', plant: { cls: c8a, teacher: t3, room: r3, day: 1, from: '09:00', to: '10:00' }, data: { coTeacherId: t1 }, reason: 'TEACHER' },
        { column: 'roomId', plant: { cls: c8a, teacher: t3, room: r3, day: 1, from: '09:00', to: '10:00' }, data: { roomId: r1 }, reason: 'ROOM' },
        { column: 'studentGroupId', plant: { cls: c8a, teacher: t3, room: r3, day: 1, from: '09:00', to: '10:00' }, data: { studentGroupId: c7a }, reason: 'GROUP' },
        { column: 'dayOfWeek', plant: { cls: c8a, teacher: t1, room: r3, day: 2, from: '09:00', to: '10:00' }, data: { dayOfWeek: 1 }, reason: 'TEACHER' },
        { column: 'startTime and endTime', plant: { cls: c8a, teacher: t1, room: r3, day: 1, from: '11:00', to: '12:00' }, data: { startTime: at('09:00'), endTime: at('10:00') }, reason: 'TEACHER' },
        { column: 'recurrence', plant: { cls: c8a, teacher: t3, room: r3, day: 4, from: '09:00', to: '10:00', rec: 'ODD_WEEKS' }, beside: { cls: c7b, teacher: t3, room: r2, day: 4, from: '09:00', to: '10:00', rec: 'EVEN_WEEKS' }, data: { recurrence: 'EVEN_WEEKS' }, reason: 'TEACHER' },
        { column: 'startDate', plant: { cls: c8a, teacher: t3, room: r3, day: 5, from: '09:00', to: '10:00', start: '2027-01-11' }, beside: { cls: c7b, teacher: t3, room: r2, day: 5, from: '09:00', to: '10:00', end: '2026-12-18' }, data: { startDate: null }, reason: 'TEACHER' },
        { column: 'endDate', plant: { cls: c8a, teacher: t3, room: r3, day: 5, from: '09:00', to: '10:00', end: '2026-12-18' }, beside: { cls: c7b, teacher: t3, room: r2, day: 5, from: '09:00', to: '10:00', start: '2027-01-11' }, data: { endDate: null }, reason: 'TEACHER' },
        { column: 'isParked', plant: { cls: c8a, teacher: t1, room: r3, day: 1, from: '09:00', to: '10:00', parked: true }, data: { isParked: false }, reason: 'TEACHER' },
      ];
      const missed: string[] = [];
      for (const entry of cases) {
        const planted: string[] = [];
        try {
          if (entry.beside) planted.push((await owner.query<{ id: string }>(lessonSql(entry.beside))).rows[0]!.id);
          const x = (await owner.query<{ id: string }>(lessonSql(entry.plant))).rows[0]!.id;
          planted.push(x);
          let outcome = 'was not refused';
          try {
            await api.withRls(a.caller, (tx) => tx.masterLesson.update({ where: { id: x }, data: entry.data as never }));
          } catch (error) {
            const hit = lessonExclusionOf(error);
            outcome = hit ? hit.kind : `another error: ${String(error)}`;
          }
          if (outcome !== entry.reason) missed.push(`${entry.column}: expected ${entry.reason}, ${outcome}`);
        } finally {
          await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [planted]);
        }
      }
      // An extra class moved to a class that has a lesson at that hour (the table of the extra classes has its own trigger on an update).
      const host = (await owner.query<{ id: string }>(lessonSql({ cls: c8a, teacher: t3, room: r3, day: 1, from: '09:00', to: '10:00' }))).rows[0]!.id;
      try {
        const row = (await owner.query<{ id: string }>(`INSERT INTO "MasterLessonGroups" ("schoolId","masterLessonId","studentGroupId") VALUES ($1,$2,$3) RETURNING id`, [a.school, host, c7b])).rows[0]!.id;
        let outcome = 'was not refused';
        try {
          await api.withRls(a.caller, (tx) => tx.masterLessonGroup.update({ where: { id: row }, data: { studentGroupId: c7a } }));
        } catch (error) {
          const hit = lessonExclusionOf(error);
          outcome = hit ? hit.kind : `another error: ${String(error)}`;
        }
        if (outcome !== 'GROUP') missed.push(`an extra class moved: expected GROUP, ${outcome}`);
      } finally {
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [host]);
      }
      assert.deepEqual(missed, []);
    });

    // (db-o) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    await check('(db-o) two writes that reach their commit at the same moment: the year\'s lock makes the second ask after the first is confirmed, and refuses it', async () => {
      const first = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
      const second = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
      await Promise.all([first.connect(), second.connect()]);
      const lessonOf = (cls: string) =>
        `INSERT INTO "MasterLessons" ("schoolId","academicYearId","subjectId","studentGroupId","teacherId","dayOfWeek","startTime","endTime","updatedAt") VALUES ('${a.school}','${a.year}','${mat}','${cls}','${t3}',4,'09:00','10:00',now())`;
      try {
        await first.query('BEGIN');
        await first.query(lessonOf(c7a));
        // The first write is asked now and holds the year's lock to its end: that is where the second one meets it, as it would when both are confirmed at once.
        await first.query('SET CONSTRAINTS ALL IMMEDIATE');
        await second.query('BEGIN');
        await second.query(lessonOf(c7b));
        const outcome = second.query('COMMIT').then(() => 'committed', (error: { code?: string }) => error.code ?? 'error');
        // Without the lock the second would be confirmed at once, beside a first that nobody can see yet.
        const early = await Promise.race([outcome, new Promise<string>((resolve) => setTimeout(() => resolve('waiting'), 1500))]);
        assert.equal(early, 'waiting', `the second write was settled while the first still held the year: ${early}`);
        await first.query('COMMIT');
        assert.equal(await outcome, 'ML409', 'the second write asks after the first is confirmed, and finds it');
      } finally {
        await first.query('ROLLBACK').catch(() => undefined);
        await second.query('ROLLBACK').catch(() => undefined);
        await Promise.all([first.end(), second.end()]);
        await owner.query(`DELETE FROM "MasterLessons" WHERE "schoolId" = $1 AND "dayOfWeek" = 4`, [a.school]);
      }
    });

    // (db-r) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    await check('(db-r) the lesson and its classes are read again when the year\'s lock is held: a lesson moved while another write gives it an extra class (either one first), and a parked lesson put up while it is given one, are refused for the one that asks second', async () => {
      const wrong: string[] = [];
      const lessonA = id('A');
      const move = `UPDATE "MasterLessons" SET "startTime" = '10:00', "endTime" = '11:00' WHERE id = '${lessonA}'`;
      const give = `INSERT INTO "MasterLessonGroups" ("schoolId","masterLessonId","studentGroupId") VALUES ('${a.school}','${lessonA}','${c7b}')`;
      const parkAtTen = `UPDATE "MasterLessons" SET "startTime" = '10:00', "endTime" = '11:00', "isParked" = true WHERE id = '${lessonA}'`;
      const putUp = `UPDATE "MasterLessons" SET "isParked" = false WHERE id = '${lessonA}'`;
      // B stands at Monday 10:00 with 7B. A (7A) moved there, or put up there, is no clash by itself; the extra class 7B given to it is, if it is asked about A as A stands at 10:00.
      for (const [label, before, first, second] of [
        ['a lesson moved, then an extra class given to it', null, move, give],
        ['an extra class given, then the lesson moved', null, give, move],
        ['a parked lesson put up, then an extra class given to it', parkAtTen, putUp, give],
      ] as const) {
        const w1 = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
        const w2 = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
        await Promise.all([w1.connect(), w2.connect()]);
        try {
          if (before) await owner.query(before);
          await w1.query('BEGIN');
          await w1.query(first);
          // The first write is asked now and holds the year's lock to its end; the second reads the lesson while the first is not yet confirmed.
          await w1.query('SET CONSTRAINTS ALL IMMEDIATE');
          await w2.query('BEGIN');
          await w2.query(second);
          const asked = w2.query('SET CONSTRAINTS ALL IMMEDIATE').then(() => 'was not refused', (error: { code?: string }) => error.code ?? 'error');
          const early = await Promise.race([asked, new Promise<string>((resolve) => setTimeout(() => resolve('waiting'), 800))]);
          if (early !== 'waiting') wrong.push(`${label}: the second write did not wait for the year's lock (${early})`);
          await w1.query('COMMIT');
          const outcome = await asked;
          if (outcome !== 'ML409') wrong.push(`${label}: the second write ${outcome}`);
        } finally {
          await w1.query('ROLLBACK').catch(() => undefined);
          await w2.query('ROLLBACK').catch(() => undefined);
          await Promise.all([w1.end(), w2.end()]);
          await owner.query(`DELETE FROM "MasterLessonGroups" WHERE "schoolId" = $1`, [a.school]);
          await owner.query(`UPDATE "MasterLessons" SET "isParked" = false WHERE id = $1`, [lessonA]);
          await cleanUp();
        }
      }
      assert.deepEqual(wrong, []);
    });

    // (db-i) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    await check('(db-i) a restore that lays the new lesson before it takes the old one away is confirmed: the state at COMMIT is judged', async () => {
      await api.withRls(a.caller, async (tx) => {
        await tx.masterLesson.create({
          data: { schoolId: a.school, academicYearId: a.year, subjectId: mat, studentGroupId: c7a, teacherId: t1, roomId: r1, dayOfWeek: 1, startTime: new Date('1970-01-01T09:00:00Z'), endTime: new Date('1970-01-01T10:00:00Z') },
        });
        await tx.masterLesson.delete({ where: { id: id('A') } });
      });
      assert.equal(await lessonsOf(), base, 'the lesson is replaced, not doubled');
      // The world as it was, for the checks that follow.
      await owner.query(`DELETE FROM "MasterLessons" WHERE "schoolId" = $1 AND "id" <> $2`, [a.school, id('B')]);
      await owner.query(
        `INSERT INTO "MasterLessons" (id, "schoolId","academicYearId","subjectId","studentGroupId","teacherId","roomId","dayOfWeek","startTime","endTime","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,1,'09:00','10:00',now())`,
        [id('A'), a.school, a.year, mat, c7a, t1, r1],
      );
    });

    // (db-j) -----------------------------------------------------------------------------------------------------------------------------------------------------------
    await check('(db-j) with no signed-in reader the refusal is still a 409 with its code and its reason, and names no lesson', async () => {
      let error: unknown;
      try {
        await api.withRls(a.caller, (tx) =>
          tx.masterLesson.create({ data: { schoolId: a.school, academicYearId: a.year, subjectId: sv, studentGroupId: c8a, roomId: r1, dayOfWeek: 1, startTime: new Date('1970-01-01T09:00:00Z'), endTime: new Date('1970-01-01T10:00:00Z') } }),
        );
      } catch (caught) {
        error = caught;
      }
      const hit = lessonExclusionOf(error);
      assert.ok(hit);
      assert.equal(hit.kind, 'ROOM');
      const bare = lessonExclusionConflict(hit);
      assert.equal(bare.getStatus(), 409);
      assert.deepEqual(bare.getResponse(), { message: (bare.getResponse() as { message: string }).message, code: 'MASTER_LESSON_REFUSED', params: { reason: 'ROOM', reasons: 'ROOM' } });
      const unread = await refusedByTheDatabase(api, undefined, error);
      assert.equal(unread?.getStatus(), 409);
      assert.equal((unread?.getResponse() as { params: Record<string, unknown> }).params['className'], undefined);
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]);
    await owner.end();
    await api.$disconnect();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('all checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
