/**
 * Ett blockkort delat från en vecka (E6-5), mot en riktig databas som API-rollen under RLS, genom de riktiga tjänsterna och den riktiga domaren:
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-blockdelning.ts
 *
 *   (bd-a) ett språkval (tre klasser, tre lärare) med publicerat år: kortet tisdag 08:00 flyttas till fredag från en vecka. Varje lektion delas, delen från veckan står fredag och halvan före
 *          tisdag, de publicerade lektionerna från veckan följer med, blocket är låst helt, ingen halva är Generera's; Ångra ger tillbaka varje kolumn och varje publicerad lektion;
 *   (bd-b) samma i en period (tre delar), och Ångra slår ihop alla tre;
 *   (bd-c) i Utkast rörs inga publicerade lektioner, och Ångra ger tillbaka lektionerna;
 *   (bd-d) en krock från veckan nekar hela begäran, och ingenting skrivs (inga delningar); en krock bara före veckan är ingen krock;
 *   (bd-e) en lektion av kortet för lite är BLOCK_CARD_STALE och en lektion av ett annat ämne NOT_A_BLOCK_CARD, och ingenting skrivs;
 *   (bd-f) en terminsdelning på samma tider: höstkortet delat i höst tar vårens kort med sig hela (det börjar efter veckan, så det delas inte), vårkortet delat i vår rör inte höstens;
 *   (bd-g) två halvor varannan vecka på samma tid delas båda;
 *   (bd-h) ett undantag med flit som flytten avslutar kommer tillbaka med Ångra;
 *   (bd-i) ett kort på taket (fyra klasser och det andra blockets fyra, varannan vecka, med publicerat år): delningen och dess Ångra ryms i satsbudgeten (585);
 *   (bd-j) samma i en period vid periodens tak, i varje form (kortet ensamt eller med det andra blockets): delningen och dess Ångra ryms i satsbudgeten;
 *   (bd-k) ett lov för bara en av kortets årskurser: snittet veckan efter det nekas som det är (BLOCK_SPLIT_WEEKS_DIFFER), och ingenting skrivs;
 *   (bd-l) Ångra efter att en kollega flyttat delkortet eller tagit bort en halva, och Ångra en gång till, nekas med BLOCK_SPLIT_CHANGED och skriver ingenting.
 *
 * Ett eget skolspår (slug `probe-blockdelning-*`) som tas bort.
 */
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { ahead, YEAR_AHEAD } from './year-ahead';
import { CalendarService } from '../../src/calendar/calendar.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { BlockCardSplitService } from '../../src/calendar/block-card-split.service';
import { BLOCK_SPLIT_CAP, BLOCK_SPLIT_PERIOD_CAP } from '../../src/calendar/dto/block-card-split.dto';
import { MASS_EDIT_STATEMENT_BUDGET } from '../../src/calendar/dto/mass-edit.dto';
import { DraftService } from '../../src/publication/draft.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { PrismaService } from '../../src/database/prisma.service';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-blockdelning';

/** The statements `body` sends to Postgres, counted where pg sends them (BEGIN, set_config and COMMIT included), as probe-mangd.ts counts them. */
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

interface Post {
  class: string;
  subject: string;
}

async function main() {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined };
  const people = ['00000000-0000-4000-8000-0000000000a1'];
  const notifications = {
    childrenToName: async () => new Map(),
    recipientsForLessons: async () => people,
    recipientsPerLesson: async (_tx: unknown, scopes: readonly unknown[]) => scopes.map(() => people),
    notifyUsers: async (_tx: unknown, input: { userIds: string[] }) => input.userIds.length,
  };
  const masters = new MasterLessonsService(api, realtime as never, notifications as never);
  const splits = new LessonSplitService(api, realtime as never, masters);
  const cards = new BlockCardSplitService(api, splits, masters);
  let failures = 0;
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

  /** A school with the blocks `blocks` names (each its posts, with the teacher of its lessons), `linked` pairs of them on the same times, published for the year. */
  const school = async (name: string, world: World, blocks: Record<string, Post[]>, linked: Array<[string, string]> = [], publish = true) => {
    const slug = `${SLUG}-${name}`;
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [slug]);
    const k = await plant(owner, slug, { year: YEAR_AHEAD, ...world });
    const ids = new Map<string, string>();
    for (const [block, posts] of Object.entries(blocks)) {
      const id = (await owner.query<{ id: string }>(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [k.school, k.year, block])).rows[0]!.id;
      ids.set(block, id);
      for (const post of posts) {
        const teacher = world.lessons.find((lesson) => lesson.class === post.class && lesson.subject === post.subject)!.teacher;
        await owner.query(
          `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "blockId", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, 2, 60, 'ALL_WEEKS'::"LessonRecurrence", $6, now())`,
          [k.school, k.year, k.subjectId.get(post.subject), k.classId.get(post.class), k.teacherId.get(teacher), id],
        );
      }
    }
    for (const [host, other] of linked) await owner.query(`UPDATE "TeachingBlocks" SET "sameTimesAsBlockId" = $1 WHERE id = $2`, [ids.get(host), ids.get(other)]);
    await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = true, "isLocked" = false WHERE "schoolId" = $1`, [k.school]);
    if (publish) await new CalendarService(api).publish({ academicYearId: k.year, fromDate: ahead('2026-08-17'), toDate: ahead('2027-06-11') } as never, k.caller);
    const kid = (key: string) => k.lessonId.get(key)!;
    /** Every column of the lessons but the stamps, and every published lesson with its teachers. */
    const everything = async () => ({
      masters: (
        await owner.query<{ row: Record<string, unknown> }>(`SELECT to_jsonb(m) - 'updatedAt' - 'createdAt' || jsonb_build_object('madeAt', date_trunc('milliseconds', m."createdAt")) AS row FROM "MasterLessons" m WHERE m."schoolId" = $1 ORDER BY m.id`, [k.school])
      ).rows.map((entry) => entry.row),
      published: (
        await owner.query(
          `SELECT to_jsonb(c) - 'updatedAt' AS row, (SELECT coalesce(jsonb_agg(t."teacherId"::text ORDER BY t."teacherId"), '[]'::jsonb) FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c.id) AS teachers
             FROM "CalendarLessons" c WHERE c."schoolId" = $1 ORDER BY c.id`,
          [k.school],
        )
      ).rows,
    });
    const lessons = async () =>
      (
        await owner.query<{ id: string; day: number; start: string; startDate: string | null; endDate: string | null; locked: boolean; generated: boolean; exempt: string[] }>(
          `SELECT id, "dayOfWeek" AS day, to_char("startTime", 'HH24:MI') AS start, to_char("startDate", 'YYYY-MM-DD') AS "startDate", to_char("endDate", 'YYYY-MM-DD') AS "endDate", "isLocked" AS locked, "isGenerated" AS generated, "exemptFrom" AS exempt
             FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`,
          [k.school],
        )
      ).rows;
    /** The published lessons whose lesson does not run on their date or day. */
    const astray = async () =>
      Number(
        (
          await owner.query<{ n: string }>(
            `SELECT count(*) AS n FROM "CalendarLessons" c JOIN "MasterLessons" m ON m.id = c."masterLessonId"
              WHERE c."schoolId" = $1 AND ((m."startDate" IS NOT NULL AND c.date < m."startDate") OR (m."endDate" IS NOT NULL AND c.date > m."endDate") OR extract(isodow FROM c.date) <> m."dayOfWeek")`,
            [k.school],
          )
        ).rows[0]!.n,
      );
    const done = () => owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [slug]);
    return { ...k, blocks: ids, kid, everything, lessons, astray, done };
  };

  const refused = async (body: () => Promise<unknown>) => {
    try {
      await body();
    } catch (error) {
      const e = error as { getStatus?: () => number; getResponse?: () => { code?: string } };
      return { status: e.getStatus?.() ?? 500, code: e.getResponse?.()?.code };
    }
    throw new Error('the request was not refused');
  };

  const SPRAK: World = {
    classes: [{ key: '7A', grade: 7 }, { key: '7B', grade: 7 }, { key: '7C', grade: 7 }, { key: '9C', grade: 9 }],
    teachers: ['T1', 'T2', 'T3', 'T4'],
    rooms: ['R1', 'R2', 'R3', 'R4'],
    subjects: ['Sp', 'Ma'],
    lessons: [
      { key: 'S1', class: '7A', subject: 'Sp', teacher: 'T1', room: 'R1', day: 2, start: '08:00', minutes: 60 },
      { key: 'S2', class: '7B', subject: 'Sp', teacher: 'T2', room: 'R2', day: 2, start: '08:00', minutes: 60 },
      { key: 'S3', class: '7C', subject: 'Sp', teacher: 'T3', room: 'R3', day: 2, start: '08:00', minutes: 60 },
      { key: 'S4', class: '7A', subject: 'Sp', teacher: 'T1', room: 'R1', day: 4, start: '10:00', minutes: 60 },
      { key: 'S5', class: '7B', subject: 'Sp', teacher: 'T2', room: 'R2', day: 4, start: '10:00', minutes: 60 },
      { key: 'S6', class: '7C', subject: 'Sp', teacher: 'T3', room: 'R3', day: 4, start: '10:00', minutes: 60 },
      // T1's lesson Friday 13:00 in the autumn only: a clash for a card moved there before November.
      { key: 'X', class: '9C', subject: 'Ma', teacher: 'T1', room: 'R4', day: 5, start: '13:00', minutes: 60, startDate: ahead('2026-08-15'), endDate: ahead('2026-10-30') },
    ],
    unavailable: [],
    frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
    meals: [],
  };
  const SPRAKVAL: Record<string, Post[]> = { Språkval: [{ class: '7A', subject: 'Sp' }, { class: '7B', subject: 'Sp' }, { class: '7C', subject: 'Sp' }] };
  const tuesday = (k: { kid: (key: string) => string }) => ['S1', 'S2', 'S3'].map(k.kid);
  const FRIDAY = { dayOfWeek: 5, startTime: '09:00', endTime: '10:00' };
  const FROM = ahead('2026-11-02');

  /** The halves of the card after a cut: the part from the week and the half before it, by their id. */
  const halvesOf = (rows: Awaited<ReturnType<Awaited<ReturnType<typeof school>>['lessons']>>, result: { undo: { halves: Array<{ keepId: string; partIds: string[] }> } }) => {
    const byId = new Map(rows.map((row) => [row.id, row]));
    return result.undo.halves.map((half) => ({ before: byId.get(half.keepId)!, parts: half.partIds.map((id) => byId.get(id)!) }));
  };

  await check('(bd-a) the card from a week: every lesson cut, the part from the week moved with its published lessons, the block locked whole, no half Generera\'s; the Ångra gives back every column and published lesson', async () => {
    const k = await school('a', SPRAK, SPRAKVAL);
    const was = await k.everything();
    const result = await cards.split({ lessonIds: tuesday(k), from: FROM, ...FRIDAY }, k.caller);
    const rows = await k.lessons();
    assert.equal(rows.length, was.masters.length + 3, 'three lessons were cut');
    for (const { before, parts } of halvesOf(rows, result)) {
      assert.equal(parts.length, 1);
      assert.deepEqual([before.day, before.start, before.generated], [2, '08:00', false]);
      assert.deepEqual([parts[0]!.day, parts[0]!.start, parts[0]!.startDate, parts[0]!.generated], [5, '09:00', FROM, false]);
    }
    assert.ok(rows.filter((row) => row.id !== k.kid('X')).every((row) => row.locked), 'the block is locked whole, its other card and the halves before too');
    assert.equal(rows.find((row) => row.id === k.kid('X'))!.locked, false);
    assert.equal(await k.astray(), 0, 'every published lesson hangs on a lesson that runs on its date and day');
    assert.ok(result.propagatedLessons > 20, `the published lessons from the week moved (${result.propagatedLessons})`);
    await cards.merge(result.undo, k.caller);
    assert.deepEqual(await k.everything(), was, 'the Ångra gives back every column and every published lesson');
    await k.done();
  });

  await check('(bd-b) in a period the card is cut in three, and the Ångra puts the three together', async () => {
    const k = await school('b', SPRAK, SPRAKVAL);
    const was = await k.everything();
    const result = await cards.split({ lessonIds: tuesday(k), from: FROM, to: ahead('2026-12-07'), ...FRIDAY }, k.caller);
    const rows = await k.lessons();
    assert.equal(rows.length, was.masters.length + 6);
    for (const { before, parts } of halvesOf(rows, result)) {
      assert.equal(parts.length, 2);
      assert.deepEqual([before.day, parts[0]!.day, parts[1]!.day], [2, 5, 2]);
    }
    assert.equal(await k.astray(), 0);
    await cards.merge(result.undo, k.caller);
    assert.deepEqual(await k.everything(), was);
    await k.done();
  });

  await check('(bd-c) in Utkast no published lesson is written, and the Ångra gives back the lessons', async () => {
    const k = await school('c', SPRAK, SPRAKVAL);
    await new DraftService(api, new CalendarService(api), new ScheduleVersionsService(api, notifications as never), realtime as never).switchMode('DRAFT', k.caller);
    const was = await k.everything();
    const result = await cards.split({ lessonIds: tuesday(k), from: FROM, ...FRIDAY }, k.caller);
    assert.deepEqual((await k.everything()).published, was.published);
    assert.equal(result.propagatedLessons, 0);
    await cards.merge(result.undo, k.caller);
    assert.deepEqual(await k.everything(), was);
    await k.done();
  });

  await check('(bd-d) a clash from the week refuses the whole request and nothing is cut; a clash only before the week is none', async () => {
    const k = await school('d', SPRAK, SPRAKVAL);
    const was = await k.everything();
    // T3's pupils... 9C's lesson is T1's: a card moved onto it from September clashes; from November the lesson is over.
    const early = await refused(() => cards.split({ lessonIds: tuesday(k), from: ahead('2026-09-07'), dayOfWeek: 5, startTime: '13:00', endTime: '14:00' }, k.caller));
    assert.deepEqual(early, { status: 409, code: 'MASTER_LESSON_REFUSED' });
    assert.deepEqual(await k.everything(), was, 'nothing was written');
    const late = await cards.split({ lessonIds: tuesday(k), from: FROM, dayOfWeek: 5, startTime: '13:00', endTime: '14:00' }, k.caller);
    assert.equal(late.undo.halves.length, 3);
    await cards.merge(late.undo, k.caller);
    assert.deepEqual(await k.everything(), was);
    await k.done();
  });

  await check('(bd-e) a lesson of the card left out is stale, a lesson of another subject is no card, and nothing is written', async () => {
    const k = await school('e', SPRAK, SPRAKVAL);
    const was = await k.everything();
    assert.deepEqual(await refused(() => cards.split({ lessonIds: tuesday(k).slice(0, 2), from: FROM, ...FRIDAY }, k.caller)), { status: 409, code: 'BLOCK_CARD_STALE' });
    assert.deepEqual(await refused(() => cards.split({ lessonIds: [...tuesday(k), k.kid('X')], from: FROM, ...FRIDAY }, k.caller)), { status: 400, code: 'NOT_A_BLOCK_CARD' });
    assert.deepEqual(await refused(() => cards.split({ lessonIds: tuesday(k), from: ahead('2026-11-03'), ...FRIDAY }, k.caller)), { status: 400, code: 'SPLIT_FROM_NOT_A_MONDAY' });
    assert.deepEqual(await k.everything(), was);
    await k.done();
  });

  const halfYear = (key: string, cls: string, subject: string, teacher: string, room: string, extra: Partial<World['lessons'][number]>): World['lessons'][number] => ({ key, class: cls, subject, teacher, room, day: 2, start: '08:00', minutes: 60, ...extra });
  const AUTUMN = { startDate: ahead('2026-08-15'), endDate: ahead('2026-12-20') };
  const SPRING = { startDate: ahead('2027-01-04'), endDate: ahead('2027-06-11') };
  const TERMS: World = {
    classes: [{ key: '7A', grade: 7 }, { key: '7B', grade: 7 }],
    teachers: ['T1', 'T2'],
    rooms: ['R1', 'R2'],
    subjects: ['Hk', 'Sl'],
    lessons: [halfYear('H1', '7A', 'Hk', 'T1', 'R1', AUTUMN), halfYear('H2', '7B', 'Sl', 'T2', 'R2', AUTUMN), halfYear('V1', '7A', 'Sl', 'T2', 'R2', SPRING), halfYear('V2', '7B', 'Hk', 'T1', 'R1', SPRING)],
    unavailable: [],
    frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
    meals: [],
  };
  const TERM_BLOCKS: Record<string, Post[]> = { Höst: [{ class: '7A', subject: 'Hk' }, { class: '7B', subject: 'Sl' }], Vår: [{ class: '7A', subject: 'Sl' }, { class: '7B', subject: 'Hk' }] };

  await check('(bd-f) a term split: the autumn card cut in the autumn takes the spring card with it whole; the spring card cut in the spring leaves the autumn\'s', async () => {
    const k = await school('f', TERMS, TERM_BLOCKS, [['Höst', 'Vår']]);
    const was = await k.everything();
    const autumn = await cards.split({ lessonIds: [k.kid('H1'), k.kid('H2')], from: ahead('2026-10-05'), ...FRIDAY }, k.caller);
    let rows = new Map((await k.lessons()).map((row) => [row.id, row]));
    assert.deepEqual(autumn.undo.halves.map((half) => half.partIds.length), [1, 1, 0, 0], 'the spring starts after the week: moved whole');
    assert.deepEqual(['H1', 'V1'].map((key) => rows.get(k.kid(key))!.day), [2, 5]);
    assert.equal(await k.astray(), 0);
    await cards.merge(autumn.undo, k.caller);
    assert.deepEqual(await k.everything(), was);
    const spring = await cards.split({ lessonIds: [k.kid('V1'), k.kid('V2')], from: ahead('2027-02-01'), ...FRIDAY }, k.caller);
    rows = new Map((await k.lessons()).map((row) => [row.id, row]));
    assert.equal(spring.undo.halves.length, 2, 'the autumn card ended before the week and is not part of it');
    assert.deepEqual(['H1', 'H2'].map((key) => rows.get(k.kid(key))!.day), [2, 2]);
    await cards.merge(spring.undo, k.caller);
    assert.deepEqual(await k.everything(), was);
    await k.done();
  });

  const ALTERNATE: World = {
    ...TERMS,
    lessons: [halfYear('H1', '7A', 'Hk', 'T1', 'R1', { recurrence: 'ODD_WEEKS' }), halfYear('H2', '7B', 'Sl', 'T2', 'R2', { recurrence: 'ODD_WEEKS' }), halfYear('V1', '7A', 'Sl', 'T2', 'R2', { recurrence: 'EVEN_WEEKS' }), halfYear('V2', '7B', 'Hk', 'T1', 'R1', { recurrence: 'EVEN_WEEKS' })],
  };

  await check('(bd-g) two halves on alternate weeks at one time are both cut and moved, and the Ångra puts both back', async () => {
    const k = await school('g', ALTERNATE, TERM_BLOCKS, [['Höst', 'Vår']]);
    const was = await k.everything();
    const result = await cards.split({ lessonIds: [k.kid('H1'), k.kid('H2')], from: ahead('2026-10-05'), ...FRIDAY }, k.caller);
    assert.deepEqual(result.undo.halves.map((half) => half.partIds.length), [1, 1, 1, 1]);
    const rows = await k.lessons();
    for (const { before, parts } of halvesOf(rows, result)) assert.deepEqual([before.day, parts[0]!.day], [2, 5]);
    assert.equal(await k.astray(), 0);
    await cards.merge(result.undo, k.caller);
    assert.deepEqual(await k.everything(), was);
    await k.done();
  });

  await check('(bd-h) an exemption the move ends is back with the Ångra, with the lock it was given with', async () => {
    const k = await school('h', SPRAK, SPRAKVAL, [], false);
    await owner.query(`UPDATE "MasterLessons" SET "isLocked" = true, "exemptFrom" = ARRAY['FRAME'] WHERE id = ANY($1::uuid[])`, [[...tuesday(k), k.kid('S4'), k.kid('S5'), k.kid('S6')]]);
    const was = await k.everything();
    const result = await cards.split({ lessonIds: tuesday(k), from: FROM, ...FRIDAY }, k.caller);
    assert.ok(result.warnings.some((warning) => warning.code === 'EXEMPTION_ENDED'));
    assert.deepEqual(result.lockedLessonIds, [], 'they were locked already');
    await cards.merge(result.undo, k.caller);
    assert.deepEqual(await k.everything(), was);
    await k.done();
  });

  await check(`(bd-i) a card at the cap of ${BLOCK_SPLIT_CAP} lessons, four of each of two alternating blocks, with a published year, as Generera laid them and as somebody has taken them over with pupils named: the split and its Ångra fit the statement budget`, async () => {
    for (const taken of [false, true]) {
    const half = BLOCK_SPLIT_CAP / 2;
    const classes = Array.from({ length: half }, (_, index) => `7${'ABCDEFGH'[index]}`);
    const world: World = {
      classes: classes.map((key) => ({ key, grade: 7 })),
      teachers: classes.map((_, index) => `T${index + 1}`),
      rooms: classes.map((_, index) => `R${index + 1}`),
      subjects: ['Hk', 'Sl'],
      lessons: classes.flatMap((cls, index) => [
        halfYear(`H${index}`, cls, 'Hk', `T${index + 1}`, `R${index + 1}`, { recurrence: 'ODD_WEEKS' }),
        halfYear(`V${index}`, cls, 'Sl', `T${index + 1}`, `R${index + 1}`, { recurrence: 'EVEN_WEEKS' }),
      ]),
      unavailable: [],
      frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
      meals: [{ class: '7A', day: 5, start: '11:00', end: '12:00' }],
      ...(taken ? { pupils: classes.flatMap((cls) => [0, 1, 2, 3].map((n) => ({ key: `${cls}:${n}`, class: cls }))) } : {}),
    };
    if (taken) world.lessons = world.lessons.map((lesson) => ({ ...lesson, participants: [0, 1, 2, 3].map((n) => `${lesson.class}:${n}`) }));
    const k = await school('i', world, { Udda: classes.map((cls) => ({ class: cls, subject: 'Hk' })), Jämn: classes.map((cls) => ({ class: cls, subject: 'Sl' })) }, [['Udda', 'Jämn']]);
    if (taken) await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = false WHERE "schoolId" = $1`, [k.school]);
    const was = await k.everything();
    const ids = classes.map((_, index) => k.kid(`H${index}`));
    let result!: Awaited<ReturnType<typeof cards.split>>;
    const splitting = await statementsDuring(async () => { result = await cards.split({ lessonIds: ids, from: ahead('2026-08-31'), ...FRIDAY }, k.caller); });
    assert.equal(result.undo.halves.length, BLOCK_SPLIT_CAP);
    const merging = await statementsDuring(async () => void (await cards.merge(result.undo, k.caller)));
    assert.deepEqual(await k.everything(), was);
    console.log(`      (bd-i) statements at ${BLOCK_SPLIT_CAP}${taken ? ', taken over with pupils named' : ''}, the split / the Ångra: ${splitting}/${merging}, budget ${MASS_EDIT_STATEMENT_BUDGET}`);
    assert.ok(splitting <= MASS_EDIT_STATEMENT_BUDGET, `the split sent ${splitting} statements`);
    assert.ok(merging <= MASS_EDIT_STATEMENT_BUDGET, `the Ångra sent ${merging} statements`);
    await k.done();
    }
  });

  await check('(bd-k) a lov for one årskurs only, at the start of the year, in a card of two: the cut from the week after it is refused for what it is, and nothing is written', async () => {
    const world: World = { ...SPRAK, lessons: [SPRAK.lessons[0]!, { ...SPRAK.lessons[1]!, class: '9C' }], unavailable: [], meals: [] };
    const k = await school('k', world, { Språkval: [{ class: '7A', subject: 'Sp' }, { class: '9C', subject: 'Sp' }] }, [], false);
    await owner.query(`INSERT INTO "SchoolBreaks" ("schoolId", "academicYearId", name, kind, "startDate", "endDate", "minGradeLevel", "maxGradeLevel", "updatedAt") VALUES ($1, $2, 'Prao', 'HOLIDAY', $3::date, $4::date, 9, 9, now())`, [k.school, k.year, ahead('2026-08-15'), ahead('2026-08-28')]);
    const was = await k.everything();
    const ids = [k.kid('S1'), k.kid('S2')];
    assert.deepEqual(await refused(() => cards.split({ lessonIds: ids, from: ahead('2026-08-31'), ...FRIDAY }, k.caller)), { status: 409, code: 'BLOCK_SPLIT_WEEKS_DIFFER' });
    assert.deepEqual(await k.everything(), was, 'nothing was written');
    const later = await cards.split({ lessonIds: ids, from: ahead('2026-09-07'), ...FRIDAY }, k.caller);
    await cards.merge(later.undo, k.caller);
    assert.deepEqual(await k.everything(), was, 'a week after the lov goes, and its Ångra gives the card back');
    await k.done();
  });

  await check(`(bd-j) a card in a PERIOD at the cap, of each shape (the card alone, or with the other block's), taken over with pupils named and with a published year: the split and its Ångra fit the statement budget`, async () => {
    // A period cuts every lesson in three and puts them together with two merges: it costs more of the budget than a week alone does (bd-i).
    const periodCap = BLOCK_SPLIT_PERIOD_CAP;
    for (const [own, other] of [[periodCap, 0], [periodCap - 2, 2], [periodCap - 1, 1]] as const) {
      const classes = Array.from({ length: Math.max(own, other) }, (_, index) => `7${'ABCDEFGH'[index]}`);
      const world: World = {
        classes: classes.map((key) => ({ key, grade: 7 })),
        teachers: classes.map((_, index) => `T${index + 1}`),
        rooms: classes.map((_, index) => `R${index + 1}`),
        subjects: ['Hk', 'Sl'],
        lessons: [
          ...classes.slice(0, own).map((cls, index) => halfYear(`H${index}`, cls, 'Hk', `T${index + 1}`, `R${index + 1}`, { recurrence: 'ODD_WEEKS' })),
          ...classes.slice(0, other).map((cls, index) => halfYear(`V${index}`, cls, 'Sl', `T${index + 1}`, `R${index + 1}`, { recurrence: 'EVEN_WEEKS' })),
        ],
        unavailable: [],
        frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
        meals: [{ class: '7A', day: 5, start: '11:00', end: '12:00' }],
        pupils: classes.flatMap((cls) => [0, 1, 2, 3].map((n) => ({ key: `${cls}:${n}`, class: cls }))),
      };
      world.lessons = world.lessons.map((lesson) => ({ ...lesson, participants: [0, 1, 2, 3].map((n) => `${lesson.class}:${n}`) }));
      const blocks: Record<string, Post[]> = { Udda: classes.slice(0, own).map((cls) => ({ class: cls, subject: 'Hk' })) };
      if (other > 0) blocks['Jämn'] = classes.slice(0, other).map((cls) => ({ class: cls, subject: 'Sl' }));
      const k = await school('j', world, blocks, other > 0 ? [['Udda', 'Jämn']] : []);
      await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = false WHERE "schoolId" = $1`, [k.school]);
      const was = await k.everything();
      let result!: Awaited<ReturnType<typeof cards.split>>;
      const splitting = await statementsDuring(async () => { result = await cards.split({ lessonIds: classes.slice(0, own).map((_, index) => k.kid(`H${index}`)), from: ahead('2026-08-31'), to: ahead('2026-11-02'), ...FRIDAY }, k.caller); });
      assert.equal(result.undo.halves.length, own + other);
      const merging = await statementsDuring(async () => void (await cards.merge(result.undo, k.caller)));
      assert.deepEqual(await k.everything(), was);
      console.log(`      (bd-j) statements in a period at ${own}+${other}, the split / the Ångra: ${splitting}/${merging}, budget ${MASS_EDIT_STATEMENT_BUDGET}`);
      assert.ok(splitting <= MASS_EDIT_STATEMENT_BUDGET, `the split of ${own}+${other} sent ${splitting} statements`);
      assert.ok(merging <= MASS_EDIT_STATEMENT_BUDGET, `the Ångra of ${own}+${other} sent ${merging} statements`);
      await k.done();
    }
  });

  await check("(bd-l) the Ångra after a colleague moved the part card, or removed a half, and the Ångra said twice, is refused BLOCK_SPLIT_CHANGED and writes nothing (g686 F5)", async () => {
    const k = await school('l', SPRAK, SPRAKVAL);
    const result = await cards.split({ lessonIds: tuesday(k), from: FROM, ...FRIDAY }, k.caller);
    const asSplit = await k.everything();
    const partIds = result.undo.cards[0]!.lessonIds;
    // A colleague moves the part card on to Wednesday: taking the split back would take that away without a word.
    await masters.moveBlockCard({ lessonIds: partIds, dayOfWeek: 3, startTime: '09:00', endTime: '10:00' }, k.caller);
    const movedOn = await k.everything();
    assert.deepEqual(await refused(() => cards.merge(result.undo, k.caller)), { status: 409, code: 'BLOCK_SPLIT_CHANGED' });
    assert.deepEqual(await k.everything(), movedOn, 'nothing was written');
    await masters.moveBlockCard({ lessonIds: partIds, ...FRIDAY }, k.caller);
    // A half is removed.
    await masters.remove(result.undo.halves[0]!.partIds[0]!, k.caller);
    const without = await k.everything();
    assert.deepEqual(await refused(() => cards.merge(result.undo, k.caller)), { status: 409, code: 'BLOCK_SPLIT_CHANGED' });
    assert.deepEqual(await k.everything(), without, 'nothing was written');
    assert.ok(without.masters.length < asSplit.masters.length);
    await k.done();
    // Said twice.
    const again = await school('l2', SPRAK, SPRAKVAL);
    const split = await cards.split({ lessonIds: tuesday(again), from: FROM, ...FRIDAY }, again.caller);
    await cards.merge(split.undo, again.caller);
    const was = await again.everything();
    assert.deepEqual(await refused(() => cards.merge(split.undo, again.caller)), { status: 409, code: 'BLOCK_SPLIT_CHANGED' });
    assert.deepEqual(await again.everything(), was);
    await again.done();
  });

  await owner.end();
  process.exit(failures === 0 ? 0 : 1);
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
