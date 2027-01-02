/**
 * Beskeden vid vikariat försvinner aldrig tyst (E5a, genomgången av tidsgränserna, rad 1): mot en riktig databas som API-rollen, genom de riktiga tjänsterna och med databasens
 * rundtur som produktionens (17 ms för varje sats, inlagd per anslutning).
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=8' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-vikariat-besked.ts
 *
 * Skolan: 20 klasser med tre elever och en vårdnadshavare för var och en, fem lektioner i varje klass en dag (100 lektioner), en lärare för varje lektion, alla frånvarande den dagen.
 *
 * Sedan G5c skrivs beskeden i beslutets transaktion också för en stor `bulk`; (vb-b), (vb-e) och (vb-i) gäller reserven efter commit och säger därför att beslutet redan har förbrukat sin tid.
 *
 *   (vb-a) 100 lektioner ställs in i en `bulk` med 17 ms till databasen: alla 100 är inställda, och varje elev, vårdnadshavare och lärare har sitt besked för varje lektion (700), ingen
 *          dubbelt, och svaret säger ingenting om uteblivna besked. Före rättelsen gick besked-transaktionen (15 s, en för alla) ut: lektionerna var inställda, ingen fick något och
 *          svaret var 200;
 *   (vb-b) en bit av beskeden som skrivs men vars svar går förlorat (transaktionen committade och anropet säger fel) och som försöks igen skriver ingen dubbelt: 700 besked, samma som
 *          utan felet, och inget sägs som förlorat;
 *   (vb-c) en bit som aldrig går att skriva ger svaret `unnotified` med just de lektionerna, och de andra bitarnas besked är skrivna;
 *   (vb-e) ett databasfel som ett steg i en bit sväljer (sändningen till lärarnas appar sväljer sina egna) lämnar bitens transaktion avbruten och dess COMMIT blir en tyst ROLLBACK: biten tas inte för skriven, den försöks igen och alla besked finns;
 *   (vb-d) en liten `bulk` (10 lektioner) skriver beskeden i beslutets egen transaktion: kommer beslutet, kommer beskeden, och en `bulk` som nekas skriver inga.
 *   (vb-f) beskeden är verkligen i beslutets transaktion: när varje bit efter commit nekas har en `bulk` på 100 lektioner ändå alla sina besked och säger inget som förlorat.
 *   (vb-k) håller någon annan en mottagares personrad väntar beskeden i beslutets transaktion högst NOTICE_LOCK_WAIT på den: beslutet är sparat medan raden ännu hålls, och alla besked skrivs efteråt;
 *   (vb-l) får en elev som flyttats till en lektion för dagen, och hens vårdnadshavare, besked när tavlan ställer in den, fast flytten faller med inställningen; en elev flyttad från lektionen får besked som förut;
 *   (vb-j) fem lektioner i ett tryck kommer i elevens lista (nyast först, på `createdAt`) i den ordning de skrevs, som när varje besked skrevs för sig;
 *   (vb-h) lärarnas appar får sändningen för varje lektion i en `bulk` exakt en gång, också för lektionerna i en bit vars besked inte gick att skriva (appen hör om en lektion bara genom sändningen); den riktiga
 *          RealtimeService läser lektionerna som API-rollen med beslutsfattarens claims och en inspelande gateway tar emot det den skickar: bara lektionens egen lärare, lektionens nya status;
 *   (vb-i) tiden för beskeden är slut efter den första biten: lektionerna i bitarna som inte prövades sänds en gång vardera, och den första bitens sänds inte en gång till;
 *
 * Varje i en skola för sig (slug <markör>-<n>), sopad före och efter.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarLessonsService } from '../../src/calendar/calendar-lessons.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { CoverService, NOTICE_PIECE_LESSONS, NOTICES_BUDGET_MS, NOTICES_IN_THE_DECISION_BEFORE_MS } from '../../src/cover/cover.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { RealtimeService } from '../../src/realtime/realtime.service';

const MARKER = 'probe-vikariat-besked';
const DAY = '2096-11-05';
const ROUND_TRIP_MS = Number(process.env['ROUND_TRIP_MS'] ?? '17');
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};

/** Every statement of every connection is held ROUND_TRIP_MS before it is sent, one at a time on a connection (a Promise.all over one transaction still pays for each). */
function withRoundTrip<T>(ms: number, body: () => Promise<T>): Promise<T> {
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const holder = this as unknown as { __chain?: Promise<unknown> };
    return (holder.__chain = (holder.__chain ?? Promise.resolve()).catch(() => undefined).then(() => new Promise((resolve) => setTimeout(resolve, ms))).then(() => query.apply(this, args)));
  };
  return body().finally(() => {
    prototype.query = query;
  });
}

interface School {
  schoolId: string;
  admin: AuthenticatedUser;
  /** One entry for each lesson of the day: the lesson, its absence and the people it tells (pupils and guardians of its class, and its teacher). */
  lessons: Array<{ lessonId: string; absenceId: string; teacherId: string; recipients: string[] }>;
}

async function plant(owner: PrismaClient, suffix: string, count: number): Promise<School> {
  const slug = `${MARKER}-${suffix}`;
  await owner.school.deleteMany({ where: { slug } });
  const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const S = school.id;
  const admin = await owner.user.create({ data: { schoolId: S, authId: randomUUID(), role: 'SCHOOL_ADMIN', firstName: 'Admin', lastName: 'Besked', email: `admin-${slug}@probe.example.com`, adminProfile: 'FULL' } });
  const year = await owner.academicYear.create({ data: { schoolId: S, name: slug, startDate: new Date('2096-08-13'), endDate: new Date('2097-06-11'), gradeNumbering: 'NIOARIG', isActive: true } });
  const sql = (text: string) => owner.$executeRawUnsafe(text);
  const classes = Math.ceil(count / 5);
  await sql(`INSERT INTO "Subjects" ("id","schoolId","name","updatedAt") VALUES (gen_random_uuid(),'${S}','Matematik',now())`);
  await sql(`INSERT INTO "StudentGroups" ("id","schoolId","academicYearId","name","kind","gradeLevel","updatedAt") SELECT gen_random_uuid(),'${S}','${year.id}','K'||g,'CLASS',7,now() FROM generate_series(1,${classes}) g`);
  await sql(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt","teaches") SELECT gen_random_uuid(),'${S}',gen_random_uuid(),'TEACHER','L'||g,'Besked','l'||g||'-${slug}@probe.example.com',now(),true FROM generate_series(1,${count}) g`);
  await sql(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt","studentGroupId") SELECT gen_random_uuid(),'${S}',gen_random_uuid(),'STUDENT','E'||c.n||'x'||p,'Besked','e'||c.n||'x'||p||'-${slug}@probe.example.com',now(),c."id" FROM (SELECT "id", substr("name",2)::int n FROM "StudentGroups" WHERE "schoolId"='${S}') c, generate_series(1,3) p`);
  await sql(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt") SELECT gen_random_uuid(),'${S}',gen_random_uuid(),'GUARDIAN','V'||row_number() over (order by "email"),'Besked','v'||row_number() over (order by "email")||'-${slug}@probe.example.com',now() FROM "Users" WHERE "schoolId"='${S}' AND "role"='STUDENT'`);
  await sql(`INSERT INTO "GuardianStudents" ("schoolId","guardianId","studentId") SELECT '${S}', g."id", s."id" FROM (SELECT "id", row_number() over (order by "email") rn FROM "Users" WHERE "schoolId"='${S}' AND "role"='GUARDIAN') g JOIN (SELECT "id", row_number() over (order by "email") rn FROM "Users" WHERE "schoolId"='${S}' AND "role"='STUDENT') s ON s.rn=g.rn`);
  // Fem lektioner i varje klass, en lärare för varje, klockan 08:00 till 13:00 (en timme var).
  await sql(`INSERT INTO "MasterLessons" ("id","schoolId","academicYearId","subjectId","studentGroupId","teacherId","dayOfWeek","startTime","endTime","updatedAt")
    SELECT gen_random_uuid(),'${S}','${year.id}',(SELECT "id" FROM "Subjects" WHERE "schoolId"='${S}'),k."id",(SELECT "id" FROM "Users" WHERE "schoolId"='${S}' AND "role"='TEACHER' AND "firstName"='L'||((k.n-1)*5+h)),1,make_time(7+h,0,0),make_time(8+h,0,0),now()
      FROM (SELECT "id", substr("name",2)::int n FROM "StudentGroups" WHERE "schoolId"='${S}') k, generate_series(1,5) h WHERE (k.n-1)*5+h <= ${count}`);
  await sql(`INSERT INTO "CalendarLessons" ("id","schoolId","masterLessonId","subjectId","studentGroupId","date","startsAt","endsAt","status","updatedAt")
    SELECT gen_random_uuid(),'${S}',m."id",m."subjectId",m."studentGroupId",'${DAY}'::date,(('${DAY}'::date + m."startTime") AT TIME ZONE 'Europe/Stockholm'),(('${DAY}'::date + m."endTime") AT TIME ZONE 'Europe/Stockholm'),'SCHEDULED',now() FROM "MasterLessons" m WHERE m."schoolId"='${S}'`);
  await sql(`INSERT INTO "CalendarLessonTeachers" ("schoolId","calendarLessonId","teacherId","role") SELECT '${S}', c."id", m."teacherId", 'LEAD' FROM "CalendarLessons" c JOIN "MasterLessons" m ON m."id"=c."masterLessonId" WHERE c."schoolId"='${S}'`);
  await sql(`INSERT INTO "TeacherAbsences" ("id","schoolId","userId","startsAt","endsAt","wholeDays","status","updatedAt") SELECT gen_random_uuid(),'${S}',u."id",('${DAY}'::date)::timestamp AT TIME ZONE 'Europe/Stockholm',('${DAY}'::date + 1)::timestamp AT TIME ZONE 'Europe/Stockholm',true,'ACTIVE',now() FROM "Users" u WHERE u."schoolId"='${S}' AND u."role"='TEACHER'`);
  const rows = await owner.$queryRawUnsafe<Array<{ lessonId: string; absenceId: string; teacherId: string; recipients: string[] }>>(
    `SELECT c."id" AS "lessonId", a."id" AS "absenceId", t."teacherId" AS "teacherId",
            ARRAY(SELECT s."id" FROM "Users" s WHERE s."studentGroupId" = c."studentGroupId" AND s."role"='STUDENT'
                  UNION SELECT gs."guardianId" FROM "GuardianStudents" gs JOIN "Users" s ON s."id"=gs."studentId" WHERE s."studentGroupId" = c."studentGroupId"
                  UNION SELECT t."teacherId") AS recipients
       FROM "CalendarLessons" c JOIN "CalendarLessonTeachers" t ON t."calendarLessonId"=c."id" JOIN "TeacherAbsences" a ON a."userId"=t."teacherId" AND a."schoolId"=c."schoolId"
      WHERE c."schoolId"='${S}' ORDER BY c."startsAt", c."id"`,
  );
  assert.equal(rows.length, count, 'the school has the lessons asked for');
  await sql('ANALYZE');
  return { schoolId: S, admin: { authId: admin.authId, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' } as AuthenticatedUser, lessons: rows };
}

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(required('PROBE_OWNER_URL')) });
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  const sweep = () => owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  await sweep();
  /** What the probe must leave as it found it: every notice and every lesson of every school but its own (their number and the digest of their ids). */
  const strangers = async () => {
    const own = `SELECT id FROM "Schools" WHERE slug LIKE '${MARKER}-%'`;
    const rows = await owner.$queryRawUnsafe<Array<{ digest: string }>>(
      `SELECT (SELECT count(*) FROM "Notifications" WHERE "schoolId" NOT IN (${own}))::text || '/' || (SELECT count(*) FROM "CalendarLessons" WHERE "schoolId" NOT IN (${own}))::text || '/' ||
              md5(coalesce((SELECT string_agg(id::text, ',' ORDER BY id) FROM "Notifications" WHERE "schoolId" NOT IN (${own})), '') || coalesce((SELECT string_agg(id::text, ',' ORDER BY id) FROM "CalendarLessons" WHERE "schoolId" NOT IN (${own})), '')) AS digest`,
    );
    return rows[0]!.digest;
  };
  const strangersBefore = await strangers();
  let failures = 0;
  const only = process.env['ONLY'];
  const check = async (label: string, body: () => Promise<void>): Promise<void> => {
    if (only !== undefined && !label.startsWith(`(${only})`)) return;
    try {
      await body();
      console.log(`  ok   ${label}`);
    } catch (error) {
      failures += 1;
      console.error(`  FAIL ${label}\n       ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    }
  };
  const realtime = { notifyMasterTimetableChanged: () => undefined, notifyCoverBoardChanged: () => undefined, notifyLessonsChanged: async () => undefined, notifyLessonChanged: async () => undefined } as never;
  const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as never);
  const cover = new CoverService(api, realtime, notifications, new CalendarLessonsService(api, realtime, notifications));
  (cover as unknown as { pause: (ms: number) => Promise<void> }).pause = async () => undefined;
  const items = (school: School) => school.lessons.map((lesson) => ({ lessonId: lesson.lessonId, absenceId: lesson.absenceId, expected: 'OPEN' as const }));
  const noticesOf = async (school: School, type = 'LESSON_CANCELLED') =>
    (await owner.$queryRawUnsafe<Array<{ userId: string; startsAt: string }>>(`SELECT "userId", meta->>'startsAt' AS "startsAt" FROM "Notifications" WHERE "schoolId"='${school.schoolId}' AND type='${type}'`));
  const cancelled = async (school: School) => Number((await owner.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "CalendarLessons" WHERE "schoolId"='${school.schoolId}' AND status='CANCELLED'`))[0]!.n);
  /** What every notice of the school should be: one for each person of each lesson (the lessons start at different hours, so `startsAt` tells them apart). */
  const expectedNotices = (school: School) => school.lessons.reduce((sum, lesson) => sum + lesson.recipients.length, 0);
  /** What `body` does when the decision has used more of its transaction than the notices may: they are left to the pieces after the commit. */
  const inPieces = async <T>(body: () => Promise<T>): Promise<T> => {
    const timed = cover as unknown as { spentMs: (tx: unknown) => Promise<number> };
    const real = timed.spentMs;
    timed.spentMs = async () => NOTICES_IN_THE_DECISION_BEFORE_MS + 1;
    try {
      return await body();
    } finally {
      timed.spentMs = real;
    }
  };

  try {
    await check('(vb-a) 100 lessons cancelled in one bulk at 17 ms to the database: every lesson is cancelled, every pupil, guardian and teacher has the notice of every lesson of theirs, none twice, and the answer says nothing of notices that did not come', async () => {
      const school = await plant(owner, 'a', 100);
      const answer = await withRoundTrip(ROUND_TRIP_MS, () => cover.bulk({ action: 'CANCELLED', items: items(school) } as never, school.admin));
      assert.equal(answer.done, 100);
      assert.equal(await cancelled(school), 100);
      const notices = await noticesOf(school);
      assert.equal(notices.length, expectedNotices(school), `the notices written: ${notices.length} of ${expectedNotices(school)}`);
      assert.equal(new Set(notices.map((notice) => `${notice.userId}|${notice.startsAt}`)).size, notices.length, 'nobody twice for one lesson');
      assert.equal((answer as { unnotified?: string[] }).unnotified, undefined, 'nothing is said as lost');
    });

    await check('(vb-b) a piece that was written and whose answer was lost, and is tried again, tells nobody twice (same notices as when nothing went wrong)', async () => {
      const school = await plant(owner, 'b', 60);
      const real = api.withRls.bind(api);
      let lost = 0;
      (api as unknown as { withRls: unknown }).withRls = async (user: AuthenticatedUser, body: (tx: never) => Promise<unknown>, options?: unknown) => {
        const result = await (real as (...args: unknown[]) => Promise<unknown>)(user, body, options);
        // The second piece of the notices (the call that is not the decision's own, and not the first piece): it committed, and the caller hears an error.
        if (String(body).includes('tellIn') && (lost += 1) === 2) throw new Error('the answer was lost');
        return result;
      };
      try {
        const answer = await inPieces(() => cover.bulk({ action: 'CANCELLED', items: items(school) } as never, school.admin));
        assert.equal(answer.done, 60);
        assert.equal((answer as { unnotified?: string[] }).unnotified, undefined, 'the try that followed was written (it found its rows there and wrote none again)');
      } finally {
        (api as unknown as { withRls: unknown }).withRls = real;
      }
      assert.ok(lost >= 3, `the piece was tried again: ${lost} calls of pieces`);
      const notices = await noticesOf(school);
      assert.equal(notices.length, expectedNotices(school), `${notices.length} notices of ${expectedNotices(school)}: none lost and none twice`);
    });

    await check('(vb-c) a piece that cannot be written in three tries is said in the answer, with its lessons, and the pieces before and after it are written', async () => {
      const school = await plant(owner, 'c', 75);
      const real = notifications.notifyMany.bind(notifications);
      const poisoned = new Set(school.lessons.slice(NOTICE_PIECE_LESSONS, 2 * NOTICE_PIECE_LESSONS).map((lesson) => lesson.lessonId));
      let refusedCalls = 0;
      (notifications as unknown as { notifyMany: unknown }).notifyMany = async (tx: never, notices: ReadonlyArray<{ idempotencyKey?: string }>) => {
        // The key of a class notice is <call>:<piece>:<lesson>:<type>: a lesson of the second piece is the piece that cannot be written. (With the decision, all of them are written together, and refused
        // with it: the notices then go to the pieces.)
        if (notices.some((notice) => notice.idempotencyKey?.split(':').some((part) => poisoned.has(part)))) {
          refusedCalls += 1;
          throw new Error('this piece cannot be written');
        }
        return (real as (...args: unknown[]) => Promise<number>)(tx, notices);
      };
      try {
        const answer = await cover.bulk({ action: 'CANCELLED', items: items(school) } as never, school.admin);
        assert.equal(answer.done, 75, 'the lessons are cancelled all the same: the decision does not wait for a notice');
        const unnotified = (answer as { unnotified?: string[] }).unnotified ?? [];
        assert.deepEqual([...unnotified].sort(), [...poisoned].sort(), 'the answer says which lessons');
        assert.ok(refusedCalls >= 3, `three tries: ${refusedCalls}`);
      } finally {
        (notifications as unknown as { notifyMany: unknown }).notifyMany = real;
      }
      assert.equal(await cancelled(school), 75);
      // Every lesson but the poisoned piece's is told, to each person of it, and the piece itself is told to nobody: the pieces before and after it are written whole (g579 L-8; it was
      // "something was told", which a run that wrote one piece of three would pass).
      const toldLessons = school.lessons.filter((lesson) => !poisoned.has(lesson.lessonId));
      const expected = toldLessons.reduce((sum, lesson) => sum + lesson.recipients.length, 0);
      const notices = await noticesOf(school);
      assert.equal(notices.length, expected, `${toldLessons.length} lessons of 75 were told: ${notices.length} notices of ${expected}`);
      assert.equal(new Set(notices.map((notice) => `${notice.userId}|${notice.startsAt}`)).size, notices.length, 'nobody twice for one lesson');
    });

    await check('(vb-e) a database error that a step of a piece swallows (RealtimeService.notifyLessonsChanged swallows its own) leaves the piece\'s transaction aborted, and its COMMIT is a silent ROLLBACK: the piece is not taken for written, it is tried again, and every notice is there and every mail is for a notice that exists', async () => {
      const school = await plant(owner, 'e', 60);
      let broadcasts = 0;
      const poisoned = {
        ...(realtime as object),
        notifyLessonsChanged: async (tx: { $queryRawUnsafe: (sql: string) => Promise<unknown> }) => {
          broadcasts += 1;
          // The second piece's broadcast meets a database error and swallows it, as the real one does with its own.
          if (broadcasts === 2) await tx.$queryRawUnsafe('SELECT 1/0').catch(() => undefined);
        },
      };
      (cover as unknown as { realtime: unknown }).realtime = poisoned;
      try {
        const answer = await inPieces(() => cover.bulk({ action: 'CANCELLED', items: items(school) } as never, school.admin));
        assert.equal(answer.done, 60);
        assert.equal((answer as { unnotified?: string[] }).unnotified, undefined, 'the piece was written by its second try');
      } finally {
        (cover as unknown as { realtime: unknown }).realtime = realtime;
      }
      const notices = await noticesOf(school);
      assert.equal(notices.length, expectedNotices(school), `${notices.length} notices of ${expectedNotices(school)}: a piece that was rolled back without a word is said nowhere`);
    });

    await check('(vb-d) a small bulk writes its notices in the decision\'s own transaction: a bulk that is refused writes none, and one that goes has them all with it', async () => {
      const school = await plant(owner, 'd', 10);
      const refused = items(school).map((item, index) => (index === 9 ? { ...item, absenceId: randomUUID() } : item));
      await cover.bulk({ action: 'CANCELLED', items: refused } as never, school.admin).then(
        () => assert.fail('a bulk with an absence that is not there is refused'),
        () => undefined,
      );
      assert.equal(await cancelled(school), 0);
      assert.equal((await noticesOf(school)).length, 0, 'nothing is told of a decision that was not made');
      const answer = await cover.bulk({ action: 'CANCELLED', items: items(school) } as never, school.admin);
      assert.equal(answer.done, 10);
      assert.equal((await noticesOf(school)).length, expectedNotices(school));
    });

    await check('(vb-f) the notices of a bulk are IN the decision\'s own transaction: with every piece after the commit refused, a bulk of 100 lessons still has every notice and says nothing as lost (a bulk that wrote them after the commit would have none)', async () => {
      const school = await plant(owner, 'f', 100);
      const real = api.withRls.bind(api);
      (api as unknown as { withRls: unknown }).withRls = async (user: AuthenticatedUser, body: (tx: never) => Promise<unknown>, options?: unknown) => {
        if (String(body).includes('tellIn')) throw new Error('the pieces after the commit are refused');
        return (real as (...args: unknown[]) => Promise<unknown>)(user, body, options);
      };
      try {
        const answer = await cover.bulk({ action: 'CANCELLED', items: items(school) } as never, school.admin);
        assert.equal(answer.done, 100);
        assert.equal((answer as { unnotified?: string[] }).unnotified, undefined, 'nothing is said as lost: nothing was left for the pieces');
      } finally {
        (api as unknown as { withRls: unknown }).withRls = real;
      }
      assert.equal(await cancelled(school), 100);
      assert.equal((await noticesOf(school)).length, expectedNotices(school), 'every notice is written, with the decision');
    });

    await check('(vb-k) a recipient whose row another transaction holds does not keep the decision: it is saved while the row is still held, and every notice is written after it', async () => {
      const school = await plant(owner, 'k', 40);
      const [guardian] = await owner.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT "id"::text AS id FROM "Users" WHERE "schoolId"='${school.schoolId}' AND "role"='GUARDIAN' AND "id" = ANY(ARRAY[${school.lessons[0]!.recipients.map((id) => `'${id}'`).join(',')}]::uuid[]) ORDER BY "email" LIMIT 1`,
      );
      assert.ok(guardian, 'the first lesson has a guardian');
      let release!: () => void;
      let taken!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const locked = new Promise<void>((resolve) => (taken = resolve));
      // An account being removed, or an import that has written this address and not committed: FOR UPDATE on the person's row.
      const holding = owner.$transaction(
        async (tx) => {
          await tx.$queryRawUnsafe(`SELECT "id" FROM "Users" WHERE "id"='${guardian.id}' FOR UPDATE`);
          taken();
          await held;
        },
        { timeout: 60_000 },
      );
      await locked;
      const running = cover.bulk({ action: 'CANCELLED', items: items(school) } as never, school.admin);
      let savedWhileHeld = false;
      try {
        for (const until = Date.now() + 20_000; Date.now() < until && !savedWhileHeld; ) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          savedWhileHeld = (await cancelled(school)) === 40;
        }
      } finally {
        release();
        await holding;
      }
      const answer = await running;
      assert.ok(savedWhileHeld, 'the decision waited for the held row instead of leaving its notices for later');
      assert.equal(answer.done, 40);
      assert.equal((answer as { unnotified?: string[] }).unnotified, undefined, 'nothing is said as lost');
      const notices = await noticesOf(school);
      assert.equal(notices.length, expectedNotices(school), `the notices written: ${notices.length} of ${expectedNotices(school)}`);
    });

    await check('(vb-l) a pupil moved onto a lesson for the day is told when the board cancels it, with their guardian, although the cancellation takes the move with it: in a bulk and one by one; one moved off it is told as before', async () => {
      const school = await plant(owner, 'l', 10);
      const lessons = await owner.$queryRawUnsafe<Array<{ lessonId: string; className: string; hour: number }>>(
        `SELECT c."id"::text AS "lessonId", g."name" AS "className", extract(hour FROM c."startsAt" AT TIME ZONE 'Europe/Stockholm')::int AS hour
           FROM "CalendarLessons" c JOIN "StudentGroups" g ON g."id"=c."studentGroupId" WHERE c."schoolId"='${school.schoolId}'`,
      );
      const lessonAt = (className: string, hour: number) => school.lessons.find((lesson) => lesson.lessonId === lessons.find((row) => row.className === className && row.hour === hour)!.lessonId)!;
      const pupilOf = async (className: string) =>
        (
          await owner.$queryRawUnsafe<Array<{ id: string; guardianId: string }>>(
            `SELECT s."id"::text AS id, gs."guardianId"::text AS "guardianId" FROM "Users" s JOIN "StudentGroups" g ON g."id"=s."studentGroupId" JOIN "GuardianStudents" gs ON gs."studentId"=s."id"
              WHERE s."schoolId"='${school.schoolId}' AND g."name"='${className}' ORDER BY s."email" LIMIT 1`,
          )
        )[0]!;
      const move = async (studentId: string, fromLessonId: string, toLessonId: string) => {
        const made = await owner.lessonPupilMove.create({ data: { schoolId: school.schoolId, studentId, fromLessonId, toLessonId } });
        await owner.calendarLessonStudent.create({ data: { schoolId: school.schoolId, calendarLessonId: toLessonId, studentId, moveId: made.id } });
      };
      const told = async () => {
        const rows = await owner.$queryRawUnsafe<Array<{ userId: string; startsAt: string }>>(
          `SELECT "userId"::text AS "userId", meta->>'startsAt' AS "startsAt" FROM "Notifications" WHERE "schoolId"='${school.schoolId}' AND type='LESSON_CANCELLED'`,
        );
        await owner.$executeRawUnsafe(`DELETE FROM "Notifications" WHERE "schoolId"='${school.schoolId}'`);
        return new Set(rows.map((row) => row.userId));
      };
      const moved = await pupilOf('K1');
      const movedOff = await pupilOf('K2');
      for (const [hour, how] of [
        [8, 'bulk'],
        [9, 'one by one'],
      ] as const) {
        const cancelledLesson = lessonAt('K2', hour);
        await move(moved.id, lessonAt('K1', hour).lessonId, cancelledLesson.lessonId);
        const item = { lessonId: cancelledLesson.lessonId, absenceId: cancelledLesson.absenceId, expected: 'OPEN' as const };
        if (how === 'bulk') await cover.bulk({ action: 'CANCELLED', items: [item] } as never, school.admin);
        else await cover.decide(item.lessonId, { absenceId: item.absenceId, kind: 'CANCELLED', expected: 'OPEN' } as never, school.admin);
        assert.equal(await owner.lessonPupilMove.count({ where: { schoolId: school.schoolId } }), 0, `${how}: the move lapses with the cancellation`);
        assert.deepEqual([...(await told())].sort(), [...cancelledLesson.recipients, moved.id, moved.guardianId].sort(), how);
      }
      const third = lessonAt('K2', 10);
      await move(movedOff.id, third.lessonId, lessonAt('K1', 10).lessonId);
      await cover.bulk({ action: 'CANCELLED', items: [{ lessonId: third.lessonId, absenceId: third.absenceId, expected: 'OPEN' }] } as never, school.admin);
      assert.deepEqual([...(await told())].sort(), [...third.recipients].sort(), 'the pupil moved off the lesson is back on it with the move gone, and is told as the rest of the class');
    });

    await check('(vb-j) five lessons of one class in one bulk are listed to each pupil, newest first as the bell and the app read them, in the reverse of the order they were told, as when each notice was written on its own', async () => {
      const school = await plant(owner, 'j', 5);
      await cover.bulk({ action: 'CANCELLED', items: items(school) } as never, school.admin);
      const startOf = await owner.$queryRawUnsafe<Array<{ id: string; startsAt: string }>>(
        `SELECT id::text AS id, to_char("startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "startsAt" FROM "CalendarLessons" WHERE "schoolId"='${school.schoolId}'`,
      );
      const told = school.lessons.map((lesson) => startOf.find((row) => row.id === lesson.lessonId)!.startsAt);
      const pupils = await owner.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id::text AS id FROM "Users" WHERE "schoolId"='${school.schoolId}' AND "role"='STUDENT'`);
      assert.equal(pupils.length, 3);
      for (const pupil of pupils) {
        const listed = await owner.$queryRawUnsafe<Array<{ startsAt: string; createdAt: string }>>(
          `SELECT meta->>'startsAt' AS "startsAt", "createdAt"::text AS "createdAt" FROM "Notifications" WHERE "userId"='${pupil.id}' ORDER BY "createdAt" DESC`,
        );
        assert.deepEqual(listed.map((row) => row.startsAt), [...told].reverse());
        assert.equal(new Set(listed.map((row) => row.createdAt)).size, listed.length, 'no two at the same time');
      }
    });

    /** The real RealtimeService (its reads run as the API role under the decision's claims) with a gateway that records what it is told to emit, one entry for each lesson and each time. */
    const recordingRealtime = () => {
      const emitted: Array<{ schoolId: string; lessonId: string; teachers: string[]; status: string }> = [];
      const gateway = {
        emitLessonUpdated: (schoolId: string, teachers: readonly string[], payload: { lessonId: string; updatedLesson: { status: string } }) =>
          void emitted.push({ schoolId, lessonId: payload.lessonId, teachers: [...teachers], status: payload.updatedLesson.status }),
        emitMasterTimetableUpdated: () => undefined,
        emitCoverBoardUpdated: () => undefined,
        emitCrisisUpdated: () => undefined,
      };
      return { emitted, service: new RealtimeService(gateway as never) };
    };
    /** Every lesson of the school sent once and only once, to its own teacher alone, as cancelled. */
    const sentOnce = (school: School, emitted: ReadonlyArray<{ schoolId: string; lessonId: string; teachers: string[]; status: string }>): string | undefined => {
      const counts = new Map<string, number>();
      for (const e of emitted) counts.set(e.lessonId, (counts.get(e.lessonId) ?? 0) + 1);
      const never = school.lessons.filter((lesson) => !counts.has(lesson.lessonId));
      const more = school.lessons.filter((lesson) => (counts.get(lesson.lessonId) ?? 0) > 1);
      if (never.length > 0 || more.length > 0) return `${never.length} of ${school.lessons.length} lessons were never sent to the teacher apps and ${more.length} were sent more than once`;
      const own = new Map(school.lessons.map((lesson) => [lesson.lessonId, lesson.teacherId]));
      const wrong = emitted.filter((e) => e.schoolId !== school.schoolId || e.teachers.length !== 1 || e.teachers[0] !== own.get(e.lessonId) || e.status !== 'CANCELLED');
      return wrong.length > 0 ? `${wrong.length} sends went to another school, to someone but the lesson's own teacher or with another status` : undefined;
    };

    await check('(vb-h) the teacher apps hear of every lesson of a bulk exactly once, also the lessons of a piece whose notices could not be written (the apps write the broadcast into their offline cache, and hear of a lesson from nothing else)', async () => {
      const school = await plant(owner, 'h', 75);
      const real = notifications.notifyMany.bind(notifications);
      const poisoned = new Set(school.lessons.slice(NOTICE_PIECE_LESSONS, 2 * NOTICE_PIECE_LESSONS).map((lesson) => lesson.lessonId));
      const { emitted, service } = recordingRealtime();
      (cover as unknown as { realtime: unknown }).realtime = service;
      (notifications as unknown as { notifyMany: unknown }).notifyMany = async (tx: never, notices: ReadonlyArray<{ idempotencyKey?: string }>) => {
        if (notices.some((notice) => notice.idempotencyKey?.split(':').some((part) => poisoned.has(part)))) throw new Error('this piece cannot be written');
        return (real as (...args: unknown[]) => Promise<number>)(tx, notices);
      };
      try {
        const answer = await cover.bulk({ action: 'CANCELLED', items: items(school) } as never, school.admin);
        assert.equal(answer.done, 75);
        assert.deepEqual([...((answer as { unnotified?: string[] }).unnotified ?? [])].sort(), [...poisoned].sort(), 'the answer still says which lessons have no notice');
      } finally {
        (cover as unknown as { realtime: unknown }).realtime = realtime;
        (notifications as unknown as { notifyMany: unknown }).notifyMany = real;
      }
      assert.equal(sentOnce(school, emitted), undefined);
    });

    await check('(vb-i) the time for the notices runs out after the first piece: the lessons of the pieces that were not tried are sent once, and those of the piece that was written are not sent again', async () => {
      const school = await plant(owner, 'i', 75);
      const { emitted, service } = recordingRealtime();
      (cover as unknown as { realtime: unknown }).realtime = service;
      const piece = cover as unknown as { tellPiece: (...args: unknown[]) => Promise<boolean> };
      const tellPiece = piece.tellPiece.bind(cover);
      const now = Date.now;
      let spent = 0;
      let pieces = 0;
      Date.now = () => now() + spent;
      piece.tellPiece = async (...args: unknown[]) => {
        pieces += 1;
        const written = await tellPiece(...args);
        if (pieces === 1) spent = NOTICES_BUDGET_MS + 1;
        return written;
      };
      try {
        const answer = await inPieces(() => cover.bulk({ action: 'CANCELLED', items: items(school) } as never, school.admin));
        assert.equal(answer.done, 75);
        assert.equal(pieces, 1, 'the pieces after the budget were not tried');
        assert.deepEqual([...((answer as { unnotified?: string[] }).unnotified ?? [])].sort(), school.lessons.slice(NOTICE_PIECE_LESSONS).map((lesson) => lesson.lessonId).sort(), 'the answer says the lessons that were not tried');
      } finally {
        Date.now = now;
        piece.tellPiece = tellPiece;
        (cover as unknown as { realtime: unknown }).realtime = realtime;
      }
      assert.equal(sentOnce(school, emitted), undefined);
    });

    await check('(vb-g) the probe touched no row of any other school: the notices and the lessons of every school but its own are as the probe found them', async () => {
      assert.equal(await strangers(), strangersBefore);
    });
  } finally {
    await sweep().catch((error) => console.error('sweep:', error));
    await api.$disconnect();
    await owner.$disconnect();
  }
  if (failures > 0) process.exit(1);
  console.log('vikariat-besked probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
