/**
 * Publiceringar av samma läsår på en gång (E9, g560 M-3) mot riktig databas, som API-rollen under RLS, genom de riktiga tjänsterna.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=8' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-utlaggning-samtidig.ts
 *
 * En publicering läser raderna som redan ligger och lägger resten. I Direkt tar den bara den delade sidan av publiceringslåset, så två publiceringar av samma läsår kördes
 * samtidigt: båda läste att inget låg, båda lade varje lektion, och skolan hade varje lektion två gånger. (Bara skolans raster dolde det: den andras raster mötte den förstas,
 * 23505, och den andra publiceringen föll.) Nu tar den som skriver läsårets publicering först (claimYearPublication), försöker en gång och väntar aldrig.
 *
 *   (ut-a) medan läsårets publicering hålls svarar POST /publications, den gamla vägen och CalendarService.publish 409 PUBLISH_IN_PROGRESS direkt, och inget skrivs; en
 *          förhandsvisning svarar som vanligt; ett ANNAT läsår i samma skola och samma läsår i en ANNAN skola publiceras; när den släppts går publiceringen igenom;
 *   (ut-b) två publiceringar på en gång, tio omgångar, utan och med rast, genom POST /publications, den gamla vägen och båda blandade: varje lektion ligger EN gång, minst en
 *          går igenom, och den andra går igenom (och lägger inget) eller nekas med 409 PUBLISH_IN_PROGRESS, aldrig med något annat;
 *   (ut-c) den som förhandsgranskat och publicerar efter den första får 409 PUBLISH_STALE. Det bevisar att versionen räknas om vid varje publicering, inte att läsårets lås tas före
 *          läsningen: det går igenom med låset var som helst före skrivningen. Ordningen är (ut-d)s.
 *   (ut-d) en nekad publicering läser INGENTING före läsårets lås (bara transaktionens egna uttalanden och den delade sidan av publiceringslåset) och inget efter det, på alla
 *          tre vägar och på den gamla vägens grindade gren: det är ordningen (ut-c) säger sig prova men inte gör (den passerar med låset var som helst före skrivningen).
 *   (ut-e) ett byte till Utkast som committas medan en publicering i Direkt väntar på publiceringslåset gäller: POST /publications svarar 409 PUBLISH_STALE, den gamla vägen 409
 *          PUBLISH_MODE_DRAFT, och inget läggs (g560b L-6: förut gick den igenom som i Direkt, in i en skola som nu var Utkast).
 *
 * På en värd med last i hundratal hinner Prismas väntan på en anslutning ta slut (P2028 "Unable to start a transaction in the given time"): då har inget lästs eller skrivits, och
 * vägen försöks om högst tre gånger (startsIn). Varje annat svar, också ett 409, är vägens eget.
 *
 * Egna skolor (slug probe-samtidig-*), raderade före och efter.
 */
import { strict as assert } from 'node:assert';
import { HttpException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { claimYearPublication } from '../../src/publication/publish-mode';
import { PublicationsService } from '../../src/publication/publications.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';

const MARKER = 'probe-samtidig';
const FROM = '2096-09-03';
const TO = '2096-09-28';
/** Five lessons a week (one each weekday) over FROM..TO: Monday 2096-09-03 to Friday 2096-09-28, four weeks. */
const EXPECTED_ROWS = 20;
/**
 * How long the transaction that holds a läsår may live. The checks run while it holds it, and each of them reads, publishes or previews through the real services: on a host whose
 * load is in the hundreds they take a minute and more, and a holder that timed out at 60 s let go of the läsår in the middle of the check it was there for.
 */
const HOLD_LIMIT_MS = 180_000;
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};
const codeOf = (error: unknown): string => {
  if (error instanceof HttpException) return `${error.getStatus()} ${(error.getResponse() as { code?: string }).code ?? ''}`.trim();
  return `${(error as { code?: string }).code ?? ''} ${(error as Error).message}`.trim();
};

/**
 * A road that is tried again when its transaction could not even START in the time Prisma gives it (P2028 "Unable to start a transaction in the given time"): on a host whose
 * load is in the hundreds the wait for a connection runs out, and nothing was read or written. Any other answer, a 409 included, is the road's own and is passed on.
 */
const startsIn = <T>(road: () => Promise<T>) => async (): Promise<T> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await road();
    } catch (error) {
      if (attempt >= 4 || !/Unable to start a transaction in the given time/.test(String((error as Error).message))) throw error;
    }
  }
};

/** The statements each connection sends while `body` runs, by connection, in the order sent (counted at the driver, as probe-utlaggning.ts does). */
async function sentByConnection<T>(body: () => Promise<T>): Promise<{ result: T; sent: Map<unknown, string[]> }> {
  const sent = new Map<unknown, string[]>();
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    const key = (this as unknown as { processID?: unknown }).processID ?? this;
    sent.set(key, [...(sent.get(key) ?? []), String(text).replace(/\s+/g, ' ').trim().slice(0, 200)]);
    return query.apply(this, args);
  };
  try {
    return { result: await body(), sent };
  } finally {
    prototype.query = query;
  }
}

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(required('PROBE_OWNER_URL')) });
  const api = new PrismaService();
  const realtime = { notifyMasterTimetableChanged: () => undefined };
  const notifications = { childrenToName: async () => new Map(), recipientsForLessons: async () => [], recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => 0 };
  const calendar = new CalendarService(api);
  const publications = new PublicationsService(
    api,
    calendar,
    new TimplanCoverageService(api),
    new StaffingLoadService(api),
    notifications as never,
    realtime as never,
    new ScheduleVersionsService(api, notifications as never),
  );
  const sweep = () => owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  let failures = 0;
  const check = async (label: string, body: () => Promise<void>): Promise<void> => {
    const started = Date.now();
    try {
      await body();
      console.log(`  ok  ${label} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
    } catch (error) {
      failures += 1;
      console.error(`  FAIL  ${label}\n        ${(error as Error).stack ?? String(error)}`);
    }
  };

  const plant = async (key: string, withRast: boolean) => {
    const slug = `${MARKER}-${key}`;
    const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
    const schoolId = school.id;
    const admin = await owner.user.create({
      data: { schoolId, authId: randomUUID(), role: 'SCHOOL_ADMIN', firstName: 'A', lastName: 'S', email: `a-${slug}@probe.example.com`, adminProfile: 'FULL' },
    });
    const subject = await owner.subject.create({ data: { schoolId, name: `${slug} ämne` } });
    const yearOf = async (name: string, isActive: boolean) => {
      const year = await owner.academicYear.create({
        data: { schoolId, name, startDate: new Date('2096-08-13'), endDate: new Date('2097-06-11'), gradeNumbering: 'NIOARIG', isActive },
      });
      const klass = await owner.studentGroup.create({ data: { schoolId, academicYearId: year.id, name: 'K1', kind: 'CLASS', gradeLevel: 5 } });
      for (let dayOfWeek = 1; dayOfWeek <= 5; dayOfWeek += 1) {
        await owner.masterLesson.create({
          data: {
            schoolId,
            academicYearId: year.id,
            subjectId: subject.id,
            studentGroupId: klass.id,
            dayOfWeek,
            startTime: new Date('1970-01-01T08:00:00.000Z'),
            endTime: new Date('1970-01-01T09:00:00.000Z'),
          },
        });
      }
      return year.id;
    };
    const yearId = await yearOf(slug, true);
    const otherYearId = await yearOf(`${slug} annat`, false);
    if (withRast) {
      await owner.rast.create({
        data: {
          schoolId,
          name: 'Rast',
          minGradeLevel: 0,
          maxGradeLevel: 12,
          dayOfWeek: null,
          startTime: new Date('1970-01-01T09:20:00.000Z'),
          endTime: new Date('1970-01-01T09:40:00.000Z'),
        },
      });
    }
    const user: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
    const laid = async (year: string) => {
      const [row] = await owner.$queryRaw<Array<{ n: bigint; d: bigint }>>`
        SELECT count(*) AS n, count(*) - count(DISTINCT (c."masterLessonId", c."date")) AS d
          FROM "CalendarLessons" c JOIN "MasterLessons" m ON m.id = c."masterLessonId" WHERE m."academicYearId" = ${year}::uuid`;
      return { rows: Number(row!.n), doubled: Number(row!.d) };
    };
    const standing = async () => ({
      lessons: await owner.calendarLesson.count({ where: { schoolId } }),
      rasts: await owner.calendarRast.count({ where: { schoolId } }),
      log: await owner.timetablePublication.count({ where: { schoolId } }),
      versions: await owner.scheduleVersion.count({ where: { schoolId } }),
    });
    const clear = async () => {
      await owner.calendarLesson.deleteMany({ where: { schoolId } });
      await owner.calendarRast.deleteMany({ where: { schoolId } });
    };
    const viaPublications = (year = yearId) => publications.publish({ academicYearId: year, validFrom: FROM, validTo: TO, acknowledgeWarnings: true }, user);
    const viaOldRoute = (year = yearId) => publications.legacyPublish({ academicYearId: year, fromDate: FROM, toDate: TO } as never, user);
    const viaCalendar = (year = yearId) => calendar.publish({ academicYearId: year, fromDate: FROM, toDate: TO } as never, user);
    const preview = () => publications.preview({ academicYearId: yearId, validFrom: FROM, validTo: TO }, user);
    return { schoolId, yearId, otherYearId, user, laid, standing, clear, viaPublications, viaOldRoute, viaCalendar, preview };
  };

  await sweep();
  try {
    const bare = await plant('utan', false);
    const rast = await plant('rast', true);

    await check('(ut-a) while the läsår\'s publication is held the three roads that write answer 409 at once and write nothing; the preview, another läsår and another school go on', async () => {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let held!: () => void;
      const isHeld = new Promise<void>((resolve) => (held = resolve));
      const holder = api.withRls(
        bare.user,
        async (tx) => {
          await claimYearPublication(tx, bare.schoolId, bare.yearId);
          held();
          await released;
        },
        { timeoutMs: HOLD_LIMIT_MS },
      );
      try {
        await isHeld;
        const before = await bare.standing();
        for (const [name, road] of [
          ['POST /publications', startsIn(bare.viaPublications)],
          ['the old route', startsIn(bare.viaOldRoute)],
          ['CalendarService.publish', startsIn(bare.viaCalendar)],
        ] as const) {
          const started = Date.now();
          const refusal = await road().then(
            () => 'went through',
            (error: unknown) => codeOf(error),
          );
          assert.equal(refusal, '409 PUBLISH_IN_PROGRESS', `${name} while another publication of the läsår is open`);
          assert.ok(Date.now() - started < 4_000, `${name} is answered at once and does not wait (${Date.now() - started} ms)`);
        }
        assert.deepEqual(await bare.standing(), before, 'a refused publication writes nothing');
        assert.equal((await bare.preview()).result.created, EXPECTED_ROWS, 'the preview answers while a publication is open');
        assert.equal((await bare.viaPublications(bare.otherYearId)).result.created, EXPECTED_ROWS, 'another läsår of the school is published meanwhile');
        assert.equal((await rast.viaPublications()).result.created, EXPECTED_ROWS, 'another school publishes meanwhile');
      } finally {
        release();
        await holder;
      }
      assert.equal((await bare.viaPublications()).result.created, EXPECTED_ROWS, 'the läsår is published once the other has finished');
      assert.deepEqual(await bare.laid(bare.yearId), { rows: EXPECTED_ROWS, doubled: 0 });
    });

    await check('(ut-b) two publications at once, ten rounds each way, without and with a rast: every lesson is laid once, one goes through and the other does too or is refused with 409', async () => {
      let refused = 0;
      for (const [label, world] of [
        ['without a rast', bare],
        ['with a rast', rast],
      ] as const) {
        for (const [pair, first, second] of [
          ['POST /publications twice', startsIn(world.viaPublications), startsIn(world.viaPublications)],
          ['the old route twice', startsIn(world.viaOldRoute), startsIn(world.viaOldRoute)],
          ['one of each', startsIn(world.viaPublications), startsIn(world.viaOldRoute)],
        ] as const) {
          for (let round = 0; round < 10; round += 1) {
            await world.clear();
            const answers = await Promise.allSettled([first(), second()]);
            const codes = answers.flatMap((answer) => (answer.status === 'rejected' ? [codeOf(answer.reason)] : []));
            refused += codes.length;
            assert.ok(answers.some((answer) => answer.status === 'fulfilled'), `${label}, ${pair}, round ${round}: one of the two goes through (${codes.join(' | ')})`);
            assert.deepEqual([...new Set(codes)].filter((code) => code !== '409 PUBLISH_IN_PROGRESS'), [], `${label}, ${pair}, round ${round}: nothing but 409 PUBLISH_IN_PROGRESS is answered`);
            assert.deepEqual(await world.laid(world.yearId), { rows: EXPECTED_ROWS, doubled: 0 }, `${label}, ${pair}, round ${round}: every lesson is laid once`);
          }
        }
      }
      console.log(`        (ut-b) ${refused} of the 60 second publications were refused, the others came after the first had committed`);
    });

    await check('(ut-c) a publication previewed before another one committed is answered 409 PUBLISH_STALE and lays nothing', async () => {
      await bare.clear();
      const { digest } = await bare.preview();
      await bare.viaPublications();
      const before = await bare.standing();
      const refusal = await publications
        .publish({ academicYearId: bare.yearId, validFrom: FROM, validTo: TO, acknowledgeWarnings: true, expectedDigest: digest }, bare.user)
        .then(
          () => 'went through',
          (error: unknown) => codeOf(error),
        );
      assert.equal(refusal, '409 PUBLISH_STALE');
      assert.deepEqual(await bare.standing(), before);
    });

    await check('(ut-d) a publication refused for the läsår reads nothing before the claim and nothing after it, on every road, the old route\'s gated branch too', async () => {
      // A check the school sets to REFUSE makes the old route ask the gates, and the gates read the masters and the publications (contextOf): the claim has to come before them.
      await owner.publicationSettings.upsert({
        where: { schoolId: bare.schoolId },
        create: { schoolId: bare.schoolId, publishMode: 'DIRECT', gateParked: 'REFUSE' },
        update: { gateParked: 'REFUSE' },
      });
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let held!: () => void;
      const isHeld = new Promise<void>((resolve) => (held = resolve));
      const holder = api.withRls(
        bare.user,
        async (tx) => {
          await claimYearPublication(tx, bare.schoolId, bare.yearId);
          held();
          await released;
        },
        { timeoutMs: HOLD_LIMIT_MS },
      );
      try {
        await isHeld;
        // What a transaction may send before it has the läsår: its own start, the claims of the caller, and the shared side of the publication lock (which answers the school's mode
        // and reads no row of any table the publication decides by).
        const beforeTheClaim = /^(BEGIN|SET LOCAL |SELECT set_config\(|SELECT app\.enter_grundschema_write\()/;
        for (const [name, road] of [
          ['POST /publications', startsIn(bare.viaPublications)],
          ['the old route, gated', startsIn(bare.viaOldRoute)],
          ['CalendarService.publish', startsIn(bare.viaCalendar)],
        ] as const) {
          const { result, sent } = await sentByConnection(() => road().then(() => 'went through', (error: unknown) => codeOf(error)));
          assert.equal(result, '409 PUBLISH_IN_PROGRESS', name);
          const own = [...sent.values()].filter((list) => list.some((text) => text.includes('pg_try_advisory_xact_lock')));
          assert.equal(own.length, 1, `${name}: one connection asked for the claim`);
          // The pool lends a connection to the reads outside the transaction (the gates' own) and then to the transaction: only this transaction's statements count, from its
          // BEGIN to its ROLLBACK.
          const all = own[0]!;
          const at = all.findIndex((text) => text.includes('pg_try_advisory_xact_lock'));
          const begin = all.slice(0, at).lastIndexOf('BEGIN');
          const end = all.findIndex((text, index) => index > at && /^(ROLLBACK|COMMIT)$/i.test(text));
          const list = all.slice(begin, end === -1 ? undefined : end + 1);
          const claim = list.findIndex((text) => text.includes('pg_try_advisory_xact_lock'));
          if (process.env['DEBUG_UTD']) console.log(`        ${name}: ${JSON.stringify(list.map((text) => text.slice(0, 60)))}`);
          assert.ok(begin >= 0, `${name}: the claim is sent inside a transaction`);
          assert.deepEqual(
            list.slice(0, claim).filter((text) => !beforeTheClaim.test(text)),
            [],
            `${name}: nothing is read before the claim`,
          );
          assert.deepEqual(
            list.slice(claim + 1).filter((text) => !/^ROLLBACK$/i.test(text)),
            [],
            `${name}: nothing is read after the claim was refused`,
          );
        }
      } finally {
        release();
        await holder;
        await owner.publicationSettings.deleteMany({ where: { schoolId: bare.schoolId } });
      }
    });

    await check('(ut-e) a switch to Utkast committed while a publication in Direkt waits for the publication lock is the mode it answers by: nothing is laid, on both roads', async () => {
      await bare.clear();
      await owner.publicationSettings.upsert({ where: { schoolId: bare.schoolId }, create: { schoolId: bare.schoolId, publishMode: 'DIRECT' }, update: { publishMode: 'DIRECT' } });
      const switcher = new Client({ connectionString: required('PROBE_OWNER_URL') });
      await switcher.connect();
      // The publication stands in the lock's queue: it has read the mode, and asks for the shared side the switch holds exclusively.
      const waitsForTheLock = async () => {
        for (let tries = 0; tries < 400; tries += 1) {
          const [row] = await owner.$queryRaw<Array<{ n: number }>>`
            SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND wait_event = 'advisory' AND query LIKE '%enter_grundschema_write%'`;
          if (row!.n > 0) return;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error('the publication never waited for the publication lock');
      };
      try {
        for (const [name, road, answer] of [
          ['POST /publications', bare.viaPublications, '409 PUBLISH_STALE'],
          ['the old route', bare.viaOldRoute, '409 PUBLISH_MODE_DRAFT'],
        ] as const) {
          // The mode switch as the gateway makes it: the exclusive publication lock, then the setting, and the commit.
          await switcher.query('BEGIN');
          await switcher.query(`SELECT pg_advisory_xact_lock(hashtext('publication'), hashtext($1::uuid::text))`, [bare.schoolId]);
          await switcher.query(`UPDATE "PublicationSettings" SET "publishMode" = 'DRAFT' WHERE "schoolId" = $1`, [bare.schoolId]);
          const before = await bare.standing();
          const outcome = road().then(() => 'went through', (error: unknown) => codeOf(error));
          await waitsForTheLock();
          await switcher.query('COMMIT');
          assert.equal(await outcome, answer, name);
          assert.deepEqual(await bare.standing(), before, `${name}: nothing was laid and nothing logged`);
          await switcher.query(`UPDATE "PublicationSettings" SET "publishMode" = 'DIRECT' WHERE "schoolId" = $1`, [bare.schoolId]);
        }
      } finally {
        await switcher.query('ROLLBACK').catch(() => undefined);
        await switcher.end();
        await owner.publicationSettings.deleteMany({ where: { schoolId: bare.schoolId } });
      }
    });
  } finally {
    await sweep().catch((error) => console.error('sweep:', error));
    await api.$disconnect();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nutlaggning-samtidig probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
