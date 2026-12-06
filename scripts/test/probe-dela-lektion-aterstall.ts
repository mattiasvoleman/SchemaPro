/**
 * En återställning av en version som sparats FÖRE en delning (E6-2, g566) mot en riktig databas, som API-rollen, genom de riktiga tjänsterna.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-dela-lektion-aterstall.ts
 *
 *   (ra) versionen har lektionen som EN: en delning efter den, och en återställning ger tillbaka den första halvan med ALLA rader (de gamla och de kommande), med vikarie och
 *        anteckning kvar på sina rader, utan en enda rad utan lektion, utan en fråga om handarbete och utan en rad borttagen; en publicering från idag lägger ingen dubblett.
 *        Åtta gånger, för vilken halva som har den lägsta uuid:n avgjorde förr vilken som överlevde.
 *   (ra2) versionen sparades MELLAN två delningar (den håller A och B, och B har delats en gång till): en återställning slår ihop B:s halvor med alla rader, låter A vara och
 *        tar inte bort en rad. Åtta gånger, av samma skäl.
 *   (rb) versionen har HALVORNA (sparad efter delningen): en återställning rör dem inte (de slås inte ihop).
 *   (rc) halvorna skiljer sig åt (lärare från delningen) men versionen har en lektion: bandet slår ihop dem, varje rad står kvar under sitt id och går till lektionen som versionen har den (E6-2b).
 *   (rd) två lektioner av samma klass och ämne med samma veckor (måndag och onsdag), en av dem delad och dess senare halva med en annan lärare: varje rad får veckodag, tid och lärare av lektionen den
 *        hänger på, vilken ordning versionen än listar lektionerna i och vilken av dem som är delad (g634: nyckeln för "hela lektionen" hade ingen dag och tid, så en körning fick den andra lektionens).
 */
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { CalendarService } from '../../src/calendar/calendar.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import type { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-dela-aterstall';
const WORLD: World = {
  classes: [{ key: '7A', grade: 7 }],
  teachers: ['T1', 'T2'],
  rooms: ['R1'],
  subjects: ['Matematik'],
  pupils: [{ key: 'P1', class: '7A' }],
  lessons: [{ key: 'L1', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 1, start: '11:00', minutes: 45 }],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
  meals: [],
};
const WORLD2: World = {
  ...WORLD,
  teachers: ['T1', 'T2', 'T3'],
  rooms: ['R1', 'R2'],
  lessons: [
    { key: 'L1', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 1, start: '08:00', minutes: 45 },
    { key: 'L2', class: '7A', subject: 'Matematik', teacher: 'T2', room: 'R2', day: 3, start: '10:00', minutes: 45 },
  ],
};
const YEAR = { from: '2026-08-15', to: '2027-06-11' };

let failures = 0;
async function check(label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
    console.log(`ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${label}\n     ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  }
}

async function main(): Promise<void> {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  const realtime = { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
  const splits = new LessonSplitService(api, realtime);
  const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
  const versions = new ScheduleVersionsService(api, notifications);
  const calendar = new CalendarService(api);
  const q = async <T extends object = Record<string, never>>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query(sql, params)).rows as T[];
  const world = async (suffix: string, shape: World = WORLD) => {
    const slug = `${SLUG}-${suffix}`;
    await q(`DELETE FROM "Schools" WHERE slug = $1`, [slug]);
    const a = await plant(owner, slug, shape);
    await q(`INSERT INTO "PublicationSettings" ("schoolId", "directReachAcknowledgedAt", "updatedAt") VALUES ($1, now(), now()) ON CONFLICT ("schoolId") DO UPDATE SET "directReachAcknowledgedAt" = now()`, [a.school]);
    await calendar.publish({ academicYearId: a.year, fromDate: YEAR.from, toDate: YEAR.to } as never, a.caller);
    return a;
  };
  const count = async (sql: string, params: unknown[]) => Number((await q<{ n: string }>(sql, params))[0]!.n);
  /** Hand work on a row of the lesson after `after`: a note and a substitute in place of the lead. */
  const handWork = async (a: Awaited<ReturnType<typeof world>>, lesson: string, after: string, label: string) => {
    const row = (await q<{ id: string }>(`SELECT id FROM "CalendarLessons" WHERE "masterLessonId" = $1 AND date > $2 ORDER BY date LIMIT 1`, [lesson, after]))[0]!.id;
    await q(`UPDATE "CalendarLessons" SET note = $2 WHERE id = $1`, [row, label]);
    await q(`DELETE FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = $1 AND role = 'LEAD'`, [row]);
    await q(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, 'SUBSTITUTE')`, [a.school, row, a.teacherId.get('T2')!]);
    return row;
  };

  try {
    await check('(ra) a version from before the cut: a restore gives back the first half with every row, the hand work where it was, no row without a lesson, and no question', async () => {
      for (let round = 0; round < 8; round += 1) {
        const a = await world(`a${round}`);
        const L1 = a.lessonId.get('L1')!;
        const rowsBefore = await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "schoolId" = $1`, [a.school]);
        const version = await versions.create(a.year, 'före delningen', a.caller);
        const cut = await splits.split(L1, { from: '2026-12-14' }, a.caller);
        const early = await handWork(a, L1, '2026-12-01', 'hand-tidig');
        const late = await handWork(a, cut.middle.id, '2026-12-20', 'hand-sen');
        const restored = await versions.restore(version.id, a.caller);
        const where = `round ${round}`;
        assert.deepEqual([restored.calendar?.removed, restored.calendar?.handChanged], [0, 0], `${where}: nothing removed and no hand work lost: ${JSON.stringify(restored.calendar)}`);
        const lessons = await q<{ id: string; s: string | null; e: string | null }>(`SELECT id, "startDate"::text s, "endDate"::text e FROM "MasterLessons" WHERE "schoolId" = $1`, [a.school]);
        assert.deepEqual(lessons.map((l) => [l.id, l.s, l.e]), [[L1, null, null]], `${where}: one lesson, the first half, with the whole year`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "schoolId" = $1 AND "masterLessonId" IS NULL`, [a.school]), 0, `${where}: no row without a lesson`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "schoolId" = $1 AND "masterLessonId" = $2`, [a.school, L1]), rowsBefore, `${where}: every row is on the lesson`);
        for (const [row, label] of [[early, 'hand-tidig'], [late, 'hand-sen']] as const) {
          assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE id = $1 AND note = $2 AND "masterLessonId" = $3`, [row, label, L1]), 1, `${where}: the note of ${label} stands on its row`);
          assert.equal(await count(`SELECT count(*) n FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = $1 AND role = 'SUBSTITUTE'`, [row]), 1, `${where}: and its vikarie`);
        }
        await calendar.publish({ academicYearId: a.year, fromDate: '2026-11-30', toDate: YEAR.to } as never, a.caller);
        assert.equal(await count(`SELECT count(*) n FROM (SELECT "studentGroupId", date, "startsAt" FROM "CalendarLessons" WHERE "schoolId" = $1 GROUP BY 1, 2, 3 HAVING count(*) > 1) x`, [a.school]), 0, `${where}: a publication from today lays no lesson twice`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "schoolId" = $1`, [a.school]), rowsBefore, `${where}: and the rows are the ones there were`);
        await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
      }
    });

    await check('(ra2) a version saved between two cuts: a restore joins the two halves it holds as one, leaves the first half, and every row stays where its date says', async () => {
      for (let round = 0; round < 8; round += 1) {
        const a = await world(`d${round}`);
        const L1 = a.lessonId.get('L1')!;
        const where = `round ${round}`;
        const rowsBefore = await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "schoolId" = $1`, [a.school]);
        const first = await splits.split(L1, { from: '2026-12-14' }, a.caller);
        const onFirst = await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "masterLessonId" = $1`, [L1]);
        const version = await versions.create(a.year, 'mellan delningarna', a.caller);
        const second = await splits.split(first.middle.id, { from: '2027-02-15' }, a.caller);
        const late = await handWork(a, second.middle.id, '2027-03-01', 'hand-sen');
        const restored = await versions.restore(version.id, a.caller);
        assert.deepEqual([restored.calendar?.removed, restored.calendar?.handChanged], [0, 0], `${where}: ${JSON.stringify(restored.calendar)}`);
        const lessons = await q<{ id: string; s: string | null; e: string | null }>(`SELECT id, "startDate"::text s, "endDate"::text e FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY "startDate" NULLS FIRST`, [a.school]);
        assert.deepEqual(lessons.map((l) => [l.id, l.s, l.e]), [[L1, null, '2026-12-13'], [first.middle.id, '2026-12-14', null]], `${where}: the two lessons the version holds, with their own ids`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "masterLessonId" = $1`, [L1]), onFirst, `${where}: the first half has the rows it had`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "masterLessonId" = $1`, [first.middle.id]), rowsBefore - onFirst, `${where}: and the second has all the others`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE id = $1 AND note = 'hand-sen' AND "masterLessonId" = $2`, [late, first.middle.id]), 1, `${where}: the note stands on its row`);
        await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
      }
    });

    await check('(rb) a version from after the cut holds the halves: a restore leaves them as two lessons', async () => {
      const a = await world('b');
      const L1 = a.lessonId.get('L1')!;
      const cut = await splits.split(L1, { from: '2026-12-14' }, a.caller);
      const version = await versions.create(a.year, 'efter delningen', a.caller);
      await versions.restore(version.id, a.caller);
      const lessons = await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`, [a.school]);
      assert.deepEqual(lessons.map((l) => l.id).sort(), [L1, cut.middle.id].sort());
      assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "schoolId" = $1 AND "masterLessonId" IS NULL`, [a.school]), 0);
      await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
    });

    await check('(rc) halves that differ (another teacher from the cut) and a version with one lesson: the band joins them, every row stays under its id and goes to the lesson as the version has it (E6-2b)', async () => {
      for (let round = 0; round < 4; round += 1) {
        const a = await world(`c${round}`);
        const L1 = a.lessonId.get('L1')!;
        const t1 = a.teacherId.get('T1')!;
        const t2 = a.teacherId.get('T2')!;
        const where = `round ${round}`;
        const rowsBefore = await q<{ id: string; date: string }>(`SELECT id, date::text FROM "CalendarLessons" WHERE "schoolId" = $1 ORDER BY date`, [a.school]);
        const version = await versions.create(a.year, 'före delningen', a.caller);
        const cut = await splits.split(L1, { from: '2026-12-14' }, a.caller);
        // The later half has another teacher: the lesson and its rows, as a change of the half in Direkt leaves them.
        await q(`UPDATE "MasterLessons" SET "teacherId" = $2 WHERE id = $1`, [cut.middle.id, t2]);
        await q(`UPDATE "CalendarLessonTeachers" SET "teacherId" = $2 WHERE role = 'LEAD' AND "calendarLessonId" IN (SELECT id FROM "CalendarLessons" WHERE "masterLessonId" = $1)`, [cut.middle.id, t2]);
        const held = await handWork(a, cut.middle.id, '2027-03-01', 'hand-sen');
        const before = await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "masterLessonId" = $1`, [cut.middle.id]);
        const restored = await versions.restore(version.id, a.caller);
        const where2 = `${where}: ${JSON.stringify(restored.calendar)}`;
        assert.equal(restored.calendar?.removed, 0, `${where2}: no row is taken`);
        // The rows that the band moved are counted in what the school is told (every row of the later half but the one a vikarie holds), and the pupil of the class is told once.
        assert.equal(restored.calendar?.moved, before - 1, `${where2}: the rows moved as the lesson are counted`);
        assert.equal(restored.calendar?.told, 1, `${where2}: the class is told once`);
        assert.equal(await count(`SELECT count(*) n FROM "MasterLessons" WHERE "schoolId" = $1`, [a.school]), 1, `${where}: one lesson remains`);
        const lesson = (await q<{ id: string; s: string | null; e: string | null; t: string }>(`SELECT id, "startDate"::text s, "endDate"::text e, "teacherId" t FROM "MasterLessons" WHERE "schoolId" = $1`, [a.school]))[0]!;
        assert.deepEqual([lesson.id, lesson.s, lesson.e, lesson.t], [L1, null, null, t1], `${where}: the first half, with the version's window and teacher`);
        const rowsAfter = await q<{ id: string; m: string | null }>(`SELECT id, "masterLessonId" m FROM "CalendarLessons" WHERE "schoolId" = $1`, [a.school]);
        assert.deepEqual(rowsAfter.map((row) => row.id).sort(), rowsBefore.map((row) => row.id).sort(), `${where}: the same rows`);
        assert.ok(rowsAfter.every((row) => row.m === L1), `${where}: every row on the lesson`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" c WHERE c."masterLessonId" = $1 AND c.date >= '2026-12-14' AND c.id <> $2 AND NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c.id AND t.role = 'LEAD' AND t."teacherId" = $3)`, [L1, held, t1]), 0, `${where}: the rows from the cut have the version's teacher`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" c JOIN "CalendarLessonTeachers" t ON t."calendarLessonId" = c.id WHERE c.id = $1 AND t.role = 'SUBSTITUTE' AND c.note = 'hand-sen'`, [held]), 1, `${where}: the vikarie and the note stay on their row`);
        assert.ok(before > 0);
        await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
      }
    });

    await check('(rd) two lessons of one class and subject, one cut and its later half given another teacher: every row gets the weekday, the clock and the teacher of the lesson it hangs on, in whatever order the version lists them', async () => {
      for (const order of [['L1', 'L2'], ['L2', 'L1']] as const) {
        for (const cutKey of ['L1', 'L2'] as const) {
          const a = await world(`d${order.join('')}${cutKey}`, { ...WORLD2, lessons: order.map((key) => WORLD2.lessons.find((lesson) => lesson.key === key)!) });
          const where = `order ${order.join(',')}, ${cutKey} cut`;
          const t3 = a.teacherId.get('T3')!;
          const version = await versions.create(a.year, 'före delningen', a.caller);
          const cut = await splits.split(a.lessonId.get(cutKey)!, { from: '2026-12-14' }, a.caller);
          await q(`UPDATE "MasterLessons" SET "teacherId" = $2 WHERE id = $1`, [cut.middle.id, t3]);
          await q(`UPDATE "CalendarLessonTeachers" SET "teacherId" = $2 WHERE role = 'LEAD' AND "calendarLessonId" IN (SELECT id FROM "CalendarLessons" WHERE "masterLessonId" = $1)`, [cut.middle.id, t3]);
          await versions.restore(version.id, a.caller, { confirmHandChanged: 1_000_000 });
          assert.equal(await count(`SELECT count(*) n FROM "MasterLessons" WHERE "schoolId" = $1`, [a.school]), 2, `${where}: the two lessons the version holds remain`);
          const wrong = await q<{ date: string }>(
            `SELECT c.date::text FROM "CalendarLessons" c JOIN "MasterLessons" m ON m.id = c."masterLessonId"
              WHERE c."schoolId" = $1
                AND (extract(isodow from c.date)::int <> m."dayOfWeek"
                     OR to_char(c."startsAt" AT TIME ZONE 'Europe/Stockholm', 'HH24:MI') <> to_char(m."startTime", 'HH24:MI')
                     OR NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c.id AND t.role = 'LEAD' AND t."teacherId" = m."teacherId"))
              ORDER BY c.date`,
            [a.school],
          );
          assert.deepEqual(wrong.map((row) => row.date), [], `${where}: rows that do not say what their lesson says`);
          assert.equal(await count(`SELECT count(*) n FROM (SELECT date, "startsAt" FROM "CalendarLessons" WHERE "schoolId" = $1 GROUP BY 1, 2 HAVING count(*) > 1) x`, [a.school]), 0, `${where}: no lesson twice at one time`);
          await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
        }
      }
    });

  } finally {
    await q(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${SLUG}-%`]).catch(() => undefined);
    await owner.end();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed.`);
    process.exit(1);
  }
  process.exit(0);
}

void main();
