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
 *          handredigeringens flyttlås), en låst står kvar låst, undantaget är tillbaka, och platsen, salen och läraren är de samma. FÖRUTSÄTTER regeln i #554 (`restoresTheTray`, på main sedan #554; g554 M-2): handredigeringen
 *          låser inte en lektion som lyfts ur Parkering av en begäran som säger `isLocked: false`. Utan den regeln är raden efter ångran låst och provet faller (g553);
 *   (mg-ae) ångran av ett vanligt steg med `isParked: true` säger också dag, tid och sal, och väntar på låset lektionen har: ett lås en kollega satt emellan nekas (g553);
 *   (mg-af) KEEP: det som krockar står kvar. En lektion som väntar på platsen från en lektion som står kvar är en krock och skrivs aldrig över (ingen sal dubbelbokad), och samma
 *          lektioner utan krock går hela ur en dålig ordning (g553);
 *   (mg-ag) skrivningen hålls till svaret: 150 slumpade världar, en slumpad begäran, ett svar, en kollega som ändrar något och en skrivning med PARK eller KEEP och svarets krockar. Aldrig
 *          en undanställd lektion som inte stod i frågan, och en 409 MASS_EDIT_ANSWER_CHANGED lämnar tabellen som den var (g553);
 *   (mg-al) PARK hålls till de lektioner frågan sa ställs undan (`expectedParked`): ett kort som frågan sa står kvar ställs inte undan lektion för lektion när en kollega ställt undan en av dess lektioner sedan (g563);
 *   (mg-ah) Parkera ett helt blockkort lektion för lektion, och ångran: kortet är tillbaka med sina lås, och dess lektioner säger blocket delas före skrivningen (g553);
 *   (mg-ai) en begäran som bara ändrar låset: lockets tak (25 enheter) i en transaktion med den mätta satsräkningen, i en skola med lunchregel och genererade lektioner (domaren frågar rasten av ett lås, #557), där en lektion med undantag räknas två (g553, g563, taket för 20 ms);
 *   (mg-aj) en begäran av varje slag (flytta, sal, lärare, parkera) på sitt tak, med ett publicerat år (43 rader för varje lektion): frågan, skrivningen och ångran ryms i satsbudgeten (585 satser: 13,5 s vid 20 ms med 1,8 s räknetid), och en
 *          lektion till är en 400 (E5a, efter g551);
 *   (mg-an) samma Ångra två gånger skriver inget (ingen version, ingen loggrad, ingen lektion ändrad), en lektion en kollega tagit bort är en 404 med kod och id (g563 L-1, L-4);
 *   (mg-ak) en lektion som står på Parkering och ska läggas tillbaka där den krockar ställs inte undan igen av PARK, och dess ångra lyfter den inte av Parkering (g563);
 *   (mg-del) Ta bort i mängd är en transaktion med en version och de publicerade lektionerna borta; Ångra lägger tillbaka dem ur versionen under sina egna id:n med alla fält (undantag, genererad, parkerad, band), eller inget (finns redan,
 *          versionen inte den senaste, tiden tagen), och i Utkast får de sina publicerade lektioner tillbaka (g683 F2, g683b);
 *   (mg-fr) Byt lärare från en vecka: varje lektion delas och delen byts, i en transaktion; Ångra byter tillbaka och slår ihop; en lektion som inte går delas inte (E6-4);
 *   (mg-fr-tak) bytet från en vecka på sitt tak, med ett publicerat år, ryms i satsbudgeten (E6-4);
 *   (mg-del-tak) en borttagning på sitt tak med ett publicerat år, och dess Ångra, ryms i satsbudgeten (g683 F2);
 *
 *   (mg-am) en begäran av varje slag (flytta, sal, lärare, parkera, lås) på sitt tak i en skola med fyra klasser, lunchregel, lektioner Generera lagt, vårdnadshavare att underrätta och ett år som ligger helt framför (alla 43 rader skrivs om): frågan, skrivningen och ångran ryms i satsbudgeten. Det är världen taken ska hålla i, och den där #558 behövs (g563);
 *
 * Ett eget skolspår (slug `probe-mangd`) som tas bort.
 */
import { BadRequestException } from '@nestjs/common';
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { ahead, YEAR_AHEAD } from './year-ahead';
import { CalendarService } from '../../src/calendar/calendar.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { MassEditService } from '../../src/calendar/mass-edit.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { DraftService } from '../../src/publication/draft.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { capKindOf, capOfKind, MASS_DELETE_CAP, MASS_EDIT_CAPS, MASS_EDIT_FROM_CAP, MASS_EDIT_FROM_CO_CAP, MASS_EDIT_MAX_LOCK_UNITS, MASS_EDIT_STATEMENT_BUDGET } from '../../src/calendar/dto/mass-edit.dto';
import { PrismaService } from '../../src/database/prisma.service';
import { withoutTheBookingRule } from './booking-rule';
import { plant, type World } from './probe-domaren';


/**
 * The statements `body` sends to Postgres, counted where pg sends them (BEGIN, set_config and COMMIT included), as scripts/test/prisma-adapter-probe.ts counts them. The cap of a request that
 * changes the lock alone is a number of statements at a round trip (mass-edit.dto.ts), and this is where it is held.
 */
async function statementsDuring(body: () => Promise<unknown>): Promise<number> {
  let sent = 0;
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    sent += 1;
    return query.apply(this, args);
  };
  try {
    await body();
  } finally {
    prototype.query = query;
  }
  return sent;
}

const SLUG = 'probe-mangd';
/** `plant`, in the läsår that lies ahead of the real day (year-ahead.ts): a batch change moves only the published rows that are ahead, and tells the class only then. Every date of this file is moved with it. */
const plantAhead = (owner: Client, slug: string, world: World) => plant(owner, slug, { year: YEAR_AHEAD, ...world });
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
const HOST = { startDate: ahead('2026-08-15'), endDate: ahead('2026-12-20') };
const VAR = { startDate: ahead('2027-01-04'), endDate: ahead('2027-06-11') };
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
  /** What the two people of the class are told: the lessons' teachers are told of a change too (teacher-notices.ts), by a notice of their own. */
  const familyNotices = () => sent.filter((notice) => notice.userIds.some((id) => people.includes(id))).map((notice) => [notice.type, notice.userIds]);
  const notifications = {
    childrenToName: async () => new Map(),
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
  const mass = new MassEditService(api, masters, new ScheduleVersionsService(api, notifications as never), new LessonSplitService(api, realtime as never, masters));
  await owner.query(`DELETE FROM "Schools" WHERE slug IN ($1, $2)`, [SLUG, `${SLUG}-andra`]);
  let failures = 0;
  // PROBE_ONLY=(mg-ao) runs the checks whose label has that text (each plants its own school).
  const only = process.env.PROBE_ONLY;
  const check = async (label: string, body: () => Promise<void>) => {
    if (only && !label.includes(only)) return;
    try {
      await body();
      console.log(`  ok  ${label}`);
    } catch (error) {
      failures += 1;
      console.error(`  FAIL  ${label}\n        ${error instanceof Error ? error.message.replace(/\n/g, '\n        ') : String(error)}`);
    }
  };
  try {
    const a = await plantAhead(owner, SLUG, WORLD);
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
      // In one transaction: the rule of D1 (a teacher, a room and a class once at a time) is judged when it commits, and the lessons put back one at a time pass through places that clash
      // (A1 back with T1 while B1 still has T1), which the write that undoes a swap does not.
      await owner.query('BEGIN');
      try {
        for (const key of ['A1', 'A2', 'A3', 'B1', 'B2', 'C1']) {
          const was = original[key]!;
          await owner.query(
            `UPDATE "MasterLessons" SET "dayOfWeek" = $2, "startTime" = $3::time, "endTime" = ($3::time + interval '1 hour')::time, "roomId" = $4, "teacherId" = $5, "isLocked" = $6, "isParked" = $7 WHERE id = $1`,
            [id(key), was.dayOfWeek, was.startTime, was.roomId, was.teacherId, was.isLocked, was.isParked],
          );
        }
        await owner.query('COMMIT');
      } catch (error) {
        await owner.query('ROLLBACK');
        throw error;
      }
    };
    let lastChoices: string | undefined;
    const refusal = async (promise: Promise<unknown>): Promise<{ status: number; code: string | undefined; params: Record<string, unknown> | undefined }> => {
      try {
        await promise;
      } catch (error) {
        const e = error as { getStatus?: () => number; getResponse?: () => { code?: string; params?: Record<string, unknown> } };
        // The sentence of the choices is a field of its own (g553 L-10), and is kept apart: the numbers and names are what these checks compare.
        const { choices, ...params } = e.getResponse?.()?.params ?? {};
        lastChoices = typeof choices === 'string' ? choices : undefined;
        return { status: e.getStatus?.() ?? 500, code: e.getResponse?.()?.code, params: e.getResponse?.()?.params === undefined ? undefined : params };
      }
      throw new Error('the request was not refused');
    };
    /** A world with a block: one post for each of `classes` (the teacher of its lessons), all in one block `Språkval`. */
    const plantBlock = async (world: World, classes: string[]) => {
      const k = await plantAhead(owner, `${SLUG}-kort`, world);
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

    /** Every column of the school's lessons but the stamp of the last change, with their extra groups, by id: what an Ångra of a removal must give back (the day made to the millisecond). */
    const wholeRows = async (school: string) =>
      (
        await owner.query<{ row: Record<string, unknown> }>(
          `SELECT to_jsonb(m) - 'updatedAt' - 'createdAt' || jsonb_build_object('madeAt', date_trunc('milliseconds', m."createdAt"), 'groups', (SELECT coalesce(jsonb_agg(g."studentGroupId" ORDER BY g."studentGroupId"), '[]'::jsonb) FROM "MasterLessonGroups" g WHERE g."masterLessonId" = m.id)) AS row
             FROM "MasterLessons" m WHERE m."schoolId" = $1 ORDER BY m.id`,
          [school],
        )
      ).rows.map((entry) => entry.row);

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

    await check('(mg-ap) an edit, and the Ångra of a removal, whose COMMIT waits past the 5 s for the year\'s lessons lock are 409 SCHEDULE_BUSY with nothing written, not a 500 (g675 I-3, U18)', async () => {
      const lessons = async () => (await q<object>(`SELECT id, "dayOfWeek", "startTime"::text AS start, "isLocked" FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`, [a.school]));
      const holder = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
      await holder.connect();
      // Another write that is being confirmed holds the lock the rule against a double booking takes at COMMIT (ML409, 20270331090000), and holds it past the 5 s.
      const hold = async () => {
        await holder.query('BEGIN');
        await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended('MasterLessons:' || $1::text, 0))`, [a.year]);
      };
      const answered = async (promise: Promise<unknown>) => {
        const began = Date.now();
        const said = await refusal(promise);
        assert.deepEqual([said.status, said.code], [409, 'SCHEDULE_BUSY']);
        assert.ok(Date.now() - began >= 4_900, `it gave up after ${Date.now() - began} ms`);
      };
      try {
        await hold();
        const before = await lessons();
        const versions = await count('ScheduleVersions');
        await answered(mass.edit({ items: [hour('A1', '11:00')] } as never, a.caller));
        assert.deepEqual(await lessons(), before, 'the refused edit wrote');
        assert.equal(await count('ScheduleVersions'), versions, 'the refused edit left its version');
        await holder.query('ROLLBACK');

        // A removal deletes and asks the rule nothing; its Ångra lays the lesson again, and does.
        const removed = await mass.removeMany({ lessonIds: [a1] } as never, a.caller);
        await hold();
        const without = await lessons();
        await answered(mass.createMany({ lessonIds: [a1], versionId: removed.versionId } as never, a.caller));
        assert.deepEqual(await lessons(), without, 'the refused Ångra wrote');
        await holder.query('ROLLBACK');
        await mass.createMany({ lessonIds: [a1], versionId: removed.versionId } as never, a.caller);
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined);
        await holder.end();
      }
      await putBack();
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
      const r = await plantAhead(owner, `${SLUG}-ring`, {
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
      // What may be chosen is a flat field of its own, under 200 characters: the dialog shows it beside the explanation, and the toast of an undo shows only the explanation (g553 L-10).
      assert.equal(lastChoices, 'Välj att ändra de som går och parkera resten, att ändra de som går och låta resten stå kvar, eller att avbryta.');
      assert.equal(await count('ScheduleVersions'), versions);
      assert.deepEqual(await state(), original, 'C1, which would have gone, did not');
    });

    await check('(mg-j) three lessons with published lessons are moved: the class is told once, after the writes, and a question tells nobody', async () => {
      const g = await plantAhead(owner, `${SLUG}-besked`, {
        classes: [{ key: '7A', grade: 7 }],
        teachers: ['T1', 'T2', 'T3'],
        rooms: ['R1', 'R2', 'R3'],
        subjects: ['Ma', 'Sv', 'En'],
        lessons: ['08:00', '09:00', '10:00'].map((start, index) => ({ key: `L${index}`, class: '7A', subject: ['Ma', 'Sv', 'En'][index]!, teacher: `T${index + 1}`, room: `R${index + 1}`, day: 2, start, minutes: 60 })),
        unavailable: [],
        frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
        meals: [],
      });
      await new CalendarService(api).publish({ academicYearId: g.year, fromDate: ahead('2026-12-01'), toDate: ahead('2027-01-31') } as never, g.caller);
      // L0 first, the worst order: each moves an hour on, into the place the next one leaves.
      const items = ['L0', 'L1', 'L2'].map((key, index) => ({ lessonId: g.lessonId.get(key)!, patch: { startTime: `${9 + index}:00`.padStart(5, '0'), endTime: `${10 + index}:00`.padStart(5, '0') } }));
      sent.length = 0;
      const asked = await mass.edit({ items, dryRun: true } as never, g.caller);
      assert.equal(asked.going, 3);
      assert.deepEqual([sent.length, asked.told], [0, 0], 'a question tells nobody');
      const done = await mass.edit({ items } as never, g.caller);
      assert.equal(done.going, 3);
      assert.deepEqual(familyNotices(), [['SCHEDULE_CHANGED', people]], 'one notice for the two people, and not one for each of the three lessons');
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
      // A colleague gives A2 another room: B2's, at the same hour, which a writer is not let do any more (the rule of D1, 20270331090000, refuses it at commit). The change is the premise of the
      // check, a lesson changed since, and the undo that is asked refuses it before it writes: the rule is off for this one statement and on when the undo is asked.
      await withoutTheBookingRule((statement) => owner.query(statement), () => owner.query(`UPDATE "MasterLessons" SET "roomId" = $2 WHERE id = $1`, [a2, r2]));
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
      await new CalendarService(api).publish({ academicYearId: k.year, fromDate: ahead('2026-12-01'), toDate: ahead('2027-01-31') } as never, k.caller);
      sent.length = 0;
      const card = ['S1', 'S2'].map((key) => ({ lessonId: kid(key), patch: { startTime: '09:00', endTime: '10:00' } }));
      const asked = await mass.edit({ items: card, dryRun: true } as never, k.caller);
      assert.deepEqual([asked.going, sent.length, asked.told], [2, 0, 0], 'a question tells nobody');
      const done = await mass.edit({ items: card } as never, k.caller);
      assert.equal(done.going, 2);
      assert.ok(done.lessons.every((lesson) => lesson.card === true));
      assert.deepEqual(familyNotices(), [['SCHEDULE_CHANGED', people]], 'one notice for the two people');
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
      const k = await plantAhead(owner, `${SLUG}-delad`, DELAD);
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
      const g = await plantAhead(owner, `${SLUG}-rum`, RUM);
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

    await check('(mg-ae) the undo of a plain step that sets lessons aside says where each stood, its room and its lock, and waits for the lock it holds: a lock a colleague has set since is refused (g553)', async () => {
      await putBack();
      // A3 stands locked (the school's own), A1 and C1 are free; all three are set aside by a plain step.
      await owner.query(`UPDATE "MasterLessons" SET "isLocked" = true WHERE id = $1`, [a3]);
      const before = await state();
      const parkAll = [a1, a3, c1].map((lessonId) => ({ lessonId, patch: { isParked: true } }));
      const done = await mass.edit({ items: parkAll } as never, a.caller);
      assert.equal(done.going, 3);
      assert.deepEqual(await Promise.all([a1, a3, c1].map(async (lessonId) => (await stored(lessonId)).isParked)), [true, true, true]);
      for (const step of done.undo) assert.ok(['dayOfWeek', 'startTime', 'roomId', 'isLocked', 'isParked'].every((field) => field in step.patch), JSON.stringify(step));
      const back = await mass.edit({ items: done.undo } as never, a.caller);
      assert.equal(back.going, 3, JSON.stringify(back.lessons));
      assert.deepEqual(await state(), before, 'the lessons are as they stood, the lock of none of them changed');
      // A lock a colleague sets on a lesson while it stands on the tray is not taken off by the undo: the lesson is refused as changed, and nothing is written.
      const again = await mass.edit({ items: parkAll } as never, a.caller);
      await owner.query(`UPDATE "MasterLessons" SET "isLocked" = true WHERE id = $1`, [a1]);
      const refused = await refusal(mass.edit({ items: again.undo } as never, a.caller));
      assert.equal(refused.code, 'MASS_EDIT_HAS_CLASHES');
      assert.deepEqual(await Promise.all([a1, a3, c1].map(async (lessonId) => (await stored(lessonId)).isParked)), [true, true, true], 'nothing was written');
      await putBack();
    });

    await check('(mg-af) KEEP leaves what clashes where it stands: a lesson that waits for the place of one that stays clashes too, nothing is booked twice, and the same lessons without a clash go whole from the worst order (g553)', async () => {
      const k = await plantAhead(owner, `${SLUG}-kedja`, RUM);
      const [ka, kb, kc] = ['A', 'B', 'C'].map((key) => k.lessonId.get(key)!) as [string, string, string];
      const [r2, r3, r4] = ['R2', 'R3', 'R4'].map((key) => k.roomId.get(key)!) as [string, string, string];
      const kt1 = k.teacherId.get('T1')!;
      const rooms = async () => (await owner.query<{ id: string; roomId: string | null; isParked: boolean }>(`SELECT id, "roomId", "isParked" FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`, [k.school])).rows;
      const before = await rooms();
      // A takes B's room, B takes C's room, and C asks for T1, who teaches A at that hour: C stays, so B stays, so A stays. No lesson is written over another.
      const chain = [{ lessonId: ka, patch: { roomId: r2 } }, { lessonId: kb, patch: { roomId: r3 } }, { lessonId: kc, patch: { teacherId: kt1 } }];
      for (const given of [chain, [...chain].reverse()]) {
        const asked = await mass.edit({ items: given, onClash: 'KEEP', dryRun: true } as never, k.caller);
        assert.deepEqual({ going: asked.going, clashing: asked.clashing, parked: asked.parked }, { going: 0, clashing: 3, parked: 0 }, JSON.stringify(asked.lessons));
        const kept = await mass.edit({ items: given, onClash: 'KEEP', expectedClashing: [ka, kb, kc] } as never, k.caller);
        assert.deepEqual({ going: kept.going, clashing: kept.clashing, parked: kept.parked, versionId: kept.versionId }, { going: 0, clashing: 3, parked: 0, versionId: null });
        assert.deepEqual(await rooms(), before, 'nothing was written, and nothing was parked');
      }
      // C keeps R3 and goes to nothing: with C leaving R3 for R4 the same chain goes whole, from either end of the list.
      const free = [{ lessonId: ka, patch: { roomId: r2 } }, { lessonId: kb, patch: { roomId: r3 } }, { lessonId: kc, patch: { roomId: r4 } }];
      for (const given of [free, [...free].reverse()]) {
        const done = await mass.edit({ items: given, onClash: 'KEEP' } as never, k.caller);
        assert.deepEqual({ going: done.going, clashing: done.clashing }, { going: 3, clashing: 0 });
        const doubled = await owner.query(`SELECT "roomId" FROM "MasterLessons" WHERE "schoolId" = $1 AND "roomId" IS NOT NULL GROUP BY "roomId", "dayOfWeek", "startTime" HAVING count(*) > 1`, [k.school]);
        assert.equal(doubled.rowCount, 0, 'no room is booked twice');
        await mass.edit({ items: done.undo } as never, k.caller);
        assert.deepEqual(await rooms(), before);
      }
      // One of them clashes for a reason of its own, and the two that wait for its place stay with it, while the one that does not wait goes.
      const some = [{ lessonId: ka, patch: { roomId: r2 } }, { lessonId: kb, patch: { roomId: r3 } }, { lessonId: kc, patch: { teacherId: kt1 } }];
      const partial = await mass.edit({ items: some.slice(0, 2).concat([{ lessonId: kc, patch: { roomId: r4 } }]), onClash: 'KEEP' } as never, k.caller);
      assert.equal(partial.going, 3);
      await mass.edit({ items: partial.undo } as never, k.caller);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-kedja`]);
    });

    await check('(mg-ag) the write is held to the answer: in 150 random worlds a lesson is never set aside that the question did not say clashed, and a changed answer is a 409 that leaves the table as it was (g553)', async () => {
      const SLUMP: World = {
        classes: [{ key: '7A', grade: 7 }, { key: '7B', grade: 7 }, { key: '8A', grade: 8 }, { key: '8B', grade: 8 }],
        teachers: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'],
        rooms: ['R1', 'R2', 'R3', 'R4', 'R5', 'R6'],
        subjects: ['Matematik'],
        lessons: ['7A', '7B', '8A', '8B'].flatMap((cls, c) =>
          [0, 1, 2].map((h) => ({ key: `${cls}${h}`, class: cls, subject: 'Matematik', teacher: `T${((c + h) % 6) + 1}`, room: `R${((c + 2 * h) % 6) + 1}`, day: 2, start: `${String(8 + h).padStart(2, '0')}:00`, minutes: 60 })),
        ),
        unavailable: [],
        frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
        meals: [],
      };
      const w = await plantAhead(owner, `${SLUG}-slump`, SLUMP);
      const keys = [...w.lessonId.keys()];
      const idOf = (key: string) => w.lessonId.get(key)!;
      const teachers = [...w.teacherId.values()];
      const roomIds = [...w.roomId.values()];
      const table = async () => (await owner.query(`SELECT id, "dayOfWeek", to_char("startTime", 'HH24:MI') AS start, "roomId", "teacherId", "isLocked", "isParked" FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`, [w.school])).rows;
      const versions = async () => Number((await owner.query<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "schoolId" = $1`, [w.school])).rows[0]!.n);
      const doubles = async (): Promise<string[]> =>
        (
          await owner.query<{ what: string }>(
            `SELECT 'room ' || "roomId" || ' ' || "dayOfWeek" || ' ' || "startTime" AS what FROM "MasterLessons" WHERE "schoolId" = $1 AND "isParked" = false AND "roomId" IS NOT NULL GROUP BY "roomId", "dayOfWeek", "startTime" HAVING count(*) > 1
             UNION ALL
             SELECT 'teacher ' || "teacherId" || ' ' || "dayOfWeek" || ' ' || "startTime" FROM "MasterLessons" WHERE "schoolId" = $1 AND "isParked" = false AND "teacherId" IS NOT NULL GROUP BY "teacherId", "dayOfWeek", "startTime" HAVING count(*) > 1`,
            [w.school],
          )
        ).rows.map((row) => row.what);
      const reset = async () => {
        // In one transaction: the rule of D1 is judged at commit, and the lessons put back one at a time pass through places that clash.
        await owner.query('BEGIN');
        try {
          for (const row of baseline) await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = $2, "startTime" = $3::time, "endTime" = ($3::time + interval '1 hour')::time, "roomId" = $4, "teacherId" = $5, "isLocked" = $6, "isParked" = $7 WHERE id = $1`, [row.id, row.dayOfWeek, row.start, row.roomId, row.teacherId, row.isLocked, row.isParked]);
          await owner.query('COMMIT');
        } catch (error) {
          await owner.query('ROLLBACK');
          throw error;
        }
      };
      const baseline = await table();
      // A seeded generator: the same worlds every run, so that a failure can be run again.
      let seed = 553_001;
      const next = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
      const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
      const tally = { changed: 0, wrote: 0, parkedSome: 0, keptSome: 0, fewer: 0, moreLeft: 0 };
      for (let round = 0; round < 150; round += 1) {
        await reset();
        const marked = [...keys].sort(() => next() - 0.5).slice(0, 3 + Math.floor(next() * 5));
        const items = marked.map((key) => ({ lessonId: idOf(key), patch: next() < 0.5 ? { teacherId: pick(teachers) } : { roomId: pick(roomIds) } }));
        const onClash = next() < 0.5 ? ('PARK' as const) : ('KEEP' as const);
        const question = await mass.edit({ items, dryRun: true, onClash } as never, w.caller);
        const asked = question.lessons.filter((lesson) => lesson.status !== 'APPLIED').map((lesson) => lesson.lessonId);
        // A colleague changes one or two lessons (the room or the teacher, or the hour) between the question and the write.
        const changes = next() < 0.75 ? 1 + Math.floor(next() * 2) : 0;
        // The colleague's change is the premise: made past the judge, by the owner, with the rule of D1 (a teacher, a room and a class held once at a time, 20270331090000) off while it is
        // made (it may double a room or a teacher, as data from before the rule may), and on again when the write under test is asked.
        await withoutTheBookingRule((statement) => owner.query(statement), async () => {
          for (let step = 0; step < changes; step += 1) {
            const key = pick(keys);
            if (next() < 0.5) await owner.query(`UPDATE "MasterLessons" SET "roomId" = $2 WHERE id = $1`, [idOf(key), pick(roomIds)]);
            else await owner.query(`UPDATE "MasterLessons" SET "teacherId" = $2 WHERE id = $1`, [idOf(key), pick(teachers)]);
          }
        });
        const before = await table();
        const versionsBefore = await versions();
        const doublesBefore = await doubles();
        const outcome = await mass.edit({ items, onClash, expectedClashing: asked } as never, w.caller).then(
          (result) => ({ result, error: null as unknown }),
          (error: unknown) => ({ result: null, error }),
        );
        if (outcome.error) {
          const code = (outcome.error as { getResponse?: () => { code?: string } }).getResponse?.()?.code;
          assert.equal(code, 'MASS_EDIT_ANSWER_CHANGED', `round ${round}: ${String(outcome.error)}`);
          assert.deepEqual(await table(), before, `round ${round}: a write whose answer changed leaves the table as it was`);
          assert.equal(await versions(), versionsBefore, `round ${round}: and keeps no version`);
          tally.changed += 1;
          continue;
        }
        const result = outcome.result!;
        tally.wrote += 1;
        const parked = result.lessons.filter((lesson) => lesson.status === 'PARKED').map((lesson) => lesson.lessonId);
        for (const lessonId of parked) assert.ok(asked.includes(lessonId), `round ${round}: ${lessonId} was set aside and the question did not say it clashes`);
        if (onClash === 'KEEP') assert.equal(parked.length, 0, `round ${round}: KEEP sets nobody aside`);
        for (const lesson of result.lessons) if (lesson.status === 'REFUSED') assert.ok(asked.includes(lesson.lessonId), `round ${round}: ${lesson.lessonId} clashes and the question did not say so`);
        for (const lessonId of result.noLongerClashing ?? []) assert.ok(asked.includes(lessonId) && result.lessons.some((lesson) => lesson.lessonId === lessonId && lesson.status === 'APPLIED'), `round ${round}: noLongerClashing names a lesson that went`);
        assert.equal(result.parked, parked.length);
        if (parked.length > 0) tally.parkedSome += 1;
        if (onClash === 'KEEP' && result.clashing > 0) tally.keptSome += 1;
        if ((result.noLongerClashing ?? []).length > 0) tally.fewer += 1;
        if (result.clashing > 0 && asked.length > result.clashing) tally.moreLeft += 1;
        // The write books nobody twice (a room or a teacher at one time): what the colleague's own change (made past the judge, by the owner) has doubled is his, and stays as it is.
        const after = await doubles();
        for (const group of after) assert.ok(doublesBefore.includes(group), `round ${round}: the write booked ${group} twice`);
      }
      // The worlds are not vacuous: the question was answered wrongly often enough to be a 409, and the write went through, set aside, kept and was fewer than the question in some.
      assert.ok(tally.changed >= 5 && tally.wrote >= 20 && tally.parkedSome >= 3 && tally.keptSome >= 3 && tally.fewer >= 3, JSON.stringify(tally));
      console.log(`      (mg-ag) ${JSON.stringify(tally)}`);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-slump`]);
    });

    await check('(mg-ah) a whole card set aside lesson by lesson, and put back by Ångra: the card is back with its locks, whether they were on or not, and the dry run says the block is split before anything is written (g553)', async () => {
      for (const locked of [false, true]) {
        const k = await plantBlock(KORT, ['7A', '8B']);
        const kid = (key: string) => k.lessonId.get(key)!;
        await owner.query(`UPDATE "MasterLessons" SET "isLocked" = $2 WHERE id = ANY($1)`, [['S1', 'S2', 'S3', 'S4'].map(kid), locked]);
        const rows = async () => (await owner.query(`SELECT id, "isLocked", "isParked", "dayOfWeek", to_char("startTime", 'HH24:MI') AS start, "roomId", "teacherId" FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`, [k.school])).rows;
        const before = await rows();
        const park = ['S1', 'S2'].map((key) => ({ lessonId: kid(key), patch: { isParked: true } }));
        // The question: the block is split by setting its card aside, and each lesson of the card says so (the block's own sentence, as a move that splits it does).
        const asked = await mass.edit({ items: park, dryRun: true } as never, k.caller);
        assert.deepEqual(asked.lessons.map((lesson) => [lesson.lessonId, lesson.status, lesson.warnings?.map((warning) => warning.code)]), [[kid('S1'), 'APPLIED', ['BLOCK_SPLIT']], [kid('S2'), 'APPLIED', ['BLOCK_SPLIT']]], JSON.stringify(asked.lessons));
        assert.deepEqual(await rows(), before, 'a question writes nothing');
        const done = await mass.edit({ items: park } as never, k.caller);
        assert.equal(done.going, 2);
        assert.deepEqual((await rows()).filter((row) => row.isParked).map((row) => row.id).sort(), [kid('S1'), kid('S2')].sort());
        const back = await mass.edit({ items: done.undo } as never, k.caller);
        assert.equal(back.going, 2, JSON.stringify(back.lessons));
        assert.deepEqual(await rows(), before, `locked ${locked}: the card is back as it stood, each lesson with the lock it had`);
        assert.ok(back.lessons.every((lesson) => lesson.lockedByMove !== true), 'the undo locks nothing');
        await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-kort`]);
      }
    });

    await check('(mg-al) PARK is held to the lessons the question said it sets aside: a card the question said stays is not set aside lesson by lesson when a colleague has set one of its lessons aside since (g563)', async () => {
      // The card S1+S2 (Tuesday 08:00) is asked to Tuesday 10:00, where 7A has M and 8B has N: each lesson clashes with its class, and a card is never set aside, so the question says "0 are set aside".
      const world: World = {
        ...KORT,
        teachers: [...KORT.teachers, 'T4', 'T5'],
        rooms: [...KORT.rooms, 'R4', 'R5'],
        lessons: [...KORT.lessons, { key: 'M', class: '7A', subject: 'Matematik', teacher: 'T4', room: 'R4', day: 2, start: '10:00', minutes: 60 }, { key: 'N', class: '8B', subject: 'Matematik', teacher: 'T5', room: 'R5', day: 2, start: '10:00', minutes: 60 }],
      };
      const k = await plantBlock(world, ['7A', '8B']);
      const kid = (key: string) => k.lessonId.get(key)!;
      const rows = async () => (await owner.query(`SELECT id, "isParked", "isLocked", "dayOfWeek", to_char("startTime", 'HH24:MI') AS start, "roomId", "teacherId" FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`, [k.school])).rows;
      const items = ['S1', 'S2'].map((key) => ({ lessonId: kid(key), patch: { dayOfWeek: 2, startTime: '10:00', endTime: '11:00' } }));
      const question = await mass.edit({ items, onClash: 'PARK', dryRun: true } as never, k.caller);
      assert.deepEqual(question.lessons.map((lesson) => [lesson.status, lesson.card === true]), [['REFUSED', true], ['REFUSED', true]], 'the card clashes and is not set aside');
      const refusedIds = question.lessons.map((lesson) => lesson.lessonId);
      // A colleague sets S1 aside: S2 is no card any more, and a lesson alone that clashes is what PARK sets aside.
      await masters.update(kid('S1'), { isParked: true } as never, k.caller);
      const before = await rows();
      const error = await mass.edit({ items, onClash: 'PARK', expectedClashing: refusedIds, expectedParked: [] } as never, k.caller).then(() => null, (e: unknown) => e);
      const body = (error as { getResponse?: () => { code?: string; params?: Record<string, unknown> } } | null)?.getResponse?.();
      assert.equal(body?.code, 'MASS_EDIT_ANSWER_CHANGED', `S2 would be set aside and the question said the card stays: ${JSON.stringify(body)}`);
      assert.equal(body?.params?.['newClashing'], 1);
      assert.deepEqual(await rows(), before, 'nothing was written');
      // Said to be set aside, it is: the same request with the lesson in the list.
      const done = await mass.edit({ items, onClash: 'PARK', expectedClashing: refusedIds, expectedParked: [kid('S2')] } as never, k.caller);
      assert.equal(done.parked, 1);
      assert.equal((await rows()).find((row) => row.id === kid('S2'))!.isParked, true);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-kort`]);
    });

    await check('(mg-ai) a request that changes the lock alone takes its cap of lessons in ONE transaction within the statements the cap was measured at, in a school with a lunch rule and generated lessons, and a lesson with an exemption counts two (g553, g563)', async () => {
      const classes = ['7A', '7B', '7C', '8A', '8B'];
      const wide: World['lessons'] = [];
      for (const [c, cls] of classes.entries()) for (let day = 1; day <= 5; day += 1) for (let h = 0; h < 5; h += 1) wide.push({ key: `L${wide.length}`, class: cls, subject: 'Ma', teacher: `T${((c + h) % 6) + 1}`, room: `R${((c + day + h) % 5) + 1}`, day, start: `${String(8 + h).padStart(2, '0')}:00`, minutes: 50 });
      // After the frame (08:00-15:00), so that each stands against the ramtid: the exemption the school gave them is what the unlock ends.
      const late: World['lessons'] = [];
      // One lesson to each class, day and hour (the class, its teacher and its room are the same number), so that nothing stands against anything but the frame.
      for (let i = 0; i < 42; i += 1) late.push({ key: `E${i}`, class: classes[Math.floor(i / 5) % 5]!, subject: 'Ma', teacher: `T${(Math.floor(i / 5) % 5) + 1}`, room: `R${(Math.floor(i / 5) % 5) + 1}`, day: (i % 5) + 1, start: `${String(15 + Math.floor(i / 25)).padStart(2, '0')}:30`, minutes: 50 });
      const base: World = { classes: classes.map((key) => ({ key, grade: key.startsWith('7') ? 7 : 8 })), teachers: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'], rooms: ['R1', 'R2', 'R3', 'R4', 'R5'], subjects: ['Ma'], lessons: wide, unavailable: [], frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }], meals: [] };
      const w = await plantAhead(owner, `${SLUG}-las`, base);
      // Generera laid them and nobody has taken them over, and the school has a lunch rule whose window (11:00-14:00) the lessons of 11:00 and 12:00 stand in and leave the break after them: a lock is a lesson the engine counts from now on, and the class's break is asked of it (#557), which a lock did not cost before.
      await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = true WHERE "schoolId" = $1`, [w.school]);
      await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, '11:00', '14:00', 30, now())`, [w.school]);
      const ids = [...w.lessonId.values()];
      const locks = (list: string[], isLocked = true) => list.map((lessonId) => ({ lessonId, patch: { isLocked, propagate: false } }));
      const versions = async (school: string) => Number((await owner.query<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "schoolId" = $1`, [school])).rows[0]!.n);
      // 13.5 s at 20 ms to the database with 1.8 s for the computing, of the 15 s the request may hold the year (mass-edit.dto.ts): 25 plain lessons are about 570 statements with the judge asked of each lock (a lunch rule, generated lessons), and 12 with an exemption about 400.
      const BUDGET = MASS_EDIT_STATEMENT_BUDGET;
      const UNITS = MASS_EDIT_MAX_LOCK_UNITS;
      const EXEMPT = Math.floor(UNITS / 2);
      // The cap's lessons, one request, one version: the statements are what the cap says, and the undo (14 each) is no more.
      let done!: Awaited<ReturnType<typeof mass.edit>>;
      const sentForward = await statementsDuring(async () => { done = await mass.edit({ items: locks(ids.slice(0, UNITS)) } as never, w.caller); });
      assert.equal(done.going, UNITS);
      assert.equal(await versions(w.school), 1, 'one version for the whole request: it is never divided');
      assert.ok(sentForward <= BUDGET, `${UNITS} locks sent ${sentForward} statements, over ${BUDGET}`);
      const sentBack = await statementsDuring(async () => { assert.equal((await mass.edit({ items: done.undo } as never, w.caller)).going, UNITS); });
      console.log(`      (mg-ai) so far: ${sentForward} (${UNITS} locks), ${sentBack} (undo)`);
      assert.ok(sentBack <= BUDGET, `the undo of ${UNITS} locks sent ${sentBack} statements, over ${BUDGET}`);
      // One lesson more is a 400 in Swedish, before the lock of the year and the version.
      const over = await mass.edit({ items: locks(ids.slice(0, UNITS + 1)) } as never, w.caller).then(() => null, (error: unknown) => error);
      assert.ok(over instanceof BadRequestException, String(over));
      assert.equal(await versions(w.school), 2, 'the 400 kept no version (the two are the lock and its undo)');
      // Not the lock alone: 21 are a 400 as 21 moved lessons always were (the cap of a room is 19).
      const moves = ids.slice(0, 21).map((lessonId) => ({ lessonId, patch: { roomId: null } }));
      assert.ok((await mass.edit({ items: moves } as never, w.caller).then(() => null, (error: unknown) => error)) instanceof BadRequestException);
      // A lesson with an exemption counts two: 12 of them are 24 of the 25 units, and the undo of their unlock (which says the exemption again, and asks the judge) fits the same statements.
      const e = await plantAhead(owner, `${SLUG}-las-sen`, { ...base, lessons: late });
      await owner.query(`UPDATE "MasterLessons" SET "isLocked" = true, "exemptFrom" = ARRAY['FRAME'] WHERE "schoolId" = $1`, [e.school]);
      const eids = [...e.lessonId.values()];
      let unlocked!: Awaited<ReturnType<typeof mass.edit>>;
      const sentUnlock = await statementsDuring(async () => { unlocked = await mass.edit({ items: locks(eids.slice(0, EXEMPT), false) } as never, e.caller); });
      assert.equal(unlocked.going, EXEMPT);
      assert.ok(sentUnlock <= BUDGET, `${EXEMPT} unlocks sent ${sentUnlock} statements, over ${BUDGET}`);
      assert.ok(unlocked.lessons.every((lesson) => lesson.warnings?.some((warning) => warning.code === 'EXEMPTION_ENDED')), 'the unlock says it ended the exemption, lesson by lesson');
      const sentRestore = await statementsDuring(async () => { assert.equal((await mass.edit({ items: unlocked.undo } as never, e.caller)).going, EXEMPT); });
      console.log(`      (mg-ai) ${sentUnlock} (${EXEMPT} unlocks of exemptions), ${sentRestore} (their undo)`);
      assert.ok(sentRestore <= BUDGET, `the undo of ${EXEMPT} unlocks (the exemption said again) sent ${sentRestore} statements, over ${BUDGET}`);
      assert.equal((await owner.query(`SELECT 1 FROM "MasterLessons" WHERE "schoolId" = $1 AND "isLocked" = true AND "exemptFrom" = ARRAY['FRAME']`, [e.school])).rowCount, 42, 'the exemptions are back with the locks');
      const tooMany = await mass.edit({ items: locks(eids.slice(0, EXEMPT + 1), false) } as never, e.caller).then(() => null, (error: unknown) => error);
      assert.ok(tooMany instanceof BadRequestException && tooMany.message.includes(`${EXEMPT + 1} lektioner räknas som ${2 * (EXEMPT + 1)}`), String(tooMany));
      console.log(`      (mg-ai) statements: ${sentForward} (${UNITS} locks), ${sentBack} (undo), ${sentUnlock} (${EXEMPT} unlocks of exemptions), ${sentRestore} (their undo), budget ${BUDGET}`);
      await owner.query(`DELETE FROM "Schools" WHERE slug IN ($1, $2)`, [`${SLUG}-las`, `${SLUG}-las-sen`]);
    });

    await check('(mg-aj) a request of each kind at its cap, with a published year (43 rows for each lesson): the question, the write and the undo fit the statement budget, and one lesson more is a 400 (E5a, after g551)', async () => {
      const classes = ['7A', '7B', '7C', '8A', '8B'];
      const spare = Array.from({ length: 24 }, (_, index) => index + 1);
      const lessons: World['lessons'] = [];
      // One lesson at 08:00 for each class and day, every one weekly: a published year is one calendar lesson for each week.
      for (const [c, cls] of classes.entries()) for (let day = 1; day <= 5; day += 1) lessons.push({ key: `L${lessons.length}`, class: cls, subject: 'Ma', teacher: `T${c + 1}`, room: `R${c + 1}`, day, start: '08:00', minutes: 50 });
      const world: World = {
        classes: classes.map((key) => ({ key, grade: key.startsWith('7') ? 7 : 8 })),
        teachers: [...classes.map((_, c) => `T${c + 1}`), ...spare.map((i) => `Z${i}`)],
        rooms: [...classes.map((_, c) => `R${c + 1}`), ...spare.map((i) => `X${i}`)],
        subjects: ['Ma'],
        lessons,
        unavailable: [],
        frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
        meals: [],
      };
      const w = await plantAhead(owner, `${SLUG}-publicerad`, world);
      await new CalendarService(api).publish({ academicYearId: w.year, fromDate: ahead('2026-08-17'), toDate: ahead('2027-06-11') } as never, w.caller);
      const published = Number((await owner.query<{ n: string }>(`SELECT count(*) AS n FROM "CalendarLessons" WHERE "schoolId" = $1`, [w.school])).rows[0]!.n);
      assert.equal(published / 25, 43, 'a published year: 43 calendar lessons for each lesson');
      const ids = [...w.lessonId.values()];
      const patches: Record<keyof typeof MASS_EDIT_CAPS, (index: number) => object> = {
        shift: () => ({ startTime: '13:00', endTime: '13:50' }),
        room: (index) => ({ roomId: w.roomId.get(`X${index + 1}`)! }),
        teacher: (index) => ({ teacherId: w.teacherId.get(`Z${index + 1}`)! }),
        park: () => ({ isParked: true }),
      };
      const counted: string[] = [];
      for (const kind of Object.keys(MASS_EDIT_CAPS) as Array<keyof typeof MASS_EDIT_CAPS>) {
        const cap = MASS_EDIT_CAPS[kind];
        const items = ids.slice(0, cap).map((lessonId, index) => ({ lessonId, patch: patches[kind](index) }));
        let done!: Awaited<ReturnType<typeof mass.edit>>;
        const asked = await statementsDuring(async () => void (await mass.edit({ items, dryRun: true } as never, w.caller)));
        const wrote = await statementsDuring(async () => { done = await mass.edit({ items } as never, w.caller); });
        const undone = await statementsDuring(async () => { assert.equal((await mass.edit({ items: done.undo } as never, w.caller)).going, cap); });
        assert.equal(done.going, cap, kind);
        for (const [what, sent] of [['the question', asked], ['the write', wrote], ['the undo', undone]] as const) assert.ok(sent <= MASS_EDIT_STATEMENT_BUDGET, `${kind} at its cap of ${cap}: ${what} sent ${sent} statements, over ${MASS_EDIT_STATEMENT_BUDGET}`);
        counted.push(`${kind} ${cap}: ${asked}/${wrote}/${undone}`);
        const over = await mass.edit({ items: ids.slice(0, cap + 1).map((lessonId, index) => ({ lessonId, patch: patches[kind](index) })) } as never, w.caller).then(() => null, (error: unknown) => error);
        assert.ok(over instanceof BadRequestException, `${kind}: one more than ${cap} is a 400: ${String(over)}`);
      }
      console.log(`      (mg-aj) statements, the question / the write / the undo, budget ${MASS_EDIT_STATEMENT_BUDGET}: ${counted.join('; ')}`);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-publicerad`]);
    });

    await check('(mg-ak) a lesson that stands on the tray and is asked to be put back where it clashes is not set aside again by PARK, and its undo does not lift it off the tray (g563)', async () => {
      const k = await plantAhead(owner, `${SLUG}-bricka`, WORLD);
      const kid = (key: string) => k.lessonId.get(key)!;
      // C1 stands on the tray (it remembers Wednesday 08:00); the request puts it back on Tuesday 08:00, where its class has B1: it clashes there. A3 goes to another room.
      await owner.query(`UPDATE "MasterLessons" SET "isParked" = true WHERE id = $1`, [kid('C1')]);
      const rows = async () => (await owner.query(`SELECT id, "isParked", "isLocked", "dayOfWeek", to_char("startTime", 'HH24:MI') AS start, "roomId", "teacherId" FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`, [k.school])).rows;
      const before = await rows();
      const items = [{ lessonId: kid('C1'), patch: { isParked: false, dayOfWeek: 2, startTime: '08:00', endTime: '09:00' } }, { lessonId: kid('A3'), patch: { roomId: k.roomId.get('R3')! } }];
      const done = await mass.edit({ items, onClash: 'PARK' } as never, k.caller);
      assert.deepEqual([done.going, done.clashing, done.parked], [1, 1, 0], JSON.stringify(done.lessons));
      assert.deepEqual(done.lessons.map((lesson) => [lesson.lessonId, lesson.status]), [[kid('C1'), 'REFUSED'], [kid('A3'), 'APPLIED']]);
      assert.equal((await rows()).find((row) => row.id === kid('C1'))!.isParked, true, 'C1 stands on the tray as it did');
      const back = await mass.edit({ items: done.undo } as never, k.caller);
      assert.equal(back.going, 1);
      assert.deepEqual(await rows(), before, 'after the undo every lesson is as it was: C1 is still on the tray');
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-bricka`]);
    });

    await check('(mg-del) Ta bort of many: one transaction, one version and the published lessons gone; the Ångra puts the lessons back from that version under their own ids with every column, or not at all; in Utkast the published lessons are theirs again (g683 F2, g683b F1-F3)', async () => {
      const k = await plantAhead(owner, `${SLUG}-bort`, WORLD);
      const kid = (key: string) => k.lessonId.get(key)!;
      const count = async (table: string, where = '', params: unknown[] = []) => Number((await owner.query<{ n: string }>(`SELECT count(*) AS n FROM "${table}" WHERE "schoolId" = $1 ${where}`, [k.school, ...params])).rows[0]!.n);
      await new CalendarService(api).publish({ academicYearId: k.year, fromDate: ahead('2026-12-01'), toDate: ahead('2027-01-31') } as never, k.caller);
      // What a lesson of its own could not say: made by Generera, set aside on the tray, an exemption on purpose, an extra class, and a half cut from one that is removed.
      await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = true, "fromPlacement" = true, "isLocked" = true WHERE id = $1`, [kid('B1')]);
      await owner.query(`UPDATE "MasterLessons" SET "isParked" = true WHERE id = $1`, [kid('B2')]);
      await owner.query(`UPDATE "MasterLessons" SET "isLocked" = true, "exemptFrom" = ARRAY['FRAME'] WHERE id = $1`, [kid('A3')]);
      await owner.query(`INSERT INTO "MasterLessonGroups" ("schoolId", "masterLessonId", "studentGroupId") VALUES ($1, $2, $3)`, [k.school, kid('C1'), k.classId.get('7A')]);
      await owner.query(`UPDATE "MasterLessons" SET "splitOfId" = $2 WHERE id = $1`, [kid('A2'), kid('A1')]);
      const ids = [kid('A1'), kid('A3'), kid('B1'), kid('B2'), kid('C1')];
      const before = await wholeRows(k.school);
      const [calendar, versions, deletions] = [await count('CalendarLessons'), await count('ScheduleVersions'), await count('ScheduleChangeLogs', `AND action = 'DELETE'`)];

      const done = await mass.removeMany({ lessonIds: ids } as never, k.caller);
      assert.equal(done.deleted, 5);
      assert.ok(done.removedCalendarLessons > 0, 'the published lessons that had not begun went with their masters');
      assert.equal(await count('MasterLessons'), before.length - 5);
      assert.equal(await count('CalendarLessons'), calendar - done.removedCalendarLessons);
      assert.equal(await count('ScheduleVersions'), versions + 1, 'one safety version for the whole removal');
      assert.equal(await count('ScheduleChangeLogs', `AND action = 'DELETE'`), deletions + 5);

      const back = await mass.createMany({ versionId: done.versionId, lessonIds: ids } as never, k.caller);
      assert.deepEqual(back.lessonIds, ids, 'under their own ids');
      assert.deepEqual(await wholeRows(k.school), before, 'every column as it was, the half its band again');
      assert.equal(await count('CalendarLessons'), calendar - done.removedCalendarLessons, 'in Direkt the published lessons come back when the calendar is next published');
      const again = await refusal(mass.createMany({ versionId: done.versionId, lessonIds: ids } as never, k.caller));
      assert.deepEqual([again.status, again.code], [409, 'RESTORE_ALREADY_BACK']);

      // Removed again: the older version is not the latest for them any more.
      const pair = [kid('A1'), kid('B1')];
      const second = await mass.removeMany({ lessonIds: pair } as never, k.caller);
      const outdated = await refusal(mass.createMany({ versionId: done.versionId, lessonIds: pair } as never, k.caller));
      assert.deepEqual([outdated.status, outdated.code], [409, 'RESTORE_VERSION_OUTDATED']);
      // A lesson takes A1's place meanwhile: D1 refuses at COMMIT, and nothing is put back.
      const a1 = before.find((row) => row['id'] === kid('A1'))!;
      const taker = await masters.create({ academicYearId: k.year, subjectId: a1['subjectId'], studentGroupId: a1['studentGroupId'], teacherId: k.teacherId.get('T3'), roomId: k.roomId.get('R3'), dayOfWeek: a1['dayOfWeek'], startTime: '08:00', endTime: '09:00' } as never, k.caller);
      const taken = await refusal(mass.createMany({ versionId: second.versionId, lessonIds: pair } as never, k.caller));
      assert.deepEqual([taken.status, taken.code], [409, 'RESTORE_SLOT_TAKEN']);
      assert.equal(await count('MasterLessons', 'AND id = ANY($2)', [pair]), 0, 'nothing of the refused request stands');
      await masters.remove(taker.id, k.caller);
      await mass.createMany({ versionId: second.versionId, lessonIds: pair } as never, k.caller);
      assert.equal(await count('MasterLessons'), before.length);

      // Only the lessons named come back: the version holds A2 too, and a lesson the school has changed since is not written over by it. A2 is a half of A1: it comes back with its band.
      const halves = await mass.removeMany({ lessonIds: [kid('A1'), kid('A2')] } as never, k.caller);
      await masters.update(kid('A3'), { roomId: k.roomId.get('R3') } as never, k.caller);
      await mass.createMany({ versionId: halves.versionId, lessonIds: [kid('A1')] } as never, k.caller);
      assert.equal(await count('MasterLessons', 'AND id = $2', [kid('A2')]), 0, 'A2 was not named');
      assert.equal(await count('MasterLessons', 'AND id = $2 AND "roomId" = $3', [kid('A3'), k.roomId.get('R3')]), 1, 'A3 stands as the colleague left it');
      await mass.createMany({ versionId: halves.versionId, lessonIds: [kid('A2')] } as never, k.caller);
      assert.equal(await count('MasterLessons', 'AND id = $2 AND "splitOfId" = $3', [kid('A2'), kid('A1')]), 1, 'the half comes back with its band');
      await masters.update(kid('A3'), { roomId: k.roomId.get('R1') } as never, k.caller);

      // A version that is not the one the removal saved: a version saved before it does not name the lesson (B2 is in no band), and another school's version is not found at all.
      const manual = await new ScheduleVersionsService(api, notifications as never).create(k.year, 'manuell', k.caller);
      const removedB2 = await mass.removeMany({ lessonIds: [kid('B2')] } as never, k.caller);
      const stray = await refusal(mass.createMany({ versionId: manual.id, lessonIds: [kid('B2')] } as never, k.caller));
      assert.deepEqual([stray.status, stray.code], [409, 'RESTORE_VERSION_OUTDATED']);
      const other = await plantAhead(owner, `${SLUG}-bort2`, WORLD);
      const foreign = await refusal(mass.createMany({ versionId: removedB2.versionId, lessonIds: [kid('B2')] } as never, other.caller));
      assert.equal(foreign.status, 404, 'another school does not see the version');
      await mass.createMany({ versionId: removedB2.versionId, lessonIds: [kid('B2')] } as never, k.caller);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-bort2`]);
      assert.equal(await count('MasterLessons'), before.length);

      // A lesson a colleague has taken away: a 404 with a code and the id, and no version.
      await masters.remove(kid('C1'), k.caller);
      const kept = await count('ScheduleVersions');
      const gone = await refusal(mass.removeMany({ lessonIds: [kid('C1'), kid('A1')] } as never, k.caller));
      assert.deepEqual([gone.status, gone.code], [404, 'MASS_EDIT_LESSON_GONE']);
      assert.equal(await count('ScheduleVersions'), kept);

      // Direkt, a day a school has cancelled (g683c F1): the removal leaves the row without a lesson, the Ångra knits it to the lesson again, and the next publication lays
      // no second lesson on that day.
      await new CalendarService(api).publish({ academicYearId: k.year, fromDate: ahead('2026-12-01'), toDate: ahead('2027-01-31') } as never, k.caller);
      const dayRows = async (calendarLessonId: string) =>
        (await owner.query<{ id: string; masterLessonId: string | null; status: string }>(
          `SELECT c.id, c."masterLessonId", c.status::text AS status FROM "CalendarLessons" c, "CalendarLessons" d
            WHERE d.id = $1 AND c."schoolId" = d."schoolId" AND c.date = d.date AND c."startsAt" = d."startsAt" AND c."studentGroupId" = d."studentGroupId" ORDER BY c.id`,
          [calendarLessonId],
        )).rows;
      const [cancelled] = (await owner.query<{ id: string }>(`SELECT id FROM "CalendarLessons" WHERE "masterLessonId" = $1 ORDER BY date LIMIT 1`, [kid('A1')])).rows;
      await owner.query(`UPDATE "CalendarLessons" SET status = 'CANCELLED' WHERE id = $1`, [cancelled!.id]);
      const direct = await mass.removeMany({ lessonIds: [kid('A1')] } as never, k.caller);
      assert.deepEqual((await dayRows(cancelled!.id)).map((row) => [row.id, row.masterLessonId, row.status]), [[cancelled!.id, null, 'CANCELLED']], 'the cancelled row stays, without a lesson');
      await mass.createMany({ versionId: direct.versionId, lessonIds: [kid('A1')] } as never, k.caller);
      assert.deepEqual((await dayRows(cancelled!.id)).map((row) => [row.id, row.masterLessonId]), [[cancelled!.id, kid('A1')]], 'knit to its lesson again');
      await new CalendarService(api).publish({ academicYearId: k.year, fromDate: ahead('2026-12-01'), toDate: ahead('2027-01-31') } as never, k.caller);
      assert.deepEqual((await dayRows(cancelled!.id)).map((row) => [row.id, row.status]), [[cancelled!.id, 'CANCELLED']], 'one row on that day, the cancelled one: no second lesson beside it');

      // Utkast: the published lessons stay and are recorded for the removed lessons, and the Ångra makes them theirs again.
      await new CalendarService(api).publish({ academicYearId: k.year, fromDate: ahead('2026-12-01'), toDate: ahead('2027-01-31') } as never, k.caller);
      const drafts = new DraftService(api, new CalendarService(api), new ScheduleVersionsService(api, notifications as never), realtime as never);
      await drafts.switchMode('DRAFT', k.caller);
      const rowsOf = async (lessonId: string) => count('CalendarLessons', 'AND "masterLessonId" = $2', [lessonId]);
      const published = await rowsOf(kid('A1'));
      assert.ok(published > 0, 'A1 has published lessons');
      const draft = await mass.removeMany({ lessonIds: [kid('A1')] } as never, k.caller);
      assert.equal(draft.removedCalendarLessons, 0, 'in Utkast nothing leaves the calendar');
      assert.equal(await rowsOf(kid('A1')), 0);
      assert.ok((await count('PublicationPendingRemovals', 'AND "masterLessonId" = $2', [kid('A1')])) > 0);
      await mass.createMany({ versionId: draft.versionId, lessonIds: [kid('A1')] } as never, k.caller);
      assert.equal(await rowsOf(kid('A1')), published, 'its published lessons are its own again');
      assert.equal(await count('PublicationPendingRemovals', 'AND "masterLessonId" = $2', [kid('A1')]), 0);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-bort`]);
    });

    await check('(mg-fr) Byt lärare from a week (E6-4): each lesson is cut there and the part from it changed, in one transaction; the published lessons from the week follow; the Ångra puts the teacher back and the two together; a lesson that cannot go is said and not cut', async () => {
      const k = await plantAhead(owner, `${SLUG}-fran`, WORLD);
      const kid = (key: string) => k.lessonId.get(key)!;
      await new CalendarService(api).publish({ academicYearId: k.year, fromDate: ahead('2026-08-17'), toDate: ahead('2027-06-11') } as never, k.caller);
      const from = ahead('2027-01-04');
      const before = await wholeRows(k.school);
      const lessonsOf = async () => Number((await owner.query<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "schoolId" = $1`, [k.school])).rows[0]!.n);
      const rowsOf = async (teacherId: string) =>
        Number((await owner.query<{ n: string }>(
          `SELECT count(*) AS n FROM "CalendarLessons" c JOIN "CalendarLessonTeachers" t ON t."calendarLessonId" = c.id WHERE c."schoolId" = $1 AND t."teacherId" = $2 AND c.date >= $3::date`,
          [k.school, teacherId, from],
        )).rows[0]!.n);
      const [lessons, t1Rows, t3Rows] = [await lessonsOf(), await rowsOf(k.teacherId.get('T1')!), await rowsOf(k.teacherId.get('T3')!)];
      // A1 (Tuesday 08:00) can go to T3; B2 (09:00) cannot go to T1, who has A2 then.
      const items = [
        { lessonId: kid('A1'), patch: { teacherId: k.teacherId.get('T3')! } },
        { lessonId: kid('B2'), patch: { teacherId: k.teacherId.get('T1')! } },
      ];
      const asked = await mass.edit({ items, from, dryRun: true } as never, k.caller);
      assert.deepEqual([asked.going, asked.clashing], [1, 1]);
      assert.deepEqual(await wholeRows(k.school), before, 'a question writes nothing, and cuts nothing');
      const done = await mass.edit({ items, from, onClash: 'KEEP' } as never, k.caller);
      assert.deepEqual([done.going, done.clashing], [1, 1]);
      assert.equal(await lessonsOf(), lessons + 1, 'A1 cut in two; B2, which cannot go, not cut');
      assert.equal(done.undo.length, 1);
      assert.equal((done.undo[0] as { mergeInto?: string }).mergeInto, kid('A1'));
      assert.ok((await rowsOf(k.teacherId.get('T3')!)) > t3Rows, 'the published lessons from the week have the new teacher');
      const back = await mass.edit({ items: done.undo } as never, k.caller);
      assert.deepEqual([back.going, back.clashing], [1, 0]);
      assert.equal(await lessonsOf(), lessons, 'the two are one lesson again');
      assert.deepEqual(await wholeRows(k.school), before, 'as it was, id and all');
      assert.equal(await rowsOf(k.teacherId.get('T1')!), t1Rows, 'and its published lessons its teacher again');
      assert.equal(await rowsOf(k.teacherId.get('T3')!), t3Rows);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-fran`]);
    });

    await check('(mg-fr-tak) a change of teacher from a week at its cap, with a published year, and its Ångra, fit the statement budget (E6-4)', async () => {
      const classes = ['7A', '7B', '7C', '8A', '8B'];
      const lessons: World['lessons'] = [];
      for (const [c, cls] of classes.entries()) for (let day = 1; day <= 5; day += 1) lessons.push({ key: `L${lessons.length}`, class: cls, subject: 'Ma', teacher: `T${c + 1}`, room: `R${c + 1}`, day, start: '08:00', minutes: 50 });
      const spare = Array.from({ length: MASS_EDIT_FROM_CAP }, (_, index) => `Z${index + 1}`);
      const w = await plantAhead(owner, `${SLUG}-fran-tak`, {
        classes: classes.map((key) => ({ key, grade: key.startsWith('7') ? 7 : 8 })),
        teachers: [...classes.map((_, c) => `T${c + 1}`), ...spare],
        rooms: classes.map((_, c) => `R${c + 1}`),
        subjects: ['Ma'],
        lessons,
        unavailable: [],
        frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
        meals: [],
      });
      await new CalendarService(api).publish({ academicYearId: w.year, fromDate: ahead('2026-08-17'), toDate: ahead('2027-06-11') } as never, w.caller);
      const items = [...w.lessonId.values()].slice(0, MASS_EDIT_FROM_CAP).map((lessonId, index) => ({ lessonId, patch: { teacherId: w.teacherId.get(`Z${index + 1}`)! } }));
      const from = ahead('2026-09-07');
      let done!: Awaited<ReturnType<typeof mass.edit>>;
      const asked = await statementsDuring(async () => void (await mass.edit({ items, from, dryRun: true } as never, w.caller)));
      const wrote = await statementsDuring(async () => { done = await mass.edit({ items, from } as never, w.caller); });
      const undone = await statementsDuring(async () => { assert.equal((await mass.edit({ items: done.undo } as never, w.caller)).going, MASS_EDIT_FROM_CAP); });
      assert.equal(done.going, MASS_EDIT_FROM_CAP);
      console.log(`      (mg-fr-tak) statements at ${MASS_EDIT_FROM_CAP}, the question / the write / the undo: ${asked}/${wrote}/${undone}, budget ${MASS_EDIT_STATEMENT_BUDGET}`);
      for (const [what, sent] of [['the question', asked], ['the write', wrote], ['the undo', undone]] as const) assert.ok(sent <= MASS_EDIT_STATEMENT_BUDGET, `${what} sent ${sent} statements, over ${MASS_EDIT_STATEMENT_BUDGET}`);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-fran-tak`]);
    });

    await check('(mg-fr-m) Byt lärare from a week over every kind of lesson, in Direkt and in Utkast: a half, a lock with an exemption, an extra class and named pupils, odd weeks, one that has the teacher, one that ended before the week go or are said; a lesson on the tray, a placed one and one that ended before are refused and not cut; the question says what the write does and the Ångra gives back every column, pupil and published lesson (g685)', async () => {
      for (const mode of ['DIRECT', 'DRAFT'] as const) {
        const slug = `${SLUG}-fr-m-${mode.toLowerCase()}`;
        const K = await plantAhead(owner, slug, {
          classes: [{ key: '7A', grade: 7 }, { key: '7B', grade: 7 }, { key: '8A', grade: 8 }],
          teachers: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'], rooms: Array.from({ length: 11 }, (_, index) => `R${index + 1}`), subjects: ['Ma'],
          pupils: [{ key: '7A:0', class: '7A' }, { key: '7A:1', class: '7A' }],
          lessons: [
            { key: 'N1', class: '7A', subject: 'Ma', teacher: 'T1', room: 'R1', day: 2, start: '08:00', minutes: 50 },
            { key: 'N2', class: '7B', subject: 'Ma', teacher: 'T1', room: 'R2', day: 2, start: '09:00', minutes: 50, startDate: ahead('2026-08-15'), endDate: ahead('2026-12-20') },
            { key: 'N2b', class: '7B', subject: 'Ma', teacher: 'T1', room: 'R2', day: 2, start: '10:00', minutes: 50, startDate: ahead('2027-01-04'), endDate: ahead('2027-06-11') },
            { key: 'N3', class: '8A', subject: 'Ma', teacher: 'T3', room: 'R3', day: 2, start: '15:30', minutes: 50 },
            { key: 'N4', class: '7A', subject: 'Ma', teacher: 'T4', room: 'R4', day: 3, start: '08:00', minutes: 50 },
            { key: 'N5', class: '7B', subject: 'Ma', teacher: 'T4', room: 'R5', day: 3, start: '09:00', minutes: 50 },
            { key: 'N6', class: '7A', subject: 'Ma', teacher: 'T5', room: 'R6', day: 3, start: '10:00', minutes: 50, extra: ['7B'], participants: ['7A:0', '7A:1'] },
            { key: 'N7', class: '8A', subject: 'Ma', teacher: 'T5', room: 'R7', day: 4, start: '08:00', minutes: 50, recurrence: 'ODD_WEEKS' },
            { key: 'N8', class: '8A', subject: 'Ma', teacher: 'T6', room: 'R8', day: 4, start: '09:00', minutes: 50 },
            { key: 'N9', class: '7A', subject: 'Ma', teacher: 'T2', coTeacher: 'T3', room: 'R9', day: 4, start: '10:00', minutes: 50 },
            { key: 'N10', class: '7B', subject: 'Ma', teacher: 'T2', room: 'R10', day: 5, start: '08:00', minutes: 50, startDate: ahead('2026-08-15'), endDate: ahead('2026-09-20') },
            { key: 'N11', class: '8A', subject: 'Ma', teacher: 'T2', room: 'R11', day: 5, start: '09:00', minutes: 50 },
          ],
          unavailable: [], frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }], meals: [],
        });
        const kid = (key: string) => K.lessonId.get(key)!;
        await new CalendarService(api).publish({ academicYearId: K.year, fromDate: ahead('2026-08-17'), toDate: ahead('2027-06-11') } as never, K.caller);
        await owner.query(`UPDATE "MasterLessons" SET "isLocked" = true, "exemptFrom" = ARRAY['FRAME'] WHERE id = $1`, [kid('N3')]);
        await owner.query(`UPDATE "MasterLessons" SET "isParked" = true WHERE id = $1`, [kid('N4')]);
        await owner.query(`UPDATE "MasterLessons" SET "fromPlacement" = true, "isGenerated" = true, "isLocked" = true WHERE id = $1`, [kid('N5')]);
        await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = true WHERE id = $1`, [kid('N1')]);
        if (mode === 'DRAFT') await new DraftService(api, new CalendarService(api), new ScheduleVersionsService(api, notifications as never), realtime as never).switchMode('DRAFT', K.caller);
        // Everything the lessons and their published lessons hold but the stamps: the masters, the pupils named on them, and each published lesson with its teachers.
        const everything = async () => ({
          masters: await wholeRows(K.school),
          pupils: (await owner.query(`SELECT "masterLessonId", array_agg("studentId" ORDER BY "studentId") AS s FROM "MasterLessonStudents" WHERE "schoolId" = $1 GROUP BY 1 ORDER BY 1`, [K.school])).rows,
          published: (await owner.query(
            `SELECT to_jsonb(c) - 'updatedAt' AS row, (SELECT coalesce(jsonb_agg(t."teacherId"::text || ':' || t.role::text ORDER BY t."teacherId"), '[]'::jsonb) FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c.id) AS teachers
               FROM "CalendarLessons" c WHERE c."schoolId" = $1 ORDER BY c.id`, [K.school])).rows,
        });
        const outsideTheirLesson = async () =>
          Number((await owner.query<{ n: string }>(
            `SELECT count(*) AS n FROM "CalendarLessons" c JOIN "MasterLessons" m ON m.id = c."masterLessonId"
              WHERE c."schoolId" = $1 AND ((m."startDate" IS NOT NULL AND c.date < m."startDate") OR (m."endDate" IS NOT NULL AND c.date > m."endDate"))`, [K.school])).rows[0]!.n);
        // N1 is the one lesson here that Generera owns and that goes (N5 is placed and refused).
        const takenOver = (state: Awaited<ReturnType<typeof everything>>) => ({ ...state, masters: state.masters.map((row) => (row['id'] === kid('N1') ? { ...row, isGenerated: false } : row)) });
        const from = ahead('2026-10-05');
        const T6 = K.teacherId.get('T6')!;
        const wholeAtFirst = await everything();
        const rounds = [
          { keys: ['N1', 'N2', 'N2b', 'N3', 'N4', 'N5'], statuses: ['APPLIED', 'APPLIED', 'APPLIED', 'APPLIED', 'REFUSED', 'REFUSED'], codes: [undefined, undefined, undefined, undefined, 'SPLIT_PARKED', 'LESSON_IS_PLACED'], cut: 3 },
          { keys: ['N6', 'N7', 'N8', 'N9', 'N10', 'N11'], statuses: ['APPLIED', 'APPLIED', 'APPLIED', 'APPLIED', 'REFUSED', 'APPLIED'], codes: [undefined, undefined, undefined, undefined, 'SPLIT_NOTHING_FROM', undefined], cut: 4 },
        ];
        for (const round of rounds) {
          const items = round.keys.map((key) => ({ lessonId: kid(key), patch: { teacherId: T6 } }));
          const before = await everything();
          const asked = await mass.edit({ items, from, dryRun: true } as never, K.caller);
          assert.deepEqual(await everything(), before, `${mode}: a question writes nothing, and cuts nothing`);
          const done = await mass.edit({ items, from, onClash: 'KEEP' } as never, K.caller);
          assert.deepEqual(done.lessons.map((lesson) => [lesson.status, lesson.code]), round.statuses.map((status, index) => [status, round.codes[index]]), `${mode}: ${round.keys.join(' ')}`);
          assert.deepEqual(asked.lessons.map((lesson) => [lesson.status, lesson.code]), done.lessons.map((lesson) => [lesson.status, lesson.code]), `${mode}: the question said what the write did`);
          const after = await everything();
          assert.equal(after.masters.length, before.masters.length + round.cut, `${mode}: ${round.cut} lessons were cut and the refused ones were not`);
          for (const lesson of done.lessons.filter((entry) => entry.status === 'REFUSED')) {
            assert.deepEqual(after.masters.find((row) => row['id'] === lesson.lessonId), before.masters.find((row) => row['id'] === lesson.lessonId), `${mode}: a refused lesson (${lesson.code}) is left whole`);
          }
          if (mode === 'DIRECT') assert.equal(await outsideTheirLesson(), 0, 'every published lesson hangs on a lesson that runs on its date');
          const back = await mass.edit({ items: done.undo } as never, K.caller);
          assert.equal(back.going, done.going);
          // But for the owner: a lesson that was cut or changed from a week is somebody's now (g684 F3).
          assert.deepEqual(await everything(), takenOver(before), `${mode}: the Ångra gives back every column, every pupil named and every published lesson`);
        }
        assert.deepEqual(await everything(), takenOver(wholeAtFirst));
        await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [slug]);
      }
    });

    await check('(mg-del-tak) a removal at its cap with a published year (43 rows for each lesson), and its Ångra, fit the statement budget (g683 F2)', async () => {
      const classes = ['7A', '7B', '7C', '8A', '8B'];
      const lessons: World['lessons'] = [];
      for (const [c, cls] of classes.entries()) for (let day = 1; day <= 5; day += 1) lessons.push({ key: `L${lessons.length}`, class: cls, subject: 'Ma', teacher: `T${c + 1}`, room: `R${c + 1}`, day, start: '08:00', minutes: 50 });
      const w = await plantAhead(owner, `${SLUG}-bort-tak`, {
        classes: classes.map((key) => ({ key, grade: key.startsWith('7') ? 7 : 8 })),
        teachers: classes.map((_, c) => `T${c + 1}`),
        rooms: classes.map((_, c) => `R${c + 1}`),
        subjects: ['Ma'],
        lessons,
        unavailable: [],
        frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
        meals: [],
      });
      await new CalendarService(api).publish({ academicYearId: w.year, fromDate: ahead('2026-08-17'), toDate: ahead('2027-06-11') } as never, w.caller);
      const ids = [...w.lessonId.values()].slice(0, MASS_DELETE_CAP);
      let removed!: Awaited<ReturnType<typeof mass.removeMany>>;
      const deleting = await statementsDuring(async () => { removed = await mass.removeMany({ lessonIds: ids } as never, w.caller); });
      const making = await statementsDuring(async () => { assert.equal((await mass.createMany({ versionId: removed.versionId, lessonIds: ids } as never, w.caller)).lessonIds.length, MASS_DELETE_CAP); });
      assert.equal(removed.removedCalendarLessons, MASS_DELETE_CAP * 43);
      console.log(`      (mg-del-tak) statements at ${MASS_DELETE_CAP}, the removal / the Ångra: ${deleting}/${making}, budget ${MASS_EDIT_STATEMENT_BUDGET}`);
      assert.ok(deleting <= MASS_EDIT_STATEMENT_BUDGET, `the removal sent ${deleting} statements`);
      assert.ok(making <= MASS_EDIT_STATEMENT_BUDGET, `the Ångra sent ${making} statements`);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-bort-tak`]);
    });

    await check('(mg-an) the same Ångra sent a second time writes nothing: no version, no line of the log, and the lessons as they were; and a lesson a colleague has taken away is a 404 with a code and the id (g563 L-1, L-4)', async () => {
      const k = await plantAhead(owner, `${SLUG}-tva`, WORLD);
      const kid = (key: string) => k.lessonId.get(key)!;
      const count = async (table: string) => Number((await owner.query<{ n: string }>(`SELECT count(*) AS n FROM "${table}" WHERE "schoolId" = $1`, [k.school])).rows[0]!.n);
      const done = await mass.edit({ items: [{ lessonId: kid('A3'), patch: { roomId: k.roomId.get('R3')! } }, { lessonId: kid('B1'), patch: { isLocked: true } }] } as never, k.caller);
      assert.equal(done.going, 2);
      const first = await mass.edit({ items: done.undo } as never, k.caller);
      assert.equal(first.going, 2);
      assert.ok(first.versionId !== null, 'the first undo is a write: it keeps a version');
      const versions = await count('ScheduleVersions');
      const log = await count('ScheduleChangeLogs');
      const rows = async () => (await owner.query(`SELECT id, "isLocked", "roomId", "dayOfWeek", "startTime" FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`, [k.school])).rows;
      const before = await rows();
      const second = await mass.edit({ items: done.undo } as never, k.caller);
      assert.deepEqual([second.going, second.clashing, second.versionId, second.undo.length], [2, 0, null, 0], JSON.stringify(second));
      assert.equal(await count('ScheduleVersions'), versions, 'the second undo kept no version');
      assert.equal(await count('ScheduleChangeLogs'), log, 'and wrote no line of the log');
      assert.deepEqual(await rows(), before, 'and changed no lesson');
      // A lesson a colleague has taken away: a 404 with a code and the id, and nothing written.
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [kid('A3')]);
      const gone = await mass.edit({ items: [{ lessonId: kid('A3'), patch: { isLocked: true } }, { lessonId: kid('B1'), patch: { isLocked: true } }] } as never, k.caller).then(() => null, (error: unknown) => error as { getStatus?: () => number; getResponse?: () => Record<string, unknown> });
      assert.equal(gone?.getStatus?.(), 404);
      assert.deepEqual([gone?.getResponse?.()['code'], (gone?.getResponse?.()['params'] as Record<string, unknown>)['lessonIds']], ['MASS_EDIT_LESSON_GONE', kid('A3')]);
      assert.equal(await count('ScheduleVersions'), versions, 'nothing was kept for it');
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-tva`]);
    });

    await check('(mg-ab) a card whose undo cannot take the lock off (a colleague has set a lesson of the block aside) is refused whole, and nobody is told of its lessons: a move that was rolled back is no notice (g545)', async () => {
      const k = await plantBlock(KORT, ['7A', '8B']);
      const kid = (key: string) => k.lessonId.get(key)!;
      await new CalendarService(api).publish({ academicYearId: k.year, fromDate: ahead('2026-12-01'), toDate: ahead('2027-01-31') } as never, k.caller);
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

    await check('(mg-ad) the undo of what PARK set aside, and of a request that set lessons aside itself, puts the whole row back: the lock too, which the hand edit sets by the move of a lesson lifted off the tray (g553; needs the restoresTheTray rule of #554)', async () => {
      const g = await plantAhead(owner, `${SLUG}-parkera`, {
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
    await check('(mg-am) a request of each kind at its cap in a school of four classes with a lunch rule, lessons the generator laid, guardians to tell and a year that lies ahead (all 43 rows of a lesson are rewritten): the question, the write and the undo fit the statement budget (g563, after #557)', async () => {
      const classes = ['7A', '7B', '8A', '8B'];
      const pupilsPerClass = 28;
      const spare = Array.from({ length: 40 }, (_, index) => index + 1);
      const lessons: World['lessons'] = [];
      for (const [c, cls] of classes.entries()) for (let day = 1; day <= 5; day += 1) for (let hour = 8; hour < 12; hour += 1) lessons.push({ key: `L${lessons.length}`, class: cls, subject: 'Ma', teacher: `T${c + 1}`, day, start: `${String(hour).padStart(2, '0')}:00`, minutes: 50 });
      const heavy = await plantAhead(owner, `${SLUG}-tung`, {
        classes: classes.map((key) => ({ key, grade: key.startsWith('7') ? 7 : 8 })),
        teachers: [...classes.map((_, c) => `T${c + 1}`), ...spare.map((i) => `Z${i}`)],
        rooms: spare.map((i) => `X${i}`),
        subjects: ['Ma'],
        lessons,
        unavailable: [],
        // Växlingstid (F1): the school the caps must hold in writes minutes between two lessons, which costs the judge its reads of them once a request (g681).
        frames: [{ grades: [7, 9], start: '08:00', end: '15:00', changeover: 5 }],
        meals: [],
        pupils: classes.flatMap((cls) => Array.from({ length: pupilsPerClass }, (_, index) => ({ key: `${cls}:${index}`, class: cls }))),
      });
      // One guardian for every fourth pupil: what a write has to find and tell.
      const guardians: string[] = [];
      for (let g = 0; g < classes.length * Math.ceil(pupilsPerClass / 4); g += 1) guardians.push((await owner.query<{ id: string }>(`INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES ($1, $2, 'g', 'g', 'GUARDIAN', gen_random_uuid(), true, now()) RETURNING id`, [heavy.school, `${SLUG}-tung-g${g}@example.invalid`])).rows[0]!.id);
      for (const [index, pupil] of [...heavy.pupilId.values()].entries()) await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [heavy.school, guardians[Math.floor(index / 4) % guardians.length], pupil]);
      await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = true, "isLocked" = false WHERE "schoolId" = $1`, [heavy.school]);
      await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt", "maxLessonsPerDayPerGroup") VALUES ($1, true, '10:30', '13:00', 30, now(), 16)`, [heavy.school]);
      await owner.query(`UPDATE "AcademicYears" SET "startDate" = $2, "endDate" = $3 WHERE id = $1`, [heavy.year, ahead('2027-08-14'), ahead('2028-06-10')]);
      await new CalendarService(api).publish({ academicYearId: heavy.year, fromDate: ahead('2027-08-16'), toDate: ahead('2028-06-09') } as never, heavy.caller);
      // The real notification service: the guardians a write finds and the notices it writes are statements, and the stub above leaves them out.
      const real = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as never);
      const heavyMasters = new MasterLessonsService(api, realtime as never, real);
      const heavyMass = new MassEditService(api, heavyMasters, new ScheduleVersionsService(api, real), new LessonSplitService(api, realtime as never, heavyMasters));
      const index = (key: string) => Number(key.slice(1));
      const hourOf = (key: string) => index(key) % 4;
      const dayOf = (key: string) => Math.floor((index(key) % 20) / 4);
      const classOf = (key: string) => Math.floor(index(key) / 20);
      const keys = [...heavy.lessonId.keys()].sort((a, b) => hourOf(a) - hourOf(b) || dayOf(a) - dayOf(b) || classOf(a) - classOf(b));
      const ids = keys.map((key) => heavy.lessonId.get(key)!);
      const patches: Record<'shift' | 'room' | 'teacher' | 'park' | 'lock', (position: number) => object> = {
        park: () => ({ isParked: true }),
        // What the page sends for a lock: nothing for the calendar to follow.
        lock: () => ({ isLocked: true, propagate: false }),
        shift: (position) => ({ startTime: `${String(12 + (hourOf(keys[position]!) % 3)).padStart(2, '0')}:00`, endTime: `${String(12 + (hourOf(keys[position]!) % 3)).padStart(2, '0')}:50` }),
        room: (position) => ({ roomId: heavy.roomId.get(`X${position + 1}`)! }),
        teacher: (position) => ({ teacherId: heavy.teacherId.get(`Z${position + 1}`)! }),
      };
      const counted: string[] = [];
      for (const kind of ['shift', 'room', 'teacher', 'park', 'lock'] as const) {
        const cap = kind === 'lock' ? MASS_EDIT_MAX_LOCK_UNITS : MASS_EDIT_CAPS[kind];
        const items = ids.slice(0, cap).map((lessonId, position) => ({ lessonId, patch: patches[kind](position) }));
        let done!: Awaited<ReturnType<typeof heavyMass.edit>>;
        const asked = await statementsDuring(async () => void (await heavyMass.edit({ items, dryRun: true } as never, heavy.caller)));
        const wrote = await statementsDuring(async () => { done = await heavyMass.edit({ items } as never, heavy.caller); });
        const undone = await statementsDuring(async () => { assert.equal((await heavyMass.edit({ items: done.undo } as never, heavy.caller)).going, cap); });
        assert.equal(done.going, cap, kind);
        counted.push(`${kind} ${cap}: ${asked}/${wrote}/${undone}`);
        for (const [what, sent] of [['the question', asked], ['the write', wrote], ['the undo', undone]] as const) assert.ok(sent <= MASS_EDIT_STATEMENT_BUDGET, `${kind} at its cap of ${cap}: ${what} sent ${sent} statements, over ${MASS_EDIT_STATEMENT_BUDGET} (${counted.join('; ')})`);
      }
      // Byt lärare from a week (E6-4) at its cap in the same school: the lessons Generera laid are cut and changed, and the Ångra puts each pair together again.
      {
        const items = ids.slice(0, MASS_EDIT_FROM_CAP).map((lessonId, position) => ({ lessonId, patch: patches.teacher(position) }));
        const from = ahead('2028-01-03');
        const whole = await wholeRows(heavy.school);
        let done!: Awaited<ReturnType<typeof heavyMass.edit>>;
        const asked = await statementsDuring(async () => void (await heavyMass.edit({ items, from, dryRun: true } as never, heavy.caller)));
        const wrote = await statementsDuring(async () => { done = await heavyMass.edit({ items, from } as never, heavy.caller); });
        assert.equal(done.going, MASS_EDIT_FROM_CAP, JSON.stringify(done.lessons));
        let back!: Awaited<ReturnType<typeof heavyMass.edit>>;
        const undone = await statementsDuring(async () => { back = await heavyMass.edit({ items: done.undo } as never, heavy.caller); });
        assert.equal(back.going, MASS_EDIT_FROM_CAP, JSON.stringify(back.lessons));
        // As it was but for the owner: a cut writes windows, so the lessons are somebody's now (g684 F3).
        assert.deepEqual(await wholeRows(heavy.school), whole.map((row) => (ids.slice(0, MASS_EDIT_FROM_CAP).includes(row['id'] as string) ? { ...row, isGenerated: false } : row)), 'as it was: the ids, the lock and the weeks');
        counted.push(`from ${MASS_EDIT_FROM_CAP}: ${asked}/${wrote}/${undone}`);
        for (const [what, sent] of [['the question', asked], ['the write', wrote], ['the undo', undone]] as const) assert.ok(sent <= MASS_EDIT_STATEMENT_BUDGET, `from a week: ${what} sent ${sent} statements, over ${MASS_EDIT_STATEMENT_BUDGET} (${counted.join('; ')})`);
      }
      console.log(`      (mg-am) statements, the question / the write / the undo, budget ${MASS_EDIT_STATEMENT_BUDGET}: ${counted.join('; ')}`);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-tung`]);
    });
    // The same heavy school, one thing at a time made dearer than (mg-am) has it (g564): what the caps were set in has no pupil named on a lesson, no other school in the huvudman, and lessons the
    // class's lunch window does not reach, and a request that is under the budget there is over it in a school that has any of the three. Each kind at its cap, the question / the write / the undo.
    // Two worlds more (E7a, lunchdomaren och datum): lessons with dates, and some of them already locked in the window, so that the judge reads the läsår's days and cuts it into periods for every lesson it asks the break of
    // (`dated`), and lessons Generera wrote from a förläggning with a row and a room behind each (`placed`), which the judge reads the rows of once for the request. A placed lesson stands where the row put it: only
    // the park and the lock are asked of it (a room or a teacher is refused as LESSON_IS_PLACED before the judge is asked anything).
    await check('(mg-ao) each kind at its cap fits the statement budget in the heavy school with pupils named on every lesson, with another school in the huvudman, with the lessons inside the lunch window, with lessons that have dates and locks of them in the window, and with lessons written from a förläggning, and every request that says more than one thing of a lesson at the cap of a mixed one (g564, E7a, g771b F6)', async () => {
      const variants = [
        { name: 'named', hours: [8, 9, 10, 11], named: true, sibling: false, dated: false, placed: false, handmade: false },
        { name: 'sibling', hours: [8, 9, 10, 11], named: false, sibling: true, dated: false, placed: false, handmade: false },
        { name: 'window', hours: [10, 11, 12, 13], named: false, sibling: false, dated: false, placed: false, handmade: false },
        { name: 'dated', hours: [10, 11, 12, 13], named: false, sibling: false, dated: true, placed: false, handmade: false },
        { name: 'placed', hours: [10, 12, 13, 14], named: false, sibling: false, dated: false, placed: true, handmade: false },
        // Lessons somebody has taken over (isGenerated false): the cut asks the class's break of each of them (g685), which a lesson Generera laid and nobody touched is not asked.
        { name: 'handmade', hours: [10, 11, 12, 13], named: false, sibling: false, dated: false, placed: false, handmade: true },
      ] as const;
      for (const variant of variants) {
        const classes = ['7A', '7B', '8A', '8B'];
        const spare = Array.from({ length: 40 }, (_, index) => index + 1);
        const lessons: World['lessons'] = [];
        // The dated world: a lesson of the odd weekdays runs in the autumn, one of the even in the spring (the weeks between hold none), so that the läsår is cut in three and every lesson is a lock or a landing in one period.
        const autumn = { startDate: ahead('2027-08-16'), endDate: ahead('2027-12-19') };
        const spring = { startDate: ahead('2028-01-10'), endDate: ahead('2028-06-09') };
        for (const [c, cls] of classes.entries()) for (let day = 1; day <= 5; day += 1) for (const hour of variant.hours) lessons.push({ key: `L${lessons.length}`, class: cls, subject: 'Ma', teacher: `T${c + 1}`, day, start: `${String(hour).padStart(2, '0')}:00`, minutes: 50, ...(variant.named ? { participants: [0, 1, 2, 3].map((n) => `${cls}:${n}`) } : {}), ...(variant.placed ? { room: `X${c + 1}` } : {}), ...(variant.dated ? (day % 2 === 1 ? autumn : spring) : {}) });
        const slug = `${SLUG}-ao-${variant.name}`;
        const school = await plantAhead(owner, slug, {
          classes: classes.map((key) => ({ key, grade: key.startsWith('7') ? 7 : 8 })),
          teachers: [...classes.map((_, c) => `T${c + 1}`), ...spare.map((i) => `Z${i}`)],
          rooms: spare.map((i) => `X${i}`),
          subjects: ['Ma'],
          lessons,
          unavailable: [],
          // Växlingstid (F1): the school the caps must hold in writes minutes between two lessons, which costs the judge its reads of them once a request (g681).
        frames: [{ grades: [7, 9], start: '08:00', end: '15:00', changeover: 5 }],
          meals: [],
          pupils: classes.flatMap((cls) => Array.from({ length: 28 }, (_, index) => ({ key: `${cls}:${index}`, class: cls }))),
          ...(variant.sibling ? { loans: [{ room: 'X1', day: 5, start: '14:00', end: '15:00' }] } : {}),
        });
        if (variant.sibling) {
          const other = (await owner.query<{ id: string }>(`SELECT id FROM "Schools" WHERE slug = $1`, [`${slug}-andra`])).rows[0]!.id;
          const huvudman = (await owner.query<{ id: string }>(`INSERT INTO "Huvudmen" (name, "updatedAt") VALUES ($1, now()) RETURNING id`, [`${slug} huvudman`])).rows[0]!.id;
          for (const id of [school.school, other]) await owner.query(`INSERT INTO "HuvudmanSchools" ("schoolId", "huvudmanId") VALUES ($1, $2)`, [id, huvudman]);
        }
        const guardians: string[] = [];
        for (let g = 0; g < classes.length * 7; g += 1) guardians.push((await owner.query<{ id: string }>(`INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES ($1, $2, 'g', 'g', 'GUARDIAN', gen_random_uuid(), true, now()) RETURNING id`, [school.school, `${slug}-g${g}@example.invalid`])).rows[0]!.id);
        for (const [index, pupil] of [...school.pupilId.values()].entries()) await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [school.school, guardians[Math.floor(index / 4) % guardians.length], pupil]);
        await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = $2, "isLocked" = false WHERE "schoolId" = $1`, [school.school, !variant.handmade]);
        if (variant.placed) {
          // A post for each class with a row for each of its lessons, and a room in the row: the lesson is a lock to the engine and the judge reads the rows once for the request.
          for (const [c, cls] of classes.entries()) {
            const requirement = (await owner.query<{ id: string }>(
              `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
               VALUES ($1, $2, $3, $4, $5, 20, 50, 'ALL_WEEKS'::"LessonRecurrence", now()) RETURNING id`,
              [school.school, school.year, school.subjectId.get('Ma'), school.classId.get(cls), school.teacherId.get(`T${c + 1}`)],
            )).rows[0]!.id;
            for (let day = 1; day <= 5; day += 1) for (const hour of variant.hours) {
              await owner.query(
                `INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", recurrence, "updatedAt") VALUES ($1, $2, $3, $4, 50, $5, 'ALL_WEEKS', now())`,
                [school.school, requirement, day, `${String(hour).padStart(2, '0')}:00`, school.roomId.get(`X${c + 1}`)],
              );
            }
          }
          await owner.query(`UPDATE "MasterLessons" SET "fromPlacement" = true WHERE "schoolId" = $1`, [school.school]);
        }
        await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt", "maxLessonsPerDayPerGroup") VALUES ($1, true, '10:30', '13:00', 30, now(), 16)`, [school.school]);
        await owner.query(`UPDATE "AcademicYears" SET "startDate" = $2, "endDate" = $3 WHERE id = $1`, [school.year, ahead('2027-08-14'), ahead('2028-06-10')]);
        await new CalendarService(api).publish({ academicYearId: school.year, fromDate: ahead('2027-08-16'), toDate: ahead('2028-06-09') } as never, school.caller);
        const real = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as never);
        const heavyMasters = new MasterLessonsService(api, realtime as never, real);
        const heavyMass = new MassEditService(api, heavyMasters, new ScheduleVersionsService(api, real), new LessonSplitService(api, realtime as never, heavyMasters));
        const per = variant.hours.length * 5;
        const hourOf = (key: string) => Number(key.slice(1)) % variant.hours.length;
        const dayOf = (key: string) => Math.floor((Number(key.slice(1)) % per) / variant.hours.length);
        const classOf = (key: string) => Math.floor(Number(key.slice(1)) / per);
        // The dated world has locks that stand in the window already: the lessons of the two 8:th-grade classes at 12:00 and 13:00, with dates as every lesson of it has. The judge reads their dates (and the läsår's days, to cut it
        // in periods) for every lesson it asks the break of, and the request changes the others (the first lessons of the day and of the 7:th-grade classes, as the window world has them).
        const standing = (key: string) => variant.dated && classOf(key) >= 2 && hourOf(key) >= 2;
        const standingIds = [...school.lessonId.keys()].filter(standing).map((key) => school.lessonId.get(key)!);
        if (standingIds.length > 0) await owner.query(`UPDATE "MasterLessons" SET "isLocked" = true WHERE id = ANY($1::uuid[])`, [standingIds]);
        const keys = [...school.lessonId.keys()].filter((key) => !standing(key)).sort((a, b) => hourOf(a) - hourOf(b) || dayOf(a) - dayOf(b) || classOf(a) - classOf(b));
        const ids = keys.map((key) => school.lessonId.get(key)!);
        // Where Flytta puts the lessons: after the class's own lessons and after the lunch window (13:00), so that neither a double booking nor a lunch refusal stops the write, and the whole write is measured. The window variant has lessons there, and leaves Flytta to (mg-am).
        const to = (position: number) => `${String(13 + (hourOf(keys[position]!) % 2)).padStart(2, '0')}:00`;
        const patches: Record<string, (position: number) => object> = {
          shift: (position) => ({ startTime: to(position), endTime: `${to(position).slice(0, 2)}:50` }),
          room: (position) => ({ roomId: school.roomId.get(`X${position + 1}`)! }),
          teacher: (position) => ({ teacherId: school.teacherId.get(`Z${position + 1}`)! }),
          park: () => ({ isParked: true }),
          lock: () => ({ isLocked: true, propagate: false }),
          co: (position) => ({ coTeacherId: school.teacherId.get(`Z${position + 21}`)! }),
        };
        const counted: string[] = [];
        // A request that says more than one thing of a lesson (g771b F6) takes MASS_EDIT_MIXED_CAP, and every combination of a teacher, a move, a room and a lesson set aside is held to it where the lessons are dearest: the school
        // with pupils named on each (`named`) and the one with a sibling school. The patches of a combination are the patches of its parts, said together in one; the question / the write / the undo as the other kinds are.
        if (variant.hours[0] === 8 && !variant.placed && !variant.handmade) {
          const parts = ['teacher', 'shift', 'room', 'park'] as const;
          const combinations = [...Array(1 << parts.length).keys()].map((bits) => parts.filter((_, bit) => bits & (1 << bit))).filter((chosen) => chosen.length > 1);
          assert.equal(combinations.length, 11, 'the combinations of two, three and four of the four things');
          // And every one of them, and each thing alone, with a co-teacher said too: a mix with one takes its own cap, lead and co-teacher alone the teacher's.
          const singles = parts.map((part) => [part]);
          const withCo = [...combinations, ...singles].map((chosen) => [...chosen, 'co' as const]);
          for (const chosen of [...combinations, ...withCo]) {
            const kind = chosen.join('+') === 'teacher+co' ? 'teacher' : chosen.includes('co' as never) ? 'mixedCo' : 'mixed';
            const cap = capOfKind(kind);
            const items = ids.slice(0, cap).map((lessonId, position) => ({ lessonId, patch: Object.assign({}, ...chosen.map((part) => patches[part]!(position))) }));
            assert.equal(capKindOf(items[0]!.patch), kind, chosen.join('+'));
            let done!: Awaited<ReturnType<typeof heavyMass.edit>>;
            const asked = await statementsDuring(async () => void (await heavyMass.edit({ items, dryRun: true } as never, school.caller)));
            const wrote = await statementsDuring(async () => { done = await heavyMass.edit({ items } as never, school.caller); });
            const undone = await statementsDuring(async () => { assert.equal((await heavyMass.edit({ items: done.undo } as never, school.caller)).going, cap); });
            assert.equal(done.going, cap, chosen.join('+'));
            counted.push(`${chosen.join('+')} ${cap}: ${asked}/${wrote}/${undone}`);
            for (const [what, sent] of [['the question', asked], ['the write', wrote], ['the undo', undone]] as const) assert.ok(sent <= MASS_EDIT_STATEMENT_BUDGET, `${variant.name}: ${chosen.join('+')} at the cap of a mixed request (${cap}): ${what} sent ${sent} statements, over ${MASS_EDIT_STATEMENT_BUDGET}`);
          }
        }
        const kinds: ('shift' | 'room' | 'teacher' | 'park' | 'lock')[] = variant.handmade ? [] : [...(variant.hours[0] === 8 ? (['shift'] as const) : []), ...(variant.placed ? [] : (['room', 'teacher'] as const)), 'park', 'lock'];
        for (const kind of kinds) {
          const cap = kind === 'lock' ? MASS_EDIT_MAX_LOCK_UNITS : MASS_EDIT_CAPS[kind];
          const items = ids.slice(0, cap).map((lessonId, position) => ({ lessonId, patch: patches[kind]!(position) }));
          let done!: Awaited<ReturnType<typeof heavyMass.edit>>;
          const asked = await statementsDuring(async () => void (await heavyMass.edit({ items, dryRun: true } as never, school.caller)));
          const wrote = await statementsDuring(async () => { done = await heavyMass.edit({ items } as never, school.caller); });
          const undone = await statementsDuring(async () => { assert.equal((await heavyMass.edit({ items: done.undo } as never, school.caller)).going, cap); });
          counted.push(`${kind} ${cap}: ${asked}/${wrote}/${undone}`);
          for (const [what, sent] of [['the question', asked], ['the write', wrote], ['the undo', undone]] as const) assert.ok(sent <= MASS_EDIT_STATEMENT_BUDGET, `${variant.name}: ${kind} at its cap of ${cap}: ${what} sent ${sent} statements, over ${MASS_EDIT_STATEMENT_BUDGET} (${counted.join('; ')})`);
          if (kind === 'lock') {
            // The unlock of the same lessons and its undo, which locks them again: the dearest request of the lock (the judge is asked the break of each lock in place).
            // The lessons are locked first (the undo of the lock above left them unlocked), or the unlock stands as asked and writes nothing: its own statements are not counted.
            await heavyMass.edit({ items } as never, school.caller);
            const unlockItems = ids.slice(0, cap).map((lessonId) => ({ lessonId, patch: { isLocked: false, propagate: false } }));
            let opened!: Awaited<ReturnType<typeof heavyMass.edit>>;
            const unlocked = await statementsDuring(async () => { opened = await heavyMass.edit({ items: unlockItems } as never, school.caller); });
            const relocked = await statementsDuring(async () => { assert.equal((await heavyMass.edit({ items: opened.undo } as never, school.caller)).going, cap); });
            counted.push(`unlock ${cap}: ${unlocked}/${relocked}`);
            for (const [what, sent] of [['the unlock', unlocked], ['the undo of the unlock', relocked]] as const) assert.ok(sent <= MASS_EDIT_STATEMENT_BUDGET, `${variant.name}: unlock at its cap of ${cap}: ${what} sent ${sent} statements, over ${MASS_EDIT_STATEMENT_BUDGET} (${counted.join('; ')})`);
          }
        }
        // Byt lärare from a week (E6-4) at its cap in the same school (g685): each lesson is cut as well as changed, and a lesson that somebody has taken over, that has a pupil named on it or that is a lock
        // is asked the class's break once more by the cut, so the cap of a change from a week is held where the lessons are dearest too, and not only in (mg-am)'s plain school.
        if (!variant.placed) {
          const fromWeek = variant.dated ? ahead('2027-10-04') : ahead('2028-01-03');
          // In the dated world the lessons of the odd weekdays run in the autumn, and the cut lands inside them.
          const cuttable = keys.filter((key) => !variant.dated || (dayOf(key) + 1) % 2 === 1);
          const fromItems = cuttable.slice(0, MASS_EDIT_FROM_CAP).map((key, position) => ({ lessonId: school.lessonId.get(key)!, patch: patches.teacher!(position) }));
          const coFromItems = cuttable.slice(MASS_EDIT_FROM_CAP, MASS_EDIT_FROM_CAP + MASS_EDIT_FROM_CO_CAP).map((key, position) => ({ lessonId: school.lessonId.get(key)!, patch: { ...patches.teacher!(position), ...patches.co!(position) } }));
          {
            let done!: Awaited<ReturnType<typeof heavyMass.edit>>;
            const asked = await statementsDuring(async () => void (await heavyMass.edit({ items: coFromItems, from: fromWeek, dryRun: true } as never, school.caller)));
            const wrote = await statementsDuring(async () => { done = await heavyMass.edit({ items: coFromItems, from: fromWeek } as never, school.caller); });
            const undone = await statementsDuring(async () => { assert.equal((await heavyMass.edit({ items: done.undo } as never, school.caller)).going, coFromItems.length); });
            counted.push(`from+co ${coFromItems.length}: ${asked}/${wrote}/${undone}`);
            for (const [what, sent] of [['the question', asked], ['the write', wrote], ['the undo', undone]] as const) assert.ok(sent <= MASS_EDIT_STATEMENT_BUDGET, `${variant.name}: a change of teacher and co-teacher from a week at its cap of ${MASS_EDIT_FROM_CO_CAP}: ${what} sent ${sent} statements, over ${MASS_EDIT_STATEMENT_BUDGET} (${counted.join('; ')})`);
          }
          let done!: Awaited<ReturnType<typeof heavyMass.edit>>;
          const asked = await statementsDuring(async () => void (await heavyMass.edit({ items: fromItems, from: fromWeek, dryRun: true } as never, school.caller)));
          const wrote = await statementsDuring(async () => { done = await heavyMass.edit({ items: fromItems, from: fromWeek } as never, school.caller); });
          const undone = await statementsDuring(async () => { assert.equal((await heavyMass.edit({ items: done.undo } as never, school.caller)).going, fromItems.length); });
          counted.push(`from ${fromItems.length}: ${asked}/${wrote}/${undone}`);
          for (const [what, sent] of [['the question', asked], ['the write', wrote], ['the undo', undone]] as const) assert.ok(sent <= MASS_EDIT_STATEMENT_BUDGET, `${variant.name}: a change of teacher from a week at its cap of ${MASS_EDIT_FROM_CAP}: ${what} sent ${sent} statements, over ${MASS_EDIT_STATEMENT_BUDGET} (${counted.join('; ')})`);
        }
        console.log(`      (mg-ao) ${variant.name}, the question / the write / the undo, budget ${MASS_EDIT_STATEMENT_BUDGET}: ${counted.join('; ')}`);
        await owner.query(`DELETE FROM "Schools" WHERE slug IN ($1, $2)`, [slug, `${slug}-andra`]);
      }
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug IN ($1, $2)`, [SLUG, `${SLUG}-andra`]);
    await owner.end();
    await api.$disconnect();
  }
  process.exit(failures === 0 ? 0 : 1);
}

void main();
