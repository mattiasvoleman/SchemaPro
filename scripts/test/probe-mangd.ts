/**
 * Flera på en gång (E5b): en ändring av många lektioner i EN transaktion, mot en riktig databas som API-rollen under RLS, genom de riktiga tjänsterna och den riktiga
 * domaren:
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-mangd.ts
 *
 * Skolan: 7A:s tre Matematikpass tisdag 08:00, 09:00 och 10:00 (A1–A3, T1, R1), 8B:s två pass tisdag 08:00 och 09:00 (B1–B2, T2, R2) och 8B:s ett pass onsdag 08:00
 * (C1, T3, R3).
 *
 *   (mg-a) ett urval som flyttas en timme framåt går HELT, trots att listan står i den sämsta ordningen (A1 först, som möter A2): ordningen görs, och varje lektion
 *          läggs efter den vars plats den flyttar till. Tre lektioner flyttade och låsta, EN version, en loggrad var, och ångran (svarets egen begäran) ställer tillbaka dem;
 *   (mg-b) att byta lärare för tre lektioner där två krockar (B1 och B2 går till T1, som undervisar 7A då; C1 går): `dryRun` säger 1 går och 2 krockar med skälet
 *          TEACHER och SKRIVER INGET (ingen version, ingen rad ändrad);
 *   (mg-c) samma begäran med CANCEL (förvalet) är 409 MASS_EDIT_HAS_CLASHES med de två talen, och ingenting skrivs;
 *   (mg-d) samma begäran med PARK gör det dryRun sa: C1 ändrad, B1 och B2 parkerade, EN version, och ångran sätter tillbaka allt (B1 och B2 ur parkeringen, C1:s lärare);
 *   (mg-e) en lektion som någon annan har ändrat sedan sidan läste den (`expected`) är LESSON_CHANGED och rörs inte, medan de andra går;
 *   (mg-f) en lektion som inte är skolans är 404, och ett namn två gånger är 400, och ingenting skrivs;
 *   (mg-n) två lärare som byter lektion (A1 och B1 tisdag 08:00, var och en tar den andras lärare) är en ring som ingen ordning släpper igenom: svaret säger ring, PARK ställer
 *          inte undan någon och sparar ingen version, och vägen över Parkering, som meningen säger, GÅR mot den riktiga domaren (g535 L-6);
 *   (mg-o) en lektion utan något att ändra till är 400 och ingen version (g535 L-8);
 *   (mg-p) ångran av en ändring där en kollega ändrat en av lektionerna är 409 som säger vilken lektion och att den är ändrad av någon annan (g535 L-9);
 *   (mg-v) ett helt blockkort i urvalet (språkvalets två lektioner tisdag 08:00) flyttas SOM ETT KORT: kortflyttens egen skrivning i begärans transaktion, blocket låst
 *          helt (också onsdagens kort), `isGenerated` kvar, EN version, och ångran (kortets egna patchar och `card`) ställer tillbaka tid, ägare och lås (g535 L-7);
 *   (mg-w) bara en av kortets lektioner i urvalet är ingen kort: den flyttas som en handredigering flyttar den, delar blocket och säger BLOCK_SPLIT;
 *   (mg-x) ett kort som landar på klassens egna lektion nekas helt, båda lektionerna med skälet, och ingenting skrivs;
 *   (mg-y) ett kort som landar bredvid en lektion av blocket som står ensam där: den går med kortet (ägaren tas från kortet), och ångran låter den stå kvar med sin ägare (`leave`);
 *   (mg-z) ett kort vars lektioner har publicerade lektioner: kalendern följer med och klassen får EN avisering för kortet, och inte en för varje lektion (kortflytten får `told`);
 *   (mg-q) två lektioner av olika klasser, lärare och salar som flyttas över varandras platser och vardera krockar med sin egen granne är INGEN ring: svaret säger inte ring, och
 *          PARK ställer undan båda (g544);
 *   (mg-r) två lektioner av en klass som flyttas så att de slutar överlappa varandra är ingen ring, för ingen ordning och inget byte gör en tidtabell av dem (g544);
 *   (mg-s) två lektioner av en klass som byter tid är en ring, också när ingen lärare eller sal byter (g544);
 *   (mg-aa) en terminsdelning (höstens kort och vårens kort på samma tider) där båda halvorna står i urvalet och skickas var sin väg: var och en hamnar där den skickades,
 *          kortet tar ingen namngiven halva med sig, och ångran ställer tillbaka båda (g545);
 *   (mg-g) tre lektioner i en rad av salar (var och en tar nästa lektions sal, den sista en ledig) går HELA från den sämsta ordningen i listan, med EN försök var:
 *          ordningen görs också för det som inte flyttar i tid (g535 M-1).
 *   (mg-ab) ett kort som ångran inte får låsa upp (en kollega har ställt undan en lektion av blocket) är nekat HELT, också för dem som flytten sa till: klassens människor får
 *          inget besked om en flytt som rullades tillbaka (g545), och svaret säger VILKEN lektion som fattas och att den ska läggas tillbaka från Parkering (g545 L-6);
 *   (mg-ac) ångran av ett kort som två av dess lektioner säger hur det ångras är en 400 före årslåset och säkerhetsversionen, för en fråga som för en skrivning (g545 L-7);
 *   (mg-ad) ångran av det PARK ställde undan, och av en begäran som själv sa `isParked: true` (Parkera i mängd), lägger tillbaka HELA raden: en lektion som var olåst är olåst (förut låst av
 *          handredigeringens flyttlås), en låst står kvar låst, undantaget är tillbaka, och platsen, salen och läraren är de samma. FÖRUTSÄTTER regeln i #554 (patch 02, g554 M-2): handredigeringen
 *          låser inte en lektion som lyfts ur Parkering av en begäran som säger `isLocked: false`. Utan den regeln är raden efter ångran låst och provet faller (g553);
 *
 * Ett eget skolspår (slug `probe-mangd`) som tas bort.
 */
import { BadRequestException } from '@nestjs/common';
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { CalendarService } from '../../src/calendar/calendar.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { MassEditService } from '../../src/calendar/mass-edit.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { PrismaService } from '../../src/database/prisma.service';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-mangd';
const WORLD: World = {
  classes: [{ key: '7A', grade: 7 }, { key: '8B', grade: 8 }],
  teachers: ['T1', 'T2', 'T3'],
  rooms: ['R1', 'R2', 'R3'],
  subjects: ['Matematik'],
  lessons: [
    { key: 'A1', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 2, start: '08:00', minutes: 60 },
    { key: 'A2', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 2, start: '09:00', minutes: 60 },
    { key: 'A3', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 2, start: '10:00', minutes: 60 },
    { key: 'B1', class: '8B', subject: 'Matematik', teacher: 'T2', room: 'R2', day: 2, start: '08:00', minutes: 60 },
    { key: 'B2', class: '8B', subject: 'Matematik', teacher: 'T2', room: 'R2', day: 2, start: '09:00', minutes: 60 },
    { key: 'C1', class: '8B', subject: 'Matematik', teacher: 'T3', room: 'R3', day: 3, start: '08:00', minutes: 60 },
  ],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
  meals: [],
};

/** A row of rooms: three lessons at one time, a room each, and a fourth room free. */
const RUM: World = {
  classes: [{ key: '7A', grade: 7 }, { key: '8B', grade: 8 }, { key: '9C', grade: 9 }],
  teachers: ['T1', 'T2', 'T3'],
  rooms: ['R1', 'R2', 'R3', 'R4'],
  subjects: ['Matematik'],
  lessons: [
    { key: 'A', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 2, start: '08:00', minutes: 60 },
    { key: 'B', class: '8B', subject: 'Matematik', teacher: 'T2', room: 'R2', day: 2, start: '08:00', minutes: 60 },
    { key: 'C', class: '9C', subject: 'Matematik', teacher: 'T3', room: 'R3', day: 2, start: '08:00', minutes: 60 },
  ],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
  meals: [],
};

/** A språkval: two posts in one block, a lesson of each Tuesday 08:00 (one card) and Wednesday 08:00 (another card of the same block), and a lesson that is no block's. */
const KORT: World = {
  classes: [{ key: '7A', grade: 7 }, { key: '8B', grade: 8 }, { key: '9C', grade: 9 }],
  teachers: ['T1', 'T2', 'T3'],
  rooms: ['R1', 'R2', 'R3'],
  subjects: ['Språk', 'Matematik'],
  lessons: [
    { key: 'S1', class: '7A', subject: 'Språk', teacher: 'T1', room: 'R1', day: 2, start: '08:00', minutes: 60 },
    { key: 'S2', class: '8B', subject: 'Språk', teacher: 'T2', room: 'R2', day: 2, start: '08:00', minutes: 60 },
    { key: 'S3', class: '7A', subject: 'Språk', teacher: 'T1', room: 'R1', day: 3, start: '08:00', minutes: 60 },
    { key: 'S4', class: '8B', subject: 'Språk', teacher: 'T2', room: 'R2', day: 3, start: '08:00', minutes: 60 },
    { key: 'X', class: '9C', subject: 'Matematik', teacher: 'T3', room: 'R3', day: 2, start: '10:00', minutes: 60 },
  ],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
  meals: [],
};

/** The same, with a third post (9C) whose one lesson stands alone Tuesday 09:00: a lesson of the block that is beside where a card moved to Tuesday 09:00 lands. */
const KORT3: World = { ...KORT, lessons: [...KORT.lessons, { key: 'S5', class: '9C', subject: 'Språk', teacher: 'T3', room: 'R3', day: 2, start: '09:00', minutes: 60 }] };

/** A term split: the autumn block's card (7A:Sp1 and 8B:Fr1) and the spring block's (7A:Sp2 and 8B:Fr2), which takes the autumn's times, both Tuesday 08:00 in their own weeks. */
const HOST = { startDate: '2026-08-15', endDate: '2026-12-20' };
const VAR = { startDate: '2027-01-04', endDate: '2027-06-11' };
const DELAD: World = {
  classes: [{ key: '7A', grade: 7 }, { key: '8B', grade: 8 }],
  teachers: ['T1', 'T2'],
  rooms: ['R1', 'R2'],
  subjects: ['Sp1', 'Fr1', 'Sp2', 'Fr2'],
  lessons: [
    { key: 'H1', class: '7A', subject: 'Sp1', teacher: 'T1', room: 'R1', day: 2, start: '08:00', minutes: 60, ...HOST },
    { key: 'H2', class: '8B', subject: 'Fr1', teacher: 'T2', room: 'R2', day: 2, start: '08:00', minutes: 60, ...HOST },
    { key: 'V1', class: '7A', subject: 'Sp2', teacher: 'T1', room: 'R1', day: 2, start: '08:00', minutes: 60, ...VAR },
    { key: 'V2', class: '8B', subject: 'Fr2', teacher: 'T2', room: 'R2', day: 2, start: '08:00', minutes: 60, ...VAR },
  ],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
  meals: [],
};

async function main() {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined };
  // The notices a write writes: who, and for how many lessons' sake (the people of a class are the same two for every lesson here).
  const sent: Array<{ type: string; userIds: string[] }> = [];
  /** How many lessons each request asked the people of (what a request tells the classes of, lesson by lesson, before it says it once to each person). */
  const told: number[] = [];
  const people = ['00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a2'];
  const notifications = {
    recipientsForLessons: async () => people,
    recipientsPerLesson: async (_tx: unknown, scopes: readonly unknown[]) => {
      told.push(scopes.length);
      return scopes.map(() => people);
    },
    notifyUsers: async (_tx: unknown, input: { type: string; userIds: string[] }) => {
      sent.push({ type: input.type, userIds: input.userIds });
      return input.userIds.length;
    },
  };
  const masters = new MasterLessonsService(api, realtime as never, notifications as never);
  const mass = new MassEditService(api, masters, new ScheduleVersionsService(api, notifications as never));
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
    const id = (key: string) => a.lessonId.get(key)!;
    const [a1, a2, a3, b1, b2, c1] = ['A1', 'A2', 'A3', 'B1', 'B2', 'C1'].map(id) as [string, string, string, string, string, string];
    const [t1, t3] = ['T1', 'T3'].map((key) => a.teacherId.get(key)!) as [string, string];
    const stored = async (lessonId: string) =>
      (await q<{ dayOfWeek: number; startTime: string; roomId: string | null; teacherId: string | null; isLocked: boolean; isParked: boolean }>(
        `SELECT "dayOfWeek", to_char("startTime", 'HH24:MI') AS "startTime", "roomId", "teacherId", "isLocked", "isParked" FROM "MasterLessons" WHERE id = $1`,
        [lessonId],
      ))[0]!;
    const state = async () => Object.fromEntries(await Promise.all(['A1', 'A2', 'A3', 'B1', 'B2', 'C1'].map(async (key) => [key, await stored(id(key))])));
    const original = await state();
    /** The world as planted, written by the owner: the checks that follow start from it. */
    const putBack = async () => {
      for (const key of ['A1', 'A2', 'A3', 'B1', 'B2', 'C1']) {
        const was = original[key]!;
        await owner.query(
          `UPDATE "MasterLessons" SET "dayOfWeek" = $2, "startTime" = $3::time, "endTime" = ($3::time + interval '1 hour')::time, "roomId" = $4, "teacherId" = $5, "isLocked" = $6, "isParked" = $7 WHERE id = $1`,
          [id(key), was.dayOfWeek, was.startTime, was.roomId, was.teacherId, was.isLocked, was.isParked],
        );
      }
    };
    const refusal = async (promise: Promise<unknown>): Promise<{ status: number; code: string | undefined; params: Record<string, unknown> | undefined }> => {
      try {
        await promise;
      } catch (error) {
        const e = error as { getStatus?: () => number; getResponse?: () => { code?: string; params?: Record<string, unknown> } };
        return { status: e.getStatus?.() ?? 500, code: e.getResponse?.()?.code, params: e.getResponse?.()?.params };
      }
      throw new Error('the request was not refused');
    };
    /** A world with a block: one post for each of `classes` (the teacher of its lessons), all in one block `Språkval`. */
    const plantBlock = async (world: World, classes: string[]) => {
      const k = await plant(owner, `${SLUG}-kort`, world);
      const block = (await owner.query<{ id: string }>(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'Språkval', now()) RETURNING id`, [k.school, k.year])).rows[0]!.id;
      for (const cls of classes) {
        const teacher = world.lessons.find((lesson) => lesson.class === cls && lesson.subject === 'Språk')!.teacher;
        await owner.query(
          `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "blockId", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, 2, 60, 'ALL_WEEKS'::"LessonRecurrence", $6, now())`,
          [k.school, k.year, k.subjectId.get('Språk'), k.classId.get(cls), k.teacherId.get(teacher), block],
        );
      }
      return k;
    };
    const hour = (key: string, to: string) => ({ lessonId: id(key), patch: { startTime: to, endTime: `${String(Number(to.slice(0, 2)) + 1).padStart(2, '0')}:00` } });

    await check('(mg-a) a selection shifted an hour on goes whole although the list is in the worst order; one version, a log row each, locked, and the undo of the answer puts them back', async () => {
      const versions = await count('ScheduleVersions');
      const logs = await count('ScheduleChangeLogs');
      // A1 first: it moves into A2's place, which A2 leaves only when it has moved into A3's, which A3 leaves when it has moved out to 11:00.
      const result = await mass.edit({ items: [hour('A1', '09:00'), hour('A2', '10:00'), hour('A3', '11:00')] } as never, a.caller);
      assert.equal(result.going, 3);
      assert.equal(result.clashing, 0);
      assert.deepEqual(result.lessons.map((lesson) => [lesson.lessonId, lesson.status]), [[a1, 'APPLIED'], [a2, 'APPLIED'], [a3, 'APPLIED']]);
      const now = await state();
      assert.deepEqual([now['A1']!.startTime, now['A2']!.startTime, now['A3']!.startTime], ['09:00', '10:00', '11:00']);
      assert.deepEqual([now['A1']!.isLocked, now['A2']!.isLocked, now['A3']!.isLocked], [true, true, true], 'a lesson moved by hand is locked');
      assert.equal(await count('ScheduleVersions'), versions + 1, 'one safety version for the whole change');
      assert.equal(await count('ScheduleChangeLogs'), logs + 3, 'a log row for each lesson');
      // The undo is the same request backwards: it goes, and every lesson is where it was and unlocked.
      assert.equal(result.undo.length, 3);
      const back = await mass.edit({ items: result.undo } as never, a.caller);
      assert.equal(back.going, 3);
      assert.deepEqual(await state(), original);
    });

    await check('(mg-b) a dry run says "1 goes, 2 clash" with the judge’s reason, and writes nothing: no version, no row changed', async () => {
      const versions = await count('ScheduleVersions');
      const logs = await count('ScheduleChangeLogs');
      const items = [b1, b2, c1].map((lessonId) => ({ lessonId, patch: { teacherId: t1 } }));
      const result = await mass.edit({ items, dryRun: true, onClash: 'PARK' } as never, a.caller);
      assert.deepEqual({ going: result.going, clashing: result.clashing, parked: result.parked, dryRun: result.dryRun, versionId: result.versionId }, { going: 1, clashing: 2, parked: 0, dryRun: true, versionId: null });
      assert.deepEqual(result.lessons.map((lesson) => [lesson.lessonId, lesson.status]), [[b1, 'REFUSED'], [b2, 'REFUSED'], [c1, 'APPLIED']]);
      assert.ok(result.lessons[0]!.reasons?.includes('TEACHER'), `the reason is the teacher: ${JSON.stringify(result.lessons[0])}`);
      assert.deepEqual(result.undo, []);
      assert.equal(await count('ScheduleVersions'), versions, 'a question keeps no version');
      assert.equal(await count('ScheduleChangeLogs'), logs, 'and no log row');
      assert.deepEqual(await state(), original, 'and no lesson is changed');
    });

    await check('(mg-k) told to park when no lesson goes: both are set aside and it stays so (one version), and the undo puts them back', async () => {
      const versions = await count('ScheduleVersions');
      // B1 and B2 teach 8B at 08:00 and 09:00; T1 is in 7A at both times.
      const items = [b1, b2].map((lessonId) => ({ lessonId, patch: { teacherId: t1 } }));
      const result = await mass.edit({ items, onClash: 'PARK' } as never, a.caller);
      assert.deepEqual({ going: result.going, clashing: result.clashing, parked: result.parked }, { going: 0, clashing: 2, parked: 2 });
      assert.deepEqual([(await stored(b1)).isParked, (await stored(b2)).isParked], [true, true], 'the lessons that were set aside are set aside');
      assert.equal(await count('ScheduleVersions'), versions + 1);
      const back = await mass.edit({ items: result.undo } as never, a.caller);
      assert.equal(back.going, 2);
      assert.deepEqual([(await stored(b1)).isParked, (await stored(b2)).isParked], [false, false]);
      await putBack();
    });

    await check('(mg-l) two lessons that swap times, one taking the other\'s room: no order settles a ring and the second pass does, from both orders of the list', async () => {
      const r = await plant(owner, `${SLUG}-ring`, {
        classes: [{ key: '7A', grade: 7 }, { key: '8B', grade: 8 }],
        teachers: ['T1', 'T2'],
        rooms: ['R1', 'R2'],
        subjects: ['Matematik'],
        lessons: [
          { key: 'A', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 2, start: '08:00', minutes: 60 },
          { key: 'B', class: '8B', subject: 'Matematik', teacher: 'T2', room: 'R2', day: 2, start: '09:00', minutes: 60 },
        ],
        unavailable: [],
        frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
        meals: [],
      });
      // A goes to 09:00 in B's room, which B leaves for 08:00 (keeping it): A is refused while B stands there, and goes when B has gone.
      const items = [
        { lessonId: r.lessonId.get('A')!, patch: { startTime: '09:00', endTime: '10:00', roomId: r.roomId.get('R2')! } },
        { lessonId: r.lessonId.get('B')!, patch: { startTime: '08:00', endTime: '09:00' } },
      ];
      for (const given of [items, [...items].reverse()]) {
        const asked = await mass.edit({ items: given, dryRun: true } as never, r.caller);
        assert.deepEqual({ going: asked.going, clashing: asked.clashing }, { going: 2, clashing: 0 }, JSON.stringify(asked.lessons));
      }
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-ring`]);
    });

    await check('(mg-m) a write takes the year\'s lock exclusively and waits for a hand edit under way (a question does not), and the undo of it is LESSON_CHANGED for a lesson a colleague has changed since', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let written!: () => void;
      const hasWritten = new Promise<void>((resolve) => (written = resolve));
      const colleague = api.withRls(a.caller, async (tx) => {
        await masters.updateIn(tx, b2, { isLocked: true }, a.caller);
        written();
        await gate;
      }, { timeoutMs: 30_000 });
      await hasWritten;
      const items = [{ lessonId: c1, patch: { startTime: '09:00', endTime: '10:00' } }];
      assert.equal((await mass.edit({ items, dryRun: true } as never, a.caller)).going, 1, 'a question is not made to wait');
      const request = mass.edit({ items } as never, a.caller);
      let settled = false;
      void request.then(() => (settled = true), () => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 700));
      assert.equal(settled, false, 'a write waits for the hand edit that holds the year\'s share');
      release();
      await colleague;
      const result = await request;
      assert.equal(result.going, 1);
      // A colleague moves C1 on again; the undo expects it where the change put it (09:00).
      await owner.query(`UPDATE "MasterLessons" SET "startTime" = '10:00', "endTime" = '11:00' WHERE id = $1`, [c1]);
      const asked = await mass.edit({ items: result.undo, dryRun: true } as never, a.caller);
      assert.deepEqual(asked.lessons.map((lesson) => [lesson.status, lesson.code]), [['REFUSED', 'LESSON_CHANGED']]);
      await putBack();
      await owner.query(`UPDATE "MasterLessons" SET "isLocked" = false WHERE id = $1`, [b2]);
    });

    await check('(mg-c) the same request told to cancel is 409 MASS_EDIT_HAS_CLASHES with how many go and how many do not, and nothing is written', async () => {
      const versions = await count('ScheduleVersions');
      const items = [b1, b2, c1].map((lessonId) => ({ lessonId, patch: { teacherId: t1 } }));
      // Which lessons and why (g535 L-9): the request has no question before it when it is the undo of a toast.
      assert.deepEqual(await refusal(mass.edit({ items } as never, a.caller)), {
        status: 409,
        code: 'MASS_EDIT_HAS_CLASHES',
        params: { going: 1, clashing: 2, changed: 0, placed: 0, ring: 0, parkable: 2, lessonIds: `${b1},${b2}`, reasons: 'TEACHER' },
      });
      assert.equal(await count('ScheduleVersions'), versions);
      assert.deepEqual(await state(), original, 'C1, which would have gone, did not');
    });

    await check('(mg-j) three lessons with published lessons are moved: the class is told once, after the writes, and a question tells nobody', async () => {
      const g = await plant(owner, `${SLUG}-besked`, {
        classes: [{ key: '7A', grade: 7 }],
        teachers: ['T1', 'T2', 'T3'],
        rooms: ['R1', 'R2', 'R3'],
        subjects: ['Ma', 'Sv', 'En'],
        lessons: ['08:00', '09:00', '10:00'].map((start, index) => ({ key: `L${index}`, class: '7A', subject: ['Ma', 'Sv', 'En'][index]!, teacher: `T${index + 1}`, room: `R${index + 1}`, day: 2, start, minutes: 60 })),
        unavailable: [],
        frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
        meals: [],
      });
      await new CalendarService(api).publish({ academicYearId: g.year, fromDate: '2026-12-01', toDate: '2027-01-31' } as never, g.caller);
      // L0 first, the worst order: each moves an hour on, into the place the next one leaves.
      const items = ['L0', 'L1', 'L2'].map((key, index) => ({ lessonId: g.lessonId.get(key)!, patch: { startTime: `${9 + index}:00`.padStart(5, '0'), endTime: `${10 + index}:00`.padStart(5, '0') } }));
      sent.length = 0;
      const asked = await mass.edit({ items, dryRun: true } as never, g.caller);
      assert.equal(asked.going, 3);
      assert.deepEqual([sent.length, asked.told], [0, 0], 'a question tells nobody');
      const done = await mass.edit({ items } as never, g.caller);
      assert.equal(done.going, 3);
      assert.deepEqual(sent.map((notice) => [notice.type, notice.userIds]), [['SCHEDULE_CHANGED', people]], 'one notice for the two people, and not one for each of the three lessons');
      assert.equal(done.told, 2);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-besked`]);
    });

    await check('(mg-d) told to park, it does what the dry run said: C1 changed, B1 and B2 set aside, one version, and the undo puts all three back', async () => {
      const versions = await count('ScheduleVersions');
      const items = [b1, b2, c1].map((lessonId) => ({ lessonId, patch: { teacherId: t1 } }));
      const asked = await mass.edit({ items, dryRun: true, onClash: 'PARK' } as never, a.caller);
      const result = await mass.edit({ items, onClash: 'PARK' } as never, a.caller);
      // What the question said is what the request did: lesson for lesson.
      assert.deepEqual(result.lessons.map((lesson) => [lesson.lessonId, lesson.status === 'APPLIED' ? 'APPLIED' : 'NOT']), asked.lessons.map((lesson) => [lesson.lessonId, lesson.status === 'APPLIED' ? 'APPLIED' : 'NOT']));
      assert.deepEqual({ going: result.going, clashing: result.clashing, parked: result.parked }, { going: 1, clashing: 2, parked: 2 });
      assert.deepEqual(result.lessons.map((lesson) => lesson.status), ['PARKED', 'PARKED', 'APPLIED']);
      const now = await state();
      assert.equal(now['C1']!.teacherId, t1);
      assert.deepEqual([now['B1']!.isParked, now['B2']!.isParked], [true, true]);
      assert.equal(await count('ScheduleVersions'), versions + 1);
      const back = await mass.edit({ items: result.undo } as never, a.caller);
      assert.equal(back.going, 3, 'two put back from the tray, one teacher given back');
      const after = await state();
      assert.deepEqual([after['B1']!.isParked, after['B2']!.isParked, after['C1']!.teacherId], [false, false, t3]);
      assert.deepEqual([after['B1']!.startTime, after['B2']!.startTime], [original['B1']!.startTime, original['B2']!.startTime]);
      await putBack();
    });

    await check('(mg-i) a hand edit under way while the request waits for the year\'s lock: the undo puts back the colleague\'s room, not the one before it', async () => {
      const [r2, r3] = ['R2', 'R3'].map((key) => a.roomId.get(key)!) as [string, string];
      const roomOf = async () => (await stored(a3)).roomId;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let written!: () => void;
      const hasWritten = new Promise<void>((resolve) => (written = resolve));
      // The colleague has written A3 (room R1 to R2) and holds the year's share of the lock and the row until it commits.
      const colleague = api.withRls(a.caller, async (tx) => {
        await masters.updateIn(tx, a3, { roomId: r2 }, a.caller);
        written();
        await gate;
      }, { timeoutMs: 30_000 });
      await hasWritten;
      const items = [{ lessonId: a3, patch: { roomId: r3 } }];
      const request = mass.edit({ items } as never, a.caller);
      let settled = false;
      void request.then(() => (settled = true), () => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 700));
      assert.equal(settled, false, 'a write takes the year\'s lock exclusively and waits for the hand edit that holds its share');
      release();
      await colleague;
      const result = await request;
      assert.equal(await roomOf(), r3);
      assert.equal((result.undo[0]!.patch as { roomId?: string }).roomId, r2, 'the room the lesson held when the lock was got');
      const back = await mass.edit({ items: result.undo } as never, a.caller);
      assert.equal(back.going, 1);
      assert.equal(await roomOf(), r2, 'the colleague\'s change is still there');
      await putBack();
    });

    await check('(mg-e) a lesson somebody else has changed since the page read it is LESSON_CHANGED and is left, while the others go', async () => {
      // The page read C1 with teacher T3; a colleague has given it T2 since.
      const t2 = a.teacherId.get('T2')!;
      await owner.query(`UPDATE "MasterLessons" SET "teacherId" = $2 WHERE id = $1`, [c1, t2]);
      const items = [
        { lessonId: c1, patch: { roomId: a.roomId.get('R1')!, expected: { roomId: a.roomId.get('R3')!, teacherId: t3 } } },
        { lessonId: b1, patch: { isLocked: true, expected: { isLocked: false } } },
      ];
      const result = await mass.edit({ items, onClash: 'PARK' } as never, a.caller);
      assert.deepEqual(result.lessons.map((lesson) => [lesson.lessonId, lesson.status, lesson.code]), [[c1, 'REFUSED', 'LESSON_CHANGED'], [b1, 'APPLIED', undefined]]);
      assert.deepEqual({ going: result.going, parked: result.parked }, { going: 1, parked: 0 });
      assert.equal((await stored(c1)).roomId, original['C1']!.roomId, 'the lesson that had changed is not written over');
      assert.equal((await stored(b1)).isLocked, true);
      await putBack();
    });

    await check('(mg-h) a lesson that stands outside the frame on purpose (exemption FRAME) and is moved into it loses the exemption, and the undo of the answer says it again and goes', async () => {
      // C1 is given 15:00-16:00, outside the 08:00-15:00 frame, with the school's yes to FRAME: locked, and exempt.
      await masters.update(c1, { startTime: '15:00', endTime: '16:00', exempt: ['FRAME'] } as never, a.caller);
      const exempt = async () => (await q<{ exemptFrom: string[]; startTime: string; isLocked: boolean }>(`SELECT "exemptFrom", to_char("startTime", 'HH24:MI') AS "startTime", "isLocked" FROM "MasterLessons" WHERE id = $1`, [c1]))[0]!;
      assert.deepEqual(await exempt(), { exemptFrom: ['FRAME'], startTime: '15:00', isLocked: true });
      const result = await mass.edit({ items: [{ lessonId: c1, patch: { startTime: '10:00', endTime: '11:00' } }] } as never, a.caller);
      assert.equal(result.going, 1);
      assert.deepEqual(await exempt(), { exemptFrom: [], startTime: '10:00', isLocked: true }, 'the move ended the exemption');
      const back = await mass.edit({ items: result.undo } as never, a.caller);
      assert.equal(back.going, 1, 'the undo is judged as the lesson was: with the exemption it names');
      assert.deepEqual(await exempt(), { exemptFrom: ['FRAME'], startTime: '15:00', isLocked: true });
      await putBack();
    });

    await check('(mg-f) a lesson that is not the school’s is 404 and a lesson named twice is 400, and nothing is written', async () => {
      const versions = await count('ScheduleVersions');
      const stranger = '00000000-0000-4000-8000-00000000dead';
      assert.equal((await refusal(mass.edit({ items: [{ lessonId: a1, patch: { isLocked: true } }, { lessonId: stranger, patch: { isLocked: true } }] } as never, a.caller))).status, 404);
      assert.equal((await refusal(mass.edit({ items: [{ lessonId: a1, patch: { isLocked: true } }, { lessonId: a1, patch: { isLocked: false } }] } as never, a.caller))).status, 400);
      assert.equal(await count('ScheduleVersions'), versions);
      assert.deepEqual(await state(), original);
    });

    await check('(mg-n) two teachers who swap lessons are a ring: every order of the writes is refused, the answer says ring, PARK sets nobody aside and keeps no version, and the way over Parkering that the sentence names goes', async () => {
      await putBack();
      const t2 = a.teacherId.get('T2')!;
      const versions = await count('ScheduleVersions');
      const swap = [{ lessonId: a1, patch: { teacherId: t2 } }, { lessonId: b1, patch: { teacherId: t1 } }];
      for (const items of [swap, [...swap].reverse()]) {
        const asked = await mass.edit({ items, dryRun: true } as never, a.caller);
        assert.deepEqual({ going: asked.going, clashing: asked.clashing }, { going: 0, clashing: 2 }, JSON.stringify(asked.lessons));
        assert.ok(asked.lessons.every((lesson) => lesson.ring === true && (lesson.message ?? '').includes('En ring går inte som en ändring i taget')), JSON.stringify(asked.lessons));
        assert.deepEqual(asked.lessons.flatMap((lesson) => lesson.reasons ?? []), ['TEACHER', 'TEACHER']);
      }
      const cancelled = await refusal(mass.edit({ items: swap } as never, a.caller));
      assert.deepEqual(cancelled, { status: 409, code: 'MASS_EDIT_HAS_CLASHES', params: { going: 0, clashing: 2, changed: 0, placed: 0, ring: 2, parkable: 0, lessonIds: `${a1},${b1}`, reasons: 'TEACHER' } });
      const parked = await mass.edit({ items: swap, onClash: 'PARK' } as never, a.caller);
      assert.deepEqual({ going: parked.going, clashing: parked.clashing, parked: parked.parked, versionId: parked.versionId }, { going: 0, clashing: 2, parked: 0, versionId: null });
      assert.equal(await count('ScheduleVersions'), versions, 'a request that wrote nothing keeps no version');
      assert.deepEqual(await state(), original);

      // The way the sentence names: A1 set aside, B1 takes T1, A1 put back at its place with T2.
      await mass.edit({ items: [{ lessonId: a1, patch: { isParked: true } }] } as never, a.caller);
      const second = await mass.edit({ items: [{ lessonId: b1, patch: { teacherId: t1 } }] } as never, a.caller);
      assert.equal(second.going, 1);
      const third = await mass.edit({ items: [{ lessonId: a1, patch: { isParked: false, dayOfWeek: 2, startTime: '08:00', endTime: '09:00', roomId: original['A1']!.roomId, teacherId: t2 } }] } as never, a.caller);
      assert.equal(third.going, 1, JSON.stringify(third.lessons));
      const now = await state();
      assert.equal(now['A1']!.teacherId, t2);
      assert.equal(now['B1']!.teacherId, t1);
      assert.equal(now['A1']!.isParked, false);
      await putBack();
    });

    await check('(mg-o) a lesson that is changed to nothing is 400, and no version is kept', async () => {
      const versions = await count('ScheduleVersions');
      for (const patch of [{}, { propagate: false }]) {
        assert.equal((await refusal(mass.edit({ items: [{ lessonId: a1, patch }] } as never, a.caller))).status, 400);
        assert.equal((await refusal(mass.edit({ items: [{ lessonId: a1, patch }], dryRun: true } as never, a.caller))).status, 400);
      }
      assert.equal(await count('ScheduleVersions'), versions);
      assert.deepEqual(await state(), original);
    });

    await check('(mg-p) the undo of a change where a colleague has since changed one of the lessons is 409 that names that lesson and says it was changed, and nothing is written', async () => {
      await putBack();
      const r3 = a.roomId.get('R3')!;
      const r2 = a.roomId.get('R2')!;
      const done = await mass.edit({ items: [{ lessonId: a2, patch: { roomId: r3 } }, { lessonId: a3, patch: { roomId: r3 } }] } as never, a.caller);
      assert.equal(done.going, 2);
      // A colleague gives A2 another room.
      await owner.query(`UPDATE "MasterLessons" SET "roomId" = $2 WHERE id = $1`, [a2, r2]);
      const versions = await count('ScheduleVersions');
      assert.deepEqual(await refusal(mass.edit({ items: done.undo } as never, a.caller)), {
        status: 409,
        code: 'MASS_EDIT_HAS_CLASHES',
        params: { going: 1, clashing: 1, changed: 1, placed: 0, ring: 0, parkable: 0, lessonIds: a2, reasons: '' },
      });
      assert.equal(await count('ScheduleVersions'), versions);
      assert.equal((await stored(a2)).roomId, r2, 'the colleague\'s room is still there');
      await putBack();
    });

    await check('(mg-v) a whole card in the selection moves as a card: the block is locked whole, the owner stays, one version, and the undo puts back the time, the owner and the lock', async () => {
      const k = await plantBlock(KORT, ['7A', '8B']);
      const kid = (key: string) => k.lessonId.get(key)!;
      // As the generator left them: the engine's, and not locked.
      await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = true, "isLocked" = false WHERE "schoolId" = $1`, [k.school]);
      const rowsOf = async () => (await owner.query<{ id: string; day: number; start: string; isGenerated: boolean; isLocked: boolean }>(`SELECT id, "dayOfWeek" AS day, to_char("startTime", 'HH24:MI') AS start, "isGenerated", "isLocked" FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`, [k.school])).rows;
      const was = await rowsOf();
      const versions = Number((await owner.query<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "schoolId" = $1`, [k.school])).rows[0]!.n);
      const card = ['S1', 'S2'].map((key) => ({ lessonId: kid(key), patch: { startTime: '09:00', endTime: '10:00' } }));

      const asked = await mass.edit({ items: card, dryRun: true } as never, k.caller);
      assert.deepEqual({ going: asked.going, clashing: asked.clashing }, { going: 2, clashing: 0 }, JSON.stringify(asked.lessons));
      assert.ok(asked.lessons.every((lesson) => lesson.card === true), 'found as a card');
      assert.deepEqual(await rowsOf(), was, 'a question writes nothing');

      const done = await mass.edit({ items: card } as never, k.caller);
      assert.equal(done.going, 2);
      assert.ok(done.lessons.every((lesson) => lesson.card === true && lesson.lockedByMove === true));
      assert.deepEqual([...(done.lessons[0]!.lockedLessonIds ?? [])].sort(), ['S1', 'S2', 'S3', 'S4'].map(kid).sort(), 'the block is locked whole, the other card too');
      const now = await rowsOf();
      const at = (key: string) => now.find((row) => row.id === kid(key))!;
      assert.deepEqual([at('S1').start, at('S2').start, at('S3').start], ['09:00', '09:00', '08:00']);
      assert.deepEqual(now.filter((row) => row.id !== kid('X')).map((row) => [row.isGenerated, row.isLocked]), [[true, true], [true, true], [true, true], [true, true]], 'the engine\'s and locked');
      assert.equal(at('X').isLocked, false, 'a lesson that is no block\'s is not locked');
      assert.equal(Number((await owner.query<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "schoolId" = $1`, [k.school])).rows[0]!.n), versions + 1, 'one safety version');

      // The undo is the card's own lessons and what the move did to the block.
      assert.equal(done.undo.filter((step) => step.card !== undefined).length, 1);
      const back = await mass.edit({ items: done.undo } as never, k.caller);
      assert.equal(back.going, 2, JSON.stringify(back.lessons));
      assert.ok(back.lessons.every((lesson) => lesson.card === true));
      assert.deepEqual(await rowsOf(), was, 'time, owner and lock are as they were');
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-kort`]);
    });

    await check('(mg-w) one lesson of a card alone is no card: it moves as a hand edit moves it, splits the block and says so (BLOCK_SPLIT); (mg-x) a card that lands on the class\'s own lesson is refused whole', async () => {
      const k = await plantBlock(KORT, ['7A', '8B']);
      const kid = (key: string) => k.lessonId.get(key)!;
      const one = await mass.edit({ items: [{ lessonId: kid('S1'), patch: { startTime: '09:00', endTime: '10:00' } }], dryRun: true } as never, k.caller);
      assert.equal(one.going, 1);
      assert.equal(one.lessons[0]!.card, undefined, 'not found as a card');
      assert.ok((one.lessons[0]!.warnings ?? []).some((warning) => warning.code === 'BLOCK_SPLIT'), JSON.stringify(one.lessons));

      // The card (both lessons) onto Wednesday 08:00, where the same classes have the block's other card: refused whole, naming the classes.
      const before = (await owner.query<{ start: string; day: number }>(`SELECT to_char("startTime", 'HH24:MI') AS start, "dayOfWeek" AS day FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`, [k.school])).rows;
      const onto = ['S1', 'S2'].map((key) => ({ lessonId: kid(key), patch: { dayOfWeek: 3 } }));
      const answer = await refusal(mass.edit({ items: onto } as never, k.caller));
      assert.equal(answer.status, 409);
      assert.equal(answer.code, 'MASS_EDIT_HAS_CLASHES');
      assert.deepEqual({ going: answer.params?.['going'], clashing: answer.params?.['clashing'], lessonIds: answer.params?.['lessonIds'] }, { going: 0, clashing: 2, lessonIds: [kid('S1'), kid('S2')].join(',') });
      assert.deepEqual((await owner.query<{ start: string; day: number }>(`SELECT to_char("startTime", 'HH24:MI') AS start, "dayOfWeek" AS day FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`, [k.school])).rows, before, 'nothing written');
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-kort`]);
    });

    await check('(mg-y) a card that lands beside a lesson of its block that stands there alone: the lesson joins it (the card\'s owner), and the undo leaves it where it stands with the owner it had', async () => {
      const k = await plantBlock(KORT3, ['7A', '8B', '9C']);
      const kid = (key: string) => k.lessonId.get(key)!;
      await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = (id <> $2), "isLocked" = false WHERE "schoolId" = $1`, [k.school, kid('S5')]);
      const rowsOf = async () => (await owner.query<{ id: string; day: number; start: string; isGenerated: boolean; isLocked: boolean }>(`SELECT id, "dayOfWeek" AS day, to_char("startTime", 'HH24:MI') AS start, "isGenerated", "isLocked" FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`, [k.school])).rows;
      const was = await rowsOf();
      const done = await mass.edit({ items: ['S1', 'S2'].map((key) => ({ lessonId: kid(key), patch: { startTime: '09:00', endTime: '10:00' } })) } as never, k.caller);
      assert.equal(done.going, 2, JSON.stringify(done.lessons));
      const s5 = (await rowsOf()).find((row) => row.id === kid('S5'))!;
      assert.deepEqual([s5.start, s5.isGenerated], ['09:00', true], 'it stands where it stood, and is the engine\'s now, as the card is');
      const said = done.undo.find((step) => step.card !== undefined)!.card!;
      assert.deepEqual(said.leave, [{ id: kid('S5'), isGenerated: false }]);
      const back = await mass.edit({ items: done.undo } as never, k.caller);
      assert.equal(back.going, 2, JSON.stringify(back.lessons));
      assert.deepEqual(await rowsOf(), was, 'the card is back, the lesson that joined it stands where it stood, with the owner it had, and every lock is as it was');
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-kort`]);
    });

    await check('(mg-z) a card whose lessons have published lessons: the calendar follows and the people are told once for the card, and not once for each lesson of it', async () => {
      const k = await plantBlock(KORT, ['7A', '8B']);
      const kid = (key: string) => k.lessonId.get(key)!;
      await new CalendarService(api).publish({ academicYearId: k.year, fromDate: '2026-12-01', toDate: '2027-01-31' } as never, k.caller);
      sent.length = 0;
      const card = ['S1', 'S2'].map((key) => ({ lessonId: kid(key), patch: { startTime: '09:00', endTime: '10:00' } }));
      const asked = await mass.edit({ items: card, dryRun: true } as never, k.caller);
      assert.deepEqual([asked.going, sent.length, asked.told], [2, 0, 0], 'a question tells nobody');
      const done = await mass.edit({ items: card } as never, k.caller);
      assert.equal(done.going, 2);
      assert.ok(done.lessons.every((lesson) => lesson.card === true));
      assert.deepEqual(sent.map((notice) => [notice.type, notice.userIds]), [['SCHEDULE_CHANGED', people]], 'one notice for the two people');
      const moved = Number((await owner.query<{ n: string }>(`SELECT count(*) AS n FROM "CalendarLessons" WHERE "schoolId" = $1 AND to_char("startsAt" AT TIME ZONE 'Europe/Stockholm', 'HH24:MI') = '09:00' AND "masterLessonId" = ANY($2::uuid[])`, [k.school, [kid('S1'), kid('S2')]])).rows[0]!.n);
      assert.ok(moved > 0, 'the published lessons followed the card');
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-kort`]);
    });

    await check('(mg-q) two lessons of different classes, teachers and rooms moved over each other\'s places, each refused for its own neighbour, are no ring: nothing says ring and PARK sets both aside (g544)', async () => {
      await putBack();
      const versions = await count('ScheduleVersions');
      // A1 (7A, 08:00) an hour on meets A2; B2 (8B, 09:00) an hour back meets B1. Each stands over the other's place, and neither is in the other's way.
      const items = [hour('A1', '09:00'), hour('B2', '08:00')];
      const asked = await mass.edit({ items, dryRun: true } as never, a.caller);
      assert.deepEqual({ going: asked.going, clashing: asked.clashing }, { going: 0, clashing: 2 }, JSON.stringify(asked.lessons));
      assert.ok(asked.lessons.every((lesson) => lesson.ring === undefined && !(lesson.message ?? '').includes('En ring går inte som en ändring i taget')), JSON.stringify(asked.lessons));
      assert.equal((await refusal(mass.edit({ items } as never, a.caller))).params!['ring'], 0);
      const parked = await mass.edit({ items, onClash: 'PARK' } as never, a.caller);
      assert.deepEqual({ going: parked.going, clashing: parked.clashing, parked: parked.parked }, { going: 0, clashing: 2, parked: 2 });
      assert.equal(await count('ScheduleVersions'), versions + 1);
      const back = await mass.edit({ items: parked.undo } as never, a.caller);
      assert.equal(back.going, 2, 'both put back from the tray');
      const after = await state();
      assert.deepEqual([after['A1']!.isParked, after['B2']!.isParked], [false, false]);
      assert.deepEqual([after['A1']!.startTime, after['B2']!.startTime], [original['A1']!.startTime, original['B2']!.startTime]);
      await putBack();
    });

    await check('(mg-r) two lessons of one class moved so that they end overlapping each other are no ring: no order and no swap makes a timetable of them (g544)', async () => {
      await putBack();
      const items = [
        { lessonId: a1, patch: { startTime: '08:30', endTime: '09:30' } },
        { lessonId: a2, patch: { startTime: '08:15', endTime: '09:15' } },
      ];
      const asked = await mass.edit({ items, dryRun: true } as never, a.caller);
      assert.deepEqual({ going: asked.going, clashing: asked.clashing }, { going: 0, clashing: 2 }, JSON.stringify(asked.lessons));
      assert.ok(asked.lessons.every((lesson) => lesson.ring === undefined), JSON.stringify(asked.lessons));
      assert.equal((await refusal(mass.edit({ items } as never, a.caller))).params!['ring'], 0);
      await putBack();
    });

    await check('(mg-s) two lessons of one class that exchange times are a ring although no teacher or room changes: every order of the writes is refused, the answer says ring, and PARK sets nobody aside (g544)', async () => {
      await putBack();
      const versions = await count('ScheduleVersions');
      const swap = [hour('A1', '09:00'), hour('A2', '08:00')];
      for (const items of [swap, [...swap].reverse()]) {
        const asked = await mass.edit({ items, dryRun: true } as never, a.caller);
        assert.deepEqual({ going: asked.going, clashing: asked.clashing }, { going: 0, clashing: 2 }, JSON.stringify(asked.lessons));
        assert.ok(asked.lessons.every((lesson) => lesson.ring === true), JSON.stringify(asked.lessons));
      }
      assert.equal((await refusal(mass.edit({ items: swap } as never, a.caller))).params!['ring'], 2);
      const parked = await mass.edit({ items: swap, onClash: 'PARK' } as never, a.caller);
      assert.deepEqual({ going: parked.going, parked: parked.parked, versionId: parked.versionId }, { going: 0, parked: 0, versionId: null });
      assert.equal(await count('ScheduleVersions'), versions);
      assert.deepEqual(await state(), original);
    });

    await check('(mg-aa) both halves of a term split named together and sent to two days: each goes where it was sent and the card takes no named half along, and the undo puts both back (g545)', async () => {
      const k = await plant(owner, `${SLUG}-delad`, DELAD);
      const kid = (key: string) => k.lessonId.get(key)!;
      const block = async (name: string, posts: Array<[string, string]>) => {
        const id = (await owner.query<{ id: string }>(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [k.school, k.year, name])).rows[0]!.id;
        for (const [cls, subject] of posts) {
          const teacher = DELAD.lessons.find((lesson) => lesson.class === cls && lesson.subject === subject)!.teacher;
          await owner.query(
            `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "blockId", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, 1, 60, 'ALL_WEEKS'::"LessonRecurrence", $6, now())`,
            [k.school, k.year, k.subjectId.get(subject), k.classId.get(cls), k.teacherId.get(teacher), id],
          );
        }
        return id;
      };
      const host = await block('Hösten', [['7A', 'Sp1'], ['8B', 'Fr1']]);
      const var_ = await block('Våren', [['7A', 'Sp2'], ['8B', 'Fr2']]);
      await owner.query(`UPDATE "TeachingBlocks" SET "sameTimesAsBlockId" = $1 WHERE id = $2`, [host, var_]);
      await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = true, "isLocked" = false WHERE "schoolId" = $1`, [k.school]);
      const where = async () => Object.fromEntries((await owner.query<{ id: string; day: number }>(`SELECT id, "dayOfWeek" AS day FROM "MasterLessons" WHERE "schoolId" = $1`, [k.school])).rows.map((row) => [[...k.lessonId.entries()].find(([, lessonId]) => lessonId === row.id)![0], row.day]));
      const move = (keys: string[], day: number) => keys.map((key) => ({ lessonId: kid(key), patch: { dayOfWeek: day } }));
      const was = await where();
      // The autumn's card to Wednesday and the spring's to Friday: the card of the one would carry the other to its day, and the one written after it carry it back.
      for (const items of [[...move(['H1', 'H2'], 3), ...move(['V1', 'V2'], 5)], [...move(['V1', 'V2'], 5), ...move(['H1', 'H2'], 3)]]) {
        const asked = await mass.edit({ items, dryRun: true } as never, k.caller);
        assert.deepEqual({ going: asked.going, clashing: asked.clashing }, { going: 4, clashing: 0 }, JSON.stringify(asked.lessons));
        const done = await mass.edit({ items } as never, k.caller);
        assert.deepEqual(await where(), { H1: 3, H2: 3, V1: 5, V2: 5 }, 'each half is where it was sent');
        assert.ok(done.lessons.every((lesson) => lesson.card === true && lesson.followedLessonIds === undefined), JSON.stringify(done.lessons));
        const back = await mass.edit({ items: done.undo } as never, k.caller);
        assert.equal(back.going, 4, JSON.stringify(back.lessons));
        assert.deepEqual(await where(), was, 'both halves are back');
      }
      // Both to one day: both there, and the undo puts both back.
      const both = [...move(['H1', 'H2'], 3), ...move(['V1', 'V2'], 3)];
      const together = await mass.edit({ items: both } as never, k.caller);
      assert.deepEqual(await where(), { H1: 3, H2: 3, V1: 3, V2: 3 });
      assert.equal((await mass.edit({ items: together.undo } as never, k.caller)).going, 4);
      assert.deepEqual(await where(), was);
      // Only the autumn named: the spring is taken along, as the card route takes it.
      const alone = await mass.edit({ items: move(['H1', 'H2'], 3) } as never, k.caller);
      assert.deepEqual(await where(), { H1: 3, H2: 3, V1: 3, V2: 3 }, 'the half that is not named follows');
      assert.equal((await mass.edit({ items: alone.undo } as never, k.caller)).going, 2);
      assert.deepEqual(await where(), was);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-delad`]);
    });

    await check('(mg-g) three lessons in a row of rooms (each takes the next one\'s room, the last a free one) go whole from the worst order of the list, and the undo puts the rooms back', async () => {
      const g = await plant(owner, `${SLUG}-rum`, RUM);
      const room = (key: string) => g.roomId.get(key)!;
      const roomsNow = async () => Object.fromEntries(await Promise.all(['A', 'B', 'C'].map(async (key) => [key, (await q<{ roomId: string }>(`SELECT "roomId" FROM "MasterLessons" WHERE id = $1`, [g.lessonId.get(key)!]))[0]!.roomId])));
      const was = await roomsNow();
      // A first: it takes B's room, which B leaves only when it has taken C's, which C leaves when it has taken the free one.
      const items = [{ lessonId: g.lessonId.get('A')!, patch: { roomId: room('R2') } }, { lessonId: g.lessonId.get('B')!, patch: { roomId: room('R3') } }, { lessonId: g.lessonId.get('C')!, patch: { roomId: room('R4') } }];
      const asked = await mass.edit({ items, dryRun: true } as never, g.caller);
      assert.deepEqual({ going: asked.going, clashing: asked.clashing }, { going: 3, clashing: 0 }, JSON.stringify(asked.lessons));
      assert.deepEqual(await roomsNow(), was, 'a question writes nothing');
      const done = await mass.edit({ items } as never, g.caller);
      assert.equal(done.going, 3);
      assert.deepEqual(await roomsNow(), { A: room('R2'), B: room('R3'), C: room('R4') });
      const back = await mass.edit({ items: done.undo } as never, g.caller);
      assert.equal(back.going, 3);
      assert.deepEqual(await roomsNow(), was);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-rum`]);
    });

    await check('(mg-ab) a card whose undo cannot take the lock off (a colleague has set a lesson of the block aside) is refused whole, and nobody is told of its lessons: a move that was rolled back is no notice (g545)', async () => {
      const k = await plantBlock(KORT, ['7A', '8B']);
      const kid = (key: string) => k.lessonId.get(key)!;
      await new CalendarService(api).publish({ academicYearId: k.year, fromDate: '2026-12-01', toDate: '2027-01-31' } as never, k.caller);
      const done = await mass.edit({ items: [...['S1', 'S2'].map((key) => ({ lessonId: kid(key), patch: { startTime: '09:00', endTime: '10:00' } })), { lessonId: kid('X'), patch: { startTime: '11:00', endTime: '12:00' } }] } as never, k.caller);
      assert.equal(done.going, 3);
      // The card's lock was put on the whole block: S3 is a lesson of its other card, and a colleague sets it aside.
      await owner.query(`UPDATE "MasterLessons" SET "isParked" = true WHERE id = $1`, [kid('S3')]);
      told.length = 0;
      const back = await mass.edit({ items: done.undo, onClash: 'PARK' } as never, k.caller);
      assert.deepEqual(back.lessons.map((lesson) => [lesson.lessonId, lesson.status, lesson.code]).sort(), [[kid('S1'), 'REFUSED', 'BLOCK_CARD_STALE'], [kid('S2'), 'REFUSED', 'BLOCK_CARD_STALE'], [kid('X'), 'APPLIED', undefined]].sort());
      // The refusal says WHICH lesson is missing and what to do, and is not "changed by somebody else" (g545 L-6).
      for (const key of ['S1', 'S2']) {
        const lesson = back.lessons.find((entry) => entry.lessonId === kid(key))!;
        assert.ok(lesson.message?.includes('Blockets kort är inte längre helt: Språk 7A är ställd undan'), lesson.message);
        assert.ok(lesson.message?.includes('Lägg tillbaka lektionen från Parkering och ångra igen'), lesson.message);
      }
      assert.deepEqual(told, [1], 'only X was asked of: the card was rolled back');
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-kort`]);
    });

    await check('(mg-ac) the undo of a card that two of its lessons say how to undo is a 400 before the year\'s lock and the safety version, for a question and a write alike (g545 L-7)', async () => {
      const k = await plantBlock(KORT, ['7A', '8B']);
      const kid = (key: string) => k.lessonId.get(key)!;
      const done = await mass.edit({ items: ['S1', 'S2'].map((key) => ({ lessonId: kid(key), patch: { startTime: '09:00', endTime: '10:00' } })) } as never, k.caller);
      const versions = async () => Number((await owner.query<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "schoolId" = $1`, [k.school])).rows[0]!.n);
      const before = await versions();
      // Both lessons of the card say how it is undone (the page sent the answer's undo and copied the card's words onto the second lesson).
      const twice = done.undo.map((step) => ({ ...step, card: step.card ?? { unlock: [] } }));
      for (const dryRun of [true, false]) {
        const refused = await mass.edit({ items: twice, dryRun } as never, k.caller).then(() => null, (error: unknown) => error);
        assert.ok(refused instanceof BadRequestException, `dryRun ${dryRun}: ${String(refused)}`);
      }
      assert.equal(await versions(), before, 'no version was kept for a request that was wrong');
      // The same request with the card's words on one lesson only is the undo, and goes.
      const back = await mass.edit({ items: done.undo } as never, k.caller);
      assert.equal(back.going, 2, JSON.stringify(back.lessons));
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-kort`]);
    });

    await check('(mg-ad) the undo of what PARK set aside, and of a request that set lessons aside itself, puts the whole row back: the lock too, which the hand edit sets by the move of a lesson lifted off the tray (g553; needs #554 patch 02)', async () => {
      const g = await plant(owner, `${SLUG}-parkera`, {
        classes: [{ key: '7A', grade: 7 }, { key: '8B', grade: 8 }],
        teachers: ['T1', 'T2', 'T3', 'T4'],
        rooms: ['R1', 'R2', 'R3', 'R4'],
        subjects: ['Ma'],
        lessons: [
          { key: 'A', class: '7A', subject: 'Ma', teacher: 'T1', room: 'R1', day: 2, start: '08:00', minutes: 60 },
          { key: 'B', class: '7A', subject: 'Ma', teacher: 'T2', room: 'R2', day: 2, start: '09:00', minutes: 60 },
          // Outside the frame (08:00-15:00) with the exemption the school gave it: the lock is the exemption's.
          { key: 'C', class: '8B', subject: 'Ma', teacher: 'T3', room: 'R3', day: 2, start: '15:30', minutes: 60 },
          { key: 'X', class: '7A', subject: 'Ma', teacher: 'T4', room: 'R4', day: 3, start: '08:00', minutes: 60 },
          { key: 'Z', class: '7A', subject: 'Ma', teacher: 'T4', room: 'R4', day: 3, start: '09:00', minutes: 60 },
          { key: 'W', class: '8B', subject: 'Ma', teacher: 'T4', room: 'R4', day: 3, start: '15:30', minutes: 60 },
        ],
        unavailable: [],
        frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
        meals: [],
      });
      const id = (key: string) => g.lessonId.get(key)!;
      const fresh = async () => {
        await owner.query(`UPDATE "MasterLessons" SET "isLocked" = false, "isParked" = false, "exemptFrom" = '{}' WHERE "schoolId" = $1`, [g.school]);
        await owner.query(`UPDATE "MasterLessons" SET "isLocked" = true WHERE id = ANY($1)`, [[id('B'), id('C')]]);
        await owner.query(`UPDATE "MasterLessons" SET "exemptFrom" = ARRAY['FRAME'] WHERE id = $1`, [id('C')]);
      };
      const rows = async () =>
        (
          await owner.query(
            `SELECT id, "isLocked", "isParked", "dayOfWeek", to_char("startTime", 'HH24:MI') AS start, "roomId", "teacherId", "coTeacherId", "exemptFrom" FROM "MasterLessons" WHERE id = ANY($1) ORDER BY id`,
            [['A', 'B', 'C'].map(id)],
          )
        ).rows;
      for (const how of ['PARK', 'Parkera i mängd']) {
        await fresh();
        const before = await rows();
        const items =
          how === 'PARK'
            ? ['A', 'B', 'C'].map((key) => ({ lessonId: id(key), patch: { dayOfWeek: 3 } }))
            : ['A', 'B', 'C'].map((key) => ({ lessonId: id(key), patch: { isParked: true } }));
        const done = await mass.edit((how === 'PARK' ? { items, onClash: 'PARK' } : { items }) as never, g.caller);
        assert.equal(how === 'PARK' ? done.parked : done.going, 3, `${how}: three lessons set aside`);
        assert.deepEqual((await rows()).map((row) => row.isParked), [true, true, true]);
        // The undo says the lock each lesson had, and holds the undo to what the write left.
        const said = new Map(done.undo.map((step) => [step.lessonId, step.patch]));
        assert.deepEqual([said.get(id('A'))!.isLocked, said.get(id('B'))!.isLocked, said.get(id('C'))!.isLocked], [false, true, true], `${how}: the undo says the lock`);
        const back = await mass.edit({ items: done.undo } as never, g.caller);
        assert.equal(back.going, 3);
        assert.deepEqual(await rows(), before, `${how}: the row is as it was (the lock, the place, the room, the teacher and the exemption)`);
        assert.ok(back.lessons.every((lesson) => lesson.lockedByMove !== true), `${how}: nothing is said to be locked by the undo`);
      }
      // A colleague who has locked the lesson since is not unlocked by the undo: the lock is among what it expects.
      await fresh();
      const done = await mass.edit({ items: [{ lessonId: id('A'), patch: { isParked: true } }] } as never, g.caller);
      await owner.query(`UPDATE "MasterLessons" SET "isLocked" = true WHERE id = $1`, [id('A')]);
      const refused = await mass.edit({ items: done.undo, dryRun: true } as never, g.caller);
      assert.deepEqual(refused.lessons.map((lesson) => [lesson.status, lesson.code]), [['REFUSED', 'LESSON_CHANGED']]);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-parkera`]);
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug IN ($1, $2)`, [SLUG, `${SLUG}-andra`]);
    await owner.end();
    await api.$disconnect();
  }
  process.exit(failures === 0 ? 0 : 1);
}

void main();
