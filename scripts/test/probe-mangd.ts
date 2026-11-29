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
 *   (mg-f) en lektion som inte är skolans är 404, och ett namn två gånger är 400, och ingenting skrivs.
 *
 * Ett eget skolspår (slug `probe-mangd`) som tas bort.
 */
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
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

async function main() {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined };
  const notifications = { recipientsForLessons: async () => [], notifyUsers: async () => undefined };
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

    await check('(mg-c) the same request told to cancel is 409 MASS_EDIT_HAS_CLASHES with how many go and how many do not, and nothing is written', async () => {
      const versions = await count('ScheduleVersions');
      const items = [b1, b2, c1].map((lessonId) => ({ lessonId, patch: { teacherId: t1 } }));
      assert.deepEqual(await refusal(mass.edit({ items } as never, a.caller)), { status: 409, code: 'MASS_EDIT_HAS_CLASHES', params: { going: 1, clashing: 2 } });
      assert.equal(await count('ScheduleVersions'), versions);
      assert.deepEqual(await state(), original, 'C1, which would have gone, did not');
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

    await check('(mg-f) a lesson that is not the school’s is 404 and a lesson named twice is 400, and nothing is written', async () => {
      const versions = await count('ScheduleVersions');
      const stranger = '00000000-0000-4000-8000-00000000dead';
      assert.equal((await refusal(mass.edit({ items: [{ lessonId: a1, patch: { isLocked: true } }, { lessonId: stranger, patch: { isLocked: true } }] } as never, a.caller))).status, 404);
      assert.equal((await refusal(mass.edit({ items: [{ lessonId: a1, patch: { isLocked: true } }, { lessonId: a1, patch: { isLocked: false } }] } as never, a.caller))).status, 400);
      assert.equal(await count('ScheduleVersions'), versions);
      assert.deepEqual(await state(), original);
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug IN ($1, $2)`, [SLUG, `${SLUG}-andra`]);
    await owner.end();
    await api.$disconnect();
  }
  process.exit(failures === 0 ? 0 : 1);
}

void main();
