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
 *   (re) versionen sparades EFTER delningen och lektionen är hel igen (halvorna är ihopslagna): en återställning delar den i de halvor versionen har, varje rad med sin vikarie och anteckning går till halvan som har
 *        dess datum, ingen rad tas och inget handarbete går förlorat, och bandet sätts (E6-2b, del 3). Åtta gånger, för vilken halva som liknar lektionen mest avgjorde förr vilken som fick raderna.
 *   (re2) halvorna skiljer sig åt (en annan lärare från delningen) och året har lektionen hel efter en återställning av en version från före delningen: den andra halvans rader får versionens lärare,
 *        vikarie och anteckning står kvar på sina rader, och ingen rad tas.
 *   (re4) året har bara den första halvan (den senare är borttagen) och versionen har båda: den senare görs ny med bandet till den första halvan som året har, och den första står kvar som den är.
 *   (re3) versionen har tre halvor (delad två gånger) och året lektionen hel: tre lektioner kommer tillbaka, med bandet i en kedja (den tredje delad från den andra), och raderna hos halvan som har deras datum.
 *   (re5) året har den första halvan och de två andra som en lektion, versionen har tre halvor (en delning med period namnger den första för båda): delen av kedjan delas, varje rad går till halvan som har dess datum, och den sista halvan delas från lektionen som håller dess rader (g642).
 *   (re6) en lektion på en söndag: söndagen som slutar en halva, och söndagen före ett snitt, hör till halvan vars sista dag de är (g642).
 *   (re7) året är delat på ett annat datum än versionen (g642 F2, omsnittet): raderna mellan de två snitten byter halva, varje vikarie och anteckning står kvar på sin rad och ingen rad tas.
 *   (re8) detsamma när de senare halvorna har en annan lärare och en annan veckodag än den första: en rad mellan snitten går till halvan som har dess datum, med versionens halvas veckodag och lärare.
 *   (re10) en halva som året delat ur en halva som går (g659b F2): versionen håller lektionen delad den 14 december, året den 12 oktober och den 14 december, och en återställning slår ihop de två första halvorna: halvan som delats ur den som gick är delad ur den första, i tabellen, och ingen rad tas och inget handarbete går förlorat.
 *   (re12) bandet i tabellen efter den andra vägen (g666 L-7): året har tre halvor, den andra med en annan lärare och den tredje delad ur den andra, och versionen håller de två första som EN lektion och den tredje som den är: en återställning slår ihop de två första (bandet, `joinBandedHalves`) och halvan som delats ur den som gick är delad ur den första, i tabellen (inte släppt: SET NULL), ingen rad tas och inget handarbete går förlorat.
 *   (re9) två lektioner av samma klass och ämne med samma veckor (måndag och onsdag), den ena med snitt som korsar versionens och den andra delad som versionen delar den (g655): omsnittet gäller bara
 *        den som korsar, vilken av dem det är och vilken ordning id:n än har, och den andra lektionens halvor behåller sina id:n (förut gjorde id-ordningen att den som stod som versionen har den slogs ihop
 *        och delades om medan den som korsade lämnades): ingen rad tas, varje vikarie och anteckning står kvar, och varje rad hänger på halvan som har dess datum. Provet kör Direkt (Utkast prövas av (dv) och (dq)); id:n slumpas, så
 *        ordningen styrs av enhetsproven i restore-halves.spec.ts, inte här.
 *   (rd) två lektioner av samma klass och ämne med samma veckor (måndag och onsdag), en av dem delad och dess senare halva med en annan lärare: varje rad får veckodag, tid och lärare av lektionen den
 *        hänger på, vilken ordning versionen än listar lektionerna i och vilken av dem som är delad (g634: nyckeln för "hela lektionen" hade ingen dag och tid, så en körning fick den andra lektionens).
 */
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { CalendarService } from '../../src/calendar/calendar.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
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
const YEAR = { from: '2082-08-15', to: '2083-06-11' };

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
  const splits = new LessonSplitService(api, realtime, new MasterLessonsService(api, realtime as never, { childrenToName: async () => new Map(), recipientsForLessons: async () => [], notifyUsers: async () => undefined } as never));
  const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
  const versions = new ScheduleVersionsService(api, notifications);
  const calendar = new CalendarService(api);
  const q = async <T extends object = Record<string, never>>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query(sql, params)).rows as T[];
  const world = async (suffix: string, shape: World = WORLD, prepare?: (a: Awaited<ReturnType<typeof plant>>) => Promise<void>) => {
    const slug = `${SLUG}-${suffix}`;
    await q(`DELETE FROM "Schools" WHERE slug = $1`, [slug]);
    const a = await plant(owner, slug, shape);
    // The läsår lies in 2082, the calendar of 2026 again (the 28-year cycle: every Monday is a Monday), so that no day of it is past however long this probe stays in CI: a restore leaves a row that has
    // begun where it is, and the probe's dates in 2026 were past from 2026-12-14 on (g642: (rc) and (rd) failed).
    await q(`UPDATE "AcademicYears" SET "startDate" = $2::date, "endDate" = $3::date WHERE id = $1`, [a.year, YEAR.from, YEAR.to]);
    if (prepare) await prepare(a);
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
        const cut = await splits.split(L1, { from: '2082-12-14' }, a.caller);
        const early = await handWork(a, L1, '2082-12-01', 'hand-tidig');
        const late = await handWork(a, cut.middle.id, '2082-12-20', 'hand-sen');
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
        await calendar.publish({ academicYearId: a.year, fromDate: '2082-11-30', toDate: YEAR.to } as never, a.caller);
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
        const first = await splits.split(L1, { from: '2082-12-14' }, a.caller);
        const onFirst = await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "masterLessonId" = $1`, [L1]);
        const version = await versions.create(a.year, 'mellan delningarna', a.caller);
        const second = await splits.split(first.middle.id, { from: '2083-02-15' }, a.caller);
        const late = await handWork(a, second.middle.id, '2083-03-01', 'hand-sen');
        const restored = await versions.restore(version.id, a.caller);
        assert.deepEqual([restored.calendar?.removed, restored.calendar?.handChanged], [0, 0], `${where}: ${JSON.stringify(restored.calendar)}`);
        const lessons = await q<{ id: string; s: string | null; e: string | null }>(`SELECT id, "startDate"::text s, "endDate"::text e FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY "startDate" NULLS FIRST`, [a.school]);
        assert.deepEqual(lessons.map((l) => [l.id, l.s, l.e]), [[L1, null, '2082-12-13'], [first.middle.id, '2082-12-14', null]], `${where}: the two lessons the version holds, with their own ids`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "masterLessonId" = $1`, [L1]), onFirst, `${where}: the first half has the rows it had`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "masterLessonId" = $1`, [first.middle.id]), rowsBefore - onFirst, `${where}: and the second has all the others`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE id = $1 AND note = 'hand-sen' AND "masterLessonId" = $2`, [late, first.middle.id]), 1, `${where}: the note stands on its row`);
        await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
      }
    });

    await check('(rb) a version from after the cut holds the halves: a restore leaves them as two lessons', async () => {
      const a = await world('b');
      const L1 = a.lessonId.get('L1')!;
      const cut = await splits.split(L1, { from: '2082-12-14' }, a.caller);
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
        const cut = await splits.split(L1, { from: '2082-12-14' }, a.caller);
        // The later half has another teacher: the lesson and its rows, as a change of the half in Direkt leaves them.
        await q(`UPDATE "MasterLessons" SET "teacherId" = $2 WHERE id = $1`, [cut.middle.id, t2]);
        await q(`UPDATE "CalendarLessonTeachers" SET "teacherId" = $2 WHERE role = 'LEAD' AND "calendarLessonId" IN (SELECT id FROM "CalendarLessons" WHERE "masterLessonId" = $1)`, [cut.middle.id, t2]);
        const held = await handWork(a, cut.middle.id, '2083-03-01', 'hand-sen');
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
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" c WHERE c."masterLessonId" = $1 AND c.date >= '2082-12-14' AND c.id <> $2 AND NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c.id AND t.role = 'LEAD' AND t."teacherId" = $3)`, [L1, held, t1]), 0, `${where}: the rows from the cut have the version's teacher`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" c JOIN "CalendarLessonTeachers" t ON t."calendarLessonId" = c.id WHERE c.id = $1 AND t.role = 'SUBSTITUTE' AND c.note = 'hand-sen'`, [held]), 1, `${where}: the vikarie and the note stay on their row`);
        assert.ok(before > 0);
        await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
      }
    });

    /** The class's rows by date, with the lesson each hangs on. */
    const rowsOf = async (school: string) => q<{ id: string; date: string; m: string | null }>(`SELECT id, date::text, "masterLessonId" m FROM "CalendarLessons" WHERE "schoolId" = $1 ORDER BY date, id`, [school]);
    const lessonsOf = async (school: string) => q<{ id: string; s: string | null; e: string | null; b: string | null; t: string | null }>(
      `SELECT id, "startDate"::text s, "endDate"::text e, "splitOfId" b, "teacherId" t FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY "startDate" NULLS FIRST`,
      [school],
    );

    await check('(re) a version from after the cut and the lesson whole again: a restore cuts it in the version\'s halves, every row with its vikarie and note goes to the half that has its date, and nothing is taken', async () => {
      for (let round = 0; round < 8; round += 1) {
        const a = await world(`e${round}`);
        const L1 = a.lessonId.get('L1')!;
        const where = `round ${round}`;
        const cut = await splits.split(L1, { from: '2082-12-14' }, a.caller);
        const version = await versions.create(a.year, 'efter delningen', a.caller);
        await splits.merge({ firstId: L1, secondId: cut.middle.id }, a.caller);
        assert.equal(await count(`SELECT count(*) n FROM "MasterLessons" WHERE "schoolId" = $1`, [a.school]), 1, `${where}: the lesson is whole again`);
        const early = await handWork(a, L1, '2082-12-01', 'hand-tidig');
        const late = await handWork(a, L1, '2082-12-20', 'hand-sen');
        const rowsBefore = await rowsOf(a.school);
        const restored = await versions.restore(version.id, a.caller);
        const said = `${where}: ${JSON.stringify(restored.calendar)}`;
        assert.deepEqual([restored.calendar?.removed, restored.calendar?.handChanged], [0, 0], `${said}: no row taken and no hand work lost`);
        assert.equal(restored.calendar?.told, 0, `${said}: nobody is told, no row moved in its place`);
        const lessons = await lessonsOf(a.school);
        assert.equal(lessons.length, 2, `${where}: the two halves the version holds`);
        assert.deepEqual([lessons[0]!.id, lessons[0]!.s, lessons[0]!.e, lessons[0]!.b], [L1, null, '2082-12-13', null], `${where}: the lesson is the first half, with its own id`);
        const later = lessons[1]!;
        assert.deepEqual([later.s, later.e, later.b], ['2082-12-14', null, L1], `${where}: the second half has the weeks from the cut and the band to the first`);
        const rowsAfter = await rowsOf(a.school);
        assert.deepEqual(rowsAfter.map((row) => row.id), rowsBefore.map((row) => row.id), `${where}: the same rows`);
        for (const row of rowsAfter) assert.equal(row.m, row.date >= '2082-12-14' ? later.id : L1, `${where}: the row of ${row.date} hangs on the half that has its date`);
        for (const [row, label, half] of [[early, 'hand-tidig', L1], [late, 'hand-sen', later.id]] as const) {
          assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE id = $1 AND note = $2 AND "masterLessonId" = $3`, [row, label, half]), 1, `${where}: the note of ${label} stands on its row, on its half`);
          assert.equal(await count(`SELECT count(*) n FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = $1 AND role = 'SUBSTITUTE'`, [row]), 1, `${where}: and its vikarie`);
        }
        await calendar.publish({ academicYearId: a.year, fromDate: '2082-11-30', toDate: YEAR.to } as never, a.caller);
        assert.equal(await count(`SELECT count(*) n FROM (SELECT "studentGroupId", date, "startsAt" FROM "CalendarLessons" WHERE "schoolId" = $1 GROUP BY 1, 2, 3 HAVING count(*) > 1) x`, [a.school]), 0, `${where}: a publication from today lays no lesson twice`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "schoolId" = $1`, [a.school]), rowsBefore.length, `${where}: and the rows are the ones there were`);
        await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
      }
    });

    await check('(re2) halves that differ (another teacher from the cut), the lesson whole again: the later half\'s rows get the version\'s teacher, a vikarie and a note stay on their row, and nothing is taken', async () => {
      for (let round = 0; round < 4; round += 1) {
        const a = await world(`f${round}`);
        const L1 = a.lessonId.get('L1')!;
        const t1 = a.teacherId.get('T1')!;
        const t2 = a.teacherId.get('T2')!;
        const where = `round ${round}`;
        const before = await versions.create(a.year, 'före delningen', a.caller);
        const cut = await splits.split(L1, { from: '2082-12-14' }, a.caller);
        await q(`UPDATE "MasterLessons" SET "teacherId" = $2 WHERE id = $1`, [cut.middle.id, t2]);
        await q(`UPDATE "CalendarLessonTeachers" SET "teacherId" = $2 WHERE role = 'LEAD' AND "calendarLessonId" IN (SELECT id FROM "CalendarLessons" WHERE "masterLessonId" = $1)`, [cut.middle.id, t2]);
        const version = await versions.create(a.year, 'efter delningen', a.caller);
        // Back to the whole lesson by the version from before the cut (the band joins the halves), and hand work on rows from the cut.
        await versions.restore(before.id, a.caller);
        assert.equal(await count(`SELECT count(*) n FROM "MasterLessons" WHERE "schoolId" = $1`, [a.school]), 1, `${where}: the lesson is whole again`);
        const held = await handWork(a, L1, '2083-03-01', 'hand-sen');
        const rowsBefore = await rowsOf(a.school);
        const restored = await versions.restore(version.id, a.caller);
        const said = `${where}: ${JSON.stringify(restored.calendar)}`;
        assert.equal(restored.calendar?.removed, 0, `${said}: no row is taken`);
        assert.equal(restored.calendar?.handChanged, 0, `${said}: and no hand work is lost`);
        const lessons = await lessonsOf(a.school);
        assert.deepEqual(lessons.map((lesson) => [lesson.s, lesson.e, lesson.t]), [[null, '2082-12-13', t1], ['2082-12-14', null, t2]], `${where}: the halves the version holds, each with its teacher`);
        const later = lessons[1]!;
        assert.equal(later.b, L1, `${where}: cut from the first`);
        const rowsAfter = await rowsOf(a.school);
        assert.deepEqual(rowsAfter.map((row) => row.id), rowsBefore.map((row) => row.id), `${where}: the same rows`);
        for (const row of rowsAfter) assert.equal(row.m, row.date >= '2082-12-14' ? later.id : L1, `${where}: the row of ${row.date} hangs on the half that has its date`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" c WHERE c."masterLessonId" = $1 AND c.id <> $2 AND NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c.id AND t.role = 'LEAD' AND t."teacherId" = $3)`, [later.id, held, t2]), 0, `${where}: the later half's rows have its teacher`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" c WHERE c."masterLessonId" = $1 AND NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c.id AND t.role = 'LEAD' AND t."teacherId" = $2)`, [L1, t1]), 0, `${where}: the first half's rows keep theirs`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" c JOIN "CalendarLessonTeachers" t ON t."calendarLessonId" = c.id WHERE c.id = $1 AND t.role = 'SUBSTITUTE' AND c.note = 'hand-sen' AND c."masterLessonId" = $2`, [held, later.id]), 1, `${where}: the vikarie and the note stay on their row`);
        await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
      }
    });

    await check('(re3) a version of three halves (cut twice), the lesson whole again: three lessons come back with the band in a chain, and each row goes to the half that has its date', async () => {
      for (let round = 0; round < 4; round += 1) {
        const a = await world(`g${round}`);
        const L1 = a.lessonId.get('L1')!;
        const where = `round ${round}`;
        const first = await splits.split(L1, { from: '2082-12-14' }, a.caller);
        const second = await splits.split(first.middle.id, { from: '2083-02-15' }, a.caller);
        const version = await versions.create(a.year, 'efter delningarna', a.caller);
        await splits.merge({ firstId: L1, secondId: first.middle.id }, a.caller);
        await splits.merge({ firstId: L1, secondId: second.middle.id }, a.caller);
        assert.equal(await count(`SELECT count(*) n FROM "MasterLessons" WHERE "schoolId" = $1`, [a.school]), 1, `${where}: the lesson is whole again`);
        const mid = await handWork(a, L1, '2083-01-04', 'hand-mitt');
        const late = await handWork(a, L1, '2083-03-01', 'hand-sen');
        const rowsBefore = await rowsOf(a.school);
        const restored = await versions.restore(version.id, a.caller);
        assert.deepEqual([restored.calendar?.removed, restored.calendar?.handChanged], [0, 0], `${where}: ${JSON.stringify(restored.calendar)}`);
        const lessons = await lessonsOf(a.school);
        assert.deepEqual(lessons.map((lesson) => [lesson.s, lesson.e]), [[null, '2082-12-13'], ['2082-12-14', '2083-02-14'], ['2083-02-15', null]], `${where}: the three halves`);
        assert.deepEqual([lessons[0]!.id, lessons[0]!.b, lessons[1]!.b, lessons[2]!.b], [L1, null, L1, lessons[1]!.id], `${where}: the band is a chain: the third half is cut from the second`);
        const rowsAfter = await rowsOf(a.school);
        assert.deepEqual(rowsAfter.map((row) => row.id), rowsBefore.map((row) => row.id), `${where}: the same rows`);
        const halfOf = (date: string) => (date >= '2083-02-15' ? lessons[2]!.id : date >= '2082-12-14' ? lessons[1]!.id : L1);
        for (const row of rowsAfter) assert.equal(row.m, halfOf(row.date), `${where}: the row of ${row.date} hangs on the half that has its date`);
        for (const [row, label] of [[mid, 'hand-mitt'], [late, 'hand-sen']] as const) {
          assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" c JOIN "CalendarLessonTeachers" t ON t."calendarLessonId" = c.id WHERE c.id = $1 AND c.note = $2 AND t.role = 'SUBSTITUTE'`, [row, label]), 1, `${where}: ${label} keeps its note and its vikarie`);
        }
        await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
      }
    });

    await check('(re4) the year has the first half only (the later one is gone) and the version has both: the later half is made with the band to the lesson the year has, and the first stays as it is', async () => {
      for (let round = 0; round < 4; round += 1) {
        const a = await world(`h${round}`);
        const L1 = a.lessonId.get('L1')!;
        const where = `round ${round}`;
        const cut = await splits.split(L1, { from: '2082-12-14' }, a.caller);
        const version = await versions.create(a.year, 'efter delningen', a.caller);
        // The later half goes with its rows (as a removal in Direkt takes them): what is left is the first half, as the version has it.
        await q(`DELETE FROM "CalendarLessons" WHERE "masterLessonId" = $1`, [cut.middle.id]);
        await q(`DELETE FROM "MasterLessons" WHERE id = $1`, [cut.middle.id]);
        const kept = await rowsOf(a.school);
        const restored = await versions.restore(version.id, a.caller);
        assert.deepEqual([restored.calendar?.removed, restored.calendar?.handChanged], [0, 0], `${where}: ${JSON.stringify(restored.calendar)}`);
        const lessons = await lessonsOf(a.school);
        assert.equal(lessons.length, 2, `${where}: the two halves the version holds`);
        assert.deepEqual([lessons[0]!.id, lessons[0]!.s, lessons[0]!.e, lessons[0]!.b], [L1, null, '2082-12-13', null], `${where}: the first half as it was`);
        assert.deepEqual([lessons[1]!.s, lessons[1]!.e, lessons[1]!.b], ['2082-12-14', null, L1], `${where}: the later half is made, with the band to the first`);
        assert.deepEqual((await rowsOf(a.school)).map((row) => row.id), kept.map((row) => row.id), `${where}: no row is touched, none is laid`);
        await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
      }
    });

    await check('(re5) the year has the first half and the other two as one lesson, the version has three halves (a cut with a period names the first half for both): the part of the chain is cut, every row goes to the half that has its date, and the last half is cut from the lesson that holds its rows', async () => {
      for (let round = 0; round < 2; round += 1) {
        const a = await world(`i${round}`);
        const L1 = a.lessonId.get('L1')!;
        const where = `round ${round}`;
        const cut = await splits.split(L1, { from: '2082-12-14', to: '2083-02-14' }, a.caller);
        const version = await versions.create(a.year, 'tre delar', a.caller);
        await splits.merge({ firstId: cut.middle.id, secondId: cut.after!.id }, a.caller);
        const late = await handWork(a, cut.middle.id, '2083-03-01', 'hand-sen');
        assert.equal(await count(`SELECT count(*) n FROM "MasterLessons" WHERE "schoolId" = $1`, [a.school]), 2, `${where}: the year has the first half and the other two as one lesson`);
        const rowsBefore = await rowsOf(a.school);
        const restored = await versions.restore(version.id, a.caller);
        assert.deepEqual([restored.calendar?.removed, restored.calendar?.handChanged, restored.calendar?.told], [0, 0, 0], `${where}: ${JSON.stringify(restored.calendar)}`);
        const lessons = await lessonsOf(a.school);
        assert.deepEqual(lessons.map((l) => [l.s, l.e]), [[null, '2082-12-13'], ['2082-12-14', '2083-02-14'], ['2083-02-15', null]], `${where}: the three halves the version holds`);
        assert.deepEqual([lessons[0]!.id, lessons[1]!.id], [L1, cut.middle.id], `${where}: the first two keep their ids`);
        assert.equal(lessons[2]!.b, cut.middle.id, `${where}: the last half is cut from the lesson that holds the rows of its weeks`);
        const rowsAfter = await rowsOf(a.school);
        assert.deepEqual(rowsAfter.map((row) => row.id), rowsBefore.map((row) => row.id), `${where}: the same rows`);
        for (const row of rowsAfter) assert.equal(row.m, row.date >= '2083-02-15' ? lessons[2]!.id : row.date >= '2082-12-14' ? lessons[1]!.id : L1, `${where}: the row of ${row.date} hangs on the half that has its date`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" c JOIN "CalendarLessonTeachers" t ON t."calendarLessonId" = c.id WHERE c.id = $1 AND c.note = 'hand-sen' AND t.role = 'SUBSTITUTE' AND c."masterLessonId" = $2`, [late, lessons[2]!.id]), 1, `${where}: the note and the vikarie stand on their row, on the last half`);
        await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
      }
    });

    await check('(re6) a lesson on a Sunday: the Sunday that ends a half, and the Sunday before a cut, belong to the half whose last day they are', async () => {
      const a = await world('s', WORLD, async (planted) => {
        await q(`UPDATE "MasterLessons" SET "dayOfWeek" = 7 WHERE "schoolId" = $1`, [planted.school]);
      });
      const L1 = a.lessonId.get('L1')!;
      // 2083-02-14 is a Sunday: the last day of the middle half.
      const cut = await splits.split(L1, { from: '2082-12-14', to: '2083-02-14' }, a.caller);
      const version = await versions.create(a.year, 'tre delar, söndag', a.caller);
      await splits.merge({ firstId: L1, secondId: cut.middle.id }, a.caller);
      await splits.merge({ firstId: L1, secondId: cut.after!.id }, a.caller);
      assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "schoolId" = $1 AND date IN ('2082-12-13', '2083-02-14') AND "masterLessonId" = $2`, [a.school, L1]), 2, 'the two Sundays are the whole lesson\'s');
      const restored = await versions.restore(version.id, a.caller);
      assert.deepEqual([restored.calendar?.removed, restored.calendar?.handChanged], [0, 0], JSON.stringify(restored.calendar));
      const lessons = await lessonsOf(a.school);
      assert.equal(lessons.length, 3);
      const on = (date: string) => q<{ m: string }>(`SELECT "masterLessonId" m FROM "CalendarLessons" WHERE "schoolId" = $1 AND date = $2`, [a.school, date]);
      assert.equal((await on('2082-12-13'))[0]!.m, L1, 'the Sunday before the cut is the first half\'s');
      assert.equal((await on('2083-02-14'))[0]!.m, lessons[1]!.id, 'the Sunday that ends the middle half is the middle half\'s');
      for (const row of await rowsOf(a.school)) assert.equal(row.m, row.date >= '2083-02-15' ? lessons[2]!.id : row.date >= '2082-12-14' ? lessons[1]!.id : L1, `the row of ${row.date}`);
      await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
    });

    await check('(re7) the year is cut at another date than the version (g642 F2, the omsnitt): the rows between the two cuts change half, every vikarie and note stays on its row, and nothing is taken', async () => {
      for (let round = 0; round < 4; round += 1) {
        const a = await world(`g${round}`);
        const L1 = a.lessonId.get('L1')!;
        const where = `round ${round}`;
        // The version is cut on the 12th of October (a Monday), and the year, which was whole again, on the 15th of February.
        const cut = await splits.split(L1, { from: '2082-10-12' }, a.caller);
        const version = await versions.create(a.year, 'delad i oktober', a.caller);
        await splits.merge({ firstId: L1, secondId: cut.middle.id }, a.caller);
        const yearCut = await splits.split(L1, { from: '2083-02-15' }, a.caller);
        const early = await handWork(a, L1, '2082-09-20', 'hand-tidig');
        const between = await handWork(a, L1, '2082-12-01', 'hand-mellan');
        const late = await handWork(a, yearCut.middle.id, '2083-03-01', 'hand-sen');
        const rowsBefore = await rowsOf(a.school);
        const restored = await versions.restore(version.id, a.caller);
        const said = `${where}: ${JSON.stringify(restored.calendar)}`;
        assert.deepEqual([restored.calendar?.removed, restored.calendar?.handChanged], [0, 0], `${said}: no row taken and no hand work lost`);
        const lessons = await lessonsOf(a.school);
        assert.equal(lessons.length, 2, `${where}: the two halves the version holds`);
        assert.deepEqual([lessons[0]!.id, lessons[0]!.s, lessons[0]!.e, lessons[0]!.b], [L1, null, '2082-10-11', null], `${where}: the first half keeps its id and ends where the version cut`);
        const later = lessons[1]!;
        assert.deepEqual([later.s, later.e, later.b], ['2082-10-12', null, L1], `${where}: the later half has the weeks from the version's cut and the band to the first`);
        const rowsAfter = await rowsOf(a.school);
        assert.deepEqual(rowsAfter.map((row) => row.id), rowsBefore.map((row) => row.id), `${where}: the same rows`);
        for (const row of rowsAfter) assert.equal(row.m, row.date >= '2082-10-12' ? later.id : L1, `${where}: the row of ${row.date} hangs on the half that has its date`);
        for (const [row, label, half] of [[early, 'hand-tidig', L1], [between, 'hand-mellan', later.id], [late, 'hand-sen', later.id]] as const) {
          assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE id = $1 AND note = $2 AND "masterLessonId" = $3`, [row, label, half]), 1, `${where}: the note of ${label} stands on its row, on its half`);
          assert.equal(await count(`SELECT count(*) n FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = $1 AND role = 'SUBSTITUTE'`, [row]), 1, `${where}: and its vikarie`);
        }
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "schoolId" = $1 AND "masterLessonId" IS NULL`, [a.school]), 0, `${where}: no row without a lesson`);
        await calendar.publish({ academicYearId: a.year, fromDate: '2082-09-01', toDate: YEAR.to } as never, a.caller);
        assert.equal(await count(`SELECT count(*) n FROM (SELECT "studentGroupId", date, "startsAt" FROM "CalendarLessons" WHERE "schoolId" = $1 GROUP BY 1, 2, 3 HAVING count(*) > 1) x`, [a.school]), 0, `${where}: a publication lays no lesson twice`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "schoolId" = $1`, [a.school]), rowsBefore.length, `${where}: and the rows are the ones there were`);
        await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
      }
    });

    await check('(re8) the same, with the later halves another teacher and another weekday than the first: a row between the cuts goes to the half that has its date, with the weekday and the teacher of the version\'s half, and none is taken', async () => {
      for (let round = 0; round < 4; round += 1) {
        const a = await world(`h${round}`);
        const L1 = a.lessonId.get('L1')!;
        const t1 = a.teacherId.get('T1')!;
        const t2 = a.teacherId.get('T2')!;
        const where = `round ${round}`;
        /** A later half another teacher's and on Tuesdays: the lesson and its rows, as a change of the half in Direkt leaves them. */
        const change = async (half: string) => {
          await q(`UPDATE "MasterLessons" SET "teacherId" = $2, "dayOfWeek" = 2 WHERE id = $1`, [half, t2]);
          await q(`UPDATE "CalendarLessonTeachers" SET "teacherId" = $2 WHERE role = 'LEAD' AND "calendarLessonId" IN (SELECT id FROM "CalendarLessons" WHERE "masterLessonId" = $1)`, [half, t2]);
          await q(
            `UPDATE "CalendarLessons" SET date = date + 1, "startsAt" = "startsAt" + interval '1 day', "endsAt" = "endsAt" + interval '1 day' WHERE "masterLessonId" = $1`,
            [half],
          );
        };
        const whole = await versions.create(a.year, 'hel', a.caller);
        const cut = await splits.split(L1, { from: '2082-10-12' }, a.caller);
        await change(cut.middle.id);
        const version = await versions.create(a.year, 'delad i oktober, andra halvan på tisdagar', a.caller);
        await versions.restore(whole.id, a.caller, { confirmHandChanged: 1_000_000 });
        assert.equal(await count(`SELECT count(*) n FROM "MasterLessons" WHERE "schoolId" = $1`, [a.school]), 1, `${where}: whole again`);
        const yearCut = await splits.split(L1, { from: '2083-02-15' }, a.caller);
        await change(yearCut.middle.id);
        const held = await handWork(a, L1, '2082-12-01', 'hand-mellan');
        const rowsBefore = await rowsOf(a.school);
        const restored = await versions.restore(version.id, a.caller, { confirmHandChanged: 1_000_000 });
        const said = `${where}: ${JSON.stringify(restored.calendar)}`;
        assert.equal(restored.calendar?.removed, 0, `${said}: no row is taken`);
        const lessons = await lessonsOf(a.school);
        assert.equal(lessons.length, 2, `${where}: the two halves the version holds`);
        assert.deepEqual([lessons[0]!.s, lessons[0]!.e, lessons[0]!.t], [null, '2082-10-11', t1], `${where}: the first half`);
        assert.deepEqual([lessons[1]!.s, lessons[1]!.e, lessons[1]!.t], ['2082-10-12', null, t2], `${where}: the later half, with the version's teacher`);
        assert.equal(rowsBefore.length, (await rowsOf(a.school)).length, `${where}: as many rows as before`);
        const wrong = await q<{ date: string; m: string }>(
          `SELECT c.date::text, c."masterLessonId" m FROM "CalendarLessons" c JOIN "MasterLessons" l ON l.id = c."masterLessonId"
            WHERE c."schoolId" = $1
              AND (extract(isodow from c.date)::int <> l."dayOfWeek"
                   OR c.date < COALESCE(l."startDate", '1900-01-01') OR c.date > COALESCE(l."endDate", '2999-01-01')
                   OR (c.id <> $2 AND NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c.id AND t.role = 'LEAD' AND t."teacherId" = l."teacherId")))
            ORDER BY c.date`,
          [a.school, held],
        );
        assert.deepEqual(wrong, [], `${said}: every row stands on a weekday of its lesson, inside its weeks, with its lesson's teacher (but for the one a vikarie holds)`);
        assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" c JOIN "CalendarLessonTeachers" t ON t."calendarLessonId" = c.id WHERE c.id = $1 AND t.role = 'SUBSTITUTE' AND c.note = 'hand-mellan'`, [held]), 1, `${where}: the vikarie and the note stand on their row`);
        await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
      }
    });

    await check('(re9) two lessons of one class and subject, one whose cuts cross the version\'s and one cut as the version cuts it (g655): only the one that crosses is cut again, the other keeps every half and its id, and no row is taken, whichever lesson crosses', async () => {
      for (const crossing of ['L1', 'L2'] as const) {
        for (let round = 0; round < 3; round += 1) {
          const a = await world(`j${crossing}${round}`, WORLD2);
          const other = crossing === 'L1' ? 'L2' : 'L1';
          const X = a.lessonId.get(crossing)!;
          const Y = a.lessonId.get(other)!;
          const where = `${crossing} crosses, round ${round}`;
          // The version: the lesson that will cross is cut on the 12th of October, the other on the 14th of December.
          const cutX = await splits.split(X, { from: '2082-10-12' }, a.caller);
          const cutY = await splits.split(Y, { from: '2082-12-14' }, a.caller);
          const version = await versions.create(a.year, 'delade', a.caller);
          // The year: the crossing lesson whole again and cut on the 15th of February, the other as the version has it.
          await splits.merge({ firstId: X, secondId: cutX.middle.id }, a.caller);
          const yearCut = await splits.split(X, { from: '2083-02-15' }, a.caller);
          const early = await handWork(a, X, '2082-09-20', 'hand-tidig');
          const between = await handWork(a, X, '2082-12-01', 'hand-mellan');
          const late = await handWork(a, yearCut.middle.id, '2083-03-01', 'hand-sen');
          const otherEarly = await handWork(a, Y, '2082-09-20', 'hand-andra-tidig');
          const otherLate = await handWork(a, cutY.middle.id, '2083-01-10', 'hand-andra-sen');
          const rowsBefore = await rowsOf(a.school);
          const idsBefore = new Set((await lessonsOf(a.school)).map((l) => l.id));
          const restored = await versions.restore(version.id, a.caller);
          const said = `${where}: ${JSON.stringify(restored.calendar)}`;
          assert.deepEqual([restored.calendar?.removed, restored.calendar?.handChanged], [0, 0], `${said}: no row taken and no hand work lost`);
          const lessons = await q<{ id: string; s: string | null; e: string | null; d: number }>(`SELECT id, "startDate"::text s, "endDate"::text e, "dayOfWeek" d FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY "dayOfWeek", "startDate" NULLS FIRST`, [a.school]);
          assert.equal(lessons.length, 4, `${where}: the two lessons in two halves each`);
          const mine = lessons.filter((l) => l.d === (crossing === 'L1' ? 1 : 3));
          const theirs = lessons.filter((l) => l.d === (crossing === 'L1' ? 3 : 1));
          assert.deepEqual(mine.map((l) => [l.s, l.e]), [[null, '2082-10-11'], ['2082-10-12', null]], `${where}: the lesson that crosses is cut as the version cuts it`);
          assert.deepEqual(theirs.map((l) => [l.s, l.e]), [[null, '2082-12-13'], ['2082-12-14', null]], `${where}: the other lesson is cut as it was`);
          assert.deepEqual(theirs.map((l) => l.id), [Y, cutY.middle.id], `${where}: both halves of the lesson that stood as the version has it keep their ids`);
          assert.equal(mine[0]!.id, X, `${where}: the crossing lesson's first half keeps its id`);
          assert.equal(lessons.filter((l) => !idsBefore.has(l.id)).length, 1, `${where}: one half is made (the later half of the lesson that crosses) and no other`);
          const rowsAfter = await rowsOf(a.school);
          assert.deepEqual(rowsAfter.map((row) => row.id), rowsBefore.map((row) => row.id), `${where}: the same rows`);
          const wrong = await q<{ date: string }>(
            `SELECT c.date::text FROM "CalendarLessons" c JOIN "MasterLessons" l ON l.id = c."masterLessonId"
              WHERE c."schoolId" = $1 AND (extract(isodow from c.date)::int <> l."dayOfWeek" OR c.date < COALESCE(l."startDate", '1900-01-01') OR c.date > COALESCE(l."endDate", '2999-01-01'))
              ORDER BY c.date`,
            [a.school],
          );
          assert.deepEqual(wrong.map((row) => row.date), [], `${where}: every row stands on a weekday of its lesson and inside its weeks`);
          for (const [row, label] of [[early, 'hand-tidig'], [between, 'hand-mellan'], [late, 'hand-sen'], [otherEarly, 'hand-andra-tidig'], [otherLate, 'hand-andra-sen']] as const) {
            assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE id = $1 AND note = $2`, [row, label]), 1, `${where}: the note of ${label} stands on its row`);
            assert.equal(await count(`SELECT count(*) n FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = $1 AND role = 'SUBSTITUTE'`, [row]), 1, `${where}: and its vikarie`);
          }
          await calendar.publish({ academicYearId: a.year, fromDate: '2082-09-01', toDate: YEAR.to } as never, a.caller);
          assert.equal(await count(`SELECT count(*) n FROM (SELECT "studentGroupId", date, "startsAt" FROM "CalendarLessons" WHERE "schoolId" = $1 GROUP BY 1, 2, 3 HAVING count(*) > 1) x`, [a.school]), 0, `${where}: a publication lays no lesson twice`);
          assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE "schoolId" = $1`, [a.school]), rowsBefore.length, `${where}: and the rows are the ones there were`);
          await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
        }
      }
    });

    await check('(re10) a half the year cut from a half that goes (g659b F2): the version holds the lesson cut on the 14th of December, the year in the 12th of October and on the 14th of December, and a restore puts the first two halves together: the half cut from the one that went is cut from the first, in the table, and no row is taken', async () => {
      for (let round = 0; round < 3; round += 1) {
        const a = await world(`k${round}`);
        const L1 = a.lessonId.get('L1')!;
        const where = `round ${round}`;
        // The version: cut on the 14th of December. The year: whole again, then cut on the 12th of October, and the later half cut on the 14th of December, from the half the 12th of October made (the band names it).
        const v = await splits.split(L1, { from: '2082-12-14' }, a.caller);
        const version = await versions.create(a.year, 'delad i december', a.caller);
        await splits.merge({ firstId: L1, secondId: v.middle.id }, a.caller);
        const b = await splits.split(L1, { from: '2082-10-12' }, a.caller);
        const c = await splits.split(b.middle.id, { from: '2082-12-14' }, a.caller);
        const between = await handWork(a, b.middle.id, '2082-11-01', 'hand-mellan');
        const late = await handWork(a, c.middle.id, '2083-01-10', 'hand-sen');
        const rowsBefore = await rowsOf(a.school);
        const restored = await versions.restore(version.id, a.caller);
        const said = `${where}: ${JSON.stringify(restored.calendar)}`;
        assert.deepEqual([restored.calendar?.removed, restored.calendar?.handChanged], [0, 0], `${said}: no row taken and no hand work lost`);
        const lessons = await lessonsOf(a.school);
        assert.deepEqual(lessons.map((l) => [l.s, l.e]), [[null, '2082-12-13'], ['2082-12-14', null]], `${where}: the two halves the version holds`);
        assert.equal(lessons[0]!.id, L1, `${where}: the first half keeps its id`);
        // The band is in the table: the half cut from the one that went (b) is cut from the first, not let go of (SET NULL), and no half is cut from a lesson the school does not have.
        assert.equal(lessons[1]!.b, L1, `${where}: the later half is cut from the first`);
        const bands = await q<{ n: string }>(`SELECT count(*) n FROM "MasterLessons" l WHERE l."schoolId" = $1 AND l."splitOfId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "MasterLessons" o WHERE o.id = l."splitOfId")`, [a.school]);
        assert.equal(Number(bands[0]!.n), 0, `${where}: no band to a lesson that is gone`);
        const rowsAfter = await rowsOf(a.school);
        assert.deepEqual(rowsAfter.map((row) => row.id), rowsBefore.map((row) => row.id), `${where}: the same rows`);
        for (const row of rowsAfter) assert.equal(row.m, row.date >= '2082-12-14' ? lessons[1]!.id : L1, `${where}: the row of ${row.date} hangs on the half that has its date`);
        for (const [row, label] of [[between, 'hand-mellan'], [late, 'hand-sen']] as const) {
          assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE id = $1 AND note = $2`, [row, label]), 1, `${where}: the note of ${label} stands on its row`);
          assert.equal(await count(`SELECT count(*) n FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = $1 AND role = 'SUBSTITUTE'`, [row]), 1, `${where}: and its vikarie`);
        }
        await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
      }
    });

    await check('(re11) a band that goes the other way (the first half cut from a half that goes, which no flow makes and the table allows): the restore joins them, the band of the first is let go of, and the half cut from the half that went is cut from the first (g661)', async () => {
      const a = await world('l0');
      const L1 = a.lessonId.get('L1')!;
      const v = await splits.split(L1, { from: '2082-12-14' }, a.caller);
      const version = await versions.create(a.year, 'delad i december', a.caller);
      await splits.merge({ firstId: L1, secondId: v.middle.id }, a.caller);
      const b = await splits.split(L1, { from: '2082-10-12' }, a.caller);
      const c = await splits.split(b.middle.id, { from: '2082-12-14' }, a.caller);
      // The first half is cut from the half that goes: a band the other way, written as an administrator's SQL could write it.
      await q(`UPDATE "MasterLessons" SET "splitOfId" = $2 WHERE id = $1`, [L1, b.middle.id]);
      await versions.restore(version.id, a.caller);
      const lessons = await lessonsOf(a.school);
      assert.deepEqual(lessons.map((l) => [l.s, l.e]), [[null, '2082-12-13'], ['2082-12-14', null]], 'the two halves the version holds');
      assert.equal(lessons[0]!.id, L1, 'the first half keeps its id');
      assert.equal(lessons[0]!.b, null, 'the first half is cut from nothing (the half it was cut from is gone and the table lets go of it)');
      assert.equal(lessons[1]!.b, L1, 'the later half is cut from the first');
      assert.ok(c.middle.id, 'the half cut from the one that went was made');
      await q(`DELETE FROM "Schools" WHERE id = $1`, [a.school]);
    });

    await check('(re12) the band in the table after the other way (g666 L-7): the year has three halves, the second with another teacher and the third cut from the second, the version holds the first two as ONE lesson and the third as it is: a restore joins the first two by the band, and the half cut from the one that went is cut from the first, in the table, and no row is taken', async () => {
      for (let round = 0; round < 3; round += 1) {
        const a = await world(`m${round}`);
        const L1 = a.lessonId.get('L1')!;
        const t1 = a.teacherId.get('T1')!;
        const t2 = a.teacherId.get('T2')!;
        const where = `round ${round}`;
        // The version: cut on the 14th of December, so the first half is the weeks up to it as one lesson and the later half is the rest.
        const v = await splits.split(L1, { from: '2082-12-14' }, a.caller);
        const version = await versions.create(a.year, 'delad i december', a.caller);
        // The year: whole again, then cut on the 12th of October and the later half on the 14th of December, from the half the 12th of October made (the band names it). That half has another teacher, so
        // the first two halves differ and are joined by the band (joinBandedHalves), not as halves that are the same lesson (joinHalvesTheVersionHolds).
        await splits.merge({ firstId: L1, secondId: v.middle.id }, a.caller);
        const b = await splits.split(L1, { from: '2082-10-12' }, a.caller);
        const c = await splits.split(b.middle.id, { from: '2082-12-14' }, a.caller);
        await q(`UPDATE "MasterLessons" SET "teacherId" = $2 WHERE id = $1`, [b.middle.id, t2]);
        await q(`UPDATE "CalendarLessonTeachers" SET "teacherId" = $2 WHERE role = 'LEAD' AND "calendarLessonId" IN (SELECT id FROM "CalendarLessons" WHERE "masterLessonId" = $1)`, [b.middle.id, t2]);
        assert.equal(await count(`SELECT count(*) n FROM "MasterLessons" WHERE id = $1 AND "splitOfId" = $2`, [c.middle.id, b.middle.id]), 1, `${where}: the third half is cut from the second, as the year has it`);
        const between = await handWork(a, b.middle.id, '2082-11-01', 'hand-mellan');
        const late = await handWork(a, c.middle.id, '2083-01-10', 'hand-sen');
        const rowsBefore = await rowsOf(a.school);
        const restored = await versions.restore(version.id, a.caller);
        const said = `${where}: ${JSON.stringify(restored.calendar)}`;
        assert.equal(restored.calendar?.removed, 0, `${said}: no row is taken`);
        assert.equal(restored.calendar?.handChanged, 0, `${said}: and no hand work is lost`);
        const lessons = await lessonsOf(a.school);
        assert.deepEqual(lessons.map((l) => [l.s, l.e]), [[null, '2082-12-13'], ['2082-12-14', null]], `${where}: the two lessons the version holds`);
        assert.equal(lessons[0]!.id, L1, `${where}: the first half keeps its id`);
        assert.equal(lessons[0]!.t, t1, `${where}: and has the version's teacher`);
        assert.equal(lessons[1]!.id, c.middle.id, `${where}: the third half keeps its id`);
        // The band is in the table: the half cut from the one that went (b) is cut from the first, not let go of (SET NULL by the deletion), and no half is cut from a lesson the school does not have.
        assert.equal(lessons[1]!.b, L1, `${where}: the later half is cut from the first`);
        assert.equal(await count(`SELECT count(*) n FROM "MasterLessons" l WHERE l."schoolId" = $1 AND l."splitOfId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "MasterLessons" o WHERE o.id = l."splitOfId")`, [a.school]), 0, `${where}: no band to a lesson that is gone`);
        const rowsAfter = await rowsOf(a.school);
        assert.deepEqual(rowsAfter.map((row) => row.id), rowsBefore.map((row) => row.id), `${where}: the same rows`);
        for (const row of rowsAfter) assert.equal(row.m, row.date >= '2082-12-14' ? c.middle.id : L1, `${where}: the row of ${row.date} hangs on the half that has its date`);
        for (const [row, label] of [[between, 'hand-mellan'], [late, 'hand-sen']] as const) {
          assert.equal(await count(`SELECT count(*) n FROM "CalendarLessons" WHERE id = $1 AND note = $2`, [row, label]), 1, `${where}: the note of ${label} stands on its row`);
          assert.equal(await count(`SELECT count(*) n FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = $1 AND role = 'SUBSTITUTE'`, [row]), 1, `${where}: and its vikarie`);
        }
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
          const cut = await splits.split(a.lessonId.get(cutKey)!, { from: '2082-12-14' }, a.caller);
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
