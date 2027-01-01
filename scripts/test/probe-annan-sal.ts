/**
 * Annan ledig sal (E5a): en flyttad lektion får ta en annan sal, mot en riktig databas som API-rollen under RLS, genom de riktiga tjänsterna:
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-annan-sal.ts
 *
 * Skolan: 7A:s Matematik (A, T1, R1) ligger tisdag 09:00, 7A:s Kemi (H, T2, R2) tisdag 10:00, och 8B:s Kemi (X, T3, R2) håller R2 tisdag 09:00. A frågas
 * efter tisdag 10:00, där H står i vägen (samma klass); H får gå till tisdag 09:00 (A:s tid), och där är dess egen sal R2 hållen av X.
 *
 *   (as-a) utan `otherRooms` svarar Gör plats som förut: ingen flytt bär en sal;
 *   (as-b) med den tar H sal R3 (den bästa som är ledig då och passar: R1 är A:s till dess A gått), A behåller R1, och X flyttas inte;
 *   (as-c) förslaget tillämpat skriver salen med dag och klockslag, tar EN version, loggar salen före och efter, och ångran (samma flyttar baklänges) sätter
 *          tillbaka lektionerna och salarna;
 *   (as-d) en lektion som fått annan sal sedan förslaget är SWAP_STALE och ingenting skrivs;
 *   (as-e) en sal som inte är skolans (en annan skolas, som RLS döljer) är 400 och ingenting skrivs;
 *   (as-f) en sal som en annan lektion står i då nekas av krockregeln (409 MASTER_LESSON_REFUSED) och ingenting skrivs, och samma flytt utan saländringen, med
 *          den egna salen R2 som X håller, nekas likadant: det är salen som döms.
 *   (as-i) två `apply` samtidigt som var sin lektion ger samma lediga sal är inte båda godkända: den andra väntar på den förstas COMMIT och nekas av krockregeln (g524 L-2);
 *   (as-k) en lektion som BEHÅLLER R1 på sin nya tid och en som GES R1 på samma tid släpps inte båda igenom: salen den flyttade står i är också låst (g526 L-1);
 *   (as-l) en lektion som en annan skrivare gav en sal mellan läsningen av salarna och radlåset är SWAP_STALE, inte en dubbelbokning (g532);
 *   (as-j) en sal som är hållen är hållen också när begäran stavar den med versaler: bodyn går genom DTO:n som ValidationPipe kör, och krockregeln jämför sal-id som strängar (g526);
 *   (as-g) skolans LOCK-regel för salar följs (generatorn håller sig till den): med Kemi låst till R1 och R2 får ingen R3, och med R3 i regeln får H den.
 *
 * Ett eget skolspår (slug `probe-annan-sal`) som tas bort.
 */
import { strict as assert } from 'node:assert';
import { plainToInstance } from 'class-transformer';
import { Client } from 'pg';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { PrismaService } from '../../src/database/prisma.service';
import { ApplySwapDto } from '../../src/swaps/dto/swaps.dto';
import { SwapsService, type SwapProposalView } from '../../src/swaps/swaps.service';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-annan-sal';
const WORLD: World = {
  classes: [{ key: '7A', grade: 7 }, { key: '8B', grade: 8 }, { key: '9C', grade: 9 }],
  teachers: ['T1', 'T2', 'T3', 'T4'],
  rooms: ['R1', 'R2', 'R3'],
  subjects: ['Matematik', 'Kemi'],
  lessons: [
    { key: 'A', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 2, start: '09:00', minutes: 60 },
    { key: 'H', class: '7A', subject: 'Kemi', teacher: 'T2', room: 'R2', day: 2, start: '10:00', minutes: 60 },
    { key: 'X', class: '8B', subject: 'Kemi', teacher: 'T3', room: 'R2', day: 2, start: '09:00', minutes: 60 },
  ],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
  meals: [],
};

const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

async function main() {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined };
  const notifications = { childrenToName: async () => new Map(), recipientsForLessons: async () => [], notifyUsers: async () => undefined };
  const masters = new MasterLessonsService(api, realtime as never, notifications as never);
  const swaps = new SwapsService(api, masters, new ScheduleVersionsService(api, notifications as never), realtime as never, notifications as never);
  await owner.query(`DELETE FROM "Schools" WHERE slug IN ($1, $2)`, [SLUG, `${SLUG}-andra`]);
  let failures = 0;
  const check = async (label: string, body: () => Promise<void>) => {
    try {
      await body();
      console.log(`  ok  ${label}`);
    } catch (error) {
      failures += 1;
      console.error(`  FAIL  ${label}\n        ${error instanceof Error ? error.message.replace(/\n/g, '\n        ') : String(error)}`);
    }
  };
  try {
    const a = await plant(owner, SLUG, WORLD);
    const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;
    const count = async (table: string): Promise<number> => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "${table}" WHERE "schoolId" = $1`, [a.school]))[0]!.n);
    const [lessonA, lessonH, lessonX] = ['A', 'H', 'X'].map((key) => a.lessonId.get(key)!) as [string, string, string];
    const [r1, r2, r3] = ['R1', 'R2', 'R3'].map((key) => a.roomId.get(key)!) as [string, string, string];
    const stored = async (id: string) =>
      (await q<{ dayOfWeek: number; startTime: string; roomId: string; isLocked: boolean }>(`SELECT "dayOfWeek", to_char("startTime", 'HH24:MI') AS "startTime", "roomId", "isLocked" FROM "MasterLessons" WHERE id = $1`, [id]))[0]!;
    const state = async () => ({ A: await stored(lessonA), H: await stored(lessonH), X: await stored(lessonX) });
    const bodyOf = (moves: SwapProposalView['moves'], over: Record<string, unknown> = {}) => ({
      lessonId: lessonA,
      moves: moves.map((m) => ({
        lessonId: m.lessonId,
        from: { dayOfWeek: m.from.dayOfWeek, startTime: clock(m.from.startMinutes), endTime: clock(m.from.endMinutes) },
        to: { dayOfWeek: m.to.dayOfWeek, startTime: clock(m.to.startMinutes), endTime: clock(m.to.endMinutes) },
        ...(m.room ? { room: m.room } : {}),
      })),
      ...over,
    });
    const refusal = async (promise: Promise<unknown>): Promise<{ status: number; code: string | undefined }> => {
      try {
        await promise;
      } catch (error) {
        const e = error as { getStatus?: () => number; getResponse?: () => { code?: string } };
        return { status: e.getStatus?.() ?? 500, code: e.getResponse?.()?.code };
      }
      throw new Error('the apply was not refused');
    };
    const ask = (over: Record<string, unknown> = {}) => swaps.suggest({ lessonId: lessonA, makeRoom: { dayOfWeek: 2, startTime: '10:00', depth: 2, ...over }, limit: 20 } as never, a.caller);
    const original = await state();
    // The world as it was, for the next round and for the checks that follow: written by the owner, the way the lessons were planted.
    const putBack = async () => {
      for (const [id, key] of [[lessonA, 'A'], [lessonH, 'H'], [lessonX, 'X']] as const) {
        const was = original[key];
        await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = $2, "startTime" = $3::time, "endTime" = ($3::time + interval '1 hour')::time, "roomId" = $4, "isLocked" = $5 WHERE id = $1`, [id, was.dayOfWeek, was.startTime, was.roomId, was.isLocked]);
      }
    };

    await check('(as-a) without otherRooms, Gör plats answers as before the rooms: no move carries a room', async () => {
      const answer = await ask();
      assert.ok(answer.proposals.length > 0, 'H goes somewhere');
      for (const proposal of answer.proposals) for (const move of proposal.moves) assert.equal(move.room, undefined);
    });

    const answer = await ask({ otherRooms: true });
    const proposal = answer.proposals.find((p) => p.moves.length === 2 && p.moves.some((m) => m.lessonId === lessonH && m.to.dayOfWeek === 2 && m.to.startMinutes === 540 && m.room !== undefined));

    await check('(as-b) with otherRooms, H lands at Tuesday 09:00 in R3 (R2 is X’s then), A keeps R1, and X does not move', async () => {
      assert.ok(proposal, 'the swap of A and H with a room for H is offered');
      const h = proposal.moves.find((m) => m.lessonId === lessonH)!;
      const aMove = proposal.moves.find((m) => m.lessonId === lessonA)!;
      assert.deepEqual(h.room, { from: r2, to: r3 });
      assert.equal(aMove.room, undefined);
      assert.ok(!proposal.moves.some((m) => m.lessonId === lessonX), 'X stays');
    });

    await check('(as-g) the subject’s LOCK rule of rooms is kept: with Kemi locked to R1 and R2 nobody is given R3, and once the rule names R3 H is (g524)', async () => {
      const kemi = a.subjectId.get('Kemi')!;
      const rule = (await q<{ id: string }>(`INSERT INTO "RoomPreferences" ("schoolId", "subjectId", kind, weight, "updatedAt") VALUES ($1, $2, 'LOCK', 5, now()) RETURNING id`, [a.school, kemi]))[0]!.id;
      const name = async (room: string) => owner.query(`INSERT INTO "RoomPreferenceRooms" ("schoolId", "preferenceId", "roomId") VALUES ($1, $2, $3)`, [a.school, rule, room]);
      try {
        await name(r1);
        await name(r2);
        const locked = await ask({ otherRooms: true });
        assert.ok(!locked.proposals.some((p) => p.moves.some((m) => m.lessonId === lessonH && m.room)), 'H is given no room outside the rooms its subject is locked to');
        assert.ok(locked.proposals.length > 0, 'the proposals that move X out of the way are still there');
        await name(r3);
        const widened = await ask({ otherRooms: true });
        assert.ok(widened.proposals.some((p) => p.moves.some((m) => m.lessonId === lessonH && m.room?.to === r3)), 'R3 is offered once the rule names it');
      } finally {
        await owner.query(`DELETE FROM "RoomPreferences" WHERE id = $1`, [rule]);
      }
    });

    await check('(as-d) a lesson that has been given another room since the proposal is SWAP_STALE, and nothing is written', async () => {
      assert.ok(proposal);
      await owner.query(`UPDATE "MasterLessons" SET "roomId" = $2 WHERE id = $1`, [lessonH, r1]);
      const versions = await count('ScheduleVersions');
      const stale = await refusal(swaps.apply(bodyOf(proposal.moves) as never, a.caller));
      assert.deepEqual(stale, { status: 409, code: 'SWAP_STALE' });
      assert.equal(await count('ScheduleVersions'), versions);
      assert.equal((await stored(lessonA)).startTime, '09:00', 'A did not move');
      await owner.query(`UPDATE "MasterLessons" SET "roomId" = $2 WHERE id = $1`, [lessonH, r2]);
    });

    await check('(as-e) a room that is not the school’s is a 400 and nothing is written', async () => {
      assert.ok(proposal);
      const other = (await q<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $1, 'Europe/Stockholm', now()) RETURNING id`, [`${SLUG}-andra`]))[0]!.id;
      const foreign = (await q<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES ($1, 'Främmande', now()) RETURNING id`, [other]))[0]!.id;
      const moves = proposal.moves.map((m) => (m.room ? { ...m, room: { from: m.room.from, to: foreign } } : m));
      const versions = await count('ScheduleVersions');
      const refused = await refusal(swaps.apply(bodyOf(moves) as never, a.caller));
      assert.equal(refused.status, 400);
      assert.equal(await count('ScheduleVersions'), versions);
      assert.deepEqual(await state(), original);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-andra`]);
    });

    await check('(as-j) a room the generator would not put the lesson in is a 400 BOARD_ROOM_NOT_ALLOWED with the room, the reason and the lesson, and nothing is written, however the request was made (g771 L3)', async () => {
      assert.ok(proposal);
      const given = proposal.moves.find((m) => m.room)!;
      // R3 has no seat at all: `roomAllowed` says no to it for any class.
      await owner.query(`UPDATE "Rooms" SET capacity = 0 WHERE id = $1`, [r3]);
      try {
        const versions = await count('ScheduleVersions');
        const body = bodyOf(proposal.moves);
        type Thrown = { getStatus?: () => number; getResponse?: () => { code?: string; params?: Record<string, string> } };
        const thrown = await swaps.apply(body as never, a.caller).then(() => null, (error: unknown) => error as Thrown);
        assert.ok(thrown, 'the apply was refused');
        assert.equal(thrown.getStatus?.(), 400);
        assert.deepEqual(thrown.getResponse?.().code, 'BOARD_ROOM_NOT_ALLOWED');
        assert.deepEqual(thrown.getResponse?.().params, { roomId: given.room!.to, reason: 'SEATS', lessonId: given.lessonId });
        assert.equal(await count('ScheduleVersions'), versions, 'a refused apply keeps no version');
        assert.deepEqual(await state(), original);
      } finally {
        await owner.query(`UPDATE "Rooms" SET capacity = NULL WHERE id = $1`, [r3]);
      }
    });

    await check('(as-f) the room is what is judged: R2 kept (X holds it then) and R3 given while another lesson stands in it are double bookings, nothing is written', async () => {
      assert.ok(proposal);
      const versions = await count('ScheduleVersions');
      // H to Tuesday 09:00 with no room change keeps R2, which X holds then: refused by the clash rule.
      const plain = proposal.moves.map((m) => ({ ...m, room: undefined }));
      assert.deepEqual(await refusal(swaps.apply(bodyOf(plain) as never, a.caller)), { status: 409, code: 'MASTER_LESSON_REFUSED' });
      // A lesson of another class and teacher now stands in R3 on Tuesday 09:00 (as one would have been put there since the proposal was made): the room H is given is taken.
      const y = (
        await q<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", recurrence, "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, 2, '09:00', '10:00', false, false, 'ALL_WEEKS'::"LessonRecurrence", now()) RETURNING id`,
          [a.school, a.year, a.subjectId.get('Kemi'), a.classId.get('9C'), a.teacherId.get('T4'), r3],
        )
      )[0]!.id;
      try {
        assert.deepEqual(await refusal(swaps.apply(bodyOf(proposal.moves) as never, a.caller)), { status: 409, code: 'MASTER_LESSON_REFUSED' });
      } finally {
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [y]);
      }
      assert.equal(await count('ScheduleVersions'), versions, 'a refused apply keeps no version');
      assert.deepEqual(await state(), original);
    });

    await check('(as-h) two lessons given the same room at the same time in one apply are a double booking, refused with nothing written (g524)', async () => {
      // A (7A) and X (8B) both go to Wednesday 09:00, A out of R1 and X out of R2, and both are given R3: no lesson stands in R3 then, so each is clear of the
      // week, and it is the other mover that holds the room.
      const versions = await count('ScheduleVersions');
      const body = {
        lessonId: lessonA,
        alsoPicked: [lessonX],
        moves: [
          { lessonId: lessonA, from: { dayOfWeek: 2, startTime: '09:00', endTime: '10:00' }, to: { dayOfWeek: 3, startTime: '09:00', endTime: '10:00' }, room: { from: r1, to: r3 } },
          { lessonId: lessonX, from: { dayOfWeek: 2, startTime: '09:00', endTime: '10:00' }, to: { dayOfWeek: 3, startTime: '09:00', endTime: '10:00' }, room: { from: r2, to: r3 } },
        ],
      };
      assert.deepEqual(await refusal(swaps.apply(body as never, a.caller)), { status: 409, code: 'MASTER_LESSON_REFUSED' });
      assert.equal(await count('ScheduleVersions'), versions, 'a refused apply keeps no version');
      assert.deepEqual(await state(), original);
    });

    await check('(as-i) two applies that each give a different lesson the same free room at the same time are not both let through: the second waits for the first and then finds the room held (g524 L-2)', async () => {
      // A goes to Wednesday 09:00 out of R1 and X to the same time out of R2, both to R3 (free then): each apply is clear of the week when it reads, so
      // without a lock on the room both commit and R3 holds two lessons. Four rounds, the world put back between them, for a race that is a few
      // milliseconds wide; with the lock every round has one apply let through and one refused as a double booking, and the loser writes nothing.
      const at = { dayOfWeek: 3, startTime: '09:00', endTime: '10:00' };
      const from = { dayOfWeek: 2, startTime: '09:00', endTime: '10:00' };
      try {
        for (let round = 1; round <= 4; round += 1) {
          const versions = await count('ScheduleVersions');
          const outcomes = await Promise.allSettled([
            swaps.apply({ lessonId: lessonA, moves: [{ lessonId: lessonA, from, to: at, room: { from: r1, to: r3 } }] } as never, a.caller),
            swaps.apply({ lessonId: lessonX, moves: [{ lessonId: lessonX, from, to: at, room: { from: r2, to: r3 } }] } as never, a.caller),
          ]);
          const refused = outcomes.filter((outcome) => outcome.status === 'rejected');
          assert.equal(refused.length, 1, `round ${round}: one apply is let through and one is refused, got ${outcomes.map((outcome) => outcome.status).join(' | ')}`);
          const reason = (refused[0] as PromiseRejectedResult).reason as { getStatus?: () => number; getResponse?: () => { code?: string } };
          assert.deepEqual({ status: reason.getStatus?.(), code: reason.getResponse?.()?.code }, { status: 409, code: 'MASTER_LESSON_REFUSED' }, `round ${round}: the loser is refused by the clash rule`);
          assert.equal(await count('ScheduleVersions'), versions + 1, `round ${round}: only the winner kept a version`);
          const inR3 = await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "schoolId" = $1 AND "roomId" = $2 AND "dayOfWeek" = 3 AND "startTime" = '09:00'`, [a.school, r3]);
          assert.equal(Number(inR3[0]!.n), 1, `round ${round}: R3 holds one lesson at Wednesday 09:00`);
          await putBack();
          assert.deepEqual(await state(), original, `round ${round}: the world is as it was`);
        }
      } finally {
        await putBack();
      }
    });

    await check('(as-k) a lesson that KEEPS R1 on its new time and a lesson that is GIVEN R1 on the same time are not both let through: the room the mover stands in is locked too (g526 L-1)', async () => {
      // A stands in R1 and X in R2, both on Tuesday 09:00. A goes to Wednesday 09:00 and keeps R1 (no room change); X goes to the same time and is given R1
      // (R1 is free there as the timetable stands). Only the apply that gives R1 took the lock before, so the apply that keeps it waited for no one: each read R1
      // free on Wednesday 09:00 and both wrote (g526: two lessons in R1). With the lock on the rooms the movers stand in, one waits for the other's COMMIT.
      const from = { dayOfWeek: 2, startTime: '09:00', endTime: '10:00' };
      const at = { dayOfWeek: 3, startTime: '09:00', endTime: '10:00' };
      try {
        for (let round = 1; round <= 4; round += 1) {
          const versions = await count('ScheduleVersions');
          const outcomes = await Promise.allSettled([
            swaps.apply({ lessonId: lessonA, moves: [{ lessonId: lessonA, from, to: at }] } as never, a.caller),
            swaps.apply({ lessonId: lessonX, moves: [{ lessonId: lessonX, from, to: at, room: { from: r2, to: r1 } }] } as never, a.caller),
          ]);
          const refused = outcomes.filter((outcome) => outcome.status === 'rejected');
          assert.equal(refused.length, 1, `round ${round}: one apply is let through and one is refused, got ${outcomes.map((outcome) => outcome.status).join(' | ')}`);
          const reason = (refused[0] as PromiseRejectedResult).reason as { getStatus?: () => number; getResponse?: () => { code?: string } };
          assert.deepEqual({ status: reason.getStatus?.(), code: reason.getResponse?.()?.code }, { status: 409, code: 'MASTER_LESSON_REFUSED' }, `round ${round}: the loser is refused by the clash rule`);
          assert.equal(await count('ScheduleVersions'), versions + 1, `round ${round}: only the winner kept a version`);
          const inR1 = await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "schoolId" = $1 AND "roomId" = $2 AND "dayOfWeek" = 3 AND "startTime" = '09:00'`, [a.school, r1]);
          assert.equal(Number(inR1[0]!.n), 1, `round ${round}: R1 holds one lesson at Wednesday 09:00`);
          await putBack();
          assert.deepEqual(await state(), original, `round ${round}: the world is as it was`);
        }
      } finally {
        await putBack();
      }
    });

    await check('(as-l) a lesson that another writer gave a room between the read of the rooms and the row lock is SWAP_STALE: the room it keeps now was not held, and the apply that gives that room is not raced (g532)', async () => {
      // A stands in R1 and X in R2, both on Tuesday 09:00. A writer holds A's and X's rows, gives A the room R3 and commits late: A's apply has read R1 as the room it
      // stands in (and holds R1), X's apply gives R3 on Wednesday 09:00 (and holds R2 and R3). Neither waits for the other's room lock: without the check after the
      // row lock A's apply writes with a room it does not hold.
      const from = { dayOfWeek: 2, startTime: '09:00', endTime: '10:00' };
      const at = { dayOfWeek: 3, startTime: '09:00', endTime: '10:00' };
      const holder = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
      await holder.connect();
      try {
        const versions = await count('ScheduleVersions');
        await holder.query('BEGIN');
        await holder.query(`SELECT 1 FROM "MasterLessons" WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [[lessonA, lessonX]]);
        await holder.query(`UPDATE "MasterLessons" SET "roomId" = $2 WHERE id = $1`, [lessonA, r3]);
        const holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
        /** Seen, not assumed: as many sessions wait, for the holder or for one that waits for it. */
        const waiting = async (wanted: number) => {
          const deadline = Date.now() + 8_000;
          for (;;) {
            const rows = await q<{ n: number }>(
              `WITH RECURSIVE behind AS (SELECT $1::int AS pid UNION SELECT a.pid FROM pg_stat_activity a JOIN behind b ON b.pid = ANY(pg_blocking_pids(a.pid)) WHERE a.datname = current_database())
               SELECT count(*)::int - 1 AS n FROM behind`,
              [holderPid],
            );
            if (rows[0]!.n >= wanted) return;
            assert.ok(Date.now() < deadline, `${wanted} applies wait behind the holder, ${rows[0]!.n} did within 8 s`);
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        };
        // A's apply first, to its row lock behind the holder; then X's, which waits for its turn behind A's (the week rules' turn, lockWeekRules). Started together, X's came first now and then:
        // A's then read the room the writer had given it, held it, and was refused as a double booking, which is as right and not what this asks (main's CI, 2026-12-28).
        const first = swaps.apply({ lessonId: lessonA, moves: [{ lessonId: lessonA, from, to: at }] } as never, a.caller);
        first.catch(() => undefined);
        await waiting(1);
        const racing = Promise.allSettled([first, swaps.apply({ lessonId: lessonX, moves: [{ lessonId: lessonX, from, to: at, room: { from: r2, to: r3 } }] } as never, a.caller)]);
        await waiting(2);
        await holder.query('COMMIT');
        const outcomes = await racing;
        const refused = outcomes.filter((outcome) => outcome.status === 'rejected');
        assert.equal(refused.length, 1, `one apply is let through and one is refused, got ${outcomes.map((outcome) => outcome.status).join(' | ')}`);
        const reason = (refused[0] as PromiseRejectedResult).reason as { getStatus?: () => number; getResponse?: () => { code?: string } };
        assert.deepEqual({ status: reason.getStatus?.(), code: reason.getResponse?.()?.code }, { status: 409, code: 'SWAP_STALE' }, 'the lesson that stands in a room that was not held is asked again');
        assert.equal(outcomes[0]!.status, 'rejected', 'it is the apply of the lesson that was given the room');
        assert.equal(await count('ScheduleVersions'), versions + 1, 'only the winner kept a version');
        const inR3 = await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "schoolId" = $1 AND "roomId" = $2 AND "dayOfWeek" = 3 AND "startTime" = '09:00'`, [a.school, r3]);
        assert.equal(Number(inR3[0]!.n), 1, 'R3 holds one lesson at Wednesday 09:00');
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined);
        await holder.end();
        await putBack();
      }
    });

    await check('(as-j) a room that is held is held when the request spells it in upper case: the body goes through the DTO the ValidationPipe runs, and the clash rule compares room ids as strings (g526)', async () => {
      // Y (9C, T4) stands in R1 on Wednesday 09:00. X moves there out of R2 and is given R1: refused whichever way the id is spelled.
      const y = (
        await q<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", recurrence, "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, 3, '09:00', '10:00', false, false, 'ALL_WEEKS'::"LessonRecurrence", now()) RETURNING id`,
          [a.school, a.year, a.subjectId.get('Kemi'), a.classId.get('9C'), a.teacherId.get('T4'), r1],
        )
      )[0]!.id;
      try {
        const versions = await count('ScheduleVersions');
        const from = { dayOfWeek: 2, startTime: '09:00', endTime: '10:00' };
        const to = { dayOfWeek: 3, startTime: '09:00', endTime: '10:00' };
        for (const spelled of [(id: string) => id, (id: string) => id.toUpperCase()]) {
          const body = plainToInstance(ApplySwapDto, { lessonId: lessonX, moves: [{ lessonId: lessonX, from, to, room: { from: spelled(r2), to: spelled(r1) } }] });
          assert.deepEqual(await refusal(swaps.apply(body, a.caller)), { status: 409, code: 'MASTER_LESSON_REFUSED' });
        }
        assert.equal(await count('ScheduleVersions'), versions, 'a refused apply keeps no version');
        assert.deepEqual(await state(), original);
      } finally {
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [y]);
        await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = $2, "startTime" = $3::time, "endTime" = ($3::time + interval '1 hour')::time, "roomId" = $4, "isLocked" = $5 WHERE id = $1`, [lessonX, original.X.dayOfWeek, original.X.startTime, original.X.roomId, original.X.isLocked]);
      }
    });

    await check('(as-c) the proposal applied writes the room with the day and the clock, one version, a log row with the room before and after; the undo puts both back', async () => {
      assert.ok(proposal);
      const versions = await count('ScheduleVersions');
      const logs = await count('ScheduleChangeLogs');
      const result = await swaps.apply(bodyOf(proposal.moves) as never, a.caller);
      const now = await state();
      assert.deepEqual({ day: now.H.dayOfWeek, start: now.H.startTime, room: now.H.roomId, locked: now.H.isLocked }, { day: 2, start: '09:00', room: r3, locked: true });
      assert.deepEqual({ day: now.A.dayOfWeek, start: now.A.startTime, room: now.A.roomId }, { day: 2, start: '10:00', room: r1 });
      assert.deepEqual(now.X, original.X, 'X was not touched');
      assert.equal(await count('ScheduleVersions'), versions + 1);
      assert.equal(await count('ScheduleChangeLogs'), logs + 2);
      const log = (await q<{ before: { roomId: string }; after: { roomId: string } }>(`SELECT before, after FROM "ScheduleChangeLogs" WHERE "masterLessonId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [lessonH]))[0]!;
      assert.deepEqual({ before: log.before.roomId, after: log.after.roomId }, { before: r2, after: r3 });
      const undone = await swaps.apply(bodyOf(result.undo as never) as never, a.caller);
      void undone;
      const back = await state();
      for (const key of ['A', 'H', 'X'] as const) assert.deepEqual({ d: back[key].dayOfWeek, s: back[key].startTime, r: back[key].roomId }, { d: original[key].dayOfWeek, s: original[key].startTime, r: original[key].roomId });
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug IN ($1, $2)`, [SLUG, `${SLUG}-andra`]);
    await owner.end();
    await api.$disconnect();
  }
  process.exit(failures === 0 ? 0 : 1);
}

void main();
