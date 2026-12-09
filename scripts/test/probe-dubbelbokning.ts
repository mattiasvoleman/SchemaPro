/**
 * D1 Exklusionsregeln på grundschemat: databasen stänger en dubbelbokning av lärare, sal och klass för alla skribenter, mot en riktig databas som API-rollen under
 * RLS, genom de riktiga tjänsterna och med den riktiga felkartan:
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-dubbelbokning.ts
 *
 * Skolan: 7A:s Matematik (A, T1, R1) måndag 09:00 och 7B:s Svenska (B, T2, R2) måndag 10:00. Triggern MasterLessons_a_lesson_is_booked_once (20270328090000) dömer vid
 * COMMIT; ett lopp är därför en skrivning som hålls öppen efter sin skrivning (en `withRls` som väntar innan den bekräftar), medan en annan skrivare sparar det som krockar
 * och bekräftar. Den första ser inte den andras rad när den läser (och när applikationens krockregel frågar), och nekas när den ska bekräftas:
 *
 *   (db-a)  triggerns fel når API:t som det ska: en rad som en modellskrivning lägger mot en annan lärares tid nekas vid COMMIT med ML409, och adapterns fel bär regeln och de
 *           två lektionernas id;
 *   (db-b)  regeln mot rader, 20 fall: lärare, medlärare, sal, klass, extra klass, udda och jämna veckor, datumfönster, veckor utan skola (jullov), delbar sal, parkerad
 *           lektion, intilliggande tider och uppskjutenhet (två lektioner byter plats i en transaktion);
 *   (db-c)  två handredigeringar som vill ha samma lärare, (db-d) samma sal och (db-e) samma klass i samma timme: en sparas, den andra nekas 409 MASTER_LESSON_REFUSED med
 *           regeln och den lektion den krockade med (klass, ämne, dag och tid), och ingenting av den kvarstår;
 *   (db-f)  Ta in:s lektionsskrivning (createIn, det anrop Ta in gör) mot en handredigering: samma;
 *   (db-g)  ett byte (swaps.apply) mot en handredigering: nekas, utan flytt och utan ny version;
 *   (db-h)  Generera:s skrivning (borttagandet av läsårets egna lektioner och de nya) mot en handredigering: körningen slutar GENERATE_WRITE_CONFLICT och ingenting är skrivet;
 *   (db-k)  en återställning av en version och (db-l) Flera på en gång, som håller årets lås exklusivt mot varje handredigering (SCHEDULE_BUSY), mot en skrivning som låset inte möter (en rad i
 *           SQL, filimporten): nekas, och skolan behåller det den hade;
 *   (db-m)  en lektion som redan står i en dubbelbokning (från före regeln): en skrivning som sätter en kolumn till det värde den har dömer inget, en ändring av det regeln läser nekas, och att ta den ur dubbelbokningen släpps igenom;
 *   (db-i)  en återställning som lägger den nya lektionen innan den tar bort den gamla bekräftas: det är läget vid COMMIT som döms;
 *   (db-j)  felet blir ett 409 med kod också när anroparen inte är inloggad (filtrets nät): regeln finns, ingen lektion namnges.
 *
 * Ett eget skolspår (slug `probe-dubbelbokning`) som tas bort.
 */
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { lessonExclusionConflict, lessonExclusionOf, refusedByTheDatabase } from '../../src/calendar/lesson-exclusion';
import { MassEditService } from '../../src/calendar/mass-edit.service';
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
  const notifications = { recipientsForLessons: async () => [], notifyUsers: async () => undefined };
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
      { label: 'a room the school marked shareable', expect: 'ok', rows: [`UPDATE "Rooms" SET "canBeShared" = true, capacity = 60 WHERE id = '${r3}'`, lesson(c7a, 2, '09:00', '10:00', t3, null, r3), lesson(c7b, 2, '09:00', '10:00', t1, null, r3)] },
      { label: 'the same class', expect: 'GROUP', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, null), lesson(c7a, 2, '09:30', '10:30', t1, null, null)] },
      { label: 'odd weeks beside even weeks', expect: 'ok', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, r3, 'ODD_WEEKS'), lesson(c7a, 2, '09:00', '10:00', t3, null, r3, 'EVEN_WEEKS')] },
      { label: 'every week beside odd weeks', expect: 'TEACHER', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, null), lesson(c7b, 2, '09:00', '10:00', t3, null, null, 'ODD_WEEKS')] },
      { label: 'windows that do not meet (autumn, spring)', expect: 'ok', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', null, '2026-12-18'), lesson(c7b, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', '2027-01-11', null)] },
      { label: 'windows that meet in a week, and no week without school', expect: 'TEACHER', rows: [lesson(c7a, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', null, '2027-01-08'), lesson(c7b, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', '2027-01-04', null)] },
      { label: 'windows that meet only in the jullov week (a week without school)', expect: 'ok', rows: [jullov, lesson(c7a, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', null, '2027-01-08'), lesson(c7b, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', '2027-01-04', null)] },
      { label: 'windows that meet in a week with school past the jullov', expect: 'TEACHER', rows: [jullov, lesson(c7a, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', null, '2027-01-15'), lesson(c7b, 2, '09:00', '10:00', t3, null, null, 'ALL_WEEKS', '2027-01-04', null)] },
      { label: 'lessons of the whole year across a jullov', expect: 'TEACHER', rows: [jullov, lesson(c7a, 2, '09:00', '10:00', t3, null, null), lesson(c7b, 2, '09:00', '10:00', t3, null, null)] },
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
          new MassEditService(prisma, new MasterLessonsService(prisma, realtime as never, notifications as never), new ScheduleVersionsService(prisma, notifications as never)).edit(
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
    await check('(db-m) a lesson that already stands in a double booking (written before D1): a write that sets a column to the value it has judges nothing, and a change of what the rule reads is refused', async () => {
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
      // A change of what the rule reads is judged, as findConflicts judges the whole candidate: the double is still there.
      const refused = await refusal(api.withRls(a.caller, (tx) => tx.masterLesson.update({ where: { id: twin }, data: { roomId: r2 } })));
      assert.deepEqual([refused.status, refused.code, refused.params['reason']], [409, 'MASTER_LESSON_REFUSED', 'TEACHER']);
      // And taking it out of the double is let through.
      await api.withRls(a.caller, (tx) => tx.masterLesson.update({ where: { id: twin }, data: { dayOfWeek: 2 } }));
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
