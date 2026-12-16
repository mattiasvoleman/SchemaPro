/**
 * Beskedet om pausen av de fasta städningarna i sitt fönster (P4b, för P4: 20270407090000 och 20270407090100), mot en riktig databas.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-besked-om-pausen.ts
 *
 * Beskedet går första gången måndagen 2026-12-21 klockan 07.00 skolans tid (AHEAD) och igen måndagen 2027-01-04 klockan 07.00 (STARTED). Reglerna är databasens
 * (avsnitt 608 och 608o i RLS-sviten prövar dem, i SQL, med utskrivna ögonblick och utan jobbet) och jobbets enhetsprov (fixed-cleanings-notice.job.spec.ts) tar databasen och
 * claimen i handen. Det som aldrig har körts, och som 2026-12-21 07.00 kör för första gången, är hela kedjan på en gång: jobbet, JobRunner med sin claim (app.job_claim_nightly, spärren
 * 07.00 och en körning per skola och dag), dörrarna, adaptern som läser tillbaka raderna, och leveransen som får dem efter commit. Här körs den, med klockan flyttad.
 *
 * KLOCKAN. Jobbets två dörrar (app.fixed_cleanings_notice_schools() och app.fixed_cleanings_notify(uuid)) frågar databasens egen klocka, och den går inte att flytta i en CI-databas. Provet
 * låter därför den riktiga FixedCleaningsNoticeJob och den riktiga JobRunner (på API-rollen) köra med `tick(ögonblicket)`, och byter bara de två satserna som frågar klockan mot samma funktioner
 * som tar ett ögonblick (…_at), på ägarens uppkoppling, med samma ögonblick som claimen får. Bytet är en sats lång och binds till verkligheten på två sätt: provet vägrar en sats från jobbet
 * som det inte känner igen, och det läser dörrarnas egen källtext och kräver att den är just `…_at(…, clock_timestamp())`. Dörrarna själva, som API-rollen, och de riktiga satserna
 * prövas sist på klockan som den är (och på valfri dag: det de ska svara räknas ur databasen).
 *
 * Skolorna är provets egna (slug probe-besked-*), och listan som jobbet ser är begränsad till dem, så att inga andra skolor i databasen får ett besked eller tar en plats av de tio per tick.
 *
 * KÄND RAD (inte rättad här). app.job_claim_nightly, som varje nattjobb delar, räknar skolans zon (`AT TIME ZONE s.timezone`) för alla skolor i tabellen och inte bara för de som frågan nämner, så
 * snart planen är den generella: plpgsql byter från de fem första anropens egna planer till en generell efter det femte anropet i en session, och i den utvärderas zonen före id-filtret. Från då
 * kastar claimen `22023 time zone "…" not recognized` för varje skola så länge EN skola i databasen har ett zonnamn som inte är en zon (Schools.timezone har ingen CHECK; operatörsskriptet
 * kontrollerar namnet, så det kräver SQL för hand). Provet visade det: ett första varv gick grönt och nästa föll i claimen. E:s zon är därför ett namn som inte är en zon bara under de tick som
 * inte tar någon claim (listan tom, eller bara E), och en riktig zon under resten. Rättningen är en egen migrering (claimen läser först de efterfrågade skolorna i ett MATERIALIZED-uttryck och
 * lämnar en zon som inte är någon); den ligger hos samordnaren som förslag.
 *
 *   A   en skola utan beslut (Stockholm) med rektor, full administratör, schemaläggare, expedition, läsare, en administratör som slutat, en lärare och en elev;
 *   B   en skola som har valt att köra, C en som har valt att pausa: ingen av dem får något, aldrig;
 *   D   en skola utan beslut i London: sin egen 07.00, en timme senare på Stockholms klocka;
 *   E   en skola som har valt att köra och vars tidszon databasen ibland inte känner (se KÄND RAD): räknas, sägs en gång, får inget och fäller ingen annan;
 *   G   en skola utan beslut som beslutar den 28 december: får beskedet i förväg och inte det som säger att pausen har börjat.
 *
 *   (1) FÖRE FÖNSTRET: ett dygn och en minut före den första dagen är ingen skola skyldig något; den första dagen före 07.00 är skolorna skyldiga men ingen körning tas (timmen före);
 *   (2) 2026-12-21 07.00: en körning för var och en av A och G, ett besked till rektor och full administratör och till ingen annan, i en leverans för varje skola, med fasens egna meningar;
 *   (3) TVÅ GÅNGER: samma ögonblick igen, fem minuter senare och från en andra instans (en driftsättning har två) skriver och levererar ingenting; två instanser på samma ögonblick tar
 *       en skolas natt en gång;
 *   (4) LONDON: D:s 07.00 är 08.00 här, och kommer då och inte förr;
 *   (5) EN KÖRNING SOM FALLER EFTER SKRIVNINGEN: en ny rektor får sitt besked, claimen blir kvar öppen, tas inte om inom två timmar och tas om efter två timmar utan att någon får det två gånger;
 *   (6) ETT BESLUT: skolan som beslutar kommer inte med längre, och inget STARTED går till den;
 *   (7) SISTA DAGEN FÖRE: 2026-12-31 är fortfarande AHEAD och en administratör som tillkommit då får det;
 *   (8) NYÅRSDAGARNA: 2027-01-01 till 2027-01-03 skrivs inget, och inget kommer före 07.00 måndagen den 4:e;
 *   (9) 2027-01-04 07.00: STARTED till var och en som har fått AHEAD och till de som tillkommit, en gång per person och fas, med fasens meningar; London en timme senare; en som tillkommer den 5:e får
 *       bara STARTED; sista dagen, 2027-01-15, skriver inget nytt;
 *  (10) EFTER FÖNSTRET: 2027-01-16 och 17 skriver inget, skolan med tidszonen som ingen känner räknas till och med den 16:e och sedan inte, och ingen logg bär ett namn;
 *  (11) SUMMAN: varje rad i inkorgen är levererad en gång och ingen levererad rad saknas i den; pushens art är den fasens; raden är fasen och datumet och inget annat;
 *  (12) DÖRRARNA SJÄLVA: källtexten, och API-rollens svar på klockan som den är.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { FIXED_CLEANINGS_NOTICE_JOB, noticeSentences, type Phase } from '../../src/gallring/fixed-cleanings-notice';
import { FixedCleaningsNoticeJob } from '../../src/gallring/fixed-cleanings-notice.job';
import { JobRunner, type JobOutcome } from '../../src/jobs/job-runner';
import type { OutboxEntry } from '../../src/notifications/notification-outbox';
import type { NotificationsService } from '../../src/notifications/notifications.service';
import { pushKindOf } from '../../src/notifications/push-messages';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
}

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

const tag = randomUUID().slice(0, 8);
const made: string[] = [];
let owner: PrismaClient;
let api: PrismaService;

/** The probe's schools, by key, and the person each key is. */
const schools = new Map<string, string>();
const keyOfSchool = new Map<string, string>();
const people = new Map<string, { id: string; email: string }>();
const keyOfPerson = new Map<string, string>();

async function school(key: string, timezone: string): Promise<string> {
  const row = await owner.school.create({ data: { name: `Probe besked ${key} ${tag}`, slug: `probe-besked-${key}-${tag}`, timezone } });
  made.push(row.id);
  schools.set(key, row.id);
  keyOfSchool.set(row.id, key);
  return row.id;
}

async function person(key: string, schoolKey: string, role: string, profile: string | null, isActive = true): Promise<string> {
  const email = `besked-${key}-${tag}@example.invalid`;
  const id = (
    await owner.$queryRaw<{ id: string }[]>(
      Prisma.sql`INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
                 VALUES (${schools.get(schoolKey)!}::uuid, ${email}, 'Besked', ${key}, ${role}::"UserRole", ${profile}::"AdminProfile", gen_random_uuid(), ${isActive}, now()) RETURNING id`,
    )
  )[0]!.id;
  people.set(key, { id, email });
  keyOfPerson.set(id, key);
  return id;
}

const decide = (schoolKey: string, runs: boolean) =>
  owner.$executeRaw(
    Prisma.sql`INSERT INTO "FixedCleaningSettings" ("schoolId", "runs", "reference") VALUES (${schools.get(schoolKey)!}::uuid, ${runs}, 'probe-besked') ON CONFLICT ("schoolId") DO UPDATE SET "runs" = EXCLUDED."runs"`,
  );

/** The clock the job and the claim are given, and the two statements below take. */
let clock = new Date('2026-12-19T12:00:00+01:00');

/**
 * The job's transaction on the owner, whose two statements that ask the clock ask the same function with the clock given instead, and for the probe's schools only. Any other statement the
 * job makes is refused, so that a job that changes does not go on being proved by a probe that no longer asks what it asks.
 */
function movedClock(tx: Prisma.TransactionClient): Pick<Prisma.TransactionClient, '$queryRaw'> {
  const asked = (statement: Prisma.Sql) => statement.strings.join('?').replace(/\s+/g, ' ').trim();
  return {
    $queryRaw: ((statement: Prisma.Sql) => {
      const text = asked(statement);
      const mine = [...schools.values()];
      if (text === 'SELECT school_id, skipped FROM app.fixed_cleanings_notice_schools()') {
        return tx.$queryRaw(Prisma.sql`SELECT school_id, skipped FROM app.fixed_cleanings_notice_schools_at(${clock}::timestamptz) WHERE school_id = ANY(${mine}::uuid[])`);
      }
      if (text === 'SELECT notification_id, user_id, email, meta FROM app.fixed_cleanings_notify(?::uuid)') {
        return tx.$queryRaw(Prisma.sql`SELECT notification_id, user_id, email, meta FROM app.fixed_cleanings_notice_at(${statement.values[0] as string}::uuid, ${clock}::timestamptz)`);
      }
      throw new Error(`The job asks something this probe does not know: ${text}`);
    }) as never,
  };
}

const onTheOwner = { withDeliveryService: <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => owner.$transaction((tx) => fn(movedClock(tx)), { timeout: 20_000 }) } as unknown as PrismaService;

/** What the delivery was handed, since the last look. */
const handed: OutboxEntry[] = [];
const everHanded: OutboxEntry[] = [];
const notifications = {
  deliverCommitted: (entries: readonly OutboxEntry[]) => {
    handed.push(...entries);
    everHanded.push(...entries);
  },
} as unknown as NotificationsService;

interface Instance {
  job: FixedCleaningsNoticeJob;
  runner: JobRunner;
  outcomes: JobOutcome[];
  /** The school whose "done" mark fails, once. */
  failFinishFor: string | null;
}

/** An API instance: its own runner (on the API role, so the claim is the one production runs) and its own job. Two of them are alive during a deploy. */
function instance(): Instance {
  const runner = new JobRunner(api);
  const inst: Instance = { runner, outcomes: [], failFinishFor: null, job: new FixedCleaningsNoticeJob(onTheOwner, notifications, undefined, runner) };
  runner.settled = (_name: string, _startedAt: Date, outcome: JobOutcome) => void inst.outcomes.push(outcome);
  const finish = runner.finishNightly.bind(runner);
  runner.finishNightly = async (job, schoolId, localDay, at) => {
    if (inst.failFinishFor === schoolId) {
      inst.failFinishFor = null;
      throw new Error('the connection dropped');
    }
    return finish(job, schoolId, localDay, at);
  };
  return inst;
}

/** One tick of the job at a moment (Stockholm's clock in winter, +01:00): what the pass counted. */
async function tickAt(on: Instance, moment: string): Promise<Record<string, number>> {
  clock = new Date(moment);
  const before = on.outcomes.length;
  await on.job.tick(clock);
  assert.equal(on.outcomes.length, before + 1, 'the tick reports one outcome');
  const outcome = on.outcomes.at(-1)!;
  assert.equal(outcome.ok, true, `the tick at ${moment} did not fail as a whole (${outcome.error ?? '-'}; ${logged.slice(-3).join(' | ')})`);
  return outcome.counts ?? {};
}

/** The entries handed to the delivery since the last look, as `school:phase:recipients`. */
function handedOver(): string[] {
  const entries = handed.splice(0);
  return entries.map((entry) => `${keyOfSchool.get(entry.schoolId)}:${String(entry.meta['phase'])}:${entry.recipients.map((r) => keyOfPerson.get(r.userId)).sort().join('+')}`).sort();
}

/** The inbox of the probe's schools: for each person who has a notice, their phases in order, a repeated phase repeated. */
async function inbox(): Promise<Record<string, string>> {
  const rows = await owner.$queryRaw<{ email: string; phases: string }[]>(
    Prisma.sql`SELECT u."email", string_agg(n."meta" ->> 'phase', ',' ORDER BY n."meta" ->> 'phase') AS phases
                 FROM "Notifications" n JOIN "Users" u ON u."id" = n."userId"
                WHERE n."type" = 'FIXED_CLEANINGS_PAUSE' AND n."schoolId" = ANY(${[...schools.values()]}::uuid[])
                GROUP BY u."email"`,
  );
  return Object.fromEntries(rows.map((row) => [row.email.replace(/^besked-/, '').replace(`-${tag}@example.invalid`, ''), row.phases]));
}

/** The probe's claims, as `school@day:done|open`. */
async function claims(): Promise<string[]> {
  const rows = await owner.$queryRaw<{ schoolId: string; day: string; done: boolean }[]>(
    Prisma.sql`SELECT "schoolId", "day"::text AS day, ("finishedAt" IS NOT NULL) AS done FROM "JobClaims" WHERE "job" = ${FIXED_CLEANINGS_NOTICE_JOB} AND "schoolId" = ANY(${[...schools.values()]}::uuid[]) ORDER BY "day", "schoolId"`,
  );
  return rows.map((row) => `${keyOfSchool.get(row.schoolId)}@${row.day}:${row.done ? 'done' : 'open'}`).sort();
}

/** What the logs said while the probe ran (the job and the runner log through Nest's Logger). */
const logged: string[] = [];

async function main(): Promise<void> {
  owner = new PrismaClient({ adapter: createPgAdapter(requiredEnv('PROBE_OWNER_URL')) });
  api = new PrismaService();
  const original = { log: Logger.prototype.log, warn: Logger.prototype.warn };
  Logger.prototype.log = function (message: unknown) {
    logged.push(String(message));
  };
  Logger.prototype.warn = function (message: unknown) {
    logged.push(String(message));
  };
  try {
    await school('a', 'Europe/Stockholm');
    await school('b', 'Europe/Stockholm');
    await school('c', 'Europe/Stockholm');
    await school('d', 'Europe/London');
    await school('e', 'Europe/Stockholm');
    await school('g', 'Europe/Stockholm');
    await person('a-rektor', 'a', 'SCHOOL_ADMIN', 'REKTOR');
    await person('a-full', 'a', 'SCHOOL_ADMIN', 'FULL');
    await person('a-sched', 'a', 'SCHOOL_ADMIN', 'SCHEMALAGGARE');
    await person('a-exped', 'a', 'SCHOOL_ADMIN', 'EXPEDITION');
    await person('a-reader', 'a', 'SCHOOL_ADMIN', 'LASARE');
    await person('a-gone', 'a', 'SCHOOL_ADMIN', 'FULL', false);
    await person('a-teacher', 'a', 'TEACHER', null);
    await person('a-pupil', 'a', 'STUDENT', null);
    for (const key of ['b', 'c', 'd', 'e', 'g']) {
      await person(`${key}-rektor`, key, 'SCHOOL_ADMIN', 'REKTOR');
      if (key !== 'e') await person(`${key}-full`, key, 'SCHOOL_ADMIN', 'FULL');
    }
    await decide('b', true);
    await decide('c', false);
    await decide('e', true);

    const one = instance();
    const two = instance();
    const quiet = { schools: 0 };
    const nothingClaimed = { schools: 0, failed: 0, notices: 0 };
    const skippedOnly = { schools: 0, skipped: 1 };
    /** E's zone is a name that is none while the night asks nobody for a claim, and a real one when it does (see KNOWN ROW in the header). */
    const zoneOfE = (zone: string) => owner.$executeRaw(Prisma.sql`UPDATE "Schools" SET "timezone" = ${zone} WHERE "id" = ${schools.get('e')!}::uuid`);
    const NO_ZONE = 'Mars/Olympus';
    const A_ZONE = 'Europe/Stockholm';
    await zoneOfE(NO_ZONE);

    await check('(1) before the window nobody is due a notice, and on the first day before 07:00 the schools are due and no night is taken', async () => {
      assert.deepEqual(await tickAt(one, '2026-12-19T12:00:00+01:00'), quiet, 'two days before: the list is empty, and the school with no known zone is not counted yet');
      assert.deepEqual(await tickAt(one, '2026-12-20T23:59:00+01:00'), skippedOnly, 'a minute before Monday: nobody is due, and the school with no known zone is counted from the 20th');
      await zoneOfE(A_ZONE);
      assert.deepEqual(await tickAt(one, '2026-12-21T00:30:00+01:00'), nothingClaimed, 'at 00:30 on Monday the school\'s day is Monday (it is still Sunday in UTC): the schools are due and the night of none is taken');
      assert.deepEqual(await tickAt(one, '2026-12-21T06:59:00+01:00'), nothingClaimed, 'at 06:59 on Monday the schools are due and the night of none is taken: the hour before');
      assert.deepEqual(handedOver(), []);
      assert.deepEqual(await inbox(), {});
      assert.deepEqual(await claims(), []);
    });

    await check('(2) Monday 2026-12-21 07:00: a notice for rektor and the full administrator of each school with no decision, in one delivery for each school, and for nobody else', async () => {
      assert.deepEqual(await tickAt(one, '2026-12-21T07:00:00+01:00'), { schools: 2, failed: 0, notices: 4 }, 'A and G are taken (D is at 06:00 in London), four notices written');
      assert.deepEqual(handedOver(), ['a:AHEAD:a-full+a-rektor', 'g:AHEAD:g-full+g-rektor']);
      assert.deepEqual(await inbox(), { 'a-rektor': 'AHEAD', 'a-full': 'AHEAD', 'g-rektor': 'AHEAD', 'g-full': 'AHEAD' });
      assert.deepEqual(await claims(), ['a@2026-12-21:done', 'g@2026-12-21:done']);
    });

    await check('(3) the same moment again, five minutes later and from a second instance write and deliver nothing; two instances at once take a night once', async () => {
      assert.deepEqual(await tickAt(one, '2026-12-21T07:00:00+01:00'), nothingClaimed, 'the same instance, the same moment');
      assert.deepEqual(await tickAt(one, '2026-12-21T07:05:00+01:00'), nothingClaimed, 'the next tick');
      assert.deepEqual(await tickAt(two, '2026-12-21T07:05:00+01:00'), nothingClaimed, 'the other instance');
      assert.deepEqual(handedOver(), []);
      assert.deepEqual(await inbox(), { 'a-rektor': 'AHEAD', 'a-full': 'AHEAD', 'g-rektor': 'AHEAD', 'g-full': 'AHEAD' });
    });

    await check('(4) a school in London has its own 07:00, which is 08:00 here: two instances ticking at once take its night once, and tell its two administrators once', async () => {
      const [first, second] = await Promise.all([tickAt(one, '2026-12-21T08:00:00+01:00'), tickAt(two, '2026-12-21T08:00:00+01:00')]);
      assert.equal((first['schools'] ?? 0) + (second['schools'] ?? 0), 1, `exactly one of the two takes London's night (${JSON.stringify([first, second])})`);
      assert.equal((first['notices'] ?? 0) + (second['notices'] ?? 0), 2, 'and writes two notices');
      assert.deepEqual(handedOver(), ['d:AHEAD:d-full+d-rektor']);
      assert.deepEqual(await claims(), ['a@2026-12-21:done', 'd@2026-12-21:done', 'g@2026-12-21:done']);
    });

    await check('(5) a night that falls after the write: the new rektor is told once, the claim stays open, is not taken again within two hours and is, after them, without telling anyone twice', async () => {
      await person('a-late', 'a', 'SCHOOL_ADMIN', 'REKTOR');
      one.failFinishFor = schools.get('a')!;
      assert.deepEqual(await tickAt(one, '2026-12-22T07:00:00+01:00'), { schools: 2, failed: 1, notices: 1 }, 'A and G are taken; marking A done fails after its notice is written');
      assert.deepEqual(handedOver(), ['a:AHEAD:a-late'], 'the notice is delivered (it was committed) once');
      assert.deepEqual(await claims(), ['a@2026-12-21:done', 'a@2026-12-22:open', 'd@2026-12-21:done', 'g@2026-12-21:done', 'g@2026-12-22:done']);
      assert.deepEqual(await tickAt(one, '2026-12-22T07:05:00+01:00'), nothingClaimed, 'five minutes later the open claim is not taken again');
      assert.deepEqual(await tickAt(two, '2026-12-22T08:59:00+01:00'), { schools: 1, failed: 0, notices: 0 }, 'at 08:59 only London (07:59 there) is taken: A has been open for 1 h 59 min');
      assert.deepEqual(await tickAt(two, '2026-12-22T09:01:00+01:00'), { schools: 1, failed: 0, notices: 0 }, 'two hours after the claim A is taken again and writes nothing');
      assert.deepEqual(handedOver(), []);
      assert.deepEqual(await claims(), ['a@2026-12-21:done', 'a@2026-12-22:done', 'd@2026-12-21:done', 'd@2026-12-22:done', 'g@2026-12-21:done', 'g@2026-12-22:done']);
      assert.equal((await inbox())['a-late'], 'AHEAD', 'one notice, however many times the night ran');
    });

    await check('(6) a school that decides before the notice that the pause has begun is not asked again, and is told nothing of the begun pause', async () => {
      await tickAt(one, '2026-12-28T08:00:00+01:00');
      await decide('g', false);
      handedOver();
      assert.deepEqual(await tickAt(one, '2026-12-29T08:00:00+01:00'), { schools: 2, failed: 0, notices: 0 }, 'A and D, and not G, which has decided');
      assert.ok(!(await claims()).includes('g@2026-12-29:done'), 'G has no night after its decision');
      assert.deepEqual(handedOver(), []);
    });

    await check('(7) the last day ahead, 2026-12-31, still writes: an administrator who joined that morning is told', async () => {
      await person('a-late2', 'a', 'SCHOOL_ADMIN', 'FULL');
      assert.deepEqual(await tickAt(two, '2026-12-31T08:00:00+01:00'), { schools: 2, failed: 0, notices: 1 }, 'A and D are taken; one notice');
      assert.deepEqual(handedOver(), ['a:AHEAD:a-late2']);
    });

    await check('(8) New Year\'s Day to the Sunday: nothing is due and nothing is written, and before 07:00 on Monday 2027-01-04 nothing is taken', async () => {
      // At 00:30 here it is still New Year's Eve in London, whose night of the 31st is done: the school is due and is not taken again, and here the day is the first, which has no phase (in UTC it would
      // still be the 31st: a school whose day was read as the UTC day would be taken again). London being due, a claim is asked, so the school with the zone that is none must not be there yet.
      assert.deepEqual(await tickAt(one, '2027-01-01T00:30:00+01:00'), nothingClaimed, 'at 00:30 on New Year\'s Day London still has its 31st, done');
      await zoneOfE(NO_ZONE);
      for (const moment of ['2027-01-01T08:00:00+01:00', '2027-01-02T12:00:00+01:00', '2027-01-03T23:59:00+01:00']) {
        assert.deepEqual(await tickAt(one, moment), skippedOnly, moment);
      }
      await zoneOfE(A_ZONE);
      assert.deepEqual(await tickAt(one, '2027-01-04T00:30:00+01:00'), nothingClaimed, 'at 00:30 on Monday 2027-01-04 the school\'s day is the Monday (it is Sunday in UTC): due, and no night is taken');
      assert.deepEqual(await tickAt(one, '2027-01-04T06:59:00+01:00'), nothingClaimed, 'at 06:59 on Monday the schools are due and none is taken');
      assert.deepEqual(handedOver(), []);
      assert.deepEqual(Object.values(await inbox()).filter((phases) => phases.includes('STARTED')), []);
    });

    await check('(9) Monday 2027-01-04 07:00: the notice that the pause has begun, once for each person who has a notice ahead and for those who joined, with its own sentences; London an hour later', async () => {
      assert.deepEqual(await tickAt(one, '2027-01-04T07:00:00+01:00'), { schools: 1, failed: 0, notices: 4 }, 'A is taken (London is at 06:00); four notices');
      assert.deepEqual(handedOver(), ['a:STARTED:a-full+a-late+a-late2+a-rektor']);
      assert.deepEqual(await tickAt(two, '2027-01-04T07:05:00+01:00'), nothingClaimed, 'the other instance, five minutes later');
      assert.deepEqual(await tickAt(one, '2027-01-04T08:00:00+01:00'), { schools: 1, failed: 0, notices: 2 }, 'London at 07:00 its time; G has decided and is not asked');
      assert.deepEqual(handedOver(), ['d:STARTED:d-full+d-rektor']);
      await person('a-later', 'a', 'SCHOOL_ADMIN', 'FULL');
      assert.deepEqual(await tickAt(two, '2027-01-05T08:00:00+01:00'), { schools: 2, failed: 0, notices: 1 }, 'an administrator who joins on the 5th');
      assert.deepEqual(handedOver(), ['a:STARTED:a-later'], 'is told that it has begun and not that it is coming');
      assert.deepEqual(await tickAt(one, '2027-01-15T08:00:00+01:00'), { schools: 2, failed: 0, notices: 0 }, 'the last day: both schools are taken and nothing is new');
      assert.deepEqual(handedOver(), []);
      assert.deepEqual(await inbox(), {
        'a-rektor': 'AHEAD,STARTED',
        'a-full': 'AHEAD,STARTED',
        'a-late': 'AHEAD,STARTED',
        'a-late2': 'AHEAD,STARTED',
        'a-later': 'STARTED',
        'd-rektor': 'AHEAD,STARTED',
        'd-full': 'AHEAD,STARTED',
        'g-rektor': 'AHEAD',
        'g-full': 'AHEAD',
      });
    });

    await check('(10) after the window nothing is written; the school with no known zone is counted to the 16th and not after, said once and by its id, and no log names anyone', async () => {
      await zoneOfE(NO_ZONE);
      assert.deepEqual(await tickAt(one, '2027-01-16T08:00:00+01:00'), skippedOnly, 'the 16th: nothing is due, and the school with no known zone is counted');
      assert.deepEqual(await tickAt(one, '2027-01-17T08:00:00+01:00'), quiet, 'the 17th: nothing, and nothing counted');
      // A school with no decision whose zone is none (made for this check alone: while one is in the table the claim fails, see KÄND RAD): its notice, on a day inside both windows, writes nothing and fails nothing.
      const f = (await owner.school.create({ data: { name: `Probe besked f ${tag}`, slug: `probe-besked-f-${tag}`, timezone: NO_ZONE } })).id;
      try {
        await owner.$executeRaw(
          Prisma.sql`INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
                     VALUES (${f}::uuid, ${`besked-f-rektor-${tag}@example.invalid`}, 'Besked', 'f-rektor', 'SCHOOL_ADMIN'::"UserRole", 'REKTOR'::"AdminProfile", gen_random_uuid(), true, now())`,
        );
        for (const moment of ['2026-12-22T09:00:00+01:00', '2027-01-05T09:00:00+01:00']) {
          const rows = await owner.$queryRaw<{ user_id: string }[]>(Prisma.sql`SELECT user_id FROM app.fixed_cleanings_notice_at(${f}::uuid, ${new Date(moment)}::timestamptz)`);
          assert.deepEqual(rows, [], `the notice for a school whose zone is none, ${moment}, writes nothing and fails nothing`);
        }
      } finally {
        await owner.school.delete({ where: { id: f } });
      }
      await zoneOfE(A_ZONE);
      assert.deepEqual(handedOver(), []);
      const saidSkipped = logged.filter((line) => line.includes('time zone the database does not know'));
      assert.equal(saidSkipped.length, 1, 'once, over the five ticks that counted it');
      assert.ok(saidSkipped.every((line) => line.includes(`school=${schools.get('e')}`)), 'by the school\'s id');
      assert.ok(!logged.some((line) => /example\.invalid|Besked|Probe besked|@/.test(line)), `no log names a person or a school: ${logged.join(' | ')}`);
      assert.ok(!(await claims()).some((claim) => claim.startsWith('e@')), 'the school with no known zone was never taken');
      assert.ok(!(await claims()).some((claim) => claim.startsWith('b@') || claim.startsWith('c@')), 'nor the schools that decided');
    });

    await check('(11) every notice in the inbox was delivered once and none that was delivered is missing; the delivery carries the phase\'s own sentences, its push kind and the row the database wrote', async () => {
      const rows = await owner.$queryRaw<{ id: string; userId: string; meta: Record<string, unknown> }[]>(
        Prisma.sql`SELECT "id", "userId", "meta" FROM "Notifications" WHERE "type" = 'FIXED_CLEANINGS_PAUSE' AND "schoolId" = ANY(${[...schools.values()]}::uuid[])`,
      );
      const deliveredIds = everHanded.flatMap((entry) => entry.recipients.map((r) => r.notificationId));
      assert.equal(new Set(deliveredIds).size, deliveredIds.length, 'no notice was handed over twice');
      assert.deepEqual([...deliveredIds].sort(), rows.map((row) => row.id).sort());
      assert.equal(rows.length, 15, 'fifteen notices in all: eight ahead (4 + 2 + 1 + 1) and seven begun (4 + 2 + 1)');
      for (const row of rows) assert.deepEqual(row.meta, { phase: row.meta['phase'], pausedFrom: '2027-01-01' }, 'the phase and the date, no figure, no person');
      assert.deepEqual(
        [...new Set(rows.map((row) => row.meta['phase']))].sort(),
        ['AHEAD', 'STARTED'],
      );
      for (const entry of everHanded) {
        const phase = entry.meta['phase'] as Phase;
        const { en, sv } = noticeSentences(phase);
        assert.equal(entry.type, 'FIXED_CLEANINGS_PAUSE');
        assert.equal(entry.email?.body, `${en}\n\n${sv}`, `the sentences of ${phase}`);
        assert.equal(pushKindOf('FIXED_CLEANINGS_PAUSE', entry.meta), phase === 'STARTED' ? 'FIXED_CLEANINGS_PAUSE_STARTED' : 'FIXED_CLEANINGS_PAUSE', `the push kind of ${phase}, read back from the database's row`);
        const emails = entry.email?.recipients.map((r) => r.email).sort();
        assert.deepEqual(emails, entry.recipients.map((r) => people.get(keyOfPerson.get(r.userId)!)!.email).sort(), 'each person with an address has it with them');
      }
      const ahead = noticeSentences('AHEAD');
      const started = noticeSentences('STARTED');
      assert.ok(ahead.sv.startsWith('Från 1 januari 2027') && started.sv.startsWith('Sedan 1 januari 2027'), 'the two phases say different things');
    });

    await check('(12) the two doors are what the probe stands in for, and as the API role they answer the clock as it is', async () => {
      // The doors are asked for what they say, whatever day the probe runs on: the whole text of each (comments out, white space as one), so that a door that is made to answer nothing, one row, or another clock
      // while its text still holds the call this probe stands in for cannot pass. A change to a door is a change to this line, which is the point: the probe stands in for them.
      const source = async (name: string): Promise<string> =>
        (await owner.$queryRaw<{ prosrc: string }[]>(Prisma.sql`SELECT p.prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app' AND p.proname = ${name}`))[0]!.prosrc
          .replace(/--[^\n]*/g, ' ')
          .replace(/\/\*[\s\S]*?\*\//g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
      assert.equal(await source('fixed_cleanings_notify'), 'SELECT * FROM app.fixed_cleanings_notice_at(p_school, clock_timestamp())', 'the notify door is the notice for the school at clock_timestamp(), and nothing else');
      assert.equal(
        await source('fixed_cleanings_notice_schools'),
        `SELECT s."school_id", s."skipped" FROM app.fixed_cleanings_notice_schools_at(clock_timestamp()) s WHERE nullif(current_setting('request.jwt.claims', true), '') IS NULL AND nullif(current_setting('request.jwt.claim.sub', true), '') IS NULL`,
        'the list door is the list at clock_timestamp() for a session with no login, and nothing else',
      );

      // The doors as the job runs them (the API role, no claims), for whatever the day is: the answer is the phase's, counted by the owner at the database's clock.
      const phaseNow = async (key: string): Promise<string | null> =>
        (await owner.$queryRaw<{ phase: string | null }[]>(Prisma.sql`SELECT app.fixed_cleanings_notice_phase(${schools.get(key)!}::uuid, clock_timestamp()) AS phase`))[0]!.phase;
      const seasonNow = (await owner.$queryRaw<{ season: boolean }[]>(Prisma.sql`SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date BETWEEN DATE '2026-12-20' AND DATE '2027-01-16' AS season`))[0]!.season;
      // A school of its own with two who decide and nobody told, so that the notify door has two people to write on the days it is allowed to write, whatever the earlier checks left told.
      await school('h', 'Europe/Stockholm');
      await person('h-rektor', 'h', 'SCHOOL_ADMIN', 'REKTOR');
      await person('h-full', 'h', 'SCHOOL_ADMIN', 'FULL');
      const mine = [...schools.values()];
      await zoneOfE(NO_ZONE);
      const list = (
        await api.withDeliveryService((tx) => tx.$queryRaw<{ school_id: string; skipped: boolean }[]>(Prisma.sql`SELECT school_id, skipped FROM app.fixed_cleanings_notice_schools()`))
      ).filter((row) => mine.includes(row.school_id));
      const listed = (key: string, skipped: boolean) => list.some((row) => row.school_id === schools.get(key) && row.skipped === skipped);
      assert.equal(listed('a', false), (await phaseNow('a')) !== null, 'A is on the job\'s list when the day says so');
      assert.equal(listed('d', false), (await phaseNow('d')) !== null, 'D likewise, on London\'s day');
      assert.equal(listed('b', false) || listed('c', false) || listed('g', false), false, 'a school that has decided is not');
      assert.equal(listed('e', true), seasonNow, 'the school with no known zone is counted in the season and not out of it');
      assert.equal(listed('e', false), false);

      const job = new FixedCleaningsNoticeJob(api, notifications, undefined, new JobRunner(api));
      const waiting = async (key: string): Promise<number> => {
        const phase = await phaseNow(key);
        if (phase === null) return 0;
        return (
          await owner.$queryRaw<{ n: number }[]>(
            Prisma.sql`SELECT count(*)::int AS n FROM "Users" u
                        WHERE u."schoolId" = ${schools.get(key)!}::uuid AND u."role" = 'SCHOOL_ADMIN' AND u."isActive" AND u."adminProfile" IN ('REKTOR', 'FULL')
                          AND NOT EXISTS (SELECT 1 FROM "Notifications" n WHERE n."userId" = u."id" AND n."type" = 'FIXED_CLEANINGS_PAUSE' AND n."meta" ->> 'phase' = ${phase})`,
          )
        )[0]!.n;
      };
      assert.equal(listed('h', false), (await phaseNow('h')) !== null, 'H is on the job\'s list when the day says so');
      for (const key of ['a', 'b', 'c', 'd', 'e', 'g', 'h']) {
        const expected = await waiting(key);
        assert.equal(await job.runSchool(schools.get(key)!), expected, `the notify door for ${key} writes what the day and the decision say: ${expected}`);
      }
      assert.equal(await waiting('h'), 0, 'and a second night of it tells nobody again');
      handed.splice(0);
      await zoneOfE(A_ZONE);
    });
  } finally {
    Logger.prototype.log = original.log;
    Logger.prototype.warn = original.warn;
    const dropped = made.splice(0);
    await owner.$executeRaw(Prisma.sql`DELETE FROM "JobClaims" WHERE "job" = ${FIXED_CLEANINGS_NOTICE_JOB} AND "schoolId" = ANY(${dropped}::uuid[])`).catch(() => undefined);
    for (const id of dropped) await owner.school.delete({ where: { id } }).catch((error) => console.error(`could not drop ${id}: ${String(error)}`));
    const [left] = await owner.$queryRaw<{ n: number }[]>(
      Prisma.sql`SELECT (SELECT count(*) FROM "Notifications" WHERE "schoolId" = ANY(${dropped}::uuid[])) + (SELECT count(*) FROM "JobClaims" WHERE "schoolId" = ANY(${dropped}::uuid[])) + (SELECT count(*) FROM "Schools" WHERE "id" = ANY(${dropped}::uuid[])) AS n`,
    ).then((rows) => rows.map((row) => ({ n: Number(row.n) })));
    if (left!.n !== 0) {
      failures += 1;
      console.error(`FAIL the probe's schools were not removed with their notices and claims (${left!.n} rows left)`);
    }
    await owner.$disconnect();
    await api.$disconnect();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nall checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
