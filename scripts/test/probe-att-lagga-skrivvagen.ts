/**
 * Att lägga (E4), skrivvägen mot en riktig databas som API-rollen under RLS, genom de riktiga tjänsterna (granskaren g490):
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-att-lagga-skrivvagen.ts
 *
 *   (sk-a) en parkerad lektion är en bricka bara om den, tillbakalagd, svarar posten: en för alla veckor bredvid en post för ojämna veckor är ingen bricka;
 *   (sk-b) en lagd bricka svarar sin post (term och ojämna veckor): postens brickor blir en färre;
 *   (sk-c) en sal generatorn inte skulle ta (fel typ) nekas med skälet, en Labb tas, och ingen sal är "Utan sal";
 *   (sk-d) domaren dömer läggningen som en handredigering: en lördag och en söndag nekas (SCHOOL_DAY), en tid utanför klassens ramtid nekas (FRAME), och en
 *          nekad läggning skriver ingenting och förbrukar inte nyckeln; med `exempt: ['FRAME']` läggs den, låst, med undantaget sparat;
 *   (sk-e) en läggning som inte nämner lektionen när delens alla bricka är parkerade lektioner nekas som en gammal bild, och ingen ny lektion görs;
 *   (sk-f) sex som läst samma bild och lägger varsin: en skriver, fem får 409 REQUIREMENT_PLACEMENTS_STALE och ingenting skrivs för dem;
 *   (sk-g) skolans LOCK-regler för salar är den andra hälften av generatorns regel (g524 M-1): en sal som ämnets regel inte lämnar nekas med skälet LOCK och
 *          ingenting skrivs, en sal regeln nämner tas, och en regel för andra årskurser eller en salstyp träffar som motorn räknar;
 *   (sk-h) en parkerad lektion med en klass till (7A och 8A) frågas salen med de behov förslaget valde den för: en regel för åk 7 når inte ett spann 7-8, så salen
 *          nekas inte med LOCK, medan samma regel för en lektion av 7A ensam nekar den (g528 L-3);
 *   (sk-j) en handändring och en läggning bredvid någon annans skrivning (U18): ett år som en annan håller i mer än 5 s är 409 SCHEDULE_BUSY och ingenting skrivs, och årets
 *          lektionslås hållet i mer än 5 s vid deras COMMIT väntas ut och skrivningen står. Det senare håller så länge app.enter_grundschema_write och
 *          app.lock_years_for_grundschema_edit ställer tillbaka lock_timeout efter sina egna lås.
 *   (sk-k) samma två för delningen av en lektion från en vecka, och (sk-l) för salsoptimeringens apply, som också väntar högst 5 s på sin egen nyckel (g748).
 *
 * Ett eget skolspår (slug `probe-att-lagga-skrivvagen`) som tas bort.
 */
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { from } from 'rxjs';
import { BoardTrayService } from '../../src/board-tray/board-tray.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { PrismaService } from '../../src/database/prisma.service';
import type { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { OptimizationProxyService } from '../../src/optimization/optimization-proxy.service';
import { RoomOptimizationService } from '../../src/optimization/room-optimization.service';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-att-lagga-skrivvagen';
const WORLD: World = {
  classes: [{ key: '7A', grade: 7 }, { key: '8A', grade: 8 }],
  teachers: ['T1', 'T2'],
  rooms: ['R1', 'R2'],
  subjects: ['Matematik'],
  lessons: [],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
  meals: [],
};

async function main() {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const masters = new MasterLessonsService(api, { notifyMasterTimetableChanged: () => undefined } as never, { childrenToName: async () => new Map(), recipientsForLessons: async () => [], notifyUsers: async () => undefined } as never);
  const tray = new BoardTrayService(api, masters);
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]);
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
    const t1 = a.teacherId.get('T1')!;
    const t2 = a.teacherId.get('T2')!;
    const labb = (await q<{ id: string }>(`INSERT INTO "RoomTypes" ("schoolId", name, "updatedAt") VALUES ($1, 'Labb', now()) RETURNING id`, [a.school]))[0]!.id;
    await owner.query(`UPDATE "Rooms" SET "roomTypeId" = $1 WHERE id = $2`, [labb, a.roomId.get('R2')]);
    const subject = async (name: string, needsLab = false) => {
      const id = (await q<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "requiredRoomTypeId", "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [a.school, name, needsLab ? labb : null]))[0]!.id;
      a.subjectId.set(name, id);
      return id;
    };
    const post = async (subjectName: string, teacher: string, lessons: number, minutes: number, recurrence = 'ALL_WEEKS', start: string | null = null, end: string | null = null) =>
      (
        await q<{ id: string }>(
          `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "startDate", "endDate", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::"LessonRecurrence", $9, $10, now()) RETURNING id`,
          [a.school, a.year, a.subjectId.get(subjectName), a.classId.get('7A'), teacher, lessons, minutes, recurrence, start, end],
        )
      )[0]!.id;
    const parkedLesson = async (subjectName: string, teacher: string, day: number, start: string, end: string, recurrence = 'ALL_WEEKS') =>
      (
        await q<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "isParked", recurrence, "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, false, true, $9::"LessonRecurrence", now()) RETURNING id`,
          [a.school, a.year, a.subjectId.get(subjectName), a.classId.get('7A'), teacher, day, start, end, recurrence],
        )
      )[0]!.id;
    const bricksOf = async (postId: string) => (await tray.trayOfYear(a.year, undefined, a.caller)).bricks.filter((brick) => brick.postId === postId);
    const req = (postId: string, teacher: string, minutes: number, partKey: string, day: number, start: string, extra: Record<string, unknown> = {}) =>
      ({ academicYearId: a.year, postId, teacherId: teacher, minutes, partKey, dayOfWeek: day, startTime: start, roomId: null, ...extra }) as never;
    const lessonsOf = async (subjectName: string) => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "subjectId" = $2`, [a.year, a.subjectId.get(subjectName)]))[0]!.n);
    const refusal = async (promise: Promise<unknown>): Promise<{ status: number; code: string | undefined; reason: string | undefined }> => {
      try {
        await promise;
      } catch (error) {
        const e = error as { getStatus?: () => number; getResponse?: () => { code?: string; params?: { reason?: string } } };
        return { status: e.getStatus?.() ?? 500, code: e.getResponse?.()?.code, reason: e.getResponse?.()?.params?.reason };
      }
      throw new Error('the lay was not refused');
    };

    await check('(sk-a) a parked lesson of every week is no brick of a post of odd weeks: laid back it answers none of the post', async () => {
      await subject('Bild');
      const p = await post('Bild', t1, 1, 60, 'ODD_WEEKS');
      await parkedLesson('Bild', t1, 2, '09:00', '10:00', 'ALL_WEEKS');
      const bricks = await bricksOf(p);
      assert.deepEqual(bricks.map((brick) => brick.lessonId), [null]);
      await tray.lay(req(p, t1, 60, bricks[0]!.partKey, 3, '09:00'), a.caller);
      assert.equal((await bricksOf(p)).length, 0, 'the post has no brick left after its one lay');
    });

    await check('(sk-b) a laid brick answers its own post: a term and odd weeks', async () => {
      await subject('Idrott');
      const term = await post('Idrott', t1, 2, 60, 'ALL_WEEKS', '2027-01-11', '2027-06-11');
      await tray.lay(req(term, t1, 60, (await bricksOf(term))[0]!.partKey, 4, '10:00'), a.caller);
      assert.equal((await bricksOf(term)).length, 1);
      await subject('Geo');
      const odd = await post('Geo', t2, 2, 60, 'ODD_WEEKS');
      await tray.lay(req(odd, t2, 60, (await bricksOf(odd))[0]!.partKey, 5, '10:00'), a.caller);
      assert.equal((await bricksOf(odd)).length, 1);
    });

    await check('(sk-c) a room the generator would not use is refused with the reason, a Labb is laid, and no room is "Utan sal"', async () => {
      await subject('Kemi', true);
      const p = await post('Kemi', t2, 3, 60);
      const key = (await bricksOf(p))[0]!.partKey;
      const before = await lessonsOf('Kemi');
      const wrong = await refusal(tray.lay(req(p, t2, 60, key, 1, '10:00', { roomId: a.roomId.get('R1') }), a.caller));
      assert.deepEqual(wrong, { status: 409, code: 'BOARD_ROOM_NOT_ALLOWED', reason: 'TYPE' });
      assert.equal(await lessonsOf('Kemi'), before, 'nothing was written');
      const right = await tray.lay(req(p, t2, 60, key, 1, '10:00', { roomId: a.roomId.get('R2') }), a.caller);
      assert.equal(right.noRoom, false, 'the refusal did not spend the key');
      const none = await tray.lay(req(p, t2, 60, (await bricksOf(p))[0]!.partKey, 2, '10:00'), a.caller);
      assert.equal(none.noRoom, true);
    });

    await check('(sk-d) the judge judges a lay as a hand edit: the school day, the frame, the exemption; a refused lay writes nothing and spends no key', async () => {
      await subject('Slojd');
      const p = await post('Slojd', t1, 4, 60);
      const key = (await bricksOf(p))[0]!.partKey;
      const before = await lessonsOf('Slojd');
      assert.deepEqual(await refusal(tray.lay(req(p, t1, 60, key, 6, '09:00'), a.caller)), { status: 409, code: 'MASTER_LESSON_REFUSED', reason: 'SCHOOL_DAY' });
      assert.deepEqual(await refusal(tray.lay(req(p, t1, 60, key, 7, '09:00'), a.caller)), { status: 409, code: 'MASTER_LESSON_REFUSED', reason: 'SCHOOL_DAY' });
      assert.deepEqual(await refusal(tray.lay(req(p, t1, 60, key, 1, '16:00'), a.caller)), { status: 409, code: 'MASTER_LESSON_REFUSED', reason: 'FRAME' });
      assert.equal(await lessonsOf('Slojd'), before, 'nothing was written');
      assert.equal((await bricksOf(p))[0]!.partKey, key, 'the part is the picture it was');
      // An exemption is for the rules a lesson may break on purpose: the frame yes, the school day no.
      assert.deepEqual(await refusal(tray.lay(req(p, t1, 60, key, 6, '09:00', { exempt: ['FRAME'] }), a.caller)), { status: 409, code: 'MASTER_LESSON_REFUSED', reason: 'SCHOOL_DAY' });
      await tray.lay(req(p, t1, 60, key, 1, '16:00', { exempt: ['FRAME'] }), a.caller);
      const stored = (await q<{ locked: boolean; exempt: string[] | null }>(`SELECT "isLocked" AS locked, "exemptFrom" AS exempt FROM "MasterLessons" WHERE "academicYearId" = $1 AND "subjectId" = $2`, [a.year, a.subjectId.get('Slojd')]))[0]!;
      assert.deepEqual(stored, { locked: true, exempt: ['FRAME'] });
    });

    await check('(sk-e) a lay that names no lesson, when every brick of the part is a lesson on the tray, is refused as a stale picture and makes no second lesson', async () => {
      await subject('Hem');
      const p = await post('Hem', t2, 1, 60);
      const parked = await parkedLesson('Hem', t2, 3, '09:00', '10:00');
      const bricks = await bricksOf(p);
      assert.deepEqual(bricks.map((brick) => brick.lessonId), [parked]);
      assert.deepEqual(await refusal(tray.lay(req(p, t2, 60, bricks[0]!.partKey, 4, '09:00'), a.caller)), { status: 409, code: 'REQUIREMENT_PLACEMENTS_STALE', reason: undefined });
      assert.equal(await lessonsOf('Hem'), 1, 'no lesson was made beside the parked one');
      const moved = await tray.lay(req(p, t2, 60, bricks[0]!.partKey, 4, '09:00', { lessonId: parked }), a.caller);
      assert.equal((moved.lesson as { id: string }).id, parked);
      assert.equal(await lessonsOf('Hem'), 1);
    });

    await check('(sk-f) six who read one picture and lay one each: one writes, five get 409 REQUIREMENT_PLACEMENTS_STALE, and nothing is written for them', async () => {
      await subject('Musik');
      const p = await post('Musik', t1, 6, 45);
      const key = (await bricksOf(p))[0]!.partKey;
      const days = [1, 2, 3, 4, 5, 1];
      const settled = await Promise.allSettled(days.map((day, index) => tray.lay(req(p, t1, 45, key, day, index === 5 ? '11:00' : '09:00'), a.caller)));
      assert.equal(settled.filter((outcome) => outcome.status === 'fulfilled').length, 1);
      for (const outcome of settled) {
        if (outcome.status === 'rejected') assert.equal((outcome.reason as { getResponse: () => { code: string } }).getResponse().code, 'REQUIREMENT_PLACEMENTS_STALE');
      }
      assert.equal(await lessonsOf('Musik'), 1);
    });

    await check('(sk-g) a room the school\'s LOCK rule for the subject leaves out is refused with the reason LOCK and nothing is written; a room the rule names is laid', async () => {
      const lock = async (subjectName: string, rooms: string[], years: [number, number] | null = null, roomTypeId: string | null = null) => {
        const [rule] = await q<{ id: string }>(
          `INSERT INTO "RoomPreferences" ("schoolId", "subjectId", kind, "minGradeLevel", "maxGradeLevel", "roomTypeId", "updatedAt") VALUES ($1, $2, 'LOCK', $3, $4, $5, now()) RETURNING id`,
          [a.school, a.subjectId.get(subjectName), years?.[0] ?? null, years?.[1] ?? null, roomTypeId],
        );
        for (const room of rooms) await owner.query(`INSERT INTO "RoomPreferenceRooms" ("schoolId", "preferenceId", "roomId") VALUES ($1, $2, $3)`, [a.school, rule!.id, a.roomId.get(room)]);
      };
      // Fysik is locked to R1 in every year. R2 is a Labb the subject does not need (the seats, the type and the years all fit), and is still no room for it.
      await subject('Fysik');
      await lock('Fysik', ['R1']);
      const p = await post('Fysik', t2, 3, 60);
      const key = (await bricksOf(p))[0]!.partKey;
      const before = await lessonsOf('Fysik');
      assert.deepEqual(await refusal(tray.lay(req(p, t2, 60, key, 1, '13:00', { roomId: a.roomId.get('R2') }), a.caller)), { status: 409, code: 'BOARD_ROOM_NOT_ALLOWED', reason: 'LOCK' });
      assert.equal(await lessonsOf('Fysik'), before, 'nothing was written');
      const named = await tray.lay(req(p, t2, 60, key, 1, '13:00', { roomId: a.roomId.get('R1') }), a.caller);
      assert.equal(named.noRoom, false, 'the refusal did not spend the key, and the room the rule names is taken');
      assert.deepEqual((await q<{ roomId: string }>(`SELECT "roomId" FROM "MasterLessons" WHERE id = $1`, [(named.lesson as { id: string }).id]))[0]!.roomId, a.roomId.get('R1'));
      // "Utan sal" is still a way to lay it: the rule says where a lesson may be, not that it must have a room.
      assert.equal((await tray.lay(req(p, t2, 60, (await bricksOf(p))[0]!.partKey, 2, '13:00'), a.caller)).noRoom, true);
      // Biologi is locked to R1 for years 4-6 only: the class is in year 7, no rule reaches it, and R2 is laid.
      await subject('Biologi');
      await lock('Biologi', ['R1'], [4, 6]);
      const bio = await post('Biologi', t1, 1, 60);
      const free = await tray.lay(req(bio, t1, 60, (await bricksOf(bio))[0]!.partKey, 3, '13:00', { roomId: a.roomId.get('R2') }), a.caller);
      assert.equal(free.noRoom, false, 'a rule for other years does not reach the lesson');
      // Samhälle's type rule names the Labb type: R2 is a Labb and is taken, R1 is not and is refused.
      await subject('Samhälle');
      await lock('Samhälle', [], null, labb);
      const sam = await post('Samhälle', t1, 2, 60);
      const samKey = (await bricksOf(sam))[0]!.partKey;
      assert.deepEqual(await refusal(tray.lay(req(sam, t1, 60, samKey, 4, '13:00', { roomId: a.roomId.get('R1') }), a.caller)), { status: 409, code: 'BOARD_ROOM_NOT_ALLOWED', reason: 'LOCK' });
      assert.equal((await tray.lay(req(sam, t1, 60, samKey, 4, '13:00', { roomId: a.roomId.get('R2') }), a.caller)).noRoom, false);
    });

    await check('(sk-h) a parked lesson of 7A and 8A is asked the room for both classes: a rule for year 7 does not reach year 7-8, and a lesson of 7A alone is held to it', async () => {
      const lockTo = async (subjectName: string, room: string) => {
        const [rule] = await q<{ id: string }>(`INSERT INTO "RoomPreferences" ("schoolId", "subjectId", kind, "minGradeLevel", "maxGradeLevel", "updatedAt") VALUES ($1, $2, 'LOCK', 7, 7, now()) RETURNING id`, [a.school, a.subjectId.get(subjectName)]);
        await owner.query(`INSERT INTO "RoomPreferenceRooms" ("schoolId", "preferenceId", "roomId") VALUES ($1, $2, $3)`, [a.school, rule!.id, a.roomId.get(room)]);
      };
      // Teknik is shared by 7A and 8A, Slöjd is 7A's alone; both are locked to R1 for year 7.
      await subject('Teknik');
      await subject('Slöjd');
      await lockTo('Teknik', 'R1');
      await lockTo('Slöjd', 'R1');
      const shared = await post('Teknik', t1, 1, 60);
      const alone = await post('Slöjd', t2, 1, 60);
      const sharedLesson = await parkedLesson('Teknik', t1, 3, '14:00', '15:00');
      await owner.query(`INSERT INTO "MasterLessonGroups" ("schoolId", "masterLessonId", "studentGroupId") VALUES ($1, $2, $3)`, [a.school, sharedLesson, a.classId.get('8A')]);
      await parkedLesson('Slöjd', t2, 3, '14:00', '15:00');
      const sharedBricks = await bricksOf(shared);
      const aloneBricks = await bricksOf(alone);
      assert.deepEqual([sharedBricks.length, aloneBricks.length], [1, 1], 'each parked lesson is the brick of its post');
      // 7A and 8A: the span is 7-8, no rule reaches it, and R2 (which the rule for year 7 would have left out) is a room it may have. Before the correction the room was asked
      // for 7A alone and refused with LOCK.
      const both = await tray.lay(req(shared, t1, 60, sharedBricks[0]!.partKey, 4, '14:00', { lessonId: sharedLesson, roomId: a.roomId.get('R2') }), a.caller);
      assert.equal(both.noRoom, false, 'the room is taken for the lesson of two years');
      // 7A alone is inside year 7: the same rule reaches it, and R2 is a room it leaves out.
      const lesson = aloneBricks[0]!.lessonId!;
      assert.deepEqual(await refusal(tray.lay(req(alone, t2, 60, aloneBricks[0]!.partKey, 4, '14:00', { lessonId: lesson, roomId: a.roomId.get('R2') }), a.caller)), { status: 409, code: 'BOARD_ROOM_NOT_ALLOWED', reason: 'LOCK' });
    });

    await check('(sk-i) a parked lesson of 7A with a pupil of 8A named on it is asked the room for the pupil\'s year too, read from the database: a rule for year 7 does not reach year 7-8 (g530)', async () => {
      const lockTo = async (subjectName: string, room: string) => {
        const [rule] = await q<{ id: string }>(`INSERT INTO "RoomPreferences" ("schoolId", "subjectId", kind, "minGradeLevel", "maxGradeLevel", "updatedAt") VALUES ($1, $2, 'LOCK', 7, 7, now()) RETURNING id`, [a.school, a.subjectId.get(subjectName)]);
        await owner.query(`INSERT INTO "RoomPreferenceRooms" ("schoolId", "preferenceId", "roomId") VALUES ($1, $2, $3)`, [a.school, rule!.id, a.roomId.get(room)]);
      };
      await subject('Textil');
      await subject('Sy');
      await lockTo('Textil', 'R1');
      await lockTo('Sy', 'R1');
      // A pupil whose home class is 8A, named on the first lesson only. Neither class has other pupils, so the pupil is the lesson's whole attendance but for what the class itself says.
      const pupil = (
        await q<{ id: string }>(
          `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES ($1, $2, 'p8', 'Probe', 'STUDENT', gen_random_uuid(), true, $3, now()) RETURNING id`,
          [a.school, `${SLUG}-p8@example.invalid`, a.classId.get('8A')],
        )
      )[0]!.id;
      const named = await post('Textil', t1, 1, 60);
      const alone = await post('Sy', t2, 1, 60);
      const namedLesson = await parkedLesson('Textil', t1, 3, '13:00', '14:00');
      await owner.query(`INSERT INTO "MasterLessonStudents" ("schoolId", "masterLessonId", "studentId") VALUES ($1, $2, $3)`, [a.school, namedLesson, pupil]);
      const aloneLesson = await parkedLesson('Sy', t2, 3, '13:00', '14:00');
      const namedBricks = await bricksOf(named);
      const aloneBricks = await bricksOf(alone);
      assert.deepEqual([namedBricks.length, aloneBricks.length], [1, 1], 'each parked lesson is the brick of its post');
      // The pupil is in year 8: the span is 8-8, the rule for year 7 does not reach it, and R2 is a room it may have. A lay that asks the rosters for the class alone does not
      // know the pupil's year and refuses the room with LOCK.
      const both = await tray.lay(req(named, t1, 60, namedBricks[0]!.partKey, 5, '13:00', { lessonId: namedLesson, roomId: a.roomId.get('R2') }), a.caller);
      assert.equal(both.noRoom, false, 'the room is taken for the lesson with a pupil of year 8');
      assert.deepEqual(await refusal(tray.lay(req(alone, t2, 60, aloneBricks[0]!.partKey, 5, '13:00', { lessonId: aloneLesson, roomId: a.roomId.get('R2') }), a.caller)), { status: 409, code: 'BOARD_ROOM_NOT_ALLOWED', reason: 'LOCK' });
    });
    /** Another holds `key` of the year: `write` gives up after the 5 s it waits for it, as 409 SCHEDULE_BUSY. */
    const YEAR_LOCK = `SELECT pg_advisory_xact_lock(hashtext('grundschema-regenerate'), hashtext($1::uuid::text))`;
    const ROOM_APPLY_LOCK = `SELECT pg_advisory_xact_lock(hashtext('room-optimization'), hashtext($1::uuid::text))`;
    const givenUp = async (holder: Client, lock: string, year: string, write: () => Promise<unknown>) => {
      await holder.query('BEGIN');
      await holder.query(lock, [year]);
      const began = Date.now();
      assert.deepEqual(await refusal(write()), { status: 409, code: 'SCHEDULE_BUSY', reason: undefined });
      assert.ok(Date.now() - began >= 4_900, `it gave up after ${Date.now() - began} ms`);
      await holder.query('ROLLBACK');
    };
    /** A write that is being confirmed holds the lock the rule against a double booking takes at COMMIT, past the 5 s: `write` waits for it and goes through. */
    const waitedOut = async (holder: Client, year: string, write: () => Promise<unknown>) => {
      await holder.query('BEGIN');
      await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended('MasterLessons:' || $1::text, 0))`, [year]);
      const began = Date.now();
      const freed = new Promise<void>((resolve, reject) => setTimeout(() => holder.query('ROLLBACK').then(() => resolve(), reject), 7_000));
      let took = 0;
      try {
        await write();
        // Read before the holder's own 7 s are waited for in `finally`, or the figure is always 7 s whatever the write did.
        took = Date.now() - began;
      } finally {
        await freed;
      }
      assert.ok(took >= 6_900, `it did not wait for the lock: ${took} ms`);
    };
    const holding = async (body: (holder: Client) => Promise<void>) => {
      const holder = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
      await holder.connect();
      try {
        await body(holder);
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined);
        await holder.end();
      }
    };

    await check('(sk-j) a hand edit and a lay beside another\'s write: a year somebody holds past 5 s is 409 SCHEDULE_BUSY with nothing written, and the year\'s lesson lock held past 5 s at their COMMIT is waited out and the write stands (U18)', async () => {
      // A school of its own, so that no lesson of the checks above stands in the way of a place.
      const own = await plant(owner, `${SLUG}-las`, WORLD);
      const teacher = own.teacherId.get('T1')!;
      const [post_] = await q<{ id: string }>(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 2, 60, 'ALL_WEEKS'::"LessonRecurrence", now()) RETURNING id`,
        [own.school, own.year, own.subjectId.get('Matematik'), own.classId.get('7A'), teacher],
      );
      const p = post_!.id;
      const partKey = async () => (await tray.trayOfYear(own.year, undefined, own.caller)).bricks.find((brick) => brick.postId === p)!.partKey;
      const lay = (key: string, day: number, start: string) => tray.lay({ academicYearId: own.year, postId: p, teacherId: teacher, minutes: 60, partKey: key, dayOfWeek: day, startTime: start, roomId: null } as never, own.caller);
      const stored = async () =>
        (await q<{ at: string }>(`SELECT "dayOfWeek" || ' ' || to_char("startTime", 'HH24:MI') AS at FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY 1`, [own.year])).map((row) => row.at);
      const first = (await lay(await partKey(), 2, '13:00')).lesson.id;
      const key = await partKey();
      const move = () => masters.update(first, { dayOfWeek: 4, startTime: '13:00', endTime: '14:00' } as never, own.caller);

      await holding(async (holder) => {
        // 1. Another rewrites the year (a Ta in, an apply, a restore hold this lock exclusive) and holds it past the 5 s a hand edit waits for its share.
        for (const write of [move, () => lay(key, 5, '08:00')]) await givenUp(holder, YEAR_LOCK, own.year, write);
        assert.deepEqual(await stored(), ['2 13:00'], 'the refused edit or lay wrote');

        // 2. A hand edit's and a lay's own lock_timeout are put back when their locks are taken, so their COMMIT waits the holder out: no 500, and what they wrote stands.
        await waitedOut(holder, own.year, move);
        assert.deepEqual(await stored(), ['4 13:00'], 'the hand edit is written');
        const again = await partKey();
        await waitedOut(holder, own.year, () => lay(again, 2, '13:00'));
        assert.deepEqual(await stored(), ['2 13:00', '4 13:00'], 'the lay is written');
      });
    });
    // The two other writers that take the year's lock SHARED through the real services (g748). A year far ahead, so that no day of them depends on when the probe runs.
    const laterSchool = (slug: string) =>
      plant(owner, slug, { ...WORLD, year: { from: '2096-08-13', to: '2097-06-11' }, lessons: [{ key: 'M', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 3, start: '10:00', minutes: 60 }] });

    await check('(sk-k) a split of a lesson from a week: a year somebody holds past 5 s is 409 SCHEDULE_BUSY with nothing written, and the year\'s lesson lock held past 5 s at its COMMIT is waited out', async () => {
      const own = await laterSchool(`${SLUG}-del`);
      const splits = new LessonSplitService(api, { notifyMasterTimetableChanged: () => undefined } as never, masters);
      const split = () => splits.split(own.lessonId.get('M')!, { from: '2096-10-15' } as never, own.caller);
      const lessons = async () => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1`, [own.year]))[0]!.n);
      await holding(async (holder) => {
        await givenUp(holder, YEAR_LOCK, own.year, split);
        assert.equal(await lessons(), 1, 'the refused split wrote');
        await waitedOut(holder, own.year, split);
        assert.equal(await lessons(), 2, 'the split is written');
      });
    });

    await check('(sk-l) the apply of a room optimisation: the same two, and its own key held past 5 s is 409 SCHEDULE_BUSY too', async () => {
      const own = await laterSchool(`${SLUG}-sal`);
      const walking = { before: { roomChanges: 0, floorChanges: 0, buildingChanges: 0 }, after: { roomChanges: 0, floorChanges: 0, buildingChanges: 0 } };
      // The proposal asks the engine; this one finds nothing to move, and the change that is applied is written here.
      const engine = {
        post: (_url: string, body: { requestId: string }) =>
          from(Promise.resolve({ data: { requestId: body.requestId, status: 'OPTIMAL', changes: [], teachers: walking, groups: walking, missedWishes: { before: 0, after: 0 }, walkers: [], frozenLessonIds: [] } })),
      };
      const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false, enqueue: () => undefined } as unknown as NotificationDeliveryService);
      const proxy = new OptimizationProxyService(api, engine as never, { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 120_000 }) } as never, masters);
      const rooms = new RoomOptimizationService(api, proxy, new ScheduleVersionsService(api, notifications), { notifyMasterTimetableChanged: () => undefined } as never, notifications);
      const { basis } = await rooms.propose({ academicYearId: own.year, walkers: 'TEACHERS' } as never, own.caller);
      const lesson = own.lessonId.get('M')!;
      const apply = () => rooms.apply({ academicYearId: own.year, basis, changes: [{ lessonId: lesson, fromRoomId: own.roomId.get('R1'), toRoomId: own.roomId.get('R2') }] } as never, own.caller);
      const roomOf = async () => (await q<{ roomId: string }>(`SELECT "roomId" FROM "MasterLessons" WHERE id = $1`, [lesson]))[0]!.roomId;
      await holding(async (holder) => {
        await givenUp(holder, YEAR_LOCK, own.year, apply);
        await givenUp(holder, ROOM_APPLY_LOCK, own.year, apply);
        assert.equal(await roomOf(), own.roomId.get('R1'), 'a refused apply wrote');
        await waitedOut(holder, own.year, apply);
        assert.equal(await roomOf(), own.roomId.get('R2'), 'the room is moved');
      });
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = ANY($1)`, [[SLUG, `${SLUG}-las`, `${SLUG}-del`, `${SLUG}-sal`]]);
    await owner.end();
    await api.$disconnect();
  }
  process.exit(failures === 0 ? 0 : 1);
}

void main();
