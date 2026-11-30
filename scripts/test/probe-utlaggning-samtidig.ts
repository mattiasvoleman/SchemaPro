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
 *   (ut-c) den som förhandsgranskat och publicerar efter den första får 409 PUBLISH_STALE: versionen läses efter att läsårets publicering tagits.
 *
 * Egna skolor (slug probe-samtidig-*), raderade före och efter.
 */
import { strict as assert } from 'node:assert';
import { HttpException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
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
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};
const codeOf = (error: unknown): string => {
  if (error instanceof HttpException) return `${error.getStatus()} ${(error.getResponse() as { code?: string }).code ?? ''}`.trim();
  return `${(error as { code?: string }).code ?? ''} ${(error as Error).message}`.trim();
};

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(required('PROBE_OWNER_URL')) });
  const api = new PrismaService();
  const realtime = { notifyMasterTimetableChanged: () => undefined };
  const notifications = { recipientsForLessons: async () => [], recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => 0 };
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
    try {
      await body();
      console.log(`  ok  ${label}`);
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
        { timeoutMs: 60_000 },
      );
      try {
        await isHeld;
        const before = await bare.standing();
        for (const [name, road] of [
          ['POST /publications', bare.viaPublications],
          ['the old route', bare.viaOldRoute],
          ['CalendarService.publish', bare.viaCalendar],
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
          ['POST /publications twice', world.viaPublications, world.viaPublications],
          ['the old route twice', world.viaOldRoute, world.viaOldRoute],
          ['one of each', world.viaPublications, world.viaOldRoute],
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
