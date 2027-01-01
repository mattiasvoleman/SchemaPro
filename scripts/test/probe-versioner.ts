/**
 * Versionerna (E9) against a real database, as the API role under RLS, through the real services.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-versioner.ts
 *
 *   (ve-a) en version döps om av skolans administratör: namnet trimmas, ingenting annat i raden ändras (lektionerna, antalet, när den sparades);
 *   (ve-b) en annan skolas version syns inte för administratören: 404, och raden är orörd (RLS, inte en kontroll i tjänsten);
 *   (ve-c) ett namn som bara är blanksteg skrivs inte;
 *   (ve-d) Vad skulle en återställning bryta (R1, g480 L-3): en version vars lektion ligger utanför ramtiden efter att ramtiden skärpts säger FRAME, och ingenting
 *          skrivs (lektionerna och versionen är orörda); när ramtiden är som den var säger den ingenting;
 *   (ve-e) versionens lektioner frågas som veckan de lämnar, inte som veckan året har nu: två lektioner i rad för en klass med växlingstid säger CHANGEOVER, och en
 *          version med bara den ena säger ingenting fast året har båda;
 *   (ve-f) en dubbelbokning i versionen är inte en varning (databasen nekar den vid återställningen);
 *   (ve-g) en annan skolas version syns inte: 404.
 *
 * It works in two schools of its own (slugs `probe-versioner-<n>`) and drops them.
 */
import { strict as assert } from 'node:assert';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionCheckService } from '../../src/calendar/schedule-version-check.service';
import { ScheduleVersionNamesService } from '../../src/calendar/schedule-version-names.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { PrismaService } from '../../src/database/prisma.service';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-versioner';
// Two lessons of one class in a row, with ten minutes of changeover in the frame: what (ve-e) asks of the version that holds both.
const ADJACENT: World = {
  classes: [{ key: '7A', grade: 7 }],
  teachers: ['T1', 'T2'],
  rooms: ['R1', 'R2'],
  subjects: ['Matematik', 'Svenska'],
  lessons: [
    { key: 'L1', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 1, start: '09:00', minutes: 60 },
    { key: 'L2', class: '7A', subject: 'Svenska', teacher: 'T2', room: 'R2', day: 1, start: '10:00', minutes: 60 },
  ],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '15:00', changeover: 10 }],
  meals: [],
};
const WORLD: World = {
  classes: [{ key: '7A', grade: 7 }],
  teachers: ['T1'],
  rooms: ['R1'],
  subjects: ['Matematik'],
  lessons: [{ key: 'L1', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 1, start: '09:00', minutes: 60 }],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
  meals: [],
};

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

export async function versionerChecks(owner: Client, api: PrismaService, check: Check): Promise<void> {
  const names = new ScheduleVersionNamesService(api);
  // A restore in Direkt that moves or takes published lessons tells their families (restore-calendar.ts, tellFamilies); this probe tells nobody.
  const quiet = { childrenToName: async () => new Map(), recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => 0 };
  const versions = new ScheduleVersionsService(api, quiet as never);
  const realtime = { notifyMasterTimetableChanged: () => undefined };
  const checks = new ScheduleVersionCheckService(api, new MasterLessonsService(api, realtime as never, quiet as never));
  const mine = `${SLUG}-0`;
  const theirs = `${SLUG}-1`;
  const adjacent = `${SLUG}-2`;
  await owner.query(`DELETE FROM "Schools" WHERE slug = ANY($1)`, [[mine, theirs, adjacent]]);
  try {
    const a = await plant(owner, mine, WORLD);
    const b = await plant(owner, theirs, WORLD);
    const own = await versions.create(a.year, 'Före vårjusteringar', a.caller);
    const other = await versions.create(b.year, 'Den andra skolans', b.caller);
    const rowOf = async (id: string) =>
      (await owner.query<{ name: string; count: number; lessons: unknown; saved: string }>(`SELECT name, "lessonCount" AS count, lessons, "createdAt"::text AS saved FROM "ScheduleVersions" WHERE id = $1`, [id])).rows[0]!;

    await check('(ve-a) the administrator renames a version of the school: the name is trimmed and nothing else in the row changes', async () => {
      const before = await rowOf(own.id);
      const renamed = await names.rename(own.id, '  Efter lovet  ', a.caller);
      assert.equal(renamed.name, 'Efter lovet');
      assert.equal(renamed.lessonCount, own.lessonCount);
      const after = await rowOf(own.id);
      assert.deepEqual({ ...after, name: undefined }, { ...before, name: undefined }, 'lessons, count and the time it was saved are the snapshot\'s and stay');
      assert.equal(after.name, 'Efter lovet');
      // The list says the new name.
      assert.deepEqual((await versions.list(a.year, a.caller)).map((version) => version.name), ['Efter lovet']);
    });

    await check('(ve-b) a version of another school is not there for the administrator: 404, and the row is untouched', async () => {
      const before = await rowOf(other.id);
      let refused: HttpException | undefined;
      try {
        await names.rename(other.id, 'Övertaget', a.caller);
      } catch (error) {
        refused = error as HttpException;
      }
      assert.equal(refused?.getStatus(), 404);
      assert.deepEqual(await rowOf(other.id), before);
    });

    await check('(ve-c) a name of blanks is not written', async () => {
      let refused: HttpException | undefined;
      try {
        await names.rename(own.id, '   ', a.caller);
      } catch (error) {
        refused = error as HttpException;
      }
      assert.equal(refused?.getStatus(), 400);
      assert.equal((await rowOf(own.id)).name, 'Efter lovet');
    });

    const lessonCount = async (year: string) => Number((await owner.query<{ n: string }>(`SELECT count(*)::text AS n FROM "MasterLessons" WHERE "academicYearId" = $1`, [year])).rows[0]!.n);

    await check('(ve-d) a version whose lesson stands outside the ramtid, after the ramtid was tightened, says FRAME; nothing is written; the ramtid as it was says nothing', async () => {
      const before = { lessons: await lessonCount(a.year), version: await rowOf(own.id) };
      assert.equal((await checks.restoreCheck(own.id, a.caller)).breaking, 0, 'a version that holds the school\'s rules says nothing');
      // The lesson is 09:00 to 10:00, and the day now ends at 09:30.
      await owner.query(`UPDATE "FrameTimes" SET "endTime" = '09:30' WHERE "schoolId" = $1`, [a.school]);
      const answer = await checks.restoreCheck(own.id, a.caller);
      assert.equal(answer.breaking, 1);
      assert.equal(answer.asked, 1);
      assert.equal(answer.byReason.FRAME, 1);
      assert.deepEqual(answer.listed.map((entry) => [entry.subjectName, entry.groupName, entry.dayOfWeek, entry.startTime, entry.endTime, entry.reasons.map((one) => one.reason)]), [['Matematik', '7A', 1, '09:00', '10:00', ['FRAME']]]);
      assert.ok(answer.listed[0]!.reasons[0]!.text.length > 0);
      assert.deepEqual({ lessons: await lessonCount(a.year), version: await rowOf(own.id) }, before, 'it only asks: no lesson and no version is written');
      await owner.query(`UPDATE "FrameTimes" SET "endTime" = '15:00' WHERE "schoolId" = $1`, [a.school]);
      assert.equal((await checks.restoreCheck(own.id, a.caller)).breaking, 0);
    });

    await check('(ve-e) the lessons of the version are asked as the week they leave: two in a row with a changeover say CHANGEOVER, and a version of one says nothing though the year holds both', async () => {
      const c = await plant(owner, adjacent, ADJACENT);
      const both = await versions.create(c.year, 'Två i rad', c.caller);
      // The year holds both lessons; a version with only the first is taken from a year with only the first, and the second is put back by restoring the first version.
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [c.lessonId.get('L2')]);
      const alone = await versions.create(c.year, 'Bara den första', c.caller);
      await versions.restore(both.id, c.caller);
      assert.equal(await lessonCount(c.year), 2, 'the year holds the two lessons in a row again');

      const together = await checks.restoreCheck(both.id, c.caller);
      assert.equal(together.asked, 2);
      assert.equal(together.breaking, 2, 'each of the two is the other\'s neighbour');
      assert.equal(together.byReason.CHANGEOVER, 2);
      // The lesson beside it is named, though it is written nowhere yet: by class, subject, day and time, never a person.
      assert.match(together.listed[0]!.reasons[0]!.text, /Svenska 7A måndag 10:00–11:00/);
      assert.match(together.listed[1]!.reasons[0]!.text, /Matematik 7A måndag 09:00–10:00/);
      const single = await checks.restoreCheck(alone.id, c.caller);
      assert.deepEqual({ asked: single.asked, breaking: single.breaking }, { asked: 1, breaking: 0 }, 'the lesson the year holds beside it now is replaced by the restore, so it is no neighbour');
    });

    await check('(ve-f) a lesson that stands twice at once in the version is no warning: the database refuses it at the restore, with the other lesson named', async () => {
      const twice = await versions.create(a.year, 'Dubbelbokad', a.caller);
      await owner.query(`UPDATE "ScheduleVersions" SET lessons = lessons || lessons WHERE id = $1`, [twice.id]);
      const answer = await checks.restoreCheck(twice.id, a.caller);
      assert.equal(answer.asked, 2);
      assert.deepEqual({ breaking: answer.breaking, byReason: answer.byReason }, { breaking: 0, byReason: {} });
    });

    await check('(ve-g) a version of another school is not there for the administrator: 404', async () => {
      let refused: HttpException | undefined;
      try {
        await checks.restoreCheck(other.id, a.caller);
      } catch (error) {
        refused = error as HttpException;
      }
      assert.equal(refused?.getStatus(), 404);
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = ANY($1)`, [[mine, theirs, adjacent]]);
  }
}

async function main() {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  try {
    await versionerChecks(owner, api, async (name, run) => {
      try {
        await run();
        console.log(`  ok  ${name}`);
      } catch (error) {
        console.error(`  FAIL  ${name}`);
        throw error;
      }
    });
  } finally {
    await owner.end();
    await api.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
