/**
 * PrismaService under @prisma/adapter-pg, against a real PostgreSQL, connected
 * as the role the API uses.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *     npx ts-node --transpile-only scripts/test/prisma-adapter-probe.ts
 *
 * Exits non-zero on the first failed assertion and names it, so it works as a
 * CI gate (the rls job runs it after scripts/test/run-rls-tests.sh).
 *
 * WHY IT EXISTS. The RLS suite proves the policies through psql, and the e2e
 * suite mocks PrismaService. Neither runs the layer between the two, and
 * Prisma 7 replaced all of it: the Rust engine and its pool became
 * @prisma/adapter-pg on pg's pool. Every guarantee PrismaService documents is a
 * guarantee about what that layer does with a transaction, so each one is
 * asserted here against the database itself, through the real PrismaService
 * and the real services.
 *
 * DETERMINISTIC ON PURPOSE. Nothing here waits on a clock. A connection is
 * reused because the pool has one, and the backend pid confirms it was. A lock
 * is observed while its holder is parked on a promise the probe resolves, and
 * the conflict is asked with NOWAIT, which answers at once. Checks that are
 * races by nature — a transaction outliving its timeout, an exhausted pool —
 * stay out of this file.
 *
 * WHAT IT NEEDS. Migrations, `npm run db:seed` and run-rls-tests.sh, in CI's
 * order: the seed gives the demo school and its admin, the RLS fixtures a
 * second school whose academic year the admin must not reach. The owner URL
 * only finds those ids (the app role sees nothing without a principal) and
 * sweeps up what the probe wrote; every assertion runs as app_authenticated.
 * The rows the probe needs are created through the services, under RLS, and
 * swept away whether it passes or not — before it starts too, in case an
 * earlier run was killed half-way.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { throwError } from 'rxjs';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { createPgAdapter } from '../../src/database/pool-config';
import { lessonsMeetingALesson } from '../../src/publication/room-taken';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { readYearBoundsForShare } from '../../src/resources/academic-year-bounds';
import { AcademicYearsService } from '../../src/resources/academic-years.service';
import { AvailabilityConstraintsService } from '../../src/resources/availability-constraints.service';
import { Ss12000Service } from '../../src/integration/ss12000.service';
import type { UpdateAcademicYearDto } from '../../src/resources/dto/academic-year.dto';
import type {
  CreateFrameTimeDto,
  UpdateFrameTimeDto,
} from '../../src/resources/dto/frame-time.dto';
import type { CreateLunchServingDto } from '../../src/resources/dto/lunch-serving.dto';
import type { CreateRastDto } from '../../src/resources/dto/rast.dto';
import { FrameTimesService } from '../../src/resources/frame-times.service';
import { LunchServingsService } from '../../src/resources/lunch-servings.service';
import { RastsService } from '../../src/resources/rasts.service';
import { CLASS_ALREADY_SPLIT, PUPIL_NOT_IN_CLASS, StudentGroupsService } from '../../src/resources/student-groups.service';
import type { CreateRoomBookingDto } from '../../src/room-bookings/dto/room-booking.dto';
import { RoomBookingsService } from '../../src/room-bookings/room-bookings.service';
import { ImportService } from '../../src/import/import.service';
import { SubjectsService } from '../../src/resources/subjects.service';
import { LocalTimplansService } from '../../src/timplan/local-timplans.service';
import { AcademicYearTimplansService } from '../../src/timplan/academic-year-timplans.service';
import { TimplanCoverageService, readPlannedInput } from '../../src/timplan/timplan-coverage.service';
import { TimplanStageService } from '../../src/timplan/timplan-stage.service';
import { TimplanRequirementsService } from '../../src/timplan/timplan-requirements.service';
import { TimplanCreditsService } from '../../src/timplan/timplan-credits.service';
import { readDeliveredRows, staffingCreditStatement } from '../../src/timplan/timplan-delivered.sql';
import type { DeliveredLineDetail } from '../../src/common/timplan-delivered';
import {
  BLOCK_MEMBERS_DIFFER,
  REQUIREMENT_SHARES_DO_NOT_FIT,
  areaRefusal,
  classHalfRefusal,
  decidedTimplanRefusal,
  isTimplanInUseRefusal,
  namedCheckViolation,
  rethrowPrismaError,
  rolloverLinkRefusal,
  teacherDutyBlockRefusal,
  teachingBlockRefusal,
  requirementSharesRefusal,
  timplanCreditKeyField,
} from '../../src/common/utils/prisma-errors';
import { todayInZone } from '../../src/common/utils/time';
import { UsersService } from '../../src/users/users.service';
import { SearchService } from '../../src/search/search.service';
import type { SupabaseAdminService } from '../../src/users/supabase-admin.service';
import { TeacherDutiesService } from '../../src/staffing/teacher-duties.service';
import { attendanceSpan, lockEmploymentsOf } from '../../src/staffing/staffing-enforcement';
import { TeachingRequirementsService } from '../../src/resources/teaching-requirements.service';
import { TEACHING_BLOCK_NAME_TAKEN, TeachingBlocksService } from '../../src/resources/teaching-blocks.service';
import { TermHalvesService } from '../../src/resources/term-halves.service';
import { OptimizationProxyService } from '../../src/optimization/optimization-proxy.service';
import { YearRolloverService } from '../../src/year-rollover/year-rollover.service';
import { StaffingRolloverService } from '../../src/year-rollover/staffing-rollover.service';
import { TeacherEmploymentsService, rethrowPeriodError } from '../../src/staffing/teacher-employments.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { readScopeVersions } from '../../src/staffing/assignment-scope-reader';
import { ScopeAssessmentsService } from '../../src/staffing/scope-assessments.service';
import { lockStaffRow } from '../../src/staffing/staff-lock';
import { countHomePupils, rostersOfYear, type RosterBasis } from '../../src/year-rollover/projected-rosters';
import { loadRosters } from '../../src/optimization/room-eligibility';
import { RoomOptimizationService } from '../../src/optimization/room-optimization.service';
import { BLOCK_CARD_STALE, MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { CalendarLessonsService } from '../../src/calendar/calendar-lessons.service';
import { LunchSittingsService } from '../../src/resources/lunch-sittings.service';
import { LunchSettingsService } from '../../src/resources/lunch-settings.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';
import type { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { PublicationsService } from '../../src/publication/publications.service';
import { DraftService } from '../../src/publication/draft.service';
import { snapshotRanges } from '../../src/publication/published-grundschema';
import { CancellationBatchesService } from '../../src/publication/cancellation-batches.service';
import { PublicLinksService } from '../../src/publication/public-links.service';
import { tokenHashOf } from '../../src/publication/public-token';
import { printChecks } from './probe-print';
import { familyPushChecks, sweepFamilySchool } from './probe-family-push';
import { ss12000SyncChecks, sweepSs12000School } from './probe-ss12000-sync';
import { ss12000ProviderChecks } from './probe-ss12000-provider';
import { gallringChecks, sweepGallringSchool } from './probe-gallring';
import { lasloggChecks, sweepLasloggSchool } from './probe-laslogg';
import { guardianAttendanceChecks, sweepGuardianAttendanceSchool } from './probe-franvaro-vardnadshavare';
import { ownAttendanceChecks, sweepOwnAttendanceSchool } from './probe-elevens-narvaro';
import { ownAbsenceChecks, sweepOwnAbsenceSchool } from './probe-elevens-franvaroanmalan';
import { callHomeChecks, sweepCallHomeSchool } from './probe-ringa-hem';
import { pupilDayChecks, sweepPupilDaySchool } from './probe-elevens-dag';
import { leftSchoolChecks, sweepLeftSchoolSchool } from './probe-de-som-gar-ut';
import { absenceWatchChecks, sweepAbsenceWatchSchool } from './probe-franvarobevakning';
import { reportingRateChecks, sweepReportingRateSchool } from './probe-rapporteringsgrad';
import { absenceStatsChecks, sweepAbsenceStatsSchool } from './probe-franvarostatistik';
import { calendarFeedChecks, sweepCalendarFeedSchool } from './probe-calendar-feed';
import { noticeChildrenChecks, sweepNoticeChildrenSchool } from './probe-notisens-barn';
import { generateQueueChecks, sweepGenerateQueueSchool } from './probe-generera-ko';
import { suggestionsChecks, sweepSuggestionsSchools } from './probe-forslag-vagran';
import { leaveChecks, sweepLeaveSchool } from './probe-leave';
import { skolenheterChecks, sweepSkolenheterSchool } from './probe-skolenheter';
import { importTemplatesChecks, sweepImportTemplatesSchools } from './probe-import-templates';
import { behorighetChecks, sweepBehorighetSchools } from './probe-behorighet-som-i-amne';
import { slapptChecks, sweepSlapptSchools } from './probe-slappt-for-motorn';
import { sokningChecks, sweepSokningSchools } from './probe-lararval-sokning';
import { agarbyteChecks } from './probe-agarbyte';
import { adminAreaChecks, sweepRollerSchool } from './probe-admin-areas';
import { huvudmanChecks } from './probe-huvudman';
import { deladeChecks } from './probe-delade';
import { scbFileChecks, sweepScbSchool } from './probe-scb-file';
import { ss12000NarvaroChecks, sweepSs12000NarvaroSchool } from './probe-ss12000-narvaro';
import { scheduleCandidateChecks } from './probe-schedule-candidates';
import { sweepTioarigSchool, tioarigChecks } from './probe-tioarig';
import { lessonLogChecks, sweepLessonLogSchool } from './probe-lesson-log';
import { scheduleActivityChecks, sweepScheduleActivitySchool } from './probe-schemabrytande';
import { scheduleActivityPublicationChecks, sweepScheduleActivityPublicationSchools } from './probe-schemabrytande-publication';
import { examChecks, sweepExamSchool } from './probe-prov';
import { rastvaktChecks, rastvaktProposalChecks, rastvaktReadingChecks, sweepRastvaktSchool } from './probe-rastvakt';
import { coverRequestsChecks, sweepCoverRequestsSchool } from './probe-cover-requests';
import { krislageChecks, sweepKrislageSchool } from './probe-krislage';
import { kvittensChecks, sweepKvittensSchool } from './probe-kvittens';
import { pagingOrderChecks, sweepPagingSchool } from './probe-paging-order';
import { ledighetspolicyChecks, sweepLedighetspolicySchool } from './probe-ledighetspolicy';
import { lessonMoveChecks, sweepLessonMovesSchool } from './probe-lesson-moves';
import { checklistorChecks, sweepChecklistorSchool } from './probe-checklistor';
import { skolansDagChecks, sweepSkolansDagSchool } from './probe-skolans-dag';
import { klasslarareChecks, sweepKlasslarareSchool } from './probe-klasslarare';
import { avbokningFlyttChecks, sweepAvbokningFlyttSchools } from './probe-avbokning-flytt';
import { sweepTransactionTimeSchool, transactionTimeChecks } from './probe-transaktionstid';
import { reversePlanChecks, sweepReversePlanSchool } from './probe-reverseplan-slumpade';
import { elevlistanChecks, sweepElevlistanSchool } from './probe-elevlistan';
import { massvalChecks, sweepMassvalSchool } from './probe-massatgarder';
import { kravWritesChecks, sweepKravSchool } from './probe-krav-skrivning';
import { sweepTenantKeySchools, tenantKeyChecks } from './probe-tenant-keys';
import { placementWeekChecks, sweepPlacementWeekSchools } from './probe-forlagg-veckan';
import { placementMirrorChecks, sweepPlacementMirrorSchools } from './probe-forlagg-spegel';
import { placementBackChecks, sweepPlacementBackSchools } from './probe-forlagg-tillbaka';
import { sweepTeachesGatewaySchool, teachesGatewayChecks } from './probe-teaches-gateway';
import { sweepTeachesPr4School, teachesPr4Checks } from './probe-teaches-pr4';
import { ScheduleVersionsService as RealScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { CoverService } from '../../src/cover/cover.service';
import { TeacherAbsencesService } from '../../src/cover/teacher-absences.service';
import { CoverSettingsService } from '../../src/cover/cover-settings.service';
import { CoverSuggestionsService } from '../../src/cover/cover-suggestions.service';
import { CoverReportsService } from '../../src/cover/cover-reports.service';
import { readActiveStaff } from '../../src/staffing/staff-candidates';
import { TeacherWorkRulesService, WORK_RULE_DAY_IS_PLANNED } from '../../src/resources/teacher-work-rules.service';
import { OptimizationJobsService } from '../../src/optimization/optimization-jobs.service';
import { TEACHER_WORK_DAYS_HIDDEN, WORK_DAYS_HIDDEN_MESSAGE, WorkDaysRefusal } from '../../src/optimization/work-days';
import { freeDayWishMessage, unkeptFreeDayWishes } from '../../src/optimization/free-day-wishes';
import type {
  AiEngineConflictDetail,
  AiEngineScheduleResponse,
} from '../../src/optimization/interfaces/ai-engine-payload.interface';

/** Marks every row the probe writes that has a text column to mark. */
const MARKER = 'prisma-adapter-probe';

/** The notice service the version service is built with where a restore tells nobody (restore-calendar.ts, tellFamilies). */
const silentNotices = {
  childrenToName: async () => new Map(),
  recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []),
  notifyUsers: async () => 0,
} as unknown as NotificationsService;

/**
 * StaffingPolicies has no text column to mark, so a policy row the probe
 * creates carries a fullTimeAnnualHours no school states (2 077 of a 1..2500
 * range; Bilaga M says 1 767), and the sweep removes exactly that row.
 */
const PROBE_ANNUAL_HOURS = 2077;

/**
 * Grade 12 on a Sunday at 05:07: a window no seeded or fixture row holds, and
 * FrameTimes is unique on (school, grade span, weekday). The sweep finds the
 * probe's frames and sittings by exactly these values.
 */
const PROBE_WINDOW = {
  minGradeLevel: 12,
  maxGradeLevel: 12,
  dayOfWeek: 7,
  startTime: '05:07',
  endTime: '05:53',
} as const;

/** A booking slot no lesson reaches, and one that overlaps it. */
const SLOT = { startsAt: '2099-03-02T10:00:00.000Z', endsAt: '2099-03-02T11:00:00.000Z' };
const OVERLAPPING_SLOT = {
  startsAt: '2099-03-02T10:30:00.000Z',
  endsAt: '2099-03-02T11:30:00.000Z',
};

/** The rows the checks act on, found as the owner. */
interface Fixture {
  schoolId: string;
  admin: AuthenticatedUser & { userId: string; schoolId: string };
  roomId: string;
  constraintId: string;
  activeYearId: string;
  /** The active year's last day, yyyy-mm-dd: an uppdrag's Till may be it. */
  activeYearEnd: string;
  pupilId: string;
  foreignYearId: string;
  grundskolaVersionId: string;
  /**
   * SFS 2025:729's grundskola total (code 'SFS2025:729': 7 424 h, HT2028, no cells). The probe's
   * years from 2090 are reformed årskullar in a tioårig numbering, and a plan
   * they follow is on this lydelse (planFitsCohort, planRowOf).
   */
  grundskola2028VersionId: string;
}

/** What a transaction can see of the settings PrismaService puts on it. */
interface SessionSettings {
  pid: number;
  claims: string | null;
  sub: string | null;
  serviceSchoolId: string | null;
  keyLookup: string | null;
}

class ProbeFailure extends Error {
  constructor(
    readonly label: string,
    readonly failure: unknown,
  ) {
    super(label);
  }
}

async function main(): Promise<void> {
  const appUrl = requiredEnv('DATABASE_URL');
  const ownerUrl = requiredEnv('PROBE_OWNER_URL');

  const owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  const services: PrismaService[] = [];
  const open = (url: string): PrismaService => {
    const service = prismaServiceFor(url);
    services.push(service);
    return service;
  };

  let failed = false;
  try {
    const fixture = await findFixture(owner);
    await sweep(owner, fixture.schoolId);
    try {
      await runChecks(owner, fixture, appUrl, ownerUrl, open);
    } catch (error) {
      // Said before anything is cleaned up: a check that failed while it held a transaction, a lock or a pooled connection
      // leaves the sweep and pg-pool's end() waiting for it, and a FAIL line that waited for them would never be written.
      failed = true;
      reportFailure(error);
      throw error;
    } finally {
      // After a failure the sweep may wait on a lock the failed check still holds: it gets a few seconds, not the job's timeout.
      await within(failed ? CLEANUP_AFTER_FAILURE_MS : CLEANUP_MS, 'the sweep', () => sweep(owner, fixture.schoolId), failed);
    }
  } finally {
    await within(
      failed ? CLEANUP_AFTER_FAILURE_MS : CLEANUP_MS,
      'closing the pools',
      async () => {
        for (const service of services) {
          await service.$disconnect();
        }
        await owner.end();
      },
      failed,
    );
  }
}

/** How long cleanup may take once every check has passed, and how long after a failure. */
const CLEANUP_MS = 60_000;
const CLEANUP_AFTER_FAILURE_MS = 5_000;

/**
 * Runs `work` for at most `ms`. A pool's end() waits for every connection still checked out, and a sweep waits for every lock still
 * held, so cleanup after a failed check can wait forever; the process then stood until the job's time limit (the hang in the review of
 * #293) with the FAIL line unwritten or the job's minutes spent. A cleanup that runs out of time is an error of its own when nothing
 * failed before it (something leaked), and a line on stderr when a check already did.
 */
async function within(ms: number, what: string, work: () => Promise<void>, alreadyFailed: boolean): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const out = new Promise<'out'>((resolve) => {
    timer = setTimeout(() => resolve('out'), ms);
  });
  try {
    const finished = await Promise.race([work().then(() => 'done' as const), out]);
    if (finished === 'out') {
      if (!alreadyFailed) throw new Error(`${what} did not finish in ${ms} ms, and no check had failed: a connection or a lock is left over by a check that passed`);
      console.error(`     (${what} did not finish in ${ms} ms after the failure, and is left to the process's exit)`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/** The failures already written to stderr, so that the end of the process does not write one twice. */
const reported = new WeakSet<object>();

function reportFailure(error: unknown): void {
  if (typeof error === 'object' && error !== null) reported.add(error);
  if (error instanceof ProbeFailure) {
    console.error(`FAIL ${error.label}\n     ${summarise(error.failure)}`);
  } else {
    console.error(`FAIL ${summarise(error)}`);
  }
}

async function runChecks(
  owner: Client,
  fixture: Fixture,
  appUrl: string,
  ownerUrl: string,
  open: (url: string) => PrismaService,
): Promise<void> {
  const { admin } = fixture;
  const api = open(appUrl);

  // A way to see the end of the process for oneself: PROBE_SELF_TEST=exit-after-a-failure fails at once with a connection left open,
  // and the probe must write its FAIL line and exit 1 within seconds (before the exit was forced it stood until killed, under Node 24).
  if (process.env['PROBE_SELF_TEST'] === 'exit-after-a-failure') {
    await check('(self-test) a failure with a connection left open still ends the process', async () => {
      await new Client({ connectionString: process.env['PROBE_OWNER_URL'] }).connect();
      assert.fail('forced failure with a connection left open');
    });
  }

  await check('(a) onModuleInit boots as app_authenticated', async () => {
    await api.onModuleInit();
    const [who] = await api.$queryRaw<{ name: string }[]>`SELECT current_user::text AS name`;
    assert.equal(who?.name, 'app_authenticated');
  });

  await check('(f) booting as the owner is refused, since the owner bypasses RLS', async () => {
    await assert.rejects(
      open(ownerUrl).onModuleInit(),
      /Refusing to start: the database role "postgres" is a superuser/,
    );
  });

  // ---- (b) settings end with their transaction, on a connection that is reused
  const single = open(withConnectionLimit(appUrl, 1));
  await single.onModuleInit();

  /** Reads the settings and which backend is answering, in one statement. */
  const readSettings = (db: Pick<PrismaClient, '$queryRaw'>) =>
    db.$queryRaw<SessionSettings[]>`
      SELECT pg_backend_pid() AS pid,
             current_setting('request.jwt.claims', true) AS claims,
             current_setting('request.jwt.claim.sub', true) AS sub,
             current_setting('app.service_school_id', true) AS "serviceSchoolId",
             current_setting('app.service_key_lookup', true) AS "keyLookup"
    `;

  const [baseline] = await single.$queryRaw<SessionSettings[]>`
    SELECT pg_backend_pid() AS pid
  `;

  /** The next transaction on the pool of one: same backend, nothing left set. */
  const assertClearedAfter = async (what: string): Promise<void> => {
    const [after] = await single.withSystemTransaction((tx) => readSettings(tx));
    assert.equal(
      after.pid,
      baseline.pid,
      `the pool of one answered from another backend after ${what}, so reuse was not tested`,
    );
    for (const key of ['claims', 'sub', 'serviceSchoolId', 'keyLookup'] as const) {
      assert.ok(
        after[key] === null || after[key] === '',
        `${key} was still ${JSON.stringify(after[key])} in the next transaction after ${what}`,
      );
    }
  };

  await check('(b) withRls claims are gone at COMMIT on the reused connection', async () => {
    const [inside] = await single.withRls(admin, (tx) => readSettings(tx));
    assert.equal(inside.sub, admin.authId, 'withRls did not set the sub claim in its transaction');
    await assertClearedAfter('withRls committed');
  });

  await check('(b) withServicePrincipal’s school is gone at COMMIT on the reused connection', async () => {
    const [inside] = await single.withServicePrincipal(fixture.schoolId, (tx) =>
      readSettings(tx),
    );
    assert.equal(inside.serviceSchoolId, fixture.schoolId);
    await assertClearedAfter('withServicePrincipal committed');
  });

  await check('(b) withServiceKeyLookup’s switch is gone at COMMIT on the reused connection', async () => {
    const [inside] = await single.withServiceKeyLookup((tx) => readSettings(tx));
    assert.equal(inside.keyLookup, 'on');
    await assertClearedAfter('withServiceKeyLookup committed');
  });

  await check('(b) a batch’s claims are gone at COMMIT on the reused connection', async () => {
    const [inside] = await single.queryWithRls(admin, (db) => readSettings(db));
    assert.equal(inside.sub, admin.authId);
    await assertClearedAfter('queryWithRls committed');
  });

  await check('(b) claims are gone after a ROLLBACK on the reused connection', async () => {
    const rolledBack = new Error('the probe rolls this transaction back');
    await assert.rejects(
      single.withRls(admin, async (tx) => {
        const [inside] = await readSettings(tx);
        assert.equal(inside.sub, admin.authId);
        throw rolledBack;
      }),
      (error: unknown) => error === rolledBack,
    );
    await assertClearedAfter('withRls rolled back');
  });

  // ---- (k) a transaction takes no statement after its end
  // Prisma's timeout ends a transaction while its plan may still be sending
  // statements; ended-transaction-guard.ts refuses them. Timing the real
  // timeout is a race, so the end is driven on the adapter directly, over a
  // pool of one: what is asserted is only what the server then shows.
  type GuardedAdapter = Awaited<ReturnType<ReturnType<typeof createPgAdapter>['connect']>>;
  type AdapterTransaction = Awaited<ReturnType<GuardedAdapter['startTransaction']>>;
  const statement = (sql: string) => ({ sql, args: [], argTypes: [] });
  const backendOf = async (tx: AdapterTransaction): Promise<number> =>
    Number((await tx.queryRaw(statement('SELECT pg_backend_pid()'))).rows[0]?.[0]);
  // Every borrowed transaction is released in its own finally, before
  // dispose(). pg-pool's end() waits for every checked-out connection, so an
  // assertion that failed while one was still out would hang the probe instead
  // of failing it. rollback() runs exactly once per transaction: pg-pool throws
  // on a second release, and the guard releases a connection whose end was
  // never answered with an error, so the pool destroys it and end() resolves.

  await check('(k) a statement after ROLLBACK is refused and never runs on the reused connection', async () => {
    const adapter = await createPgAdapter(withConnectionLimit(appUrl, 1)).connect();
    try {
      const ended = await adapter.startTransaction();
      let endedOn: number;
      try {
        endedOn = await backendOf(ended);
        await ended.executeRaw(statement('ROLLBACK'));
      } finally {
        await ended.rollback();
      }
      await assert.rejects(
        ended.queryRaw(statement(`SELECT set_config('app.probe_after_end', 'ran', false)`)),
        /Statement refused: its transaction has already ended\./,
      );

      const next = await adapter.startTransaction();
      try {
        assert.equal(await backendOf(next), endedOn, 'an answered ROLLBACK did not hand its connection on');
        const { rows } = await next.queryRaw(
          statement(`SELECT current_setting('app.probe_after_end', true)`),
        );
        assert.ok(
          rows[0]?.[0] === null || rows[0]?.[0] === '',
          `the refused statement ran on the next borrower's connection: ${JSON.stringify(rows)}`,
        );
        await next.executeRaw(statement('ROLLBACK'));
      } finally {
        await next.rollback();
      }
    } finally {
      await adapter.dispose();
    }
  });

  await check('(k) a connection released without an answered end is destroyed, not reused', async () => {
    const adapter = await createPgAdapter(withConnectionLimit(appUrl, 1)).connect();
    try {
      const abandoned = await adapter.startTransaction();
      let abandonedOn: number;
      try {
        abandonedOn = await backendOf(abandoned);
      } finally {
        // No ROLLBACK is sent: releasing without an answered end is the case.
        await abandoned.rollback();
      }

      const next = await adapter.startTransaction();
      try {
        assert.notEqual(
          await backendOf(next),
          abandonedOn,
          'the pool lent out a connection whose transaction was never ended',
        );
        await next.executeRaw(statement('ROLLBACK'));
      } finally {
        await next.rollback();
      }
    } finally {
      await adapter.dispose();
    }
  });

  // ---- (c) a batch is one transaction
  await check('(c) queryWithRls runs its claims and its query in one transaction', async () => {
    // set_config(..., true) lasts exactly as long as the transaction that ran
    // it, so the query seeing the claims IS the query sharing that transaction.
    const [seen] = await api.queryWithRls(admin, (db) => readSettings(db));
    assert.equal(seen.sub, admin.authId);
    assert.deepEqual(JSON.parse(seen.claims ?? 'null'), {
      sub: admin.authId,
      role: 'authenticated',
    });

    const schools = await api.queryWithRls(admin, (db) =>
      db.school.findMany({ select: { id: true } }),
    );
    assert.deepEqual(schools, [{ id: fixture.schoolId }], 'a model query in the batch did not run under the claims');
  });

  await check('(c) withVerifiedSubject finds the profile under the claims it sets', async () => {
    // JwtStrategy's lookup: with no claims on the statement RLS returns no row.
    const self = await api.withVerifiedSubject(admin.authId, (db) =>
      db.user.findFirst({ where: { authId: admin.authId }, select: { id: true } }),
    );
    assert.equal(self?.id, admin.userId);
  });

  // ---- (fs) Flera skolor per inloggning (20261204090000): a login with rows
  // at two schools, from the RLS fixtures (…0240: FULL at the seeded school,
  // LASARE in rls-roller-school, the seeded school's row older).
  {
    const login = 'fe000000-0000-4000-8000-000000000240';
    const rows = (
      await owner.query<{ id: string; schoolId: string; slug: string }>(
        `SELECT u.id, u."schoolId", s.slug FROM "Users" u JOIN "Schools" s ON s.id = u."schoolId"
          WHERE u."authId" = $1 ORDER BY u."createdAt"`,
        [login],
      )
    ).rows;
    assert.equal(rows.length, 2, 'the RLS fixtures have no two-school login (run run-rls-tests.sh first)');
    const [older, roller] = rows as [(typeof rows)[0], (typeof rows)[0]];
    const other = (await owner.query<{ id: string }>(`SELECT id FROM "Schools" WHERE slug = 'rls-fixture-school'`)).rows[0]!.id;
    const asRow = (row: (typeof rows)[0]): AuthenticatedUser => ({
      authId: login,
      role: Role.SCHOOL_ADMIN,
      userId: row.id,
      schoolId: row.schoolId,
      adminProfile: row.slug === 'rls-roller-school' ? 'LASARE' : 'FULL',
      hrRead: false,
    });

    await check('(fs-a) withVerifiedSubject reads the row at the school it names, the oldest with none, and none at a school the login is not in', async () => {
      const lookup = (session: { school?: string; closedSchools?: Record<string, string> }) =>
        api.withVerifiedSubject(login, (db) => db.user.findFirst({ where: { authId: login }, select: { id: true } }), session);
      assert.equal((await lookup({}))?.id, older.id);
      assert.equal((await lookup({ school: roller.schoolId }))?.id, roller.id);
      assert.equal((await lookup({ school: older.schoolId }))?.id, older.id);
      assert.equal(await lookup({ school: other }), null);
      // A school the access-token hook closed is never the row.
      assert.equal((await lookup({ closedSchools: { [older.schoolId]: 'sso_required' } }))?.id, roller.id);
      assert.equal(await lookup({ school: older.schoolId, closedSchools: { [older.schoolId]: 'sso_required' } }), null);
    });

    await check('(fs-b) withRls names the principal\'s school in the transaction, and the database answers for that row', async () => {
      type Seen = { chosen: string | null; school: string | null; may: boolean; claims: string | null };
      const seen = (user: AuthenticatedUser) =>
        api.withRls(user, (tx) =>
          tx.$queryRaw<Seen[]>`
            SELECT current_setting('app.chosen_school_id', true) AS chosen,
                   app.current_school_id()::text AS school,
                   app.current_user_may('PERSONAL', true) AS may,
                   current_setting('request.jwt.claims', true) AS claims`,
        );
      const [atRoller] = await seen(asRow(roller));
      assert.deepEqual([atRoller!.chosen, atRoller!.school, atRoller!.may], [roller.schoolId, roller.schoolId, false]);
      const [atOlder] = await seen(asRow(older));
      assert.deepEqual([atOlder!.chosen, atOlder!.school, atOlder!.may], [older.schoolId, older.schoolId, true]);
      const closed = { [other]: 'sso_required' };
      const [withClosed] = await seen({ ...asRow(older), closedSchools: closed });
      assert.deepEqual(JSON.parse(withClosed!.claims ?? 'null'), { sub: login, role: 'authenticated', rastra_closed_schools: closed });
      // The setting is the transaction's: nothing of it on the reused connection.
      const [after] = await api.queryWithRls({ ...admin, schoolId: undefined }, (db) =>
        db.$queryRaw<{ chosen: string | null }[]>`SELECT current_setting('app.chosen_school_id', true) AS chosen`,
      );
      assert.equal(after!.chosen, '');
    });

    await check('(fs-c) a row given another school\'s login without app.login_join is P2002 on Users_authId_key, as the API before this release read it; with it, the row takes the login', async () => {
      const pupil = (await owner.query<{ id: string }>(
        `SELECT id FROM "Users" WHERE "schoolId" = $1 AND role = 'STUDENT' AND "isActive" ORDER BY "createdAt" LIMIT 1`,
        [fixture.schoolId],
      )).rows[0]!.id;
      // A login of another school's only (the roller school's full
      // administrator): this school's pupil may hold it beside theirs, but
      // only by invitation. (The two-school login above has a row here
      // already, and the unique key refuses a second one in one school.)
      const elsewhere = '00000000-0000-4000-8000-000000000105';
      const rollback = new Error('rollback');
      let refused: unknown = null;
      try {
        await api.withRls(admin, (tx) => tx.user.update({ where: { id: pupil }, data: { authId: elsewhere } }));
      } catch (error) {
        refused = error;
      }
      assert.ok(refused instanceof Prisma.PrismaClientKnownRequestError, `refused as ${String(refused)}`);
      assert.equal((refused as Prisma.PrismaClientKnownRequestError).code, 'P2002');
      assert.match(JSON.stringify((refused as Prisma.PrismaClientKnownRequestError).meta), /Users_authId_key|authId/);
      await assert.rejects(
        api.withRls(admin, async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.login_join', ${pupil}, true)`;
          const row = await tx.user.update({ where: { id: pupil }, data: { authId: elsewhere }, select: { authId: true } });
          assert.equal(row.authId, elsewhere);
          throw rollback;
        }),
        (error) => error === rollback,
      );
    });

    await check('(fs-d) the switcher\'s list through the real adapter: both schools, oldest first, the chosen one marked', async () => {
      const { MySchoolsService } = await import('../../src/users/my-schools.service');
      const schools = await new MySchoolsService(api).list(asRow(roller));
      assert.deepEqual(
        schools.map((one) => [one.schoolId, one.current, one.adminProfile, one.closed]),
        [
          [older.schoolId, false, 'FULL', null],
          [roller.schoolId, true, 'LASARE', null],
        ],
      );
      assert.ok(schools.every((one) => typeof one.schoolName === 'string' && one.schoolName.length > 0));
    });
  }

  await check('(c) withRls keeps every statement of its callback in one transaction', async () => {
    const txid = async (tx: PrismaClient) =>
      (await tx.$queryRaw<{ txid: string }[]>`SELECT txid_current()::text AS txid`)[0].txid;
    const [first, second] = await api.withRls(admin, async (tx) => [await txid(tx), await txid(tx)]);
    assert.equal(second, first);
  });

  // ---- (d) isolation
  await check('(d) withRls and the batches run at READ COMMITTED', async () => {
    type Isolation = { transaction_isolation: string }[];
    const [interactive] = await api.withRls(admin, (tx) =>
      tx.$queryRaw<Isolation>`SHOW transaction_isolation`,
    );
    assert.equal(interactive.transaction_isolation, 'read committed');
    const [batch] = await api.queryWithRls(admin, (db) =>
      db.$queryRaw<Isolation>`SHOW transaction_isolation`,
    );
    assert.equal(batch.transaction_isolation, 'read committed');
  });

  // ---- (tz) the session's zone: the adapter reads a timestamptz as UTC whatever the session printed (g706 F-1, g736 F1)
  await check('(tz) a session in Europe/Stockholm: every door runs in UTC, an instant read is the one in the row, and the reversal\'s room question is asked of those hours', async () => {
    const url = new URL(appUrl);
    url.searchParams.set('options', '-c TimeZone=Europe/Stockholm');
    // One connection, so that what a door leaves behind is met by the next statement.
    url.searchParams.set('connection_limit', '1');
    const zoned = open(url.toString());
    await zoned.onModuleInit();
    type Zone = { zone: string }[];
    const zoneOf = (db: PrismaClient) => db.$queryRaw<Zone>`SELECT current_setting('TimeZone') AS zone`;
    // The precondition: outside a transaction of the service's, the session is in Stockholm.
    assert.equal((await zoned.$queryRaw<Zone>`SELECT current_setting('TimeZone') AS zone`)[0]!.zone, 'Europe/Stockholm');
    const doors: Array<[string, () => Promise<Zone>]> = [
      ['withRls', () => zoned.withRls(admin, zoneOf)],
      ['queryWithRls', () => zoned.queryWithRls(admin, (db) => zoneOf(db) as never)],
      ['withVerifiedSubject', () => zoned.withVerifiedSubject(admin.authId, (db) => zoneOf(db) as never)],
      ['withServiceKeyLookup', () => zoned.withServiceKeyLookup(zoneOf)],
      ['withServicePrincipal', () => zoned.withServicePrincipal(fixture.schoolId, zoneOf)],
      ['withServicePrincipal (a key)', () => zoned.withServicePrincipal(fixture.schoolId, zoneOf, { keyId: randomUUID() })],
      ['withSyncPrincipal', () => zoned.withSyncPrincipal(fixture.schoolId, zoneOf)],
      ['withHuvudmanKey', () => zoned.withHuvudmanKey(randomUUID(), zoneOf)],
      ['withPublicViewer', () => zoned.withPublicViewer(zoneOf)],
      ['withDeliveryService', () => zoned.withDeliveryService(zoneOf)],
    ];
    for (const [door, read] of doors) {
      assert.equal((await read())[0]!.zone, 'UTC', `the zone inside ${door}`);
      // set_config(..., true) ends with the transaction: the connection the door gave back is in Stockholm again (what a pooler in transaction mode relies on).
      assert.equal((await zoned.$queryRaw<Zone>`SELECT current_setting('TimeZone') AS zone`)[0]!.zone, 'Europe/Stockholm', `the zone after ${door}`);
    }

    // Two lessons back to back in a room of the check's own, in the winter (Stockholm is an hour ahead). Read in a session an hour off, the first lesson's hours are the second's.
    const room = await onlyRow<{ id: string }>(owner, `INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`, [fixture.schoolId, `${MARKER}-tz`], 'the room of (tz)');
    const subject = await onlyRow<{ id: string }>(owner, `SELECT id FROM "Subjects" WHERE "schoolId" = $1 ORDER BY name LIMIT 1`, [fixture.schoolId], 'a subject of the demo school');
    const group = await onlyRow<{ id: string }>(owner, `SELECT id FROM "StudentGroups" WHERE "schoolId" = $1 ORDER BY name LIMIT 1`, [fixture.schoolId], 'a group of the demo school');
    try {
      const lesson = async (from: string, to: string) =>
        (
          await onlyRow<{ id: string }>(
            owner,
            `INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", "roomId", "date", "startsAt", "endsAt", "updatedAt") VALUES ($1, $2, $3, $4, '2097-01-14', $5, $6, now()) RETURNING id`,
            [fixture.schoolId, subject.id, group.id, room.id, from, to],
            'a lesson of (tz)',
          )
        ).id;
      const first = await lesson('2097-01-14T08:00:00Z', '2097-01-14T09:00:00Z');
      await lesson('2097-01-14T09:00:00Z', '2097-01-14T10:00:00Z');
      await zoned.withRls(admin, async (tx) => {
        const read = await tx.calendarLesson.findUniqueOrThrow({ where: { id: first }, select: { startsAt: true, endsAt: true } });
        assert.equal(read.startsAt.toISOString(), '2097-01-14T08:00:00.000Z', 'an instant read is the one in the row');
        const taken = await lessonsMeetingALesson(tx, fixture.schoolId, [{ lessonId: first, roomId: room.id, startsAt: read.startsAt, endsAt: read.endsAt }]);
        assert.deepEqual([...taken], [], 'the lesson\'s own hours meet no other lesson in its room: the one after it starts where it ends');
      });
      // The write half: a Date written through a door is the instant it says (the adapter writes it as UTC wall clock, which a session of Stockholm would take as its own).
      const written = new Date('2097-01-14T07:30:00.000Z');
      await zoned.withRls(admin, (tx) => tx.room.update({ where: { id: room.id }, data: { updatedAt: written } }));
      const stored = await onlyRow<{ t: string }>(owner, `SELECT to_char("updatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS t FROM "Rooms" WHERE id = $1`, [room.id], 'the room of (tz) after the write');
      assert.equal(stored.t, written.toISOString(), 'a Date written through a door is the instant in the row');
    } finally {
      await owner.query(`DELETE FROM "CalendarLessons" WHERE "roomId" = $1`, [room.id]);
      await owner.query(`DELETE FROM "Rooms" WHERE id = $1`, [room.id]);
    }
  });

  // ---- (e) a locking read holds until COMMIT
  await check('(e) a FOR UPDATE read inside withRls holds its row lock until COMMIT', async () => {
    const observer = open(withConnectionLimit(appUrl, 1));
    await observer.onModuleInit();

    const lockWithNowait = () =>
      observer.withRls(admin, (tx) =>
        tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "AvailabilityConstraints"
          WHERE "id" = ${fixture.constraintId}::uuid
          FOR UPDATE NOWAIT
        `,
      );
    const tableLocksOf = (pid: number) =>
      observer.$queryRaw<{ mode: string; granted: boolean }[]>`
        SELECT l.mode, l.granted
        FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
        WHERE l.pid = ${pid}::int AND c.relname = 'AvailabilityConstraints'
      `;

    const locked = deferred<number>();
    const release = deferred<void>();
    const holder = api.withRls(admin, async (tx) => {
      // lockWindow's statement, availability-constraints.service.ts.
      const rows = await tx.$queryRaw<{ startTime: Date }[]>`
        SELECT "startTime", "endTime"
        FROM "AvailabilityConstraints"
        WHERE "id" = ${fixture.constraintId}::uuid
        FOR UPDATE
      `;
      assert.equal(rows.length, 1, 'the admin could not lock their own school’s constraint');
      const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      locked.resolve(pid);
      await release.promise;
    });
    // A holder that fails before it parks must fail the check, not hang it.
    const holderSettled = holder.then(
      () => undefined,
      (error: unknown) => error,
    );

    let pid: number;
    try {
      pid = await Promise.race([
        locked.promise,
        holderSettled.then((error) => {
          throw error ?? new Error('the holder committed before it reported its lock');
        }),
      ]);

      const held = await tableLocksOf(pid);
      assert.ok(
        held.some((lock) => lock.mode === 'RowShareLock' && lock.granted),
        `pg_locks shows no granted RowShareLock for the holder: ${JSON.stringify(held)}`,
      );
      const [activity] = await observer.$queryRaw<{ state: string }[]>`
        SELECT state FROM pg_stat_activity WHERE pid = ${pid}::int
      `;
      assert.equal(activity?.state, 'idle in transaction');
      await assert.rejects(lockWithNowait(), (error: unknown) => {
        assert.equal(
          sqlStateOf(error),
          '55P03',
          `expected lock_not_available (55P03) while the holder waits, got ${summarise(error)}`,
        );
        return true;
      });
    } finally {
      release.resolve();
    }

    const holderError = await holderSettled;
    if (holderError) throw holderError;

    const [freed] = await lockWithNowait();
    assert.equal(freed?.id, fixture.constraintId, 'the row was still locked after the holder committed');
    assert.deepEqual(await tableLocksOf(pid), [], 'the holder’s backend kept a lock past COMMIT');
  });

  // ---- (g) the exclusion constraint through RoomBookingsService
  await check('(g) an overlapping room booking is a 409, not a 500', async () => {
    const bookings = new RoomBookingsService(api, new NotificationsService(api, new NotificationDeliveryService(api)));
    const booking = (slot: typeof SLOT) =>
      ({ roomId: fixture.roomId, title: MARKER, ...slot }) as CreateRoomBookingDto;

    const first = await bookings.create(booking(SLOT), admin);
    assert.equal(first.status, 'APPROVED');

    // The error the service recognises, as the adapter raises it.
    await assert.rejects(
      api.withRls(admin, (tx) =>
        tx.roomBooking.create({
          data: {
            schoolId: fixture.schoolId,
            roomId: fixture.roomId,
            bookedById: admin.userId,
            title: MARKER,
            startsAt: new Date(OVERLAPPING_SLOT.startsAt),
            endsAt: new Date(OVERLAPPING_SLOT.endsAt),
          },
        }),
      ),
      (error: unknown) => {
        assert.ok(
          error instanceof Prisma.PrismaClientKnownRequestError,
          `expected a PrismaClientKnownRequestError, got ${summarise(error)}`,
        );
        assert.equal(error.code, 'P2039', summarise(error));
        assert.match(error.message, /23P01/);
        assert.match(error.message, /RoomBookings_room_is_held_once/);
        // The message leads with the failing call and its source frame; the
        // database's own line is the last one.
        const lines = error.message.trim().split('\n');
        console.log(`       ${error.code}: ${lines[lines.length - 1]}`);
        return true;
      },
    );

    await assert.rejects(bookings.create(booking(OVERLAPPING_SLOT), admin), (error: unknown) => {
      assert.ok(error instanceof ConflictException, `expected ConflictException, got ${summarise(error)}`);
      assert.equal(error.message, 'That room is already booked for this time.');
      return true;
    });

    const { rows } = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM "RoomBookings" WHERE title = $1',
      [MARKER],
    );
    assert.equal(rows[0].n, 1, 'a refused booking was written anyway');
  });

  // ---- (h) a row RLS hides from an update
  await check('(h) an update RLS hides is P2025, and the service answers 404', async () => {
    const nameOfForeignYear = async () =>
      (
        await owner.query<{ name: string }>('SELECT name FROM "AcademicYears" WHERE id = $1', [
          fixture.foreignYearId,
        ])
      ).rows[0]?.name;
    assert.equal(await nameOfForeignYear(), 'RLS Fixture Year', 'the fixture year is not there to hide');

    await assert.rejects(
      api.withRls(admin, (tx) =>
        tx.academicYear.update({ where: { id: fixture.foreignYearId }, data: { name: MARKER } }),
      ),
      (error: unknown) => {
        assert.ok(
          error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025',
          `expected P2025, got ${summarise(error)}`,
        );
        return true;
      },
    );

    const years = new AcademicYearsService(api);
    await assert.rejects(
      years.update(fixture.foreignYearId, { name: MARKER } as UpdateAcademicYearDto, admin),
      (error: unknown) => {
        assert.ok(error instanceof NotFoundException, `expected NotFoundException, got ${summarise(error)}`);
        assert.equal(error.message, 'The requested record does not exist.');
        return true;
      },
    );

    assert.equal(await nameOfForeignYear(), 'RLS Fixture Year', 'the hidden year was renamed');
  });

  // ---- (i) time and date columns, raw and through the model API
  await check('(i) FrameTimes: raw time columns are the model API’s Dates, and a PATCH merges against them', async () => {
    const frames = new FrameTimesService(api);
    const created = await frames.create({ ...PROBE_WINDOW } as CreateFrameTimeDto, admin);

    const { model, raw } = await api.withRls(admin, async (tx) => ({
      model: await tx.frameTime.findUniqueOrThrow({
        where: { id: created.id },
        select: { startTime: true, endTime: true },
      }),
      // lockBounds's statement, frame-times.service.ts.
      raw: (
        await tx.$queryRaw<
          { startTime: Date; endTime: Date; minGradeLevel: number; maxGradeLevel: number }[]
        >`
          SELECT "startTime", "endTime", "minGradeLevel", "maxGradeLevel"
          FROM "FrameTimes"
          WHERE "id" = ${created.id}::uuid
          FOR UPDATE
        `
      )[0],
    }));
    sameInstant('FrameTimes.startTime', model.startTime, raw.startTime);
    sameInstant('FrameTimes.endTime', model.endTime, raw.endTime);
    assert.equal(raw.startTime.toISOString(), '1970-01-01T05:07:00.000Z');
    // (j) assertSpan compares these as numbers.
    assert.equal(raw.minGradeLevel, 12);
    assert.equal(raw.maxGradeLevel, 12);

    // update() reads the stored start raw and merges a PATCH naming only the end.
    const moved = await frames.update(created.id, { endTime: '05:50' } as UpdateFrameTimeDto, admin);
    assert.deepEqual(
      { startTime: moved.startTime, endTime: moved.endTime },
      { startTime: '05:07', endTime: '05:50' },
    );
    await assert.rejects(
      frames.update(created.id, { endTime: '05:00' } as UpdateFrameTimeDto, admin),
      (error: unknown) => {
        assert.ok(error instanceof BadRequestException, `expected BadRequestException, got ${summarise(error)}`);
        assert.equal(error.message, 'startTime must be before endTime.');
        return true;
      },
    );

    await frames.remove(created.id, admin);
  });

  await check('(i) LunchServings: raw time columns are the model API’s Dates', async () => {
    const servings = new LunchServingsService(api);
    const created = await servings.create({ ...PROBE_WINDOW } as CreateLunchServingDto, admin);

    const { model, raw } = await api.withRls(admin, async (tx) => ({
      model: await tx.lunchServing.findUniqueOrThrow({
        where: { id: created.id },
        select: { startTime: true, endTime: true },
      }),
      // lockBounds's statement, lunch-servings.service.ts.
      raw: (
        await tx.$queryRaw<{ startTime: Date; endTime: Date }[]>`
          SELECT "startTime", "endTime", "minGradeLevel", "maxGradeLevel"
          FROM "LunchServings"
          WHERE "id" = ${created.id}::uuid
          FOR UPDATE
        `
      )[0],
    }));
    sameInstant('LunchServings.startTime', model.startTime, raw.startTime);
    sameInstant('LunchServings.endTime', model.endTime, raw.endTime);
    assert.equal(raw.endTime.toISOString(), '1970-01-01T05:53:00.000Z');

    await servings.remove(created.id, admin);
  });

  await check('(i) Rasts: raw time columns are the model API’s Dates', async () => {
    const rasts = new RastsService(api);
    const created = await rasts.create({ ...PROBE_WINDOW, name: MARKER } as CreateRastDto, admin);

    const { model, raw } = await api.withRls(admin, async (tx) => ({
      model: await tx.rast.findUniqueOrThrow({
        where: { id: created.id },
        select: { startTime: true, endTime: true },
      }),
      // lockBounds's statement, rasts.service.ts.
      raw: (
        await tx.$queryRaw<{ startTime: Date; endTime: Date }[]>`
          SELECT "startTime", "endTime", "minGradeLevel", "maxGradeLevel"
          FROM "Rasts"
          WHERE "id" = ${created.id}::uuid
          FOR UPDATE
        `
      )[0],
    }));
    sameInstant('Rasts.startTime', model.startTime, raw.startTime);
    sameInstant('Rasts.endTime', model.endTime, raw.endTime);

    await rasts.remove(created.id, admin);
  });

  await check('(i) AvailabilityConstraints: raw time columns are the model API’s Dates', async () => {
    const { model, raw } = await api.withRls(admin, async (tx) => ({
      model: await tx.availabilityConstraint.findUniqueOrThrow({
        where: { id: fixture.constraintId },
        select: { startTime: true, endTime: true },
      }),
      // lockWindow's statement, availability-constraints.service.ts.
      raw: (
        await tx.$queryRaw<{ startTime: Date; endTime: Date }[]>`
          SELECT "startTime", "endTime"
          FROM "AvailabilityConstraints"
          WHERE "id" = ${fixture.constraintId}::uuid
          FOR UPDATE
        `
      )[0],
    }));
    sameInstant('AvailabilityConstraints.startTime', model.startTime, raw.startTime);
    sameInstant('AvailabilityConstraints.endTime', model.endTime, raw.endTime);
    assert.equal(raw.startTime.toISOString().slice(0, 10), '1970-01-01');
  });

  await check('(i) AcademicYears: raw date columns are the model API’s midnight-UTC Dates', async () => {
    const { model, forShare, forNoKeyUpdate } = await api.withRls(admin, async (tx) => ({
      model: await tx.academicYear.findUniqueOrThrow({
        where: { id: fixture.activeYearId },
        select: { startDate: true, endDate: true },
      }),
      // academic-year-bounds.ts itself.
      forShare: await readYearBoundsForShare(tx, fixture.activeYearId),
      // assertYearStillHoldsItsPeriods's statement, academic-years.service.ts.
      forNoKeyUpdate: (
        await tx.$queryRaw<{ startDate: Date; endDate: Date }[]>`
          SELECT "startDate", "endDate"
          FROM "AcademicYears"
          WHERE "id" = ${fixture.activeYearId}::uuid
          FOR NO KEY UPDATE
        `
      )[0],
    }));
    assert.ok(forShare, 'readYearBoundsForShare found no row for the admin’s own active year');
    for (const [label, raw] of [
      ['FOR SHARE', forShare],
      ['FOR NO KEY UPDATE', forNoKeyUpdate],
    ] as const) {
      sameInstant(`AcademicYears.startDate (${label})`, model.startDate, raw.startDate);
      sameInstant(`AcademicYears.endDate (${label})`, model.endDate, raw.endDate);
    }
    assert.match(forShare.startDate.toISOString(), /T00:00:00\.000Z$/);
  });

  // ---- (j) the other raw values the code compares
  // ---- (l) a decided lokal timplan, through every door
  await check('(l) a decided timplan refuses the service, the trigger and the subject cascade with 409 TIMPLAN_IS_DECIDED', async () => {
    const timplans = new LocalTimplansService(api);
    const subjects = new SubjectsService(api);
    const imports = new ImportService(api, {} as UsersService);
    const isDecided = (planName: string) => (error: unknown) => {
      assert.ok(error instanceof ConflictException, `expected ConflictException, got ${summarise(error)}`);
      const body = error.getResponse() as { code?: string; message?: string };
      assert.equal(body.code, 'TIMPLAN_IS_DECIDED', summarise(error));
      assert.ok(body.message?.includes(`"${planName}"`), `the 409 did not name the plan: ${body.message}`);
      return true;
    };
    const entriesOf = async (planId: string) =>
      (await owner.query<{ n: number }>('SELECT count(*)::int AS n FROM "LocalTimplanEntries" WHERE "localTimplanId" = $1', [planId])).rows[0].n;

    const subject = await subjects.create({ name: MARKER, nationalCode: 'MA' } as never, admin);
    const name = `${MARKER} beslutad`;
    const plan = await timplans.create(
      { name, schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: fixture.grundskolaVersionId },
      admin,
    );
    assert.equal(plan.planningWeeks, 35.6, `planningWeeks came back as ${shapeOf(plan.planningWeeks)}`);

    // The NUMERIC(4,1) default read back through the driver: 707 min/vecka of
    // matematik over 35.6 weeks is 419.49 h, the protected cell half an hour short.
    const saved = await timplans.replaceEntries(
      plan.id,
      { entries: [1, 2, 3].map((gradeLevel) => ({ subjectId: subject.id, gradeLevel, minutesPerWeek: gradeLevel === 3 ? 235 : 236 })) },
      admin,
    );
    const ma = saved.check.verdicts.find(
      (v) => v.code === 'TIMPLAN_PROTECTED_SUBJECT_REDUCED' && v.subjectCode === 'MA' && v.stage === 'LAG',
    );
    assert.deepEqual(ma?.params, { nationalHours: 420, plannedHours: 419.4, deficitHours: 0.6, reducedPercent: 0.2 });

    const decided = await timplans.decide(plan.id, { decisionNote: MARKER }, admin);
    assert.equal(decided.status, 'DECIDED');
    assert.equal(decided.decidedByUserId, admin.userId);

    // The service's own line.
    await assert.rejects(timplans.replaceEntries(plan.id, { entries: [] }, admin), isDecided(name));
    await assert.rejects(timplans.update(plan.id, { planningWeeks: 36 }, admin), isDecided(name));
    await assert.rejects(
      imports.importTimplan({ localTimplanId: plan.id, rows: [{ subject: MARKER, gradeLevel: 4, minutesPerWeek: 60 }] }, admin),
      isDecided(name),
    );

    // The trigger's line, met by writes that skip the service, translated by the mapper.
    const direct = async (write: (tx: PrismaClient) => Promise<unknown>) => {
      try {
        await api.withRls(admin, write);
      } catch (error) {
        assert.equal(sqlStateOf(error), 'TP409', summarise(error));
        assert.equal(decidedTimplanRefusal(error)?.planId, plan.id);
        rethrowPrismaError(error);
      }
      assert.fail('the write went through');
    };
    await assert.rejects(
      direct((tx) =>
        tx.localTimplanEntry.create({
          data: { schoolId: fixture.schoolId, localTimplanId: plan.id, subjectId: subject.id, gradeLevel: 4, minutesPerWeek: 60 },
        }),
      ),
      isDecided(name),
    );
    await assert.rejects(direct((tx) => tx.localTimplan.update({ where: { id: plan.id }, data: { name: MARKER } })), isDecided(name));
    await assert.rejects(direct((tx) => tx.subject.delete({ where: { id: subject.id } })), isDecided(name));

    // The subjects service asks first and names the plan; the subject stands.
    await assert.rejects(subjects.remove(subject.id, admin), isDecided(name));
    assert.equal((await owner.query('SELECT 1 FROM "Subjects" WHERE id = $1', [subject.id])).rowCount, 1);
    assert.equal(await entriesOf(plan.id), 3, 'a refused write changed the decided plan');

    // Reopen copies; deleting the decided source cascades its entries past the
    // trigger and clears only the draft's pointer.
    const draft = await timplans.reopen(plan.id, {}, admin);
    assert.equal(draft.status, 'DRAFT');
    assert.equal(draft.copiedFromId, plan.id);
    assert.equal(draft.entries.length, 3);
    await timplans.remove(plan.id, admin);
    assert.equal(await entriesOf(plan.id), 0);
    const [after] = (await owner.query<{ copiedFromId: string | null; schoolId: string }>(
      'SELECT "copiedFromId", "schoolId" FROM "LocalTimplans" WHERE id = $1', [draft.id],
    )).rows;
    assert.deepEqual(after, { copiedFromId: null, schoolId: fixture.schoolId });

    // A subject only a DRAFT holds is deleted, and its entries go with it.
    await subjects.remove(subject.id, admin);
    assert.equal(await entriesOf(draft.id), 0);
  });

  // ---- (l2) a decided lokal timplan takes its årskurs span once
  await check('(l2) a decided timplan with no span takes one once, stamped by the trigger, and then answers 409 TIMPLAN_IS_DECIDED', async () => {
    const timplans = new LocalTimplansService(api);
    const subjects = new SubjectsService(api);
    const isDecided = (error: unknown) => {
      assert.ok(error instanceof ConflictException, `expected ConflictException, got ${summarise(error)}`);
      assert.equal((error.getResponse() as { code?: string }).code, 'TIMPLAN_IS_DECIDED', summarise(error));
      return true;
    };
    const row = async (planId: string) =>
      (await owner.query<{
        gradeFrom: number | null; gradeTo: number | null; gradeSpanSetAt: Date | null; gradeSpanSetByUserId: string | null;
        name: string; planningWeeks: string;
      }>('SELECT "gradeFrom", "gradeTo", "gradeSpanSetAt", "gradeSpanSetByUserId", name, "planningWeeks"::text FROM "LocalTimplans" WHERE id = $1', [planId])).rows[0];

    const subject = await subjects.create({ name: `${MARKER} spann`, nationalCode: 'MA' } as never, admin);
    const draft = await timplans.create(
      { name: `${MARKER} spannutkast`, schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: fixture.grundskolaVersionId, gradeFrom: 4, gradeTo: 9 },
      admin,
    );
    assert.deepEqual([draft.gradeFrom, draft.gradeTo, draft.gradeSpanSetAt], [4, 9, null], 'a draft is created with its span and no stamp');
    await assert.rejects(
      timplans.create({ name: `${MARKER} dåligt`, schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: fixture.grundskolaVersionId, gradeFrom: 9, gradeTo: 4 }, admin),
      /första årskursen \(9\) kan inte komma efter den sista \(4\)/,
    );

    // A plan decided before the span existed has none: that is the one a school sets it on.
    const plan = await timplans.create(
      { name: `${MARKER} spann beslutad`, schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: fixture.grundskolaVersionId },
      admin,
    );
    await timplans.replaceEntries(
      plan.id,
      { entries: [4, 5, 6].map((gradeLevel) => ({ subjectId: subject.id, gradeLevel, minutesPerWeek: 120 })) },
      admin,
    );
    await timplans.decide(plan.id, { decisionNote: MARKER }, admin);

    // A rename beside the span is the decided plan's old refusal; the span alone is not.
    await assert.rejects(timplans.update(plan.id, { name: `${MARKER} omdöpt`, gradeFrom: 4, gradeTo: 9 }, admin), isDecided);
    await assert.rejects(timplans.update(plan.id, { gradeFrom: null, gradeTo: null }, admin), isDecided);
    assert.deepEqual(await row(plan.id), { gradeFrom: null, gradeTo: null, gradeSpanSetAt: null, gradeSpanSetByUserId: null, name: `${MARKER} spann beslutad`, planningWeeks: '35.6' });

    const before = Date.now();
    const set = await timplans.update(plan.id, { gradeFrom: 4, gradeTo: 9 }, admin);
    assert.deepEqual([set.gradeFrom, set.gradeTo, set.gradeSpanSetByUserId], [4, 9, admin.userId], 'the trigger stamps the caller');
    const stamped = (await row(plan.id)).gradeSpanSetAt;
    assert.ok(stamped && Math.abs(stamped.getTime() - before) < 60_000, `the span was stamped at ${stamped?.toISOString()}`);
    assert.equal((await owner.query('SELECT 1 FROM "LocalTimplanEntries" WHERE "localTimplanId" = $1', [plan.id])).rowCount, 3, 'the minutes did not move');

    // Once: the service refuses a second, and the trigger refuses the same write when it skips the service.
    await assert.rejects(timplans.update(plan.id, { gradeFrom: 1, gradeTo: 9 }, admin), isDecided);
    await assert.rejects(
      (async () => {
        try {
          await api.withRls(admin, (tx) => tx.localTimplan.update({ where: { id: plan.id }, data: { gradeFrom: 1, gradeTo: 9 } }));
        } catch (error) {
          assert.equal(sqlStateOf(error), 'TP409', summarise(error));
          rethrowPrismaError(error);
        }
        assert.fail('the second span went through');
      })(),
      isDecided,
    );
    assert.deepEqual(
      [(await row(plan.id)).gradeFrom, (await row(plan.id)).gradeTo],
      [4, 9],
      'a refused second span changed the first',
    );

    // The check reads the plan's span, and a reopened plan carries the span and none of the stamps.
    const check = await timplans.check(plan.id, admin);
    assert.deepEqual(check.gradeSpan, { gradeFrom: 4, gradeTo: 9, partial: true });
    assert.ok(check.cells.every((cell) => cell.stage !== 'LAG'), 'lågstadiet was judged for a 4–9 plan');
    const reopened = await timplans.reopen(plan.id, {}, admin);
    assert.deepEqual([reopened.gradeFrom, reopened.gradeTo, reopened.gradeSpanSetAt, reopened.gradeSpanSetByUserId], [4, 9, null, null]);

    await timplans.remove(reopened.id, admin);
    await timplans.remove(plan.id, admin);
    await timplans.remove(draft.id, admin);
    await subjects.remove(subject.id, admin);
  });

  // ---- (m) a timplan save and a subject delete meeting in one draft
  await check('(m) a subject delete waits for a draft’s save instead of deadlocking with it, and a deadlock is a 409', async () => {
    const timplans = new LocalTimplansService(api);
    const other = open(withConnectionLimit(appUrl, 1));
    await other.onModuleInit();
    const subjects = new SubjectsService(other);

    const subject = await subjects.create({ name: MARKER, nationalCode: 'BL' } as never, admin);
    const plan = await timplans.create(
      { name: `${MARKER} utkast m`, schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: fixture.grundskolaVersionId },
      admin,
    );
    const seed = () =>
      timplans.replaceEntries(plan.id, { entries: [{ subjectId: subject.id, gradeLevel: 4, minutesPerWeek: 60 }] }, admin);

    /**
     * The grid save's order (replaceEntries, importTimplan): touch the plan,
     * then delete its entries. The holder parks between the two while `rival`
     * runs, and the probe releases it once the rival is seen waiting on it.
     */
    const meet = async (rival: () => Promise<unknown>) => {
      const touched = deferred<number>();
      const release = deferred<void>();
      const holder = api.withRls(admin, async (tx) => {
        await tx.localTimplan.update({ where: { id: plan.id }, data: { updatedAt: new Date() } });
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        touched.resolve(pid);
        await release.promise;
        await tx.localTimplanEntry.deleteMany({ where: { localTimplanId: plan.id } });
      });
      const holderSettled = holder.then(() => null, (error: unknown) => error);
      const pid = await Promise.race([
        touched.promise,
        holderSettled.then((error) => {
          throw error ?? new Error('the holder committed before it touched the plan');
        }),
      ]);
      const rivalSettled = rival().then(() => null, (error: unknown) => error);
      // Released only once the rival is blocked on the holder: a lock the
      // database reports, not a clock.
      for (let tries = 0; ; tries++) {
        const { rows } = await owner.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))',
          [pid],
        );
        if (rows[0].n > 0) break;
        if (tries > 500) throw new Error('the subject delete never waited on the draft’s save');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      release.resolve();
      return Promise.all([holderSettled, rivalSettled]);
    };

    // The service: it locks the plan before its cascade locks an entry, so it
    // waits for the save, and both commit.
    await seed();
    const [saveError, removeError] = await meet(() => subjects.remove(subject.id, admin));
    assert.equal(saveError, null, `the save failed: ${summarise(saveError)}`);
    assert.equal(removeError, null, `the subject delete failed: ${summarise(removeError)}`);
    assert.equal((await owner.query('SELECT 1 FROM "Subjects" WHERE id = $1', [subject.id])).rowCount, 0);

    // The order the service had before (the cascade first, the plan's lock
    // from the trigger after): PostgreSQL detects the deadlock and aborts one
    // of the two, and the error the adapter hands over must map to the 409.
    const again = await subjects.create({ name: MARKER, nationalCode: 'BL' } as never, admin);
    await timplans.replaceEntries(plan.id, { entries: [{ subjectId: again.id, gradeLevel: 4, minutesPerWeek: 60 }] }, admin);
    const results = await meet(() => other.withRls(admin, (tx) => tx.subject.delete({ where: { id: again.id } })));
    const aborted = results.filter((error) => error !== null);
    assert.equal(aborted.length, 1, `expected exactly one side aborted, got ${aborted.map(summarise).join(' | ')}`);
    const [deadlock] = aborted;
    assert.ok(
      deadlock instanceof Prisma.PrismaClientKnownRequestError && deadlock.code === 'P2034',
      `the adapter reported the deadlock as ${summarise(deadlock)}, not P2034`,
    );
    assert.throws(
      () => rethrowPrismaError(deadlock),
      (error: unknown) => {
        assert.ok(error instanceof ConflictException, summarise(error));
        assert.equal((error.getResponse() as { code?: string }).code, 'WRITE_CONFLICT');
        return true;
      },
    );
    await timplans.remove(plan.id, admin);
  });

  // ---- (n) a CHECK a DTO bound did not foresee is a 400 naming the field
  await check('(n) a lokal timplan CHECK reached past the DTO is a 400 naming the field, not a 500', async () => {
    const timplans = new LocalTimplansService(api);
    const isField = (field: string) => (error: unknown) => {
      assert.ok(error instanceof BadRequestException, `expected BadRequestException, got ${summarise(error)}`);
      assert.ok(error.message.startsWith(`${field}: `), `the 400 did not name ${field}: ${error.message}`);
      return true;
    };
    // 100 × "a" + U+FE0F: what MaxLength counted as 100 characters, and
    // char_length as 200 code points. The DTO counts code points now; this is
    // the service called as the DTO's bound would not have stopped it.
    const selected = (n: number) => 'a️'.repeat(n);
    await assert.rejects(
      timplans.create(
        { name: selected(100), schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: fixture.grundskolaVersionId },
        admin,
      ),
      isField('name'),
    );
    const plan = await timplans.create(
      { name: `${MARKER} n`, schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: fixture.grundskolaVersionId },
      admin,
    );
    await assert.rejects(timplans.decide(plan.id, { decisionNote: selected(300) }, admin), isField('decisionNote'));
    await timplans.remove(plan.id, admin);
  });

  // ---- (o) a duty's slot link, guarded by the database, answers 4xx through the adapter
  await check('(o) a duty slot the database refuses is a 409 or a 403 through the real adapter, and a duty CHECK a 400', async () => {
    const constraints = new AvailabilityConstraintsService(api);
    const teachers = (
      await owner.query<{ id: string; authId: string }>(
        `SELECT id, "authId" FROM "Users" WHERE "schoolId" = $1 AND role = 'TEACHER' AND "isActive" AND "authId" IS NOT NULL
          ORDER BY "authId" LIMIT 2`,
        [fixture.schoolId],
      )
    ).rows;
    assert.equal(teachers.length, 2, 'the demo school needs two active teachers');
    const [mine, colleague] = teachers;
    const teacher: AuthenticatedUser = {
      authId: mine.authId,
      userId: mine.id,
      schoolId: fixture.schoolId,
      role: Role.TEACHER,
    };
    const isCode = (Type: typeof ConflictException | typeof ForbiddenException, code: string) => (error: unknown) => {
      assert.ok(error instanceof Type, `expected ${Type.name}, got ${summarise(error)}`);
      assert.equal((error.getResponse() as { code?: string }).code, code, summarise(error));
      return true;
    };
    const isField = (field: string) => (error: unknown) => {
      assert.ok(error instanceof BadRequestException, `expected BadRequestException, got ${summarise(error)}`);
      assert.ok(error.message.startsWith(`${field}: `), `the 400 did not name ${field}: ${error.message}`);
      return true;
    };
    /** A write past every service, as PostgREST would send it, mapped as a service maps it. */
    const direct = async (principal: AuthenticatedUser, state: string, write: (tx: PrismaClient) => Promise<unknown>) => {
      try {
        await api.withRls(principal, write);
      } catch (error) {
        assert.equal(sqlStateOf(error), state, summarise(error));
        rethrowPrismaError(error);
      }
      assert.fail('the write went through');
    };

    const slot = await constraints.create(
      { resourceType: 'TEACHER', userId: mine.id, dayOfWeek: 2, startTime: '15:00', endTime: '17:00', reason: MARKER } as never,
      admin,
    );
    const theirs = await constraints.create(
      { resourceType: 'TEACHER', userId: colleague.id, dayOfWeek: 2, startTime: '15:00', endTime: '17:00', reason: MARKER } as never,
      admin,
    );
    const dutyOf = (label = MARKER) => ({
      schoolId: fixture.schoolId,
      userId: mine.id,
      academicYearId: fixture.activeYearId,
      kind: 'APT_KONFERENS' as const,
      label,
      minutesPerWeek: 120,
    });

    // The uppdrag and its time's link, as the admin writes them: read back
    // in the model's types, and the link a TeacherDutySlots row.
    const duty = await api.withRls(admin, (tx) => tx.teacherDuty.create({ data: dutyOf() }));
    await api.withRls(admin, (tx) =>
      tx.teacherDutySlot.create({ data: { schoolId: fixture.schoolId, teacherDutyId: duty.id, availabilityConstraintId: slot.id } }),
    );
    assert.equal(duty.countsAsTeaching, false);
    assert.equal(duty.kind, 'APT_KONFERENS');
    // The model no longer has the retired one-time column (20261022090000).
    assert.equal('blockedConstraintId' in duty, false, 'the client still reads the retired column');
    const linkOf = async (constraintId: string) =>
      (await owner.query<{ teacherDutyId: string }>('SELECT "teacherDutyId" FROM "TeacherDutySlots" WHERE "availabilityConstraintId" = $1', [constraintId])).rows;
    assert.deepEqual(await linkOf(slot.id), [{ teacherDutyId: duty.id }], 'the admin’s link row is not stored');

    // A link row of its own to a colleague's constraint: TD409 from the link's trigger, 409.
    await assert.rejects(
      direct(admin, 'TD409', (tx) =>
        tx.teacherDutySlot.create({ data: { schoolId: fixture.schoolId, teacherDutyId: duty.id, availabilityConstraintId: theirs.id } }),
      ),
      isCode(ConflictException, 'TEACHER_DUTY_BLOCK_MISMATCH'),
    );
    // And a link is never updated: the API role holds no UPDATE on it at all
    // (42501 before any trigger; the trigger is for a role past the grants).
    await assert.rejects(
      direct(admin, '42501', (tx) =>
        tx.teacherDutySlot.updateMany({ where: { teacherDutyId: duty.id }, data: { availabilityConstraintId: theirs.id } }),
      ),
      (error: unknown) => !(error instanceof assert.AssertionError),
    );

    // The one-time column, written as PostgREST once could: it is gone
    // (20261022100000), so the write names a column that does not exist.
    await assert.rejects(
      direct(admin, '42703', (tx) =>
        tx.$executeRaw`UPDATE "TeacherDuties" SET "blockedConstraintId" = ${theirs.id}::uuid WHERE "id" = ${duty.id}::uuid`,
      ),
      (error: unknown) => !(error instanceof assert.AssertionError),
    );
    // The admin's generic constraint PATCH moving the linked slot: the
    // service's own rethrowPrismaError answers the constraint trigger's TD409.
    await assert.rejects(
      constraints.update(slot.id, { resourceType: 'TEACHER', userId: colleague.id } as never, admin),
      isCode(ConflictException, 'TEACHER_DUTY_BLOCK_MISMATCH'),
    );
    // The teacher moving their own APT slot past every service: TD403, 403.
    await assert.rejects(
      direct(teacher, 'TD403', (tx) =>
        tx.availabilityConstraint.update({ where: { id: slot.id }, data: { reason: `${MARKER} flyttad` } }),
      ),
      isCode(ForbiddenException, 'TEACHER_DUTY_BLOCK_IS_THE_ADMINS'),
    );
    assert.equal(
      teacherDutyBlockRefusal(
        await api.withRls(teacher, (tx) => tx.availabilityConstraint.delete({ where: { id: slot.id } })).then(
          () => null,
          (error: unknown) => error,
        ),
      )?.availabilityConstraintId,
      slot.id,
      'the TD403 on a delete did not carry the constraint id in DETAIL',
    );

    // The CHECKs a DTO bound did not foresee: a 400 naming the field.
    await assert.rejects(
      direct(admin, '23514', (tx) => tx.teacherDuty.create({ data: dutyOf('\u00a0') })),
      isField('label'),
    );
    await assert.rejects(
      direct(admin, '23514', (tx) => tx.teacherDuty.update({ where: { id: duty.id }, data: { minutesPerWeek: 2401 } })),
      isField('minutesPerWeek'),
    );
    const [requirement] = (
      await owner.query<{ id: string }>(
        `SELECT id FROM "TeachingRequirements" WHERE "schoolId" = $1 ORDER BY id LIMIT 1`,
        [fixture.schoolId],
      )
    ).rows;
    await assert.rejects(
      direct(admin, '23514', (tx) =>
        tx.teachingRequirement.update({ where: { id: requirement.id }, data: { teacherLoadPercent: 201 } }),
      ),
      isField('teacherLoadPercent'),
    );

    // The admin deletes the slot through the service: the duty stays as it was.
    await constraints.remove(slot.id, admin);
    const [after] = (
      await owner.query<{ schoolId: string; minutesPerWeek: number }>(
        'SELECT "schoolId", "minutesPerWeek" FROM "TeacherDuties" WHERE id = $1',
        [duty.id],
      )
    ).rows;
    assert.deepEqual(after, { schoolId: fixture.schoolId, minutesPerWeek: 120 });
    // And its link went with it, the duty staying.
    assert.deepEqual(await linkOf(slot.id), []);
  });

  await check('(p) the duties service keeps an uppdrag and its slot together through the real adapter, and a person goes with theirs', async () => {
    const duties = new TeacherDutiesService(api);
    // remove() calls the provider only for an invited person; this one never was.
    const users = new UsersService(api, {} as SupabaseAdminService);
    const teachers = (
      await owner.query<{ id: string; authId: string }>(
        `SELECT id, "authId" FROM "Users" WHERE "schoolId" = $1 AND role = 'TEACHER' AND "isActive" AND "authId" IS NOT NULL
          ORDER BY "authId" LIMIT 2`,
        [fixture.schoolId],
      )
    ).rows;
    const [mine, colleague] = teachers;
    const teacher: AuthenticatedUser = {
      authId: mine.authId,
      userId: mine.id,
      schoolId: fixture.schoolId,
      role: Role.TEACHER,
    };
    /** A duty's times as the database holds them: each link with its constraint, Monday first. */
    const slotsOf = async (dutyId: string) =>
      (
        await owner.query<{ constraintId: string; userId: string | null; resourceType: string; type: string; dayOfWeek: number | null; date: string | null; startTime: string; endTime: string; reason: string | null }>(
          `SELECT s."availabilityConstraintId" AS "constraintId", c."userId", c."resourceType"::text AS "resourceType",
                  c.type::text AS type, c."dayOfWeek", c.date::text AS date, c."startTime"::text AS "startTime",
                  c."endTime"::text AS "endTime", c.reason
             FROM "TeacherDutySlots" s JOIN "AvailabilityConstraints" c ON c.id = s."availabilityConstraintId"
            WHERE s."teacherDutyId" = $1
            ORDER BY c."dayOfWeek", c."startTime"`,
          [dutyId],
        )
      ).rows;
    const constraintExists = async (id: string) =>
      (await owner.query('SELECT 1 FROM "AvailabilityConstraints" WHERE id = $1', [id])).rowCount === 1;

    // Create with a time: one TEACHER UNAVAILABLE weekly row, linked, in one go.
    const created = await duties.create(
      {
        userId: mine.id,
        academicYearId: fixture.activeYearId,
        kind: 'RASTVAKT',
        label: `${MARKER} rastvakt`,
        minutesPerWeek: 20,
        slots: [{ dayOfWeek: 2, startTime: '10:00', endTime: '10:20' }],
      },
      admin,
    );
    assert.deepEqual(created.slots, [{ dayOfWeek: 2, startTime: '10:00', endTime: '10:20' }]);
    assert.deepEqual(created.blockedSlot, { dayOfWeek: 2, startTime: '10:00', endTime: '10:20' });
    // The response no longer carries the retired one-time column.
    assert.equal('blockedConstraintId' in created, false);
    const [first] = await slotsOf(created.id);
    assert.deepEqual(
      { ...first, constraintId: undefined },
      {
        constraintId: undefined,
        userId: mine.id,
        resourceType: 'TEACHER',
        type: 'UNAVAILABLE',
        dayOfWeek: 2,
        date: null,
        startTime: '10:00:00',
        endTime: '10:20:00',
        // The word, not the label: every colleague reads this column.
        reason: 'Uppdrag',
      },
    );
    const firstConstraint = first.constraintId;
    // As the colleague, through the real adapter: the time is visible (it
    // blocks a timetable everybody reads), the uppdrag and its link are not.
    const colleagueUser: AuthenticatedUser = {
      authId: colleague.authId,
      userId: colleague.id,
      schoolId: fixture.schoolId,
      role: Role.TEACHER,
    };
    const seenByColleague = await api.withRls(colleagueUser, (tx) =>
      tx.availabilityConstraint.findMany({ where: { id: firstConstraint }, select: { reason: true } }),
    );
    assert.equal(seenByColleague.length, 1, 'the colleague no longer reads the school’s constraints');
    assert.ok(
      !(seenByColleague[0].reason ?? '').includes(MARKER),
      `a colleague read the uppdrag’s label through its slot: ${seenByColleague[0].reason}`,
    );
    assert.deepEqual(
      await api.withRls(colleagueUser, (tx) => tx.teacherDutySlot.findMany({ where: { teacherDutyId: created.id } })),
      [],
      'a colleague read which of a teacher’s times is an uppdrag',
    );
    const ownLinks = await api.withRls(teacher, (tx) => tx.teacherDutySlot.findMany({ where: { teacherDutyId: created.id } }));
    assert.equal(ownLinks.length, 1, 'a teacher does not read the links of their own uppdrag');

    // Move it: the same constraint row, retimed — the BEFORE UPDATE trigger agrees.
    const moved = await duties.update(
      created.id,
      { slots: [{ dayOfWeek: 3, startTime: '12:05', endTime: '12:30' }] },
      admin,
    );
    assert.deepEqual(moved.slots, [{ dayOfWeek: 3, startTime: '12:05', endTime: '12:30' }]);
    assert.deepEqual((await slotsOf(created.id)).map((row) => row.constraintId), [firstConstraint]);

    // Monday, Wednesday and Friday: the Wednesday kept, two added, one
    // statement of links and so ONE version of the times, "1 → 3".
    const threeTimes = await duties.update(
      created.id,
      {
        slots: [
          { dayOfWeek: 1, startTime: '12:05', endTime: '12:30' },
          { dayOfWeek: 3, startTime: '12:05', endTime: '12:30' },
          { dayOfWeek: 5, startTime: '12:05', endTime: '12:30' },
        ],
      },
      admin,
    );
    assert.deepEqual(threeTimes.slots.map((slot) => slot.dayOfWeek), [1, 3, 5]);
    assert.ok((await slotsOf(created.id)).some((row) => row.constraintId === firstConstraint), 'the kept time lost its constraint');
    const slotVersions = (
      await owner.query<{ before: unknown; after: unknown }>(
        `SELECT before, after FROM "TeacherEmploymentLogs" WHERE "entityId" = $1 AND after ? 'slotCount' ORDER BY version`,
        [created.id],
      )
    ).rows;
    assert.deepEqual(slotVersions, [
      { before: { slotCount: 0 }, after: { slotCount: 1 } },
      { before: { slotCount: 1 }, after: { slotCount: 3 } },
    ]);

    // Take them away: unlinked, and every constraint is gone.
    const heldBefore = (await slotsOf(created.id)).map((row) => row.constraintId);
    const unblocked = await duties.update(created.id, { slots: [] }, admin);
    assert.deepEqual(unblocked.slots, []);
    assert.equal(unblocked.blockedSlot, null);
    for (const id of heldBefore) assert.equal(await constraintExists(id), false, 'a dropped time was left behind');

    // Give it one again, by the previous web's single field: a new constraint, linked.
    const reblocked = await duties.update(
      created.id,
      { blockedSlot: { dayOfWeek: 4, startTime: '08:00', endTime: '08:15' } },
      admin,
    );
    const [again] = await slotsOf(created.id);
    assert.ok(again && again.constraintId !== firstConstraint);
    assert.deepEqual(reblocked.slots, [{ dayOfWeek: 4, startTime: '08:00', endTime: '08:15' }]);

    // Från and Till: inside the year, stored as days; outside, a 400 naming the field.
    const dated = await duties.update(created.id, { validTo: fixture.activeYearEnd }, admin);
    assert.equal(dated.validTo, fixture.activeYearEnd);
    await assert.rejects(duties.update(created.id, { validFrom: '1999-01-01' }, admin), (error: unknown) => {
      assert.ok(error instanceof BadRequestException, summarise(error));
      assert.ok(error.message.startsWith('validFrom: 1999-01-01 ligger utanför läsåret'), error.message);
      return true;
    });

    // A teacher reads their own through the service, and RLS alone hides the colleague's.
    const theirs = await duties.create(
      { userId: colleague.id, academicYearId: fixture.activeYearId, kind: 'MENTORSKAP', label: `${MARKER} mentor`, minutesPerWeek: 60 },
      admin,
    );
    const ownList = await duties.list(fixture.activeYearId, undefined, teacher);
    assert.ok(ownList.some((row) => row.id === created.id));
    assert.ok(ownList.every((row) => row.userId === mine.id));
    assert.deepEqual(ownList.find((row) => row.id === created.id)?.slots, [
      { dayOfWeek: 4, startTime: '08:00', endTime: '08:15' },
    ]);
    const unfiltered = await api.withRls(teacher, (tx) => tx.teacherDuty.findMany({ where: { id: theirs.id } }));
    assert.deepEqual(unfiltered, [], 'RLS handed a teacher a colleague’s uppdrag');
    await assert.rejects(duties.list(fixture.activeYearId, colleague.id, teacher), ForbiddenException);

    // Delete: the uppdrag and the time it blocked, both.
    await duties.remove(created.id, admin);
    assert.equal(await constraintExists(again.constraintId), false, 'the deleted duty left its slot');
    await assert.rejects(duties.remove(created.id, admin), NotFoundException);

    // A pupil holds no uppdrag: the Users lock answers 400 before a slot exists.
    await assert.rejects(
      duties.create(
        {
          userId: fixture.pupilId,
          academicYearId: fixture.activeYearId,
          kind: 'ANNAT',
          label: `${MARKER} elev`,
          minutesPerWeek: 10,
          blockedSlot: { dayOfWeek: 1, startTime: '08:00', endTime: '08:10' },
        },
        admin,
      ),
      BadRequestException,
    );

    // A person with an uppdrag: not demoted while it stands, and deleted with it.
    const [person] = (
      await owner.query<{ id: string }>(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
         VALUES ($1, $2, 'Probe', 'Duty', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id`,
        [fixture.schoolId, `${MARKER}-duty@example.invalid`],
      )
    ).rows;
    const held = await duties.create(
      {
        userId: person.id,
        academicYearId: fixture.activeYearId,
        kind: 'APT_KONFERENS',
        label: `${MARKER} apt`,
        minutesPerWeek: 90,
        slots: [{ dayOfWeek: 3, startTime: '15:00', endTime: '16:30' }],
      },
      admin,
    );
    const [heldTime] = await slotsOf(held.id);
    await assert.rejects(
      users.update(person.id, { role: 'STUDENT' } as never, admin),
      (error: unknown) => {
        assert.ok(error instanceof ConflictException, summarise(error));
        assert.ok(error.message.includes('1 uppdrag'), error.message);
        return true;
      },
    );
    await users.remove(person.id, admin);
    assert.equal(
      (await owner.query('SELECT 1 FROM "TeacherDuties" WHERE id = $1', [held.id])).rowCount,
      0,
      'the person’s uppdrag outlived them',
    );
    assert.equal(
      await constraintExists(heldTime.constraintId),
      false,
      'the person’s blocked time outlived them',
    );
  });

  await check('(q) the uppdrag import locks its teachers by an id array and is idempotent through the real adapter', async () => {
    const imports = new ImportService(api, {} as UsersService);
    const [person] = (
      await owner.query<{ email: string; id: string }>(
        `SELECT email, id FROM "Users" WHERE "schoolId" = $1 AND role = 'TEACHER' AND "isActive" ORDER BY email LIMIT 1`,
        [fixture.schoolId],
      )
    ).rows;
    const file = {
      academicYearId: fixture.activeYearId,
      columns: ['teacherEmail', 'kind', 'label', 'minutesPerWeek', 'countsAsTeaching', 'note'] as never,
      rows: [
        { teacherEmail: person.email.toUpperCase(), kind: 'RASTVAKT' as const, label: `${MARKER} import`, minutesPerWeek: 20, countsAsTeaching: true, note: null },
        { teacherEmail: 'ingen@example.invalid', kind: 'ANNAT' as const, label: `${MARKER} okänd`, minutesPerWeek: 10, countsAsTeaching: null, note: null },
      ],
    };
    const first = await imports.importTeacherDuties(file, admin);
    assert.deepEqual({ ...first, errors: first.errors.map((e) => e.row) }, { created: 1, updated: 0, skipped: 0, errors: [2] });
    const again = await imports.importTeacherDuties(file, admin);
    assert.deepEqual({ ...again, errors: again.errors.length }, { created: 0, updated: 0, skipped: 1, errors: 1 });
    const changed = await imports.importTeacherDuties(
      { ...file, rows: [{ ...file.rows[0], minutesPerWeek: 25 }] },
      admin,
    );
    assert.equal(changed.updated, 1);
    const stored = (
      await owner.query<{ userId: string; minutesPerWeek: number; countsAsTeaching: boolean }>(
        `SELECT "userId", "minutesPerWeek", "countsAsTeaching" FROM "TeacherDuties" WHERE label = $1`,
        [`${MARKER} import`],
      )
    ).rows;
    assert.deepEqual(stored, [{ userId: person.id, minutesPerWeek: 25, countsAsTeaching: true }]);
    // Staffing Fas 3: the import's writes are versions by the admin, and the
    // identical re-import is none (the trigger skips an unchanged row).
    const versions = (
      await owner.query<{ action: string; actorId: string | null }>(
        `SELECT l.action::text AS action, l."actorId" FROM "TeacherEmploymentLogs" l
           JOIN "TeacherDuties" d ON d.id = l."entityId" WHERE d.label = $1 ORDER BY l.version`,
        [`${MARKER} import`],
      )
    ).rows;
    assert.deepEqual(versions, [
      { action: 'CREATE', actorId: admin.userId },
      { action: 'UPDATE', actorId: admin.userId },
    ]);
  });

  // ---- (r) the staffing checks: a post locked through the real adapter
  await check('(r) two admins staffing one teacher cannot both pass: the post lock binds an id array, waits, and the second is a 409', async () => {
    const requirements = new TeachingRequirementsService(api);
    const other = open(withConnectionLimit(appUrl, 1));
    await other.onModuleInit();
    const rivalRequirements = new TeachingRequirementsService(other);

    const group = await onlyRow<{ id: string; name: string }>(
      owner,
      `SELECT id, name FROM "StudentGroups" WHERE "schoolId" = $1 AND "academicYearId" = $2 ORDER BY name LIMIT 1`,
      [fixture.schoolId, fixture.activeYearId],
      'a group of the demo school’s active year',
    );
    const [person] = (
      await owner.query<{ id: string }>(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
         VALUES ($1, $2, 'Probe', 'Staff', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id`,
        [fixture.schoolId, `${MARKER}-staff@example.invalid`],
      )
    ).rows;
    // A 100-minute target, no tolerance: one 60-minute row fits, two do not.
    await owner.query(
      `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "teachingTargetMinutesPerWeek", "updatedAt")
       VALUES ($1, $2, $3, 100, 100, now())`,
      [fixture.schoolId, person.id, fixture.activeYearId],
    );
    const subjectIds: string[] = [];
    for (const name of [`${MARKER} ma`, `${MARKER} fy`]) {
      subjectIds.push(
        (
          await owner.query<{ id: string }>(
            `INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`,
            [fixture.schoolId, name],
          )
        ).rows[0].id,
      );
    }

    // The school's policy: kept and put back if it has one, created marked if not.
    const kept = (
      await owner.query<Record<string, unknown>>(
        `SELECT "qualificationMode"::text, "overAllocationMode"::text, "overAllocationTolerancePercent",
                "unstaffedGeneration"::text
           FROM "StaffingPolicies" WHERE "schoolId" = $1`,
        [fixture.schoolId],
      )
    ).rows[0];
    if (kept) {
      await owner.query(
        `UPDATE "StaffingPolicies" SET "qualificationMode" = 'OFF', "overAllocationMode" = 'REFUSE',
                "overAllocationTolerancePercent" = 0, "unstaffedGeneration" = 'REFUSE' WHERE "schoolId" = $1`,
        [fixture.schoolId],
      );
    } else {
      await owner.query(
        `INSERT INTO "StaffingPolicies" ("schoolId", "fullTimeAnnualHours", "qualificationMode", "overAllocationMode",
                "overAllocationTolerancePercent", "unstaffedGeneration", "updatedAt")
         VALUES ($1, $2, 'OFF', 'REFUSE', 0, 'REFUSE', now())`,
        [fixture.schoolId, PROBE_ANNUAL_HOURS],
      );
    }
    const teacherOf = async (id: string) =>
      (await owner.query<{ teacherId: string | null }>('SELECT "teacherId" FROM "TeachingRequirements" WHERE id = $1', [id]))
        .rows[0].teacherId;
    const isOverTarget = (minutes: number) => (error: unknown) => {
      assert.ok(error instanceof ConflictException, summarise(error));
      const body = error.getResponse() as { code?: string; params?: Record<string, unknown> };
      assert.equal(body.code, 'STAFF_TEACHER_OVER_TARGET');
      assert.deepEqual(body.params, { role: 'TEACHER', minutes, target: 100, limit: 100, tolerance: 0 });
      return true;
    };

    try {
      const [a, b] = await Promise.all(
        subjectIds.map((subjectId) =>
          requirements.create(
            { academicYearId: fixture.activeYearId, subjectId, studentGroupId: group.id, lessonsPerWeek: 1, minutesPerLesson: 60 } as never,
            admin,
          ),
        ),
      );

      // One after the other: the first fits, the second is refused and not written.
      const first = await requirements.update(a.id, { teacherId: person.id } as never, admin);
      assert.deepEqual(first.warnings, []);
      await assert.rejects(requirements.update(b.id, { teacherId: person.id } as never, admin), isOverTarget(120));
      assert.equal(await teacherOf(b.id), null, 'the refused PATCH wrote its teacher');

      // Concurrently. The holder is the first admin's write parked mid-way —
      // the service's own lock, then the assignment — and the rival is the
      // second admin through the real service on its own connection. The
      // rival must WAIT on the holder's lock (asked of the database, not of a
      // clock), and once the holder commits, read its row and be refused.
      await requirements.update(a.id, { teacherId: null } as never, admin);
      const touched = deferred<number>();
      const release = deferred<void>();
      const holder = api.withRls(admin, async (tx) => {
        assert.equal(await lockEmploymentsOf(tx, fixture.activeYearId, [person.id]), 1);
        await tx.teachingRequirement.update({ where: { id: a.id }, data: { teacherId: person.id } });
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        touched.resolve(pid);
        await release.promise;
      });
      const holderSettled = holder.then(() => null, (error: unknown) => error);
      const pid = await Promise.race([
        touched.promise,
        holderSettled.then((error) => {
          throw error ?? new Error('the holder committed before it parked');
        }),
      ]);
      const rivalSettled = rivalRequirements
        .update(b.id, { teacherId: person.id } as never, admin)
        .then(() => null, (error: unknown) => error);
      for (let tries = 0; ; tries++) {
        const { rows } = await owner.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))',
          [pid],
        );
        if (rows[0].n > 0) break;
        if (tries > 500) throw new Error('the second admin’s write never waited on the first one’s post lock');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      release.resolve();
      const [holderError, rivalError] = await Promise.all([holderSettled, rivalSettled]);
      assert.equal(holderError, null, `the holder failed: ${summarise(holderError)}`);
      assert.notEqual(rivalError, null, 'both admins’ writes passed: the second was judged on a load read before the first committed');
      isOverTarget(120)(rivalError);
      assert.equal(await teacherOf(a.id), person.id);
      assert.equal(await teacherOf(b.id), null, 'both admins’ writes committed: the teacher is over target');

      // The generate pre-flight through the adapter: b has no teacher, and the
      // policy refuses — no engine, and b named by subject and group.
      const proxy = new OptimizationProxyService(
        api,
        { post: () => { throw new Error('the engine was called'); } } as never,
        { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 1 }) } as never,
      );
      const refused = await proxy.triggerScheduling(fixture.activeYearId, admin);
      assert.equal(refused.status, 'INFEASIBLE');
      assert.equal(refused.conflicts?.summaryCode, 'STAFF_UNSTAFFED_REQUIREMENTS');
      const detail = refused.conflicts?.conflicts[0];
      assert.ok(detail?.resourceIds.includes(b.id), 'the refusal does not name the unstaffed row by its real id');
      assert.ok(
        detail?.resourceNames?.includes(`${MARKER} fy för ${group.name}`),
        `the refusal named ${JSON.stringify(detail?.resourceNames)}`,
      );
    } finally {
      if (kept) {
        await owner.query(
          `UPDATE "StaffingPolicies" SET "qualificationMode" = $2::"StaffingCheckMode", "overAllocationMode" = $3::"StaffingCheckMode",
                  "overAllocationTolerancePercent" = $4, "unstaffedGeneration" = $5::"UnstaffedGenerationMode" WHERE "schoolId" = $1`,
          [fixture.schoolId, kept.qualificationMode, kept.overAllocationMode, kept.overAllocationTolerancePercent, kept.unstaffedGeneration],
        );
      }
    }
  });

  await check('(s) an uppdrag’s slot blocks its own läsår only, and goes with its year, through the real adapter', async () => {
    const duties = new TeacherDutiesService(api);
    const years = new AcademicYearsService(api);
    const [teacherRow] = (
      await owner.query<{ id: string }>(
        `SELECT id FROM "Users" WHERE "schoolId" = $1 AND role = 'TEACHER' AND "isActive" ORDER BY "authId" LIMIT 1`,
        [fixture.schoolId],
      )
    ).rows;
    const [next] = (
      await owner.query<{ id: string }>(
        `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
         VALUES ($1, $2, DATE '2098-08-15', DATE '2099-06-10', false, now()) RETURNING id`,
        [fixture.schoolId, `${MARKER} nästa år`],
      )
    ).rows;
    // An odd time no seed row uses, on two weekdays: Tuesday for next year's
    // APT, Thursday for this year's.
    const slot = { startTime: '15:55', endTime: '16:35' };
    const nextYears = await duties.create(
      { userId: teacherRow.id, academicYearId: next.id, kind: 'APT_KONFERENS', label: `${MARKER} apt nästa år`, minutesPerWeek: 120, blockedSlot: { dayOfWeek: 2, ...slot } },
      admin,
    );
    const thisYears = await duties.create(
      { userId: teacherRow.id, academicYearId: fixture.activeYearId, kind: 'APT_KONFERENS', label: `${MARKER} apt i år`, minutesPerWeek: 120, blockedSlot: { dayOfWeek: 4, ...slot } },
      admin,
    );
    // A dated uppdrag of this year (20261017090000): its time still blocks the
    // weekly master — the master is one week, held all year.
    const datedThisYear = await duties.create(
      {
        userId: teacherRow.id,
        academicYearId: fixture.activeYearId,
        kind: 'RASTVAKT',
        label: `${MARKER} rastvakt vt`,
        minutesPerWeek: 40,
        validTo: fixture.activeYearEnd,
        slots: [{ dayOfWeek: 1, ...slot }],
      },
      admin,
    );
    const constraintOf = async (dutyId: string) =>
      (await owner.query<{ id: string }>('SELECT "availabilityConstraintId" AS id FROM "TeacherDutySlots" WHERE "teacherDutyId" = $1', [dutyId])).rows[0]!.id;
    const nextYearsSlot = await constraintOf(nextYears.id);
    const thisYearsSlot = await constraintOf(thisYears.id);
    let payload: { constraints: { resourceKind: string; dayOfWeek: number | null; startTime: string }[] } | undefined;
    const proxy = new OptimizationProxyService(
      api,
      {
        post: (_url: string, body: typeof payload) => {
          payload = body;
          return throwError(() => new Error('engine stub'));
        },
      } as never,
      { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 1 }) } as never,
    );
    // (r)'s policy row may still refuse an unstaffed year (the sweep removes
    // it at the end): allow generation for this one call, as it was.
    const kept = (
      await owner.query<{ unstaffedGeneration: string }>(
        'SELECT "unstaffedGeneration"::text AS "unstaffedGeneration" FROM "StaffingPolicies" WHERE "schoolId" = $1',
        [fixture.schoolId],
      )
    ).rows[0];
    await owner.query(`UPDATE "StaffingPolicies" SET "unstaffedGeneration" = 'ALLOW' WHERE "schoolId" = $1`, [fixture.schoolId]);
    try {
      await proxy.triggerScheduling(fixture.activeYearId, admin).catch(() => undefined);
    } finally {
      if (kept) {
        await owner.query(
          `UPDATE "StaffingPolicies" SET "unstaffedGeneration" = $2::"UnstaffedGenerationMode" WHERE "schoolId" = $1`,
          [fixture.schoolId, kept.unstaffedGeneration],
        );
      }
    }
    assert.ok(payload, 'the proxy never built a payload');
    const blockedOn = (day: number) =>
      payload!.constraints.filter(
        (c) => c.resourceKind === 'TEACHER' && c.dayOfWeek === day && c.startTime.startsWith('15:55'),
      ).length;
    assert.equal(blockedOn(4), 1, 'this year’s uppdrag slot is missing from this year’s payload');
    assert.equal(blockedOn(2), 0, 'next year’s uppdrag slot blocks this year’s generation');
    assert.equal(blockedOn(1), 1, 'a dated uppdrag’s time is missing from its own year’s weekly master');

    // The year deleted as the gateway deletes it: its duty cascades, and the
    // duty's slot goes with it instead of blocking every later year.
    await years.remove(next.id, admin);
    assert.equal(
      (await owner.query('SELECT 1 FROM "AvailabilityConstraints" WHERE id = $1', [nextYearsSlot])).rowCount,
      0,
      'a deleted year’s uppdrag left its slot behind',
    );
    assert.equal(
      (await owner.query('SELECT 1 FROM "AvailabilityConstraints" WHERE id = $1', [thisYearsSlot])).rowCount,
      1,
      'deleting another year took this year’s slot',
    );
    await duties.remove(thisYears.id, admin);
    await duties.remove(datedThisYear.id, admin);
  });

  // ---- (t) a plan a läsår follows, refused by its key, answers 4xx through the adapter
  await check('(t) deleting a plan a läsår follows is a 409 TIMPLAN_IN_USE through the real adapter, and the attachment CHECK a 400', async () => {
    const timplans = new LocalTimplansService(api);
    const plan = await timplans.create(
      { name: `${MARKER} följd`, schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: fixture.grundskolaVersionId },
      admin,
    );
    // The attachment through the year dialog's PUT: its FOR NO KEY UPDATE
    // read of the year runs under RLS as the admin, through the adapter.
    const yearTimplans = new AcademicYearTimplansService(api);
    const before = await yearTimplans.list(fixture.activeYearId, admin);
    const attached = await yearTimplans.replace(
      fixture.activeYearId,
      { timplans: [...before, { gradeLevel: 4, localTimplanId: plan.id }].filter((row, i, all) => all.findIndex((other) => other.gradeLevel === row.gradeLevel) === i) },
      admin,
    );
    assert.ok(
      attached.some((row) => row.gradeLevel === 4 && row.localTimplanId === plan.id && row.planStatus === 'DRAFT'),
      `the PUT did not attach årskurs 4: ${JSON.stringify(attached)}`,
    );
    const yearName = (
      await owner.query<{ name: string }>('SELECT name FROM "AcademicYears" WHERE id = $1', [fixture.activeYearId])
    ).rows[0].name;
    const isInUse = (error: unknown) => {
      assert.ok(error instanceof ConflictException, `expected ConflictException, got ${summarise(error)}`);
      const body = error.getResponse() as { code?: string };
      assert.equal(body.code, 'TIMPLAN_IN_USE', summarise(error));
      return true;
    };

    // The raw refusal first: 23503 on the plan key, recognised as in use.
    try {
      await api.withRls(admin, (tx) => tx.localTimplan.delete({ where: { id: plan.id } }));
      assert.fail('an attached plan was deleted');
    } catch (error) {
      assert.equal(sqlStateOf(error), '23503', summarise(error));
      assert.ok(isTimplanInUseRefusal(error), `not recognised as in use: ${summarise(error)}`);
    }
    // Through the service: its own read answers first, naming the year.
    await assert.rejects(timplans.remove(plan.id, admin), (error: unknown) => {
      isInUse(error);
      const message = ((error as ConflictException).getResponse() as { message?: string }).message ?? '';
      assert.ok(message.includes(`läsåret "${yearName}"`), `the 409 did not name the year: ${message}`);
      return true;
    });
    assert.equal((await owner.query('SELECT 1 FROM "LocalTimplans" WHERE id = $1', [plan.id])).rowCount, 1);

    // The same key's other direction — another school's year under a row
    // stamped with this one — is a missing reference, not a plan in use.
    try {
      await api.withRls(admin, (tx) =>
        tx.academicYearTimplan.create({
          data: { schoolId: fixture.schoolId, academicYearId: fixture.foreignYearId, gradeLevel: 4, localTimplanId: plan.id },
        }),
      );
      assert.fail('an attachment named another school’s year');
    } catch (error) {
      assert.equal(sqlStateOf(error), '23503', summarise(error));
      assert.equal(isTimplanInUseRefusal(error), false, summarise(error));
      assert.throws(() => rethrowPrismaError(error), (thrown: unknown) => {
        assert.ok(thrown instanceof ConflictException, summarise(thrown));
        assert.notEqual((thrown.getResponse() as { code?: string }).code, 'TIMPLAN_IN_USE');
        return true;
      });
    }

    // The CHECK a DTO bound did not foresee: a 400 naming gradeLevel.
    try {
      await api.withRls(admin, (tx) =>
        tx.academicYearTimplan.create({
          data: { schoolId: fixture.schoolId, academicYearId: fixture.activeYearId, gradeLevel: 12, localTimplanId: plan.id },
        }),
      );
      assert.fail('årskurs 12 was attached');
    } catch (error) {
      assert.throws(() => rethrowPrismaError(error), (thrown: unknown) => {
        assert.ok(thrown instanceof BadRequestException, summarise(thrown));
        assert.ok(thrown.message.startsWith('gradeLevel: '), thrown.message);
        return true;
      });
    }

    // Detached through the same PUT (the year's own rows as they were), the plan goes.
    await yearTimplans.replace(fixture.activeYearId, { timplans: before }, admin);
    await timplans.remove(plan.id, admin);
    assert.equal((await owner.query('SELECT 1 FROM "LocalTimplans" WHERE id = $1', [plan.id])).rowCount, 0);
  });

  // ---- (u) P2 end to end through the real adapter: a year's defaults, generate, coverage
  await check('(u) a new year follows the newest decided plan, generate-requirements is idempotent, and coverage reads under RLS by role', async () => {
    const timplans = new LocalTimplansService(api);
    const subjects = new SubjectsService(api);
    const years = new AcademicYearsService(api);
    const yearTimplans = new AcademicYearTimplansService(api);
    const generator = new TimplanRequirementsService(api);
    const coverage = new TimplanCoverageService(api);

    const subject = await subjects.create({ name: `${MARKER} p2-ämne`, nationalCode: 'MA' } as never, admin);
    // The alternatives, read by the generator through Subject.nationalCode:
    // a språkval never goes on a class, and of SV_SVA the class gets one.
    const svenska = await subjects.create({ name: `${MARKER} p2-sv`, nationalCode: 'SV_SVA' } as never, admin);
    const sva = await subjects.create({ name: `${MARKER} p2-sva`, nationalCode: 'SV_SVA' } as never, admin);
    const language = await subjects.create({ name: `${MARKER} p2-språk`, nationalCode: 'M2' } as never, admin);
    // A 2098 läsår is tioårig and every årskull in it began åk 1 after HT
    // 2028, so the plan it follows is on the 2028 lydelse (planFitsCohort).
    const plan = await timplans.create(
      { name: `${MARKER} p2`, schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: fixture.grundskola2028VersionId },
      admin,
    );
    await timplans.replaceEntries(
      plan.id,
      {
        entries: [
          { subjectId: subject.id, gradeLevel: 7, minutesPerWeek: 175 },
          { subjectId: svenska.id, gradeLevel: 7, minutesPerWeek: 200 },
          { subjectId: sva.id, gradeLevel: 7, minutesPerWeek: 200 },
          { subjectId: language.id, gradeLevel: 7, minutesPerWeek: 100 },
        ],
      },
      admin,
    );
    await timplans.decide(plan.id, { decisionNote: MARKER }, admin);

    // The year's create attaches the plan's årskurser, åk 1–10 of the tioårig
    // numbering, to the newest decided plan, in its transaction.
    const year = await years.create(
      { name: `${MARKER} p2`, startDate: '2098-08-17', endDate: '2099-06-11', gradeNumbering: 'TIOARIG' } as never,
      admin,
    );
    assert.deepEqual(
      year.timplans.map((row) => [row.gradeLevel, row.localTimplanId]),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((grade) => [grade, plan.id]),
    );
    // The dialog narrows it to åk 7.
    await yearTimplans.replace(year.id, { timplans: [{ gradeLevel: 7, localTimplanId: plan.id }] }, admin);

    const groups = await owner.query<{ id: string; kind: string }>(
      `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
       VALUES ($1, $2, $3 || ' 7A', 'CLASS', 7, now()), ($1, $2, $3 || ' Ma-grupp', 'TEACHING_GROUP', NULL, now())
       RETURNING id, kind::text`,
      [fixture.schoolId, year.id, MARKER],
    );
    const classId = groups.rows.find((row) => row.kind === 'CLASS')!.id;
    const teachingId = groups.rows.find((row) => row.kind === 'TEACHING_GROUP')!.id;
    // The demo pupil as a member of the teaching group: their home class is
    // another year's, so the coverage counts them outside this year's classes.
    await owner.query(
      'INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES ($1, $2, $3)',
      [fixture.schoolId, teachingId, fixture.pupilId],
    );

    const dto = { academicYearId: year.id, minutesPerLesson: 60 };
    const preview = await generator.generate(plan.id, { ...dto, dryRun: true }, admin);
    assert.deepEqual(
      preview.rows.map((row) => [row.subjectId, row.lessonsPerWeek, row.minutesPerLesson, row.surplusMinutesPerWeek]),
      [
        [svenska.id, 4, 60, 40],
        [subject.id, 3, 60, 5],
      ],
    );
    assert.deepEqual(
      preview.skipped.map((row) => [row.subjectId, row.reason, row.alternativeCode, row.alternativeTo]),
      [
        [language.id, 'ALTERNATIVE', 'M2', null],
        [sva.id, 'ALTERNATIVE', 'SV_SVA', svenska.name],
      ],
    );
    const countRows = async () =>
      (await owner.query<{ n: number }>('SELECT count(*)::int AS n FROM "TeachingRequirements" WHERE "academicYearId" = $1', [year.id])).rows[0].n;
    assert.equal(await countRows(), 0, 'a preview wrote a requirement');

    // createManyAndReturn + skipDuplicates under RLS, twice: one row, then none.
    const first = await generator.generate(plan.id, { ...dto, dryRun: false }, admin);
    assert.equal(first.created, 2, JSON.stringify(first));
    assert.ok(first.rows.every((row) => row.requirementId), 'a created row has no id');
    const second = await generator.generate(plan.id, { ...dto, dryRun: false }, admin);
    assert.equal(second.created, 0);
    assert.deepEqual(second.skipped.map((row) => row.reason), ['ALTERNATIVE', 'EXISTS', 'ALTERNATIVE', 'EXISTS']);
    assert.equal(await countRows(), 2);

    // The ON CONFLICT path itself: a row created behind the read is passed by, not a 409.
    const raced = await api.withRls(admin, (tx) =>
      tx.teachingRequirement.createManyAndReturn({
        data: [{ schoolId: fixture.schoolId, academicYearId: year.id, subjectId: subject.id, studentGroupId: classId, lessonsPerWeek: 1, minutesPerLesson: 60 }],
        skipDuplicates: true,
        select: { id: true },
      }),
    );
    assert.equal(raced.length, 0);

    const forAdmin = await coverage.planned({ academicYearId: year.id }, admin);
    const line = forAdmin.groups
      .find((group) => group.studentGroupId === classId)
      // By membership, not by key: a subject whose national code another counted
      // subject of the school carries is on a 'national:<code>' line, not 'subject:<id>'.
      ?.lines.find((entry) => entry.subjectIds.includes(subject.id));
    assert.deepEqual(
      [line?.targetMinutesPerWeek, line?.plannedMinutesPerWeek, line?.status],
      [175, 180, 'MET'],
    );
    assert.equal(forAdmin.pupilLevel, true);
    assert.equal(forAdmin.pupilsOutsideClasses, 1);

    const teacherRow = (
      await owner.query<{ id: string; authId: string }>(
        `SELECT id, "authId" FROM "Users" WHERE "schoolId" = $1 AND role = 'TEACHER' AND "isActive" AND "authId" IS NOT NULL
          ORDER BY "authId" LIMIT 1`,
        [fixture.schoolId],
      )
    ).rows[0];
    const forTeacher = await coverage.planned(
      { academicYearId: year.id },
      { authId: teacherRow.authId, userId: teacherRow.id, schoolId: fixture.schoolId, role: Role.TEACHER },
    );
    assert.equal(forTeacher.pupilLevel, false);
    assert.equal(forTeacher.pupils, null);
    assert.ok(!JSON.stringify(forTeacher).includes(fixture.pupilId), 'a pupil id reached the teacher');
    assert.equal(
      forTeacher.groups[0]?.lines.find((entry) => entry.subjectIds.includes(subject.id))?.status,
      'MET',
    );

    // Ämnesgrupper through the real adapter, under RLS: Biologi (BI) and Fysik
    // (FY) are children of NO in NationalSubjects, and readPlannedRows takes
    // the parent through the Subject → NationalSubject relation in the same
    // statement. A plan's NO of 60 in åk 8 is met by 30 + 30 on the children,
    // one 'national:NO' line (it read UNPLANNED 60 of 0 beside two NO_TARGET
    // lines when a line was a school subject or one national code).
    const natureGroup = await subjects.create({ name: `${MARKER} p2-no`, nationalCode: 'NO' } as never, admin);
    const biologi = await subjects.create({ name: `${MARKER} p2-bi`, nationalCode: 'BI' } as never, admin);
    const fysik = await subjects.create({ name: `${MARKER} p2-fy`, nationalCode: 'FY' } as never, admin);
    const groupPlan = await timplans.create(
      { name: `${MARKER} p2 no`, schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: fixture.grundskola2028VersionId },
      admin,
    );
    await timplans.replaceEntries(
      groupPlan.id,
      { entries: [{ subjectId: natureGroup.id, gradeLevel: 8, minutesPerWeek: 60 }] },
      admin,
    );
    await timplans.decide(groupPlan.id, { decisionNote: MARKER }, admin);
    await yearTimplans.replace(
      year.id,
      {
        timplans: [
          { gradeLevel: 7, localTimplanId: plan.id },
          { gradeLevel: 8, localTimplanId: groupPlan.id },
        ],
      },
      admin,
    );
    const class8 = (
      await owner.query<{ id: string }>(
        `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
         VALUES ($1, $2, $3 || ' 8A', 'CLASS', 8, now()) RETURNING id`,
        [fixture.schoolId, year.id, MARKER],
      )
    ).rows[0].id;
    await api.withRls(admin, (tx) =>
      tx.teachingRequirement.createMany({
        data: [biologi, fysik].map((subjectRow) => ({
          schoolId: fixture.schoolId,
          academicYearId: year.id,
          subjectId: subjectRow.id,
          studentGroupId: class8,
          lessonsPerWeek: 1,
          minutesPerLesson: 30,
        })),
      }),
    );
    const grouped = (await coverage.planned({ academicYearId: year.id }, admin)).groups
      .find((group) => group.studentGroupId === class8)
      ?.lines.map((entry) => [entry.key, entry.nationalCode, entry.subjectIds.length, entry.targetMinutesPerWeek, entry.plannedMinutesPerWeek, entry.status]);
    assert.deepEqual(grouped, [['national:NO', 'NO', 3, 60, 60, 'MET']]);

    // Deleting the year takes its groups, rows and attachments; then the plans go.
    await years.remove(year.id, admin);
    await timplans.remove(plan.id, admin);
    await timplans.remove(groupPlan.id, admin);
  });

  // ---- (u2) lektionslängder: the schema's first array column, through the real adapter
  await check('(u2) lektionslängder round-trip as an int[] through the real adapter, the CHECK is a 400 naming the field, and generate SPLIT writes them', async () => {
    const requirements = new TeachingRequirementsService(api);
    const subjects = new SubjectsService(api);
    const timplans = new LocalTimplansService(api);
    const years = new AcademicYearsService(api);
    const yearTimplans = new AcademicYearTimplansService(api);
    const generator = new TimplanRequirementsService(api);

    const year = await years.create(
      { name: `${MARKER} ll`, startDate: '2097-08-17', endDate: '2098-06-11', gradeNumbering: 'TIOARIG' } as never,
      admin,
    );
    const idrott = await subjects.create({ name: `${MARKER} ll-idrott` } as never, admin);
    const matematik = await subjects.create({ name: `${MARKER} ll-ma`, nationalCode: 'MA' } as never, admin);
    const classId = (
      await owner.query<{ id: string }>(
        `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
         VALUES ($1, $2, $3 || ' 7A', 'CLASS', 7, now()) RETURNING id`,
        [fixture.schoolId, year.id, MARKER],
      )
    ).rows[0].id;
    const stored = async (id: string) =>
      (
        await owner.query<{ lessonLengths: unknown; lessonsPerWeek: number; minutesPerLesson: number }>(
          'SELECT "lessonLengths", "lessonsPerWeek", "minutesPerLesson" FROM "TeachingRequirements" WHERE id = $1',
          [id],
        )
      ).rows[0];

    // Written through the service, read back by the model API as number[].
    const created = await requirements.create(
      { academicYearId: year.id, subjectId: idrott.id, studentGroupId: classId, lessonLengths: [40, 80] },
      admin,
    );
    assert.deepEqual(
      [created.lessonsPerWeek, created.minutesPerLesson, created.lessonLengths],
      [2, 80, [80, 40]],
    );
    const read = await api.withRls(admin, (tx) =>
      tx.teachingRequirement.findUnique({ where: { id: created.id }, select: { lessonLengths: true } }),
    );
    assert.ok(Array.isArray(read?.lessonLengths), `lessonLengths read back as ${shapeOf(read?.lessonLengths)}`);
    assert.ok(read!.lessonLengths.every((minutes) => typeof minutes === 'number'), JSON.stringify(read));
    assert.deepEqual(read!.lessonLengths, [80, 40]);

    // The merge over the stored row, through the real adapter: equal scalars keep it, others clear it.
    await requirements.update(created.id, { lessonsPerWeek: 2, minutesPerLesson: 80 }, admin);
    assert.deepEqual(await stored(created.id), { lessonLengths: [80, 40], lessonsPerWeek: 2, minutesPerLesson: 80 });
    const uniform = await requirements.update(created.id, { lessonsPerWeek: 3, minutesPerLesson: 60 }, admin);
    assert.equal('lessonLengths' in uniform, false, 'a uniform row was answered with its list');
    assert.deepEqual(await stored(created.id), { lessonLengths: [], lessonsPerWeek: 3, minutesPerLesson: 60 });

    // A writer past the service — PostgREST's SQL, here the model API — meets
    // the CHECK, and rethrowPrismaError names the field.
    await requirements.update(created.id, { lessonLengths: [80, 40] }, admin);
    for (const data of [{ lessonsPerWeek: 3 }, { lessonLengths: [60, 60], lessonsPerWeek: 2, minutesPerLesson: 60 }]) {
      try {
        await api.withRls(admin, (tx) => tx.teachingRequirement.update({ where: { id: created.id }, data }));
        assert.fail(`the CHECK let ${JSON.stringify(data)} through`);
      } catch (error) {
        assert.equal(sqlStateOf(error), '23514', summarise(error));
        assert.throws(() => rethrowPrismaError(error), (thrown: unknown) => {
          assert.ok(thrown instanceof BadRequestException, summarise(thrown));
          assert.ok(thrown.message.startsWith('lessonLengths: '), thrown.message);
          return true;
        });
      }
    }
    assert.deepEqual(await stored(created.id), { lessonLengths: [80, 40], lessonsPerWeek: 2, minutesPerLesson: 80 });

    // Generate with SPLIT writes 175 as 2 × 60 + 1 × 55; the same call without the mode is today's preview.
    const plan = await timplans.create(
      { name: `${MARKER} ll`, schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: fixture.grundskola2028VersionId },
      admin,
    );
    await timplans.replaceEntries(plan.id, { entries: [{ subjectId: matematik.id, gradeLevel: 7, minutesPerWeek: 175 }] }, admin);
    await yearTimplans.replace(year.id, { timplans: [{ gradeLevel: 7, localTimplanId: plan.id }] }, admin);
    const roundUp = await generator.generate(plan.id, { academicYearId: year.id, minutesPerLesson: 60, dryRun: true }, admin);
    assert.deepEqual(
      roundUp.rows.map((row) => [row.lessonsPerWeek, row.minutesPerLesson, row.surplusMinutesPerWeek, 'lessonLengths' in row]),
      [[3, 60, 5, false]],
    );
    const split = await generator.generate(
      plan.id,
      { academicYearId: year.id, minutesPerLesson: 60, remainder: 'SPLIT', dryRun: false },
      admin,
    );
    assert.equal(split.created, 1, JSON.stringify(split));
    assert.deepEqual(await stored(split.rows[0]!.requirementId!), {
      lessonLengths: [60, 60, 55],
      lessonsPerWeek: 3,
      minutesPerLesson: 60,
    });

    await years.remove(year.id, admin);
    await timplans.remove(plan.id, admin);
    await subjects.remove(idrott.id, admin);
    await subjects.remove(matematik.id, admin);
  });

  // ---- (u2b) parallella block: TB409 through the real adapter, and the block's lock
  await check('(u2b) a block whose posts would differ is a TB409 the adapter carries whole and a 409 BLOCK_MEMBERS_DIFFER, and two writers of one block wait for each other', async () => {
    const requirements = new TeachingRequirementsService(api);
    const blocks = new TeachingBlocksService(api);
    const subjects = new SubjectsService(api);
    const years = new AcademicYearsService(api);
    const other = open(withConnectionLimit(appUrl, 1));
    await other.onModuleInit();
    const rivalRequirements = new TeachingRequirementsService(other);

    const year = await years.create(
      { name: `${MARKER} bl`, startDate: '2096-08-17', endDate: '2097-06-11' } as never,
      admin,
    );
    const language = await subjects.create({ name: `${MARKER} bl-språk` } as never, admin);
    const post = async (name: string) => {
      const groupId = (
        await owner.query<{ id: string }>(
          `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
           VALUES ($1, $2, $3 || ' ' || $4, 'TEACHING_GROUP', 7, now()) RETURNING id`,
          [fixture.schoolId, year.id, MARKER, name],
        )
      ).rows[0].id;
      return requirements.create(
        { academicYearId: year.id, subjectId: language.id, studentGroupId: groupId, lessonsPerWeek: 2, minutesPerLesson: 60 } as never,
        admin,
      );
    };
    const lessonsOf = async (id: string) =>
      (await owner.query<{ lessonsPerWeek: number; blockId: string | null }>(
        'SELECT "lessonsPerWeek", "blockId" FROM "TeachingRequirements" WHERE id = $1',
        [id],
      )).rows[0];
    const isDiffer = (name: string) => (error: unknown) => {
      assert.ok(error instanceof ConflictException, summarise(error));
      const body = error.getResponse() as { code?: string; message?: string };
      assert.equal(body.code, BLOCK_MEMBERS_DIFFER);
      assert.ok(body.message?.includes(`blocket "${name}"`), body.message);
      return true;
    };

    try {
      const ty = await post('Ty7');
      const fr = await post('Fr7');
      const sp = await post('Sp7');
      const de = await post('De7');
      const sprakval = await blocks.create(
        { academicYearId: year.id, name: `${MARKER} Språkval`, requirementIds: [ty.id, fr.id] },
        admin,
      );

      // A member written alone past the service: the adapter's P2039 with the
      // driver's cause, whose message and DETAIL name the block and both rows.
      try {
        await api.withRls(admin, (tx) =>
          tx.teachingRequirement.update({ where: { id: fr.id }, data: { lessonsPerWeek: 3 } }),
        );
        assert.fail('a member of a block took other lessons alone');
      } catch (error) {
        assert.equal(sqlStateOf(error), 'TB409', summarise(error));
        assert.equal((error as Prisma.PrismaClientKnownRequestError).code, 'P2039', summarise(error));
        assert.deepEqual(teachingBlockRefusal(error), {
          blockName: `${MARKER} Språkval`,
          teachingBlockId: sprakval.id,
          requirementId: fr.id,
          otherRequirementId: ty.id,
          sameTimesBlockId: null,
          sameTimesBlockName: null,
        });
      }
      // Through the requirements service, the 409 naming the block; nothing written.
      await assert.rejects(
        requirements.update(fr.id, { lessonsPerWeek: 3 } as never, admin),
        isDiffer(`${MARKER} Språkval`),
      );
      assert.equal((await lessonsOf(fr.id)).lessonsPerWeek, 2);

      // Two writers of one block, each right alone and wrong together. The
      // block holds Sp7 alone. The holder adds De7 (2 × 60) through the block
      // service and parks before COMMIT; the rival changes Sp7 to 3 × 60
      // through the requirements service on its own connection, which takes
      // no lock of its own on the block. Only the trigger's FOR UPDATE on the
      // block's row makes it wait — asked of the database, not of a clock —
      // and after the holder commits it reads De7 and is refused.
      const elevensVal = await blocks.create(
        { academicYearId: year.id, name: `${MARKER} Elevens val`, requirementIds: [sp.id] },
        admin,
      );
      const touched = deferred<number>();
      const release = deferred<void>();
      const parked = {
        withRls: <T>(user: AuthenticatedUser, fn: (tx: PrismaClient) => Promise<T>) =>
          api.withRls(user, async (tx) => {
            const result = await fn(tx);
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            touched.resolve(pid);
            await release.promise;
            return result;
          }),
      } as unknown as PrismaService;
      const holderSettled = new TeachingBlocksService(parked)
        .update(elevensVal.id, { requirementIds: [sp.id, de.id] }, admin)
        .then(() => null, (error: unknown) => error);
      const pid = await Promise.race([
        touched.promise,
        holderSettled.then((error) => {
          throw error ?? new Error('the holder committed before it parked');
        }),
      ]);
      let rivalDone = false;
      const rivalSettled = rivalRequirements
        .update(sp.id, { lessonsPerWeek: 3 } as never, admin)
        .then(() => null, (error: unknown) => error)
        .finally(() => {
          rivalDone = true;
        });
      for (let tries = 0; ; tries++) {
        const { rows } = await owner.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))',
          [pid],
        );
        if (rows[0].n > 0) break;
        if (rivalDone || tries > 500) {
          release.resolve();
          await holderSettled;
          throw new Error('the second writer of the block never waited on the first: the trigger takes no lock on the block');
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      release.resolve();
      const [holderError, rivalError] = await Promise.all([holderSettled, rivalSettled]);
      assert.equal(holderError, null, `the holder failed: ${summarise(holderError)}`);
      isDiffer(`${MARKER} Elevens val`)(rivalError);
      assert.deepEqual(await lessonsOf(sp.id), { lessonsPerWeek: 2, blockId: elevensVal.id });
      assert.deepEqual(await lessonsOf(de.id), { lessonsPerWeek: 2, blockId: elevensVal.id });
    } finally {
      // The year takes its groups, posts and blocks with it.
      await years.remove(year.id, admin);
      await subjects.remove(language.id, admin);
      await other.$disconnect();
    }
  });

  // ---- (u2s) delade lektioner: TS409 through the real adapter
  await check('(u2s) a post\'s shares are written and read through the API role, and lessons they no longer fit are a TS409 the adapter carries whole and a 409 naming the rule', async () => {
    const requirements = new TeachingRequirementsService(api);
    const subjects = new SubjectsService(api);
    const years = new AcademicYearsService(api);
    const teachers = (
      await owner.query<{ id: string }>(
        `SELECT id FROM "Users" WHERE "schoolId" = $1 AND role = 'TEACHER' AND "isActive" ORDER BY id LIMIT 2`,
        [fixture.schoolId],
      )
    ).rows.map((row) => row.id);
    assert.equal(teachers.length, 2, 'the seed school has two teachers');
    const [anna, bo] = teachers as [string, string];

    const year = await years.create(
      { name: `${MARKER} dl`, startDate: '2095-08-17', endDate: '2096-06-11' } as never,
      admin,
    );
    const matematik = await subjects.create({ name: `${MARKER} dl-matematik` } as never, admin);
    try {
      const groupId = (
        await owner.query<{ id: string }>(
          `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
           VALUES ($1, $2, $3 || ' 9A', 'CLASS', 9, now()) RETURNING id`,
          [fixture.schoolId, year.id, MARKER],
        )
      ).rows[0].id;
      // Anna's three, one of them Bo's, through the service and the API role.
      const post = await requirements.create(
        {
          academicYearId: year.id,
          subjectId: matematik.id,
          studentGroupId: groupId,
          teacherId: anna,
          lessonsPerWeek: 3,
          minutesPerLesson: 60,
          shares: [{ teacherId: bo, lessons: 1 }],
        } as never,
        admin,
      );
      assert.deepEqual(post.shares, [{ teacherId: bo, lessons: 1, minutes: 60 }]);
      assert.deepEqual(await requirements.listShares(year.id, admin), [
        { requirementId: post.id, teacherId: bo, lessons: 1, minutes: 60 },
      ]);

      // Written past the service: the adapter's P2039 with the driver's
      // cause, whose DETAIL names the post and the rule.
      try {
        await api.withRls(admin, (tx) =>
          tx.teachingRequirement.update({ where: { id: post.id }, data: { lessonsPerWeek: 1 } }),
        );
        assert.fail('a post took fewer lessons than its shares');
      } catch (error) {
        assert.equal(sqlStateOf(error), 'TS409', summarise(error));
        assert.equal((error as Prisma.PrismaClientKnownRequestError).code, 'P2039', summarise(error));
        assert.deepEqual(requirementSharesRefusal(error), { requirementId: post.id, reason: 'LEAD_KEEPS_NONE' });
        assert.throws(
          () => rethrowPrismaError(error),
          (thrown: unknown) =>
            thrown instanceof ConflictException &&
            (thrown.getResponse() as { code?: string; reason?: string }).code === REQUIREMENT_SHARES_DO_NOT_FIT &&
            (thrown.getResponse() as { reason?: string }).reason === 'LEAD_KEEPS_NONE',
        );
      }
      // Through the service, the rule named before the trigger; nothing written.
      await assert.rejects(
        requirements.update(post.id, { teacherId: bo } as never, admin),
        (error: unknown) =>
          error instanceof ConflictException &&
          (error.getResponse() as { reason?: string }).reason === 'TEACHER_ON_POST',
      );
      const stored = (
        await owner.query<{ teacherId: string; n: number }>(
          `SELECT r."teacherId", (SELECT count(*)::int FROM "TeachingRequirementShares" s WHERE s."requirementId" = r.id) AS n
             FROM "TeachingRequirements" r WHERE r.id = $1`,
          [post.id],
        )
      ).rows[0];
      assert.deepEqual(stored, { teacherId: anna, n: 1 });
      // [] gives Anna every lesson again, in the trigger's order.
      const unshared = await requirements.update(post.id, { shares: [] } as never, admin);
      assert.equal(unshared.shares, undefined);
      assert.deepEqual(await requirements.listShares(year.id, admin), []);
    } finally {
      // The year takes its groups, posts and shares with it.
      await years.remove(year.id, admin);
      await subjects.remove(matematik.id, admin);
    }
  });

  // ---- (u2c) Block i schemat through the real adapter: a card, a split, a rejoin, a lock
  await check('(u2c) a block card moves as one and keeps its owner, a member moved alone splits the block and rejoins it moved back, the block locks whole but for its lessons on the tray, and one back from the tray elsewhere splits it', async () => {
    const requirements = new TeachingRequirementsService(api);
    const blocks = new TeachingBlocksService(api);
    const subjects = new SubjectsService(api);
    const years = new AcademicYearsService(api);
    const lessons = new MasterLessonsService(
      api,
      { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
      {} as NotificationsService,
    );
    const year = await years.create(
      { name: `${MARKER} bis`, startDate: '2096-08-17', endDate: '2097-06-11' } as never,
      admin,
    );
    const language = await subjects.create({ name: `${MARKER} bis-språk` } as never, admin);
    const other = await subjects.create({ name: `${MARKER} bis-annat` } as never, admin);
    const group = async (name: string) =>
      (
        await owner.query<{ id: string }>(
          `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
           VALUES ($1, $2, $3 || ' ' || $4, 'TEACHING_GROUP', 7, now()) RETURNING id`,
          [fixture.schoolId, year.id, MARKER, name],
        )
      ).rows[0].id;
    const stateOf = async (ids: string[]) =>
      (
        await owner.query<{ id: string; dayOfWeek: number; start: string; isGenerated: boolean; isLocked: boolean }>(
          `SELECT id, "dayOfWeek", to_char("startTime", 'HH24:MI') AS start, "isGenerated", "isLocked"
             FROM "MasterLessons" WHERE id = ANY($1::uuid[]) ORDER BY id`,
          [ids],
        )
      ).rows;

    try {
      const ty7 = await group('Ty7');
      const fr7 = await group('Fr7');
      const post = (studentGroupId: string) =>
        requirements.create(
          { academicYearId: year.id, subjectId: language.id, studentGroupId, lessonsPerWeek: 1, minutesPerLesson: 60 } as never,
          admin,
        );
      const ty = await post(ty7);
      const fr = await post(fr7);
      const block = await blocks.create(
        { academicYearId: year.id, name: `${MARKER} Språkval`, requirementIds: [ty.id, fr.id] },
        admin,
      );
      const place = (studentGroupId: string) =>
        lessons.create(
          { academicYearId: year.id, subjectId: language.id, studentGroupId, dayOfWeek: 1, startTime: '10:00', endTime: '11:00' },
          admin,
        );
      const tyLesson = await place(ty7);
      const frLesson = await place(fr7);
      const ids = [tyLesson.id, frLesson.id].sort();
      // As the generator would have left them: the engine's.
      await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = true WHERE id = ANY($1::uuid[])`, [ids]);

      // The card moved as one: both on Tuesday at 09:00, both still the engine's.
      await lessons.moveBlockCard({ lessonIds: ids, dayOfWeek: 2, startTime: '09:00', endTime: '10:00' }, admin);
      assert.deepEqual(
        (await stateOf(ids)).map((row) => [row.dayOfWeek, row.start, row.isGenerated]),
        [[2, '09:00', true], [2, '09:00', true]],
      );
      // A card moved by hand locks its block whole (låset vid en flytt, E4): the lessons are the school's now. Taken off again, as the checks
      // below are about the owner and about the block's own lock.
      assert.deepEqual((await stateOf(ids)).map((row) => row.isLocked), [true, true]);
      await lessons.lockBlock({ blockId: block.id, isLocked: false }, admin);

      // Tyska alone to Wednesday: the block read off the database names the
      // block, and Tyska is the school's from now on.
      const split = await lessons.update(tyLesson.id, { dayOfWeek: 3 }, admin);
      assert.deepEqual(split.warnings, [{ code: 'BLOCK_SPLIT', params: { block: `${MARKER} Språkval` } }]);
      assert.equal((await stateOf([tyLesson.id]))[0]?.isGenerated, false);

      // The two no longer stand together: a card of them is stale.
      await assert.rejects(
        lessons.moveBlockCard({ lessonIds: ids, dayOfWeek: 4, startTime: '09:00', endTime: '10:00' }, admin),
        (error: unknown) => {
          assert.ok(error instanceof ConflictException, summarise(error));
          assert.equal((error.getResponse() as { code?: string }).code, BLOCK_CARD_STALE);
          return true;
        },
      );

      // Moved back beside Franska: it joins the card, the engine's again,
      // and nothing is said.
      const back = await lessons.update(tyLesson.id, { dayOfWeek: 2 }, admin);
      assert.deepEqual(back.warnings, []);
      assert.equal((await stateOf([tyLesson.id]))[0]?.isGenerated, true);

      // A card that would land on Ty7's other lesson is refused whole,
      // naming the member, and nothing moves.
      await lessons.create(
        { academicYearId: year.id, subjectId: other.id, studentGroupId: ty7, dayOfWeek: 4, startTime: '09:00', endTime: '10:00' },
        admin,
      );
      await assert.rejects(
        lessons.moveBlockCard({ lessonIds: ids, dayOfWeek: 4, startTime: '09:00', endTime: '10:00' }, admin),
        (error: unknown) => {
          assert.ok(error instanceof ConflictException, summarise(error));
          assert.match(error.message, /Ty7: Klassen har redan /);
          return true;
        },
      );
      assert.deepEqual((await stateOf(ids)).map((row) => row.dayOfWeek), [2, 2]);

      // The whole block locked, and the lock undone for exactly what it changed.
      const locked = await lessons.lockBlock({ blockId: block.id, isLocked: true }, admin);
      assert.deepEqual([...locked.lessonIds].sort(), ids);
      assert.equal(locked.parked, 0);
      assert.deepEqual((await stateOf(ids)).map((row) => row.isLocked), [true, true]);
      await lessons.lockBlock({ blockId: block.id, isLocked: false, lessonIds: locked.lessonIds }, admin);
      assert.deepEqual((await stateOf(ids)).map((row) => row.isLocked), [false, false]);

      // A lesson on the tray takes no lock, and is counted.
      await lessons.update(frLesson.id, { isParked: true }, admin);
      const withTray = await lessons.lockBlock({ blockId: block.id, isLocked: true }, admin);
      assert.deepEqual([withTray.lessonIds, withTray.parked], [[tyLesson.id], 1]);
      assert.equal((await stateOf([frLesson.id]))[0]?.isLocked, false);

      // Franska back from Parkering on Wednesday, not where it was parked from
      // beside Tyska: it left the card, so the block is split and it is the
      // school's, as a drag away would have made it.
      const fromTray = await lessons.update(frLesson.id, { isParked: false, dayOfWeek: 3 }, admin);
      assert.deepEqual(fromTray.warnings, [{ code: 'BLOCK_SPLIT', params: { block: `${MARKER} Språkval` } }]);
      assert.deepEqual(
        (await stateOf([frLesson.id])).map((row) => [row.dayOfWeek, row.isGenerated]),
        [[3, false]],
      );
    } finally {
      // The year takes its groups, posts, blocks and lessons with it.
      await years.remove(year.id, admin);
      await subjects.remove(language.id, admin);
      await subjects.remove(other.id, admin);
    }
  });

  // ---- (u3) tillgodoräknad tid through the real adapter
  // ---- (u2d) Halvklasser through the real adapter: the split's lock, and the driver's refusals
  await check('(u2d) two splits of one class wait for each other and the second is a 409, a placement moves pupils between halves in one write, and the database\u2019s HC409 and one-half index reach the client as their 409s', async () => {
    const years = new AcademicYearsService(api);
    const groups = new StudentGroupsService(api);
    const other = open(withConnectionLimit(appUrl, 1));
    await other.onModuleInit();
    const isCode = (Type: typeof ConflictException | typeof BadRequestException, code: string) => (error: unknown) => {
      assert.ok(error instanceof Type, `expected ${Type.name}, got ${summarise(error)}`);
      assert.equal((error.getResponse() as { code?: string }).code, code, summarise(error));
      return true;
    };
    /** A write past every service, as a stray writer would send it: the error, unmapped. */
    const direct = async (write: (tx: PrismaClient) => Promise<unknown>): Promise<unknown> => {
      try {
        await api.withRls(admin, write);
      } catch (error) {
        return error;
      }
      return assert.fail('the database let the write through');
    };
    const group = async (name: string) =>
      (
        await owner.query<{ id: string }>(
          `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
           VALUES ($1, $2, $3 || ' ' || $4, 'CLASS', 7, now()) RETURNING id`,
          [fixture.schoolId, year.id, MARKER, name],
        )
      ).rows[0].id;
    const pupil = async (n: string, classId: string) =>
      (
        await owner.query<{ id: string }>(
          `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
           VALUES ($1, $2 || '-halva-' || $3 || '@example.invalid', 'Halva', $3, 'STUDENT', gen_random_uuid(), true, $4, now())
           RETURNING id`,
          [fixture.schoolId, MARKER, n, classId],
        )
      ).rows[0].id;

    const year = await years.create(
      { name: `${MARKER} halvor`, startDate: '2097-08-16', endDate: '2098-06-10' } as never,
      admin,
    );
    try {
      const klass = await group('7A');
      const b = await group('7B');
      const [p1, p2, p3] = [await pupil('1', klass), await pupil('2', klass), await pupil('3', klass)];
      const stranger = await pupil('4', b);

      // Two splits of one class: the holder makes its halves and parks before
      // COMMIT; the rival, on its own connection with other names, must wait
      // on the class's row lock — asked of the database, not of a clock — and
      // then find the class split. Without the lock it would make two more.
      const touched = deferred<number>();
      const release = deferred<void>();
      const parked = {
        withRls: <T>(user: AuthenticatedUser, fn: (tx: PrismaClient) => Promise<T>) =>
          api.withRls(user, async (tx) => {
            const result = await fn(tx);
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            touched.resolve(pid);
            await release.promise;
            return result;
          }),
      } as unknown as PrismaService;
      const holderSettled = new StudentGroupsService(parked)
        .split(klass, { names: ['A1', 'A2'].map((name) => `${MARKER} ${name}`) }, admin)
        .then(
          (halves) => halves,
          (error: unknown) => error,
        );
      const pid = await Promise.race([
        touched.promise,
        holderSettled.then((result) => {
          throw result instanceof Error ? result : new Error('the holder committed before it parked');
        }),
      ]);
      let rivalDone = false;
      const rivalSettled = new StudentGroupsService(other)
        .split(klass, { names: ['B1', 'B2'].map((name) => `${MARKER} ${name}`) }, admin)
        .then(
          () => null,
          (error: unknown) => error,
        )
        .finally(() => {
          rivalDone = true;
        });
      for (let tries = 0; ; tries++) {
        const { rows } = await owner.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))',
          [pid],
        );
        if (rows[0].n > 0) break;
        if (rivalDone || tries > 500) {
          release.resolve();
          await holderSettled;
          throw new Error('the second split never waited on the first: the split takes no lock on the class');
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      release.resolve();
      const [made, rivalError] = await Promise.all([holderSettled, rivalSettled]);
      assert.ok(Array.isArray(made), `the holder failed: ${summarise(made)}`);
      isCode(ConflictException, CLASS_ALREADY_SPLIT)(rivalError);
      const halves = (
        await owner.query<{ id: string; name: string }>(
          'SELECT id, name FROM "StudentGroups" WHERE "halfOfId" = $1 ORDER BY name',
          [klass],
        )
      ).rows;
      assert.deepEqual(
        halves.map((half) => half.name),
        [`${MARKER} A1`, `${MARKER} A2`],
      );
      const [h1, h2] = halves;

      // A placement, then every pupil into the other half in one write: the
      // one-half index never sees a pupil in both halfway.
      assert.deepEqual(
        await groups.placeHalves(klass, { halves: [{ groupId: h1.id, studentIds: [p1, p2] }, { groupId: h2.id, studentIds: [] }] }, admin),
        { placed: 2, unplaced: 1 },
      );
      assert.deepEqual(
        await groups.placeHalves(klass, { halves: [{ groupId: h1.id, studentIds: [] }, { groupId: h2.id, studentIds: [p1, p2, p3] }] }, admin),
        { placed: 3, unplaced: 0 },
      );
      await assert.rejects(
        groups.placeHalves(klass, { halves: [{ groupId: h1.id, studentIds: [stranger] }, { groupId: h2.id, studentIds: [] }] }, admin),
        isCode(BadRequestException, PUPIL_NOT_IN_CLASS),
      );

      // Past the services, the driver's shapes, and the 409 each maps to.
      const twice = await direct((tx) =>
        tx.studentGroupMember.create({ data: { schoolId: fixture.schoolId, studentGroupId: h1.id, studentId: p1 } }),
      );
      assert.equal(classHalfRefusal(twice), 'HALF_MEMBER_IN_OTHER_HALF', summarise(twice));
      assert.throws(() => rethrowPrismaError(twice), isCode(ConflictException, 'HALF_MEMBER_IN_OTHER_HALF'));
      for (const [reason, write] of [
        [
          'HALF_MEMBER_NOT_IN_CLASS',
          (tx: PrismaClient) =>
            tx.studentGroupMember.create({ data: { schoolId: fixture.schoolId, studentGroupId: h1.id, studentId: stranger } }),
        ],
        ['HALF_NOT_A_TEACHING_GROUP', (tx: PrismaClient) => tx.studentGroup.update({ where: { id: h1.id }, data: { kind: 'CLASS' } })],
        ['HALF_LINK_IS_FIXED', (tx: PrismaClient) => tx.studentGroup.update({ where: { id: h1.id }, data: { halfOfId: b } })],
        ['CLASS_HAS_HALVES', (tx: PrismaClient) => tx.studentGroup.update({ where: { id: klass }, data: { kind: 'TEACHING_GROUP' } })],
      ] as const) {
        const refused = await direct(write);
        assert.equal(sqlStateOf(refused), 'HC409', `${reason}: ${summarise(refused)}`);
        assert.equal(classHalfRefusal(refused), reason, summarise(refused));
        assert.throws(() => rethrowPrismaError(refused), isCode(ConflictException, reason));
      }

      // A pupil who changes class leaves the halves, whoever moves them.
      await api.withRls(admin, (tx) => tx.user.update({ where: { id: p3 }, data: { studentGroupId: b } }));
      const left = await owner.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM "StudentGroupMembers" WHERE "studentId" = $1',
        [p3],
      );
      assert.equal(left.rows[0].n, 0);
    } finally {
      await owner.query(`DELETE FROM "Users" WHERE "schoolId" = $1 AND email LIKE $2 || '-halva-%'`, [fixture.schoolId, MARKER]);
      // The year takes its classes and their halves with it.
      await years.remove(year.id, admin);
      await other.$disconnect();
    }
  });

  // ---- (u2d2) one pupil in or out of a group (Ny elev): the whole-list write is the oracle
  await check('(u2d2) one pupil put in a group or taken out leaves the same rows in every table as the group’s whole list written with that pupil in or out, touches no other pupil’s row, and refuses the same things', async () => {
    const years = new AcademicYearsService(api);
    const groups = new StudentGroupsService(api);
    const year = await years.create({ name: `${MARKER} en rad`, startDate: '2097-08-16', endDate: '2098-06-10' } as never, admin);
    const group = async (name: string, kind: 'CLASS' | 'TEACHING_GROUP') =>
      (
        await owner.query<{ id: string }>(
          `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
           VALUES ($1, $2, $3 || ' ' || $4, $5::"StudentGroupKind", 7, now()) RETURNING id`,
          [fixture.schoolId, year.id, MARKER, name, kind],
        )
      ).rows[0].id;
    const pupil = async (n: string, classId: string) =>
      (
        await owner.query<{ id: string }>(
          `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
           VALUES ($1, $2 || '-enrad-' || $3 || '@example.invalid', 'Enrad', $3, 'STUDENT', gen_random_uuid(), true, $4, now())
           RETURNING id`,
          [fixture.schoolId, MARKER, n, classId],
        )
      ).rows[0].id;

    // Every table's rows of the school, as the owner reads them. A row's clock and transaction, and a membership's own id
    // (the whole-list write makes new rows), are the only things left out.
    const { rows: tables } = await owner.query<{ name: string; bySchool: boolean }>(
      `SELECT c.relname AS name,
              EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'schoolId' AND NOT a.attisdropped) AS "bySchool"
         FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition AND c.relname <> '_prisma_migrations'
        ORDER BY c.relname`,
    );
    const everyTable = async () => {
      const seen: Record<string, string[]> = {};
      for (const { name, bySchool } of tables) {
        const left = ['createdAt', 'updatedAt', 'modifiedAt', 'xid', ...(name === 'StudentGroupMembers' ? ['id'] : [])];
        const { rows } = await owner.query<{ row: string }>(
          `SELECT (to_jsonb(t) - $1::text[])::text AS row FROM "${name}" t ${bySchool ? 'WHERE t."schoolId" = $2' : ''} ORDER BY 1`,
          bySchool ? [left, fixture.schoolId] : [left],
        );
        seen[name] = rows.map((r) => r.row);
      }
      return seen;
    };
    const idsOfOthers = async (studentId: string) =>
      (await owner.query<{ id: string }>('SELECT id FROM "StudentGroupMembers" WHERE "schoolId" = $1 AND "studentId" <> $2 ORDER BY id', [fixture.schoolId, studentId]))
        .rows.map((r) => r.id);
    const codeOf = async (write: Promise<unknown>): Promise<string> => {
      try {
        await write;
      } catch (error) {
        assert.ok(error instanceof HttpException, `not an HTTP refusal: ${summarise(error)}`);
        return `${error.getStatus()} ${(error.getResponse() as { code?: string }).code}`;
      }
      return assert.fail('the write went through');
    };

    try {
      const klass = await group('7A', 'CLASS');
      const b = await group('7B', 'CLASS');
      const tg = await group('Spanska', 'TEACHING_GROUP');
      const [p1, p2, p3, p4] = [await pupil('1', klass), await pupil('2', klass), await pupil('3', klass), await pupil('4', klass)];
      const stranger = await pupil('5', b);
      const gone = await pupil('6', klass);
      await owner.query('UPDATE "Users" SET "isActive" = false WHERE id = $1', [gone]);
      const [h1, h2] = (await groups.split(klass, { names: ['E1', 'E2'].map((name) => `${MARKER} ${name}`) }, admin))
        .map((half) => half.id)
        .sort();

      const halves = (first: string[], second: string[]) =>
        groups.placeHalves(klass, { halves: [{ groupId: h1, studentIds: first }, { groupId: h2, studentIds: second }] }, admin);
      const start = async () => {
        await groups.setMembers(tg, { studentIds: [p1, p2] }, admin);
        await halves([p1, p2], [p3]);
      };

      const cases: { what: string; studentId: string; list: () => Promise<unknown>; one: () => Promise<unknown> }[] = [
        { what: 'added to a teaching group', studentId: p3, list: () => groups.setMembers(tg, { studentIds: [p1, p2, p3] }, admin), one: () => groups.setMember(tg, p3, true, admin) },
        { what: 'taken out of a teaching group', studentId: p1, list: () => groups.setMembers(tg, { studentIds: [p2] }, admin), one: () => groups.setMember(tg, p1, false, admin) },
        { what: 'given a half', studentId: p4, list: () => groups.setMembers(h1, { studentIds: [p1, p2, p4] }, admin), one: () => groups.setMember(h1, p4, true, admin) },
        { what: 'taken out of a half', studentId: p3, list: () => groups.setMembers(h2, { studentIds: [] }, admin), one: () => groups.setMember(h2, p3, false, admin) },
        // One list cannot move a pupil (the one-half index); both halves in one write can, and is what Dela klassen sends.
        { what: 'moved to the other half', studentId: p3, list: () => halves([p1, p2, p3], []), one: () => groups.setMember(h1, p3, true, admin) },
        { what: 'added where already in', studentId: p1, list: () => groups.setMembers(tg, { studentIds: [p1, p2] }, admin), one: () => groups.setMember(tg, p1, true, admin) },
        { what: 'taken out where never in', studentId: p3, list: () => groups.setMembers(tg, { studentIds: [p1, p2] }, admin), one: () => groups.setMember(tg, p3, false, admin) },
      ];
      for (const { what, studentId, list, one } of cases) {
        await start();
        const before = await everyTable();
        await list();
        const oracle = await everyTable();
        await start();
        assert.deepEqual(await everyTable(), before, `${what}: the start is not the same a second time, so the comparison says nothing`);
        const others = await idsOfOthers(studentId);
        await one();
        assert.deepEqual(await everyTable(), oracle, what);
        assert.deepEqual(await idsOfOthers(studentId), others, `${what}: another pupil’s row was written again`);
      }

      await start();
      const untouched = await everyTable();
      for (const [what, list, one] of [
        ['another class’s pupil in a half', () => groups.setMembers(h1, { studentIds: [p1, p2, stranger] }, admin), () => groups.setMember(h1, stranger, true, admin)],
        ['a pupil who has left', () => groups.setMembers(tg, { studentIds: [p1, p2, gone] }, admin), () => groups.setMember(tg, gone, true, admin)],
        ['no such group', () => groups.setMembers(stranger, { studentIds: [p1] }, admin), () => groups.setMember(stranger, p1, true, admin)],
      ] as const) {
        assert.equal(await codeOf(one()), await codeOf(list()), what);
      }
      assert.deepEqual(await everyTable(), untouched, 'a refused write left something behind');
    } finally {
      await owner.query(`DELETE FROM "Users" WHERE "schoolId" = $1 AND email LIKE $2 || '-enrad-%'`, [fixture.schoolId, MARKER]);
      // The year takes its classes, groups and halves with it.
      await years.remove(year.id, admin);
    }
  });

  await check('(u2e) a class post split by term writes two halves, two blocks TB409 holds and four dated posts, and a refusal after the halves were made leaves nothing', async () => {
    const requirements = new TeachingRequirementsService(api);
    const subjects = new SubjectsService(api);
    const years = new AcademicYearsService(api);
    const termHalves = new TermHalvesService(api);
    const year = await years.create(
      { name: `${MARKER} termin`, startDate: '2099-08-17', endDate: '2100-06-11' } as never,
      admin,
    );
    try {
      const [slojd, textil, tra] = [
        await subjects.create({ name: `${MARKER} th-slöjd` } as never, admin),
        await subjects.create({ name: `${MARKER} th-textil` } as never, admin),
        await subjects.create({ name: `${MARKER} th-trä` } as never, admin),
      ];
      const klass = (
        await owner.query<{ id: string }>(
          `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
           VALUES ($1, $2, $3 || ' th-7A', 'CLASS', 7, now()) RETURNING id`,
          [fixture.schoolId, year.id, MARKER],
        )
      ).rows[0].id;
      const post = await requirements.create(
        { academicYearId: year.id, subjectId: slojd.id, studentGroupId: klass, lessonsPerWeek: 2, minutesPerLesson: 60, recurrence: 'ODD_WEEKS' } as never,
        admin,
      );
      const body = (names: [string, string]) => ({
        subjects: [{ subjectId: textil.id }, { subjectId: tra.id }],
        springStartDate: '2100-01-04',
        blockNames: names.map((name) => `${MARKER} ${name}`),
      });
      const halvesOf = async () =>
        (await owner.query<{ n: number }>('SELECT count(*)::int AS n FROM "StudentGroups" WHERE "halfOfId" = $1', [klass])).rows[0].n;

      // Refused after the class was split in this transaction (the block
      // name is checked after the halves are made): the rollback takes the
      // halves too, and the class's post stays.
      await owner.query(
        `INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, $3 || ' th-VT', now())`,
        [fixture.schoolId, year.id, MARKER],
      );
      await assert.rejects(termHalves.split(post.id, body(['th-HT', 'th-VT']), admin), (error: unknown) => {
        assert.ok(error instanceof ConflictException, summarise(error));
        assert.equal((error.getResponse() as { code?: string }).code, TEACHING_BLOCK_NAME_TAKEN);
        return true;
      });
      assert.equal(await halvesOf(), 0, 'the refused split left halves behind');
      assert.equal(
        (await owner.query('SELECT 1 FROM "TeachingRequirements" WHERE id = $1', [post.id])).rowCount,
        1,
        'the refused split removed the class’s post',
      );

      // The split: under RLS, through the real triggers and keys.
      const result = await termHalves.split(post.id, body(['th-höst', 'th-vår']), admin);
      assert.equal(result.createdHalves, true);
      assert.equal(await halvesOf(), 2);
      assert.equal(
        (await owner.query('SELECT 1 FROM "TeachingRequirements" WHERE id = $1', [post.id])).rowCount,
        0,
        'the class’s post outlived the split',
      );
      const members = (
        await owner.query<{ block: string; subject: string; startDate: string | null; endDate: string | null; recurrence: string }>(
          `SELECT b.name AS block, s.name AS subject, r."startDate"::text AS "startDate", r."endDate"::text AS "endDate", r.recurrence::text AS recurrence
           FROM "TeachingRequirements" r JOIN "TeachingBlocks" b ON b.id = r."blockId" JOIN "Subjects" s ON s.id = r."subjectId"
           WHERE b."academicYearId" = $1 ORDER BY b.name, s.name`,
          [year.id],
        )
      ).rows;
      assert.deepEqual(
        members.map((row) => [row.block.replace(`${MARKER} `, ''), row.subject.replace(`${MARKER} `, ''), row.startDate, row.endDate, row.recurrence]),
        [
          ['th-höst', 'th-textil', null, '2100-01-03', 'ODD_WEEKS'],
          ['th-höst', 'th-trä', null, '2100-01-03', 'ODD_WEEKS'],
          ['th-vår', 'th-textil', '2100-01-04', null, 'ODD_WEEKS'],
          ['th-vår', 'th-trä', '2100-01-04', null, 'ODD_WEEKS'],
        ],
      );

      // TB409 holds the blocks it accepted: one member's end moved alone is refused.
      try {
        await api.withRls(admin, (tx) =>
          tx.teachingRequirement.update({ where: { id: result.requirements[0]!.id }, data: { endDate: new Date('2099-12-20T00:00:00Z') } }),
        );
        assert.fail('a member of a term block took other weeks alone');
      } catch (error) {
        assert.equal(sqlStateOf(error), 'TB409', summarise(error));
      }
      // The class's post is gone: a second split of it is a 404.
      await assert.rejects(termHalves.split(post.id, body(['th-x', 'th-y']), admin), NotFoundException);

      // The spring's block takes the autumn's times (same-times.ts,
      // 20261128090000): the split names it, and the key, the check and the
      // unique index hold the link — not itself, one block on a block's
      // times, a block of the same year.
      const [autumn, spring] = result.blocks;
      const links = async () =>
        (
          await owner.query<{ name: string; takes: string | null }>(
            `SELECT b.name, a.name AS takes FROM "TeachingBlocks" b LEFT JOIN "TeachingBlocks" a ON a.id = b."sameTimesAsBlockId"
             WHERE b.id = ANY($1::uuid[]) ORDER BY b.name`,
            [[autumn!.id, spring!.id]],
          )
        ).rows.map((row) => [row.name.replace(`${MARKER} `, ''), row.takes?.replace(`${MARKER} `, '') ?? null]);
      assert.deepEqual(await links(), [['th-höst', null], ['th-vår', 'th-höst']]);
      assert.equal(spring!.sameTimesAsBlockId, autumn!.id);
      const refusedAs = async (state: string, sql: string, params: unknown[]) =>
        assert.rejects(owner.query(sql, params), (error: unknown) => {
          assert.equal((error as { code?: string }).code, state, summarise(error));
          return true;
        });
      await refusedAs('23514', 'UPDATE "TeachingBlocks" SET "sameTimesAsBlockId" = id WHERE id = $1', [autumn!.id]);
      await refusedAs(
        '23505',
        `INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "sameTimesAsBlockId", "updatedAt") VALUES ($1, $2, $3 || ' th-tredje', $4, now())`,
        [fixture.schoolId, year.id, MARKER, autumn!.id],
      );
      await refusedAs(
        '23503',
        `INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "sameTimesAsBlockId", "updatedAt") VALUES ($1, $2, $3 || ' th-annat-år', $4, now())`,
        // The spring's block, which no block names yet: only the year refuses.
        [fixture.schoolId, fixture.activeYearId, MARKER, spring!.id],
      );

      // The generator's fetch sends the autumn's two posts and writes the
      // spring's at their times: under RLS, through the real reads (the fetch
      // alone, as (w2) reads it, since the four posts have no teacher).
      const proxy = new OptimizationProxyService(
        api,
        { post: () => { throw new Error('the engine was called'); } } as never,
        { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 1 }) } as never,
      );
      const fetched = await api.withRls(admin, async (tx) =>
        (
          proxy as unknown as {
            fetchAndAnonymize: (...args: unknown[]) => Promise<{
              requirements: { id: string; blockId?: string }[];
              requirementAnonMap: Map<string, string>;
              mirrors: { leaderId: string; followerId: string }[];
              sameTimesRefusal: unknown;
            }>;
          }
        ).fetchAndAnonymize(tx, year.id, fixture.schoolId, await rostersOfYear(tx, admin, year.id)),
      );
      const autumnPosts = result.requirements.filter((row) => row.blockId === autumn!.id).map((row) => row.id).sort();
      const springPosts = result.requirements.filter((row) => row.blockId === spring!.id).map((row) => row.id).sort();
      const realOf = new Map([...fetched.requirementAnonMap].map(([realId, anonId]) => [anonId, realId]));
      assert.deepEqual(fetched.requirements.map((row) => realOf.get(row.id)).sort(), autumnPosts);
      assert.equal(new Set(fetched.requirements.map((row) => row.blockId)).size, 1, 'the autumn posts went as two blocks');
      assert.deepEqual(fetched.mirrors.map((mirror) => mirror.leaderId).sort(), autumnPosts);
      assert.deepEqual(fetched.mirrors.map((mirror) => mirror.followerId).sort(), springPosts);
      assert.equal(fetched.sameTimesRefusal, null);

      // Ändra lektioner on the autumn's block changes the spring's too, in one
      // statement the two blocks' triggers both accept.
      await new TeachingBlocksService(api).update(autumn!.id, { lessonsPerWeek: 3 } as never, admin);
      assert.deepEqual(
        (
          await owner.query<{ n: number }>(
            'SELECT "lessonsPerWeek" AS n FROM "TeachingRequirements" WHERE "blockId" = ANY($1::uuid[]) ORDER BY id',
            [[autumn!.id, spring!.id]],
          )
        ).rows.map((row) => row.n),
        [3, 3, 3, 3],
      );

      // In the grundschema the two blocks are one for a lock and a card move.
      // A card per block at Monday 08:00, each lesson in its post's weeks, as
      // the generator writes them; "Lås blocket" from the spring's side locks
      // all four, and the autumn's card dragged to Tuesday takes the spring's.
      const placedIds = new Map<string, string>();
      for (const row of result.requirements) {
        const placed = await owner.query<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "dayOfWeek", "startTime", "endTime",
                                        recurrence, "startDate", "endDate", "isGenerated", "updatedAt")
           VALUES ($1, $2, $3, $4, 1, '08:00', '09:00', $5::"LessonRecurrence", $6::date, $7::date, true, now()) RETURNING id`,
          [fixture.schoolId, year.id, row.subjectId, row.studentGroupId, row.recurrence, row.startDate, row.endDate],
        );
        placedIds.set(row.id, placed.rows[0].id);
      }
      const lessonsOf = (posts: string[]) => posts.map((id) => placedIds.get(id)!).sort();
      const [autumnLessons, springLessons] = [lessonsOf(autumnPosts), lessonsOf(springPosts)];
      const grundschema = new MasterLessonsService(
        api,
        { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
        {} as NotificationsService,
      );
      const placedNow = async () =>
        (
          await owner.query<{ id: string; at: string; locked: boolean }>(
            `SELECT id, "dayOfWeek" || ' ' || to_char("startTime", 'HH24:MI') AS at, "isLocked" AS locked
             FROM "MasterLessons" WHERE id = ANY($1::uuid[]) ORDER BY id`,
            [[...autumnLessons, ...springLessons]],
          )
        ).rows;
      const locked = await grundschema.lockBlock({ blockId: spring!.id, isLocked: true }, admin);
      assert.deepEqual([...locked.lessonIds].sort(), [...autumnLessons, ...springLessons].sort());
      assert.ok((await placedNow()).every((row) => row.locked), 'a lock from the spring’s side missed the autumn’s lessons');
      await grundschema.lockBlock({ blockId: autumn!.id, isLocked: false }, admin);
      assert.ok((await placedNow()).every((row) => !row.locked), 'an unlock from the autumn’s side missed the spring’s lessons');

      const moved = await grundschema.moveBlockCard(
        { lessonIds: autumnLessons, dayOfWeek: 2, startTime: '10:00', endTime: '11:00' } as never,
        admin,
      );
      assert.deepEqual([...moved.followed].sort(), springLessons);
      assert.deepEqual(new Set((await placedNow()).map((row) => row.at)), new Set(['2 10:00']));
      // The card is moved by hand, so the block is locked whole, and the block on its times with it (låset vid en flytt, E4).
      assert.equal(moved.lockedByMove, true);
      assert.deepEqual([...moved.lockedLessonIds].sort(), [...autumnLessons, ...springLessons].sort());
      assert.ok((await placedNow()).every((row) => row.locked), 'a card moved by hand locked the block and the one on its times whole');
      // Its undo names what the move took, and takes it back.
      await grundschema.moveBlockCard(
        { lessonIds: autumnLessons, dayOfWeek: 1, startTime: '08:00', endTime: '09:00', follow: moved.followed } as never,
        admin,
      );
      assert.deepEqual(new Set((await placedNow()).map((row) => row.at)), new Set(['1 08:00']));

      // Deleting the autumn's block leaves the spring's on its own, and whole.
      await new TeachingBlocksService(api).remove(autumn!.id, admin);
      assert.deepEqual(await links(), [['th-vår', null]]);
      assert.equal(
        (await owner.query('SELECT 1 FROM "TeachingRequirements" WHERE "blockId" = $1', [spring!.id])).rowCount,
        2,
      );
    } finally {
      // The year takes its classes, halves, posts and blocks with it.
      await years.remove(year.id, admin);
    }
  });

  await check('(u2f) hemkunskap split in halvklass over half a term each writes a post per half in a block each, sends the first as sat by the class, and the calendar holds each half in its own weeks only', async () => {
    const requirements = new TeachingRequirementsService(api);
    const subjects = new SubjectsService(api);
    const years = new AcademicYearsService(api);
    const termHalves = new TermHalvesService(api);
    const year = await years.create(
      { name: `${MARKER} halv termin`, startDate: '2092-08-18', endDate: '2093-06-12' } as never,
      admin,
    );
    try {
      const hemkunskap = await subjects.create({ name: `${MARKER} ht-hemkunskap` } as never, admin);
      const klass = (
        await owner.query<{ id: string }>(
          `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
           VALUES ($1, $2, $3 || ' ht-6A', 'CLASS', 6, now()) RETURNING id`,
          [fixture.schoolId, year.id, MARKER],
        )
      ).rows[0].id;
      const post = await requirements.create(
        { academicYearId: year.id, subjectId: hemkunskap.id, studentGroupId: klass, lessonsPerWeek: 1, minutesPerLesson: 60 } as never,
        admin,
      );

      // The first half of the autumn and the second, 2 × 60 a week each.
      const result = await termHalves.split(
        post.id,
        {
          subjects: [{ subjectId: hemkunskap.id }],
          periods: [
            { startDate: '2092-08-18', endDate: '2092-10-31' },
            { startDate: '2092-11-03', endDate: '2093-01-08' },
          ],
          lessons: [60, 60],
          blockNames: [`${MARKER} ht-HT1`, `${MARKER} ht-HT2`],
        },
        admin,
      );
      assert.equal(result.createdHalves, true);
      const posts = (
        await owner.query<{ half: string; block: string; takes: string | null; lessons: number; minutes: number; startDate: string | null; endDate: string | null }>(
          `SELECT g.name AS half, b.name AS block, a.name AS takes, r."lessonsPerWeek" AS lessons, r."minutesPerLesson" AS minutes,
                  r."startDate"::text AS "startDate", r."endDate"::text AS "endDate"
             FROM "TeachingRequirements" r
             JOIN "StudentGroups" g ON g.id = r."studentGroupId"
             JOIN "TeachingBlocks" b ON b.id = r."blockId"
             LEFT JOIN "TeachingBlocks" a ON a.id = b."sameTimesAsBlockId"
            WHERE r."academicYearId" = $1 ORDER BY g.name`,
          [year.id],
        )
      ).rows.map((row) => [
        row.half.replace(`${MARKER} `, ''), row.block.replace(`${MARKER} `, ''), row.takes?.replace(`${MARKER} `, '') ?? null,
        row.lessons, row.minutes, row.startDate, row.endDate,
      ]);
      // The year's own first day is stored as null; the class's post is gone.
      assert.deepEqual(posts, [
        ['ht-6A:1', 'ht-HT1', null, 2, 60, null, '2092-10-31'],
        ['ht-6A:2', 'ht-HT2', 'ht-HT1', 2, 60, '2092-11-03', '2093-01-08'],
      ]);

      // The generator's fetch sends 6A:1's post alone, sat by the whole
      // class, and writes 6A:2's at its times.
      const proxy = new OptimizationProxyService(
        api,
        { post: () => { throw new Error('the engine was called'); } } as never,
        { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 1 }) } as never,
      );
      const fetched = await api.withRls(admin, async (tx) =>
        (
          proxy as unknown as {
            fetchAndAnonymize: (...args: unknown[]) => Promise<{
              requirements: { id: string; blockId?: string; pupilGroupId?: string }[];
              requirementAnonMap: Map<string, string>;
              groupAnonMap: Map<string, string>;
              mirrors: { leaderId: string; followerId: string }[];
              sameTimesRefusal: unknown;
            }>;
          }
        ).fetchAndAnonymize(tx, year.id, fixture.schoolId, await rostersOfYear(tx, admin, year.id)),
      );
      const [first, second] = result.requirements;
      const realOf = new Map([...fetched.requirementAnonMap].map(([realId, anonId]) => [anonId, realId]));
      assert.deepEqual(fetched.requirements.map((row) => realOf.get(row.id)), [first!.id]);
      assert.equal(fetched.requirements[0]!.blockId, undefined, 'a block of one went to the engine as a block');
      assert.equal(fetched.requirements[0]!.pupilGroupId, fetched.groupAnonMap.get(klass));
      assert.deepEqual(fetched.mirrors, [{ leaderId: first!.id, followerId: second!.id }]);
      assert.equal(fetched.sameTimesRefusal, null);

      // As the generator writes them: both at Monday 08:00, each in its own
      // weeks. Published over the year, the calendar has 6A:1 in a week of
      // the first period, 6A:2 in a week of the second, and neither after.
      for (const row of result.requirements) {
        await owner.query(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "dayOfWeek", "startTime", "endTime",
                                        recurrence, "startDate", "endDate", "isGenerated", "updatedAt")
           VALUES ($1, $2, $3, $4, 1, '08:00', '09:00', 'ALL_WEEKS', $5::date, $6::date, true, now())`,
          [fixture.schoolId, year.id, row.subjectId, row.studentGroupId, row.startDate, row.endDate],
        );
      }
      await new CalendarService(api).publish({ academicYearId: year.id, fromDate: '2092-08-18', toDate: '2093-06-12' }, admin);
      const onMonday = async (date: string) =>
        (
          await owner.query<{ half: string }>(
            `SELECT g.name AS half FROM "CalendarLessons" c JOIN "StudentGroups" g ON g.id = c."studentGroupId"
              WHERE g."academicYearId" = $1 AND c.date = $2::date ORDER BY g.name`,
            [year.id, date],
          )
        ).rows.map((row) => row.half.replace(`${MARKER} `, ''));
      assert.deepEqual(await onMonday('2092-09-08'), ['ht-6A:1'], 'a Monday of the first period');
      assert.deepEqual(await onMonday('2092-11-17'), ['ht-6A:2'], 'a Monday of the second period');
      assert.deepEqual(await onMonday('2093-02-02'), [], 'a Monday after both periods');
      const perHalf = (
        await owner.query<{ half: string; first: string; last: string }>(
          `SELECT g.name AS half, min(c.date)::text AS first, max(c.date)::text AS last
             FROM "CalendarLessons" c JOIN "StudentGroups" g ON g.id = c."studentGroupId"
            WHERE g."academicYearId" = $1 GROUP BY g.name ORDER BY g.name`,
          [year.id],
        )
      ).rows.map((row) => [row.half.replace(`${MARKER} `, ''), row.first, row.last]);
      assert.deepEqual(perHalf, [
        ['ht-6A:1', '2092-08-18', '2092-10-27'],
        ['ht-6A:2', '2092-11-03', '2093-01-05'],
      ]);
    } finally {
      // The year takes its classes, halves, posts, blocks and lessons with it.
      await years.remove(year.id, admin);
    }
  });

  // ---- (u2g) a block of one post on another's times: its lessons are the pair's (20261213090000)
  await check('(u2g) one half of a subject read in turn takes no lessons of its own: a TB409 naming both blocks, Ändra lektioner and the import change both, two writers of the pair wait for each other, and a card of one lesson moves and locks both halves', async () => {
    const requirements = new TeachingRequirementsService(api);
    const blocks = new TeachingBlocksService(api);
    const subjects = new SubjectsService(api);
    const years = new AcademicYearsService(api);
    const termHalves = new TermHalvesService(api);
    const imports = new ImportService(api, {} as UsersService);
    const other = open(withConnectionLimit(appUrl, 1));
    await other.onModuleInit();
    const rivalRequirements = new TeachingRequirementsService(other);
    const year = await years.create(
      { name: `${MARKER} i tur`, startDate: '2090-08-21', endDate: '2091-06-14' } as never,
      admin,
    );
    try {
      const hemkunskap = await subjects.create({ name: `${MARKER} it-hemkunskap` } as never, admin);
      const klass = (
        await owner.query<{ id: string }>(
          `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
           VALUES ($1, $2, $3 || ' it-6A', 'CLASS', 6, now()) RETURNING id`,
          [fixture.schoolId, year.id, MARKER],
        )
      ).rows[0].id;
      const post = await requirements.create(
        { academicYearId: year.id, subjectId: hemkunskap.id, studentGroupId: klass, lessonsPerWeek: 1, minutesPerLesson: 60 } as never,
        admin,
      );
      const split = await termHalves.split(
        post.id,
        {
          subjects: [{ subjectId: hemkunskap.id }],
          periods: [
            { startDate: '2090-08-21', endDate: '2090-10-31' },
            { startDate: '2090-11-03', endDate: '2091-01-08' },
          ],
          lessons: [60, 60],
          blockNames: [`${MARKER} it-HT1`, `${MARKER} it-HT2`],
        },
        admin,
      );
      const [first, second] = split.requirements;
      const [autumn, spring] = split.blocks;
      assert.equal(spring!.sameTimesAsBlockId, autumn!.id);
      const shapes = async () =>
        (
          await owner.query<{ lessons: number; minutes: number }>(
            `SELECT "lessonsPerWeek" AS lessons, "minutesPerLesson" AS minutes FROM "TeachingRequirements"
              WHERE id = ANY($1::uuid[]) ORDER BY "startDate" NULLS FIRST`,
            [[first!.id, second!.id]],
          )
        ).rows.map((row) => `${row.lessons} × ${row.minutes}`);
      const isPairRefusal = (error: unknown) => {
        assert.ok(error instanceof ConflictException, summarise(error));
        const body = error.getResponse() as { code?: string; message?: string; sameTimesBlockId?: string };
        assert.equal(body.code, BLOCK_MEMBERS_DIFFER);
        assert.ok(body.message?.includes(`blocket "${spring!.name}"`) && body.message.includes(`blocket "${autumn!.name}"`), body.message);
        assert.equal(body.sameTimesBlockId, autumn!.id);
        return true;
      };

      // Either half alone, past the services: the adapter's P2039 carries the
      // driver's cause, which names both blocks and the four ids.
      for (const [mine, theirs, own, held] of [
        [first!, second!, autumn!, spring!],
        [second!, first!, spring!, autumn!],
      ] as const) {
        try {
          await api.withRls(admin, (tx) =>
            tx.teachingRequirement.update({ where: { id: mine.id }, data: { lessonsPerWeek: 3 } }),
          );
          assert.fail('one half of the pair took other lessons alone');
        } catch (error) {
          assert.equal(sqlStateOf(error), 'TB409', summarise(error));
          assert.deepEqual(teachingBlockRefusal(error), {
            blockName: own.name,
            teachingBlockId: own.id,
            requirementId: mine.id,
            otherRequirementId: theirs.id,
            sameTimesBlockId: held.id,
            sameTimesBlockName: held.name,
          });
        }
      }
      // Through the requirements service: the 409 naming both blocks, nothing written.
      await assert.rejects(requirements.update(second!.id, { minutesPerLesson: 45 } as never, admin), isPairRefusal);
      assert.deepEqual(await shapes(), ['2 × 60', '2 × 60']);
      // Its weeks are its own.
      await requirements.update(second!.id, { endDate: '2091-01-15' } as never, admin);

      // Ändra lektioner on either block changes both, in one statement.
      await blocks.update(spring!.id, { lessonsPerWeek: 3, minutesPerLesson: 40 } as never, admin);
      assert.deepEqual(await shapes(), ['3 × 40', '3 × 40']);

      // The import: both halves in one file are one statement of lessons;
      // one half alone is that row's error, and the file's other rows stand.
      const [half1, half2] = split.halves;
      const fileRow = (groupName: string, lessonsPerWeek: number, minutesPerLesson: number) =>
        ({ groupName, subject: hemkunskap.name, lessonsPerWeek, minutesPerLesson }) as never;
      const both = await imports.importRequirements(
        { academicYearId: year.id, columns: [], rows: [fileRow(half1!.name, 2, 60), fileRow(half2!.name, 2, 60)] } as never,
        admin,
      );
      assert.deepEqual([both.updated, both.errors], [2, []]);
      assert.deepEqual(await shapes(), ['2 × 60', '2 × 60']);
      const alone = await imports.importRequirements(
        { academicYearId: year.id, columns: [], rows: [fileRow(half1!.name, 1, 120)] } as never,
        admin,
      );
      assert.equal(alone.updated, 0);
      assert.equal(alone.errors.length, 1);
      assert.match(alone.errors[0]!.message, /som läggs på samma tider som blocket/);
      assert.deepEqual(await shapes(), ['2 × 60', '2 × 60']);

      // Two writers of the pair, each right alone and wrong together. Planted
      // past the trigger: a pair that drifted apart (3 × 40 and 2 × 60), as
      // one could before 20261213090000. The holder puts the first half back
      // to 2 × 60 and parks before COMMIT; the rival moves the second half to
      // 3 × 40, the first's as committed, on its own connection. Only the
      // trigger's lock on BOTH blocks makes it wait, and after the holder
      // commits it reads 2 × 60 and is refused.
      await owner.query('BEGIN');
      await owner.query('SET LOCAL session_replication_role = replica');
      await owner.query('UPDATE "TeachingRequirements" SET "lessonsPerWeek" = 3, "minutesPerLesson" = 40 WHERE id = $1', [first!.id]);
      await owner.query('COMMIT');
      assert.deepEqual(await shapes(), ['3 × 40', '2 × 60']);
      const touched = deferred<number>();
      const release = deferred<void>();
      const parked = {
        withRls: <T>(user: AuthenticatedUser, fn: (tx: PrismaClient) => Promise<T>) =>
          api.withRls(user, async (tx) => {
            const result = await fn(tx);
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            touched.resolve(pid);
            await release.promise;
            return result;
          }),
      } as unknown as PrismaService;
      const holderSettled = new TeachingRequirementsService(parked)
        .update(first!.id, { lessonsPerWeek: 2, minutesPerLesson: 60 } as never, admin)
        .then(() => null, (error: unknown) => error);
      const pid = await Promise.race([
        touched.promise,
        holderSettled.then((error) => {
          throw error ?? new Error('the holder committed before it parked');
        }),
      ]);
      let rivalDone = false;
      const rivalSettled = rivalRequirements
        .update(second!.id, { lessonsPerWeek: 3, minutesPerLesson: 40 } as never, admin)
        .then(() => null, (error: unknown) => error)
        .finally(() => {
          rivalDone = true;
        });
      let waitsOn: string[] = [];
      for (let tries = 0; ; tries++) {
        const { rows } = await owner.query<{ rel: string | null }>(
          `SELECT l.relation::regclass::text AS rel FROM pg_locks l
            WHERE l.locktype = 'tuple'
              AND l.pid IN (SELECT a.pid FROM pg_stat_activity a WHERE $1::int = ANY(pg_blocking_pids(a.pid)))`,
          [pid],
        );
        if (rows.length > 0) {
          waitsOn = rows.map((row) => row.rel ?? '');
          break;
        }
        if (rivalDone || tries > 500) {
          release.resolve();
          await holderSettled;
          throw new Error('the second writer of the pair never waited on the first: the trigger takes no lock on the other block');
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.deepEqual(waitsOn, ['"TeachingBlocks"'], 'the rival waited on something other than a block row');
      release.resolve();
      assert.equal(await holderSettled, null);
      isPairRefusal(await rivalSettled);
      assert.deepEqual(await shapes(), ['2 × 60', '2 × 60']);

      // In the grundschema each half's lesson is a card of one: Lås blocket
      // from the autumn's side locks both halves, and the autumn's card
      // dragged to Tuesday takes the spring's lesson along, in its own weeks.
      const placedIds: string[] = [];
      for (const row of [first!, second!]) {
        const stored = (
          await owner.query<{ startDate: string | null; endDate: string | null }>(
            'SELECT "startDate"::text AS "startDate", "endDate"::text AS "endDate" FROM "TeachingRequirements" WHERE id = $1',
            [row.id],
          )
        ).rows[0];
        const placed = await owner.query<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "dayOfWeek", "startTime", "endTime",
                                        recurrence, "startDate", "endDate", "isGenerated", "updatedAt")
           VALUES ($1, $2, $3, $4, 1, '08:00', '09:00', 'ALL_WEEKS', $5::date, $6::date, true, now()) RETURNING id`,
          [fixture.schoolId, year.id, row.subjectId, row.studentGroupId, stored.startDate, stored.endDate],
        );
        placedIds.push(placed.rows[0].id);
      }
      const [autumnLesson, springLesson] = placedIds;
      const grundschema = new MasterLessonsService(
        api,
        { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
        {} as NotificationsService,
      );
      const placedNow = async () =>
        (
          await owner.query<{ at: string; locked: boolean }>(
            `SELECT "dayOfWeek" || ' ' || to_char("startTime", 'HH24:MI') AS at, "isLocked" AS locked
               FROM "MasterLessons" WHERE id = ANY($1::uuid[]) ORDER BY id`,
            [placedIds],
          )
        ).rows;
      const locked = await grundschema.lockBlock({ blockId: autumn!.id, isLocked: true }, admin);
      assert.deepEqual([...locked.lessonIds].sort(), [...placedIds].sort());
      assert.ok((await placedNow()).every((row) => row.locked), 'Lås blocket on one half missed the other’s lesson');
      await grundschema.lockBlock({ blockId: autumn!.id, isLocked: false }, admin);
      const moved = await grundschema.moveBlockCard(
        { lessonIds: [autumnLesson!], dayOfWeek: 2, startTime: '10:00', endTime: '11:00' } as never,
        admin,
      );
      assert.deepEqual(moved.followed, [springLesson]);
      assert.deepEqual(new Set((await placedNow()).map((row) => row.at)), new Set(['2 10:00']));
    } finally {
      await other.$disconnect();
      // The year takes its classes, halves, posts, blocks and lessons with it.
      await years.remove(year.id, admin);
    }
  });

  // ---- (u2h) the pair's two block rows are taken in id order (20261213090000)
  //
  // The two writers of a pair start from opposite ends of it: each locks its
  // own block and the other. Were each to lock its own first, two PATCHes
  // could each hold one row and wait for the other, and Postgres would abort
  // one (40P01, a 409 WRITE_CONFLICT) where it should have been the pair's
  // 409. (u2g) cannot tell the orders apart, since its holder has both rows
  // before the rival starts. Here a third connection holds the HIGHER block's
  // row first, so the writer from that end stops on it, and what it holds
  // while it waits is the order: in id order it already has the lower row
  // (its xmax), its own first and it has nothing. The writer from the lower
  // end then queues on the lower row behind it. The block ids are chosen, so
  // both ways round are run: the first period's block lower, and the
  // second's.
  await check('(u2h) two writers from either end of a pair take its block rows in id order, whichever period\'s block has the lower id: the second queues on the lower row behind the first and is the pair\'s 409, not a deadlock', async () => {
    const subjects = new SubjectsService(api);
    const years = new AcademicYearsService(api);
    // A backend per writer, so each one's wait can be read by its pid.
    const fromHigher = open(withConnectionLimit(appUrl, 1));
    const fromLower = open(withConnectionLimit(appUrl, 1));
    await fromHigher.onModuleInit();
    await fromLower.onModuleInit();
    const holder = new Client({ connectionString: ownerUrl });
    await holder.connect();
    const holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const pending: Promise<unknown>[] = [];
    const year = await years.create(
      { name: `${MARKER} id-ordning`, startDate: '2090-08-21', endDate: '2091-06-14' } as never,
      admin,
    );
    try {
      const hemkunskap = await subjects.create({ name: `${MARKER} io-hemkunskap` } as never, admin);
      /** A service whose transaction tells its backend's pid before the PATCH writes. */
      const reporting = (prisma: PrismaService, pid: { resolve: (pid: number) => void }) =>
        new TeachingRequirementsService({
          withRls: <T>(user: AuthenticatedUser, fn: (tx: PrismaClient) => Promise<T>) =>
            prisma.withRls(user, async (tx) => {
              const [row] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
              pid.resolve(row!.pid);
              return fn(tx);
            }),
        } as unknown as PrismaService);
      /** Polls the database until `reached`, failing with `what` if the PATCH settles first. */
      const waitUntil = async (what: string, settled: Promise<unknown>, reached: () => Promise<boolean>) => {
        let done = false;
        void settled.then(() => {
          done = true;
        });
        for (let tries = 0; ; tries++) {
          if (await reached()) return;
          if (done || tries > 1000) throw new Error(what);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      const waitsOn = async (pid: number, on: number) =>
        (await owner.query<{ waits: boolean }>('SELECT $2::int = ANY(pg_blocking_pids($1::int)) AS waits', [pid, on])).rows[0]
          .waits;

      for (const firstLower of [true, false]) {
        const label = firstLower ? 'HT lägst' : 'VT lägst';
        // Two ids in Postgres's order: the first period's block takes the
        // lower, or the second's does.
        const [lower, higher] = (
          await owner.query<{ id: string }>('SELECT id::text AS id FROM unnest($1::uuid[]) AS id ORDER BY id', [
            [randomUUID(), randomUUID()],
          ])
        ).rows.map((row) => row.id);
        const autumn = { id: firstLower ? lower! : higher!, name: `${MARKER} io-${label} HT` };
        const spring = { id: firstLower ? higher! : lower!, name: `${MARKER} io-${label} VT` };
        const groups = (
          await owner.query<{ id: string }>(
            `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "updatedAt")
             SELECT $1, $2, $3 || n, 'TEACHING_GROUP', now() FROM unnest(ARRAY[':1', ':2']) WITH ORDINALITY AS g(n, i)
             ORDER BY i RETURNING id`,
            [fixture.schoolId, year.id, `${MARKER} io-${label} 6A`],
          )
        ).rows.map((row) => row.id);
        await owner.query(
          `INSERT INTO "TeachingBlocks" (id, "schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, $3, $4, now())`,
          [autumn.id, fixture.schoolId, year.id, autumn.name],
        );
        await owner.query(
          `INSERT INTO "TeachingBlocks" (id, "schoolId", "academicYearId", name, "sameTimesAsBlockId", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, now())`,
          [spring.id, fixture.schoolId, year.id, spring.name, autumn.id],
        );
        // A pair that drifted apart, as one could before 20261213090000 (an
        // INSERT is not held to the other block): the lower block's post at
        // 3 × 40, the higher's at 2 × 60. Each writer below moves its post to
        // the other's lessons, which is right alone and wrong together.
        const post = async (block: { id: string }, group: string, lessons: number, minutes: number, dates: [string | null, string | null]) =>
          (
            await owner.query<{ id: string }>(
              `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId",
                                                   "lessonsPerWeek", "minutesPerLesson", "startDate", "endDate", "blockId", "updatedAt")
               VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8::date, $9, now()) RETURNING id`,
              [fixture.schoolId, year.id, hemkunskap.id, group, lessons, minutes, dates[0], dates[1], block.id],
            )
          ).rows[0].id;
        const autumnPost = await post(autumn, groups[0]!, firstLower ? 3 : 2, firstLower ? 40 : 60, [null, '2090-10-31']);
        const springPost = await post(spring, groups[1]!, firstLower ? 2 : 3, firstLower ? 60 : 40, ['2090-11-03', null]);
        const [lowerPost, higherPost] = firstLower ? [autumnPost, springPost] : [springPost, autumnPost];
        const shapes = async () =>
          (
            await owner.query<{ shape: string }>(
              `SELECT "lessonsPerWeek" || ' × ' || "minutesPerLesson" AS shape FROM "TeachingRequirements"
                WHERE id = ANY($1::uuid[]) ORDER BY "blockId"`,
              [[lowerPost, higherPost]],
            )
          ).rows.map((row) => row.shape);
        assert.deepEqual(await shapes(), ['3 × 40', '2 × 60'], label);

        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM "TeachingBlocks" WHERE id = $1 FOR UPDATE', [higher]);

        // The higher block's post to 3 × 40: its trigger stops on the held row.
        const higherPid = deferred<number>();
        const higherSettled = reporting(fromHigher, higherPid)
          .update(higherPost, { lessonsPerWeek: 3, minutesPerLesson: 40 } as never, admin)
          .then(() => null, (error: unknown) => error);
        pending.push(higherSettled);
        const pidHigh = await higherPid.promise;
        await waitUntil(`${label}: the writer from the higher block never waited on its row`, higherSettled, () =>
          waitsOn(pidHigh, holderPid),
        );
        const held = (
          await owner.query<{ xmax: string; xid: string | null }>(
            `SELECT (SELECT xmax::text FROM "TeachingBlocks" WHERE id = $1) AS xmax,
                    (SELECT backend_xid::text FROM pg_stat_activity WHERE pid = $2) AS xid`,
            [lower, pidHigh],
          )
        ).rows[0];
        assert.ok(held.xid !== null, `${label}: the writer from the higher block has written nothing`);
        assert.equal(
          held.xmax,
          held.xid,
          `${label}: the writer from the higher block waits on its own row without the lower one: the trigger did not take the pair's rows in id order`,
        );

        // The lower block's post to 2 × 60: it queues on the lower row, behind
        // the writer that holds it.
        const lowerPid = deferred<number>();
        const lowerSettled = reporting(fromLower, lowerPid)
          .update(lowerPost, { lessonsPerWeek: 2, minutesPerLesson: 60 } as never, admin)
          .then(() => null, (error: unknown) => error);
        pending.push(lowerSettled);
        const pidLow = await lowerPid.promise;
        await waitUntil(`${label}: the writer from the lower block never waited on the other writer`, lowerSettled, () =>
          waitsOn(pidLow, pidHigh),
        );
        const queuedOn = (
          await owner.query<{ rel: string; lowerRow: boolean }>(
            `SELECT l.relation::regclass::text AS rel,
                    format('(%s,%s)', l.page, l.tuple) = (SELECT ctid::text FROM "TeachingBlocks" WHERE id = $2) AS "lowerRow"
               FROM pg_locks l
              WHERE l.pid = $1 AND l.locktype = 'tuple'`,
            [pidLow, lower],
          )
        ).rows;
        assert.deepEqual(queuedOn, [{ rel: '"TeachingBlocks"', lowerRow: true }], `${label}: the writer from the lower block queued elsewhere`);

        // The held row let go: the first writer reads the lower post's 3 × 40
        // and is written; the second then reads that and is the pair's 409.
        await holder.query('COMMIT');
        assert.equal(await higherSettled, null, `${label}: the writer from the higher block was refused`);
        const refused = await lowerSettled;
        assert.ok(refused instanceof ConflictException, `${label}: ${summarise(refused)}`);
        const body = refused.getResponse() as { code?: string; message?: string; sameTimesBlockId?: string };
        assert.equal(body.code, BLOCK_MEMBERS_DIFFER, `${label}: ${body.message}`);
        assert.equal(body.sameTimesBlockId, higher, label);
        assert.deepEqual(await shapes(), ['3 × 40', '3 × 40'], label);
      }
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await Promise.all(pending);
      await holder.end();
      await fromHigher.$disconnect();
      await fromLower.$disconnect();
      // The year takes its groups, posts and blocks with it.
      await years.remove(year.id, admin);
    }
  });

  await check('(u3) a timplan credit round-trips under RLS, a CHECK or key reached past the DTO is a 400 naming the field, and a teacher reads but cannot write', async () => {
    const credits = new TimplanCreditsService(api);
    const subjects = new SubjectsService(api);
    const years = new AcademicYearsService(api);

    const year = await years.create(
      { name: `${MARKER} kredit`, startDate: '2096-08-17', endDate: '2097-06-11' } as never,
      admin,
    );
    const idrott = await subjects.create({ name: `${MARKER} kredit-idrott` } as never, admin);
    const classId = (
      await owner.query<{ id: string }>(
        `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
         VALUES ($1, $2, $3 || ' 7A', 'CLASS', 7, now()) RETURNING id`,
        [fixture.schoolId, year.id, MARKER],
      )
    ).rows[0].id;

    const created = await credits.create(
      {
        academicYearId: year.id,
        date: '2096-09-25',
        minutes: 300,
        subjectId: idrott.id,
        minGradeLevel: 7,
        maxGradeLevel: 9,
        name: ' Friluftsdag ',
        note: '  ',
      },
      admin,
    );
    assert.deepEqual(
      [created.date, created.minutes, created.subjectId, created.minGradeLevel, created.maxGradeLevel, created.name, created.note],
      ['2096-09-25', 300, idrott.id, 7, 9, 'Friluftsdag', null],
    );
    // The DATE round-trips as the day it is, through the adapter, under RLS.
    const raw = await owner.query<{ date: string }>(`SELECT date::text AS date FROM "TimplanCredits" WHERE id = $1`, [created.id]);
    assert.equal(raw.rows[0]?.date, '2096-09-25');

    // The PATCH replaces the scope whole.
    const moved = await credits.update(created.id, { studentGroupId: classId }, admin);
    assert.deepEqual([moved.studentGroupId, moved.minGradeLevel, moved.maxGradeLevel], [classId, null, null]);
    await assert.rejects(
      credits.create({ academicYearId: year.id, date: '2097-06-14', minutes: 60, name: 'Utanför' }, admin),
      (error: unknown) => {
        assert.ok(error instanceof BadRequestException, summarise(error));
        assert.equal((error.getResponse() as { code?: string }).code, 'TIMPLAN_CREDIT_OUTSIDE_YEAR');
        return true;
      },
    );

    // Past the DTO — PostgREST's SQL, here the model API: the CHECK and the
    // composite key answer, and the gateway's mapping names the field.
    try {
      await api.withRls(admin, (tx) => tx.timplanCredit.update({ where: { id: created.id }, data: { minutes: 601 } }));
      assert.fail('the minutes CHECK let 601 through');
    } catch (error) {
      assert.equal(sqlStateOf(error), '23514', summarise(error));
      assert.throws(() => rethrowPrismaError(error), (thrown: unknown) => {
        assert.ok(thrown instanceof BadRequestException, summarise(thrown));
        assert.ok(thrown.message.startsWith('minutes: '), thrown.message);
        return true;
      });
    }
    try {
      await api.withRls(admin, (tx) =>
        tx.timplanCredit.create({
          data: { schoolId: fixture.schoolId, academicYearId: fixture.foreignYearId, date: new Date('2096-09-25T00:00:00Z'), minutes: 60, name: MARKER },
        }),
      );
      assert.fail('another school’s year was accepted under a credit stamped with this school');
    } catch (error) {
      assert.equal(sqlStateOf(error), '23503', summarise(error));
      assert.equal(timplanCreditKeyField(error), 'academicYearId', summarise(error));
    }

    // A teacher reads the year's credits — their coverage counts them — and
    // writes none: the INSERT meets WITH CHECK, the DELETE finds no row.
    const teacherRow = (
      await owner.query<{ id: string; authId: string }>(
        `SELECT id, "authId" FROM "Users" WHERE "schoolId" = $1 AND role = 'TEACHER' AND "isActive" AND "authId" IS NOT NULL
          ORDER BY "authId" LIMIT 1`,
        [fixture.schoolId],
      )
    ).rows[0];
    const teacher = { authId: teacherRow.authId, userId: teacherRow.id, schoolId: fixture.schoolId, role: Role.TEACHER };
    const read = await credits.list(year.id, teacher);
    assert.deepEqual(read.map((row) => row.id), [created.id]);
    await assert.rejects(
      credits.create({ academicYearId: year.id, date: '2096-09-26', minutes: 60, name: MARKER }, teacher),
      (error: unknown) => {
        // Row security's 42501, which rethrowPrismaError answers as a 403
        // since Roller i skolan (areaRefusal), not a 500.
        assert.ok(error instanceof ForbiddenException, summarise(error));
        return true;
      },
    );
    await assert.rejects(credits.remove(created.id, teacher), NotFoundException);

    await credits.remove(created.id, admin);
    assert.equal((await owner.query('SELECT 1 FROM "TimplanCredits" WHERE id = $1', [created.id])).rowCount, 0);
    await years.remove(year.id, admin);
    await subjects.remove(idrott.id, admin);
  });

  // ---- (u4) the delivered SQL, under RLS, through the real adapter
  await check('(u4) genomförd tid: every bucket the SQL defines, one audience row per shared signature, the per-lesson horizon, and the same figures for an admin and a teacher', async () => {
    const coverage = new TimplanCoverageService(api);
    const DAY = 24 * 60 * 60 * 1000;
    const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
    const dayAt = (offset: number) => new Date(today.getTime() + offset * DAY).toISOString().slice(0, 10);
    const one = async <T extends object>(sql: string, params: unknown[]): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;

    const year = await one<{ id: string }>(
      `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
       VALUES ($1, $2 || ' genomfört', $3::date, $4::date, false, 'NIOARIG', now()) RETURNING id`,
      [fixture.schoolId, MARKER, dayAt(-60), dayAt(200)],
    );
    const subject = await one<{ id: string }>(
      `INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, $2 || ' gf-ma', now()) RETURNING id`,
      [fixture.schoolId, MARKER],
    );
    const mentor = await one<{ id: string }>(
      `INSERT INTO "Subjects" ("schoolId", name, "countsTowardTimplan", "updatedAt") VALUES ($1, $2 || ' gf-ment', false, now()) RETURNING id`,
      [fixture.schoolId, MARKER],
    );
    const group = (name: string, grade: number) =>
      one<{ id: string }>(
        `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
         VALUES ($1, $2, $3 || ' ' || $4, 'CLASS', $5, now()) RETURNING id`,
        [fixture.schoolId, year.id, MARKER, name, grade],
      );
    const sevenA = await group('7A', 7);
    const eightA = await group('8A', 8);
    const pupil = await one<{ id: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2 || '-gf@example.invalid', 'Probe', 'Elev', 'STUDENT', gen_random_uuid(), true, $3, now()) RETURNING id`,
      [fixture.schoolId, MARKER, sevenA.id],
    );
    const teacherRow = (
      await owner.query<{ id: string; authId: string }>(
        `SELECT id, "authId" FROM "Users" WHERE "schoolId" = $1 AND role = 'TEACHER' AND "isActive" AND "authId" IS NOT NULL
          ORDER BY "authId" LIMIT 1`,
        [fixture.schoolId],
      )
    ).rows[0];
    const teacher = { authId: teacherRow.authId, userId: teacherRow.id, schoolId: fixture.schoolId, role: Role.TEACHER };
    await owner.query(
      `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "lessonsPerWeek", "minutesPerLesson", "updatedAt")
       VALUES ($1, $2, $3, $4, 3, 60, now())`,
      [fixture.schoolId, year.id, subject.id, sevenA.id],
    );
    // A lov a week ago that covers the whole school, entered after publish:
    // the cancelled row standing on it is not lost.
    await owner.query(
      `INSERT INTO "SchoolBreaks" ("schoolId", "academicYearId", name, "startDate", "endDate", "updatedAt")
       VALUES ($1, $2, $3, $4::date, $4::date, now())`,
      [fixture.schoolId, year.id, MARKER, dayAt(-7)],
    );
    // And one in two weeks, entered after publish too: the cancelled row
    // standing on it is neither lost nor projected before its day either.
    await owner.query(
      `INSERT INTO "SchoolBreaks" ("schoolId", "academicYearId", name, "startDate", "endDate", "updatedAt")
       VALUES ($1, $2, $3 || ' framåt', $4::date, $4::date, now())`,
      [fixture.schoolId, year.id, MARKER, dayAt(15)],
    );
    const masterLesson = (dayOfWeek: number, extra: string = '', startTime: string = '08:00', endTime: string = '09:00') =>
      one<{ id: string }>(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isParked", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $8, $9, $7, now()) RETURNING id`,
        [fixture.schoolId, year.id, subject.id, sevenA.id, teacherRow.id, dayOfWeek, extra === 'parked', startTime, endTime],
      );
    // On tomorrow's weekday, with rows tomorrow and a week later: the
    // calendar holds exactly what the master would write — no drift.
    const tomorrow = new Date(today.getTime() + DAY);
    const published = await masterLesson(((tomorrow.getUTCDay() + 6) % 7) + 1);
    // An hour of its own: the published lesson's weekday follows the day the probe runs, and on a Monday it is Tuesday, this one's. At the same hour the teacher and the
    // class would have two lessons at once and the database refuses the second (ML409), so the probe fell every Monday.
    const unpublished = await masterLesson(2, '', '10:00', '11:00');
    const parked = await masterLesson(3, 'parked');

    /** One calendar row; a teacher row unless told otherwise; extra group and cause as named. */
    const lesson = async (
      offset: number,
      status: string,
      options: { teacher?: boolean; cause?: string; extra?: string; subjectId?: string; masterLessonId?: string } = {},
    ) => {
      const date = dayAt(offset);
      const row = await one<{ id: string }>(
        `INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "cancelCause", "updatedAt")
         VALUES ($1, $2, $3, $4, $5::date, $5::date + time '06:00', $5::date + time '07:00', $6::"LessonStatus", $7::"LessonCancelCause", now())
         RETURNING id`,
        [fixture.schoolId, options.masterLessonId ?? null, options.subjectId ?? subject.id, sevenA.id, date, status, options.cause ?? null],
      );
      if (options.teacher !== false) {
        await owner.query(
          `INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, 'SUBSTITUTE')`,
          [fixture.schoolId, row.id, teacherRow.id],
        );
      }
      if (options.extra) {
        await owner.query(
          `INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId") VALUES ($1, $2, $3)`,
          [fixture.schoolId, row.id, options.extra],
        );
      }
      return row;
    };
    await lesson(-14, 'SCHEDULED');
    await lesson(-13, 'SCHEDULED');
    await lesson(-12, 'COMPLETED');
    await lesson(-11, 'SCHEDULED', { teacher: false });
    await lesson(-10, 'CANCELLED', { cause: 'TEACHER_UNAVAILABLE' });
    await lesson(-9, 'CANCELLED');
    await lesson(-7, 'CANCELLED', { cause: 'TEACHER_UNAVAILABLE' });
    await lesson(-6, 'RESCHEDULED');
    // Two lessons shared with 8A, one audience: statement B answers one row of two.
    await lesson(-5, 'SCHEDULED', { extra: eightA.id });
    await lesson(-4, 'SCHEDULED', { extra: eightA.id });
    // A subject that does not count: no bucket at all.
    await lesson(-3, 'SCHEDULED', { subjectId: mentor.id });
    // Ahead: the published master lesson's rows, and the parked one's.
    await lesson(1, 'SCHEDULED', { masterLessonId: published.id });
    await lesson(8, 'CANCELLED', { masterLessonId: published.id, cause: 'MANUAL' });
    await lesson(9, 'SCHEDULED', { masterLessonId: parked.id });
    await lesson(15, 'CANCELLED', { cause: 'TEACHER_UNAVAILABLE' });
    // A credit on a day that had a delivered lesson in its scope.
    await owner.query(
      `INSERT INTO "TimplanCredits" ("schoolId", "academicYearId", date, minutes, "subjectId", "studentGroupId", name, "updatedAt")
       VALUES ($1, $2, $3::date, 120, $4, $5, $6, now())`,
      [fixture.schoolId, year.id, dayAt(-14), subject.id, sevenA.id, MARKER],
    );

    const window = { schoolId: fixture.schoolId, academicYearId: year.id, yearStart: dayAt(-60), yearEnd: dayAt(200), asOf: new Date() };
    const read = (user: AuthenticatedUser) =>
      api.withRls(user, (tx) => readDeliveredRows(tx, window, [dayAt(-14), dayAt(-7)]));
    const sorted = (rows: Awaited<ReturnType<typeof read>>) => ({
      ...rows,
      audiences: [...rows.audiences].sort((a, b) => `${a.studentGroupId}${a.bucket}${a.extraGroupIds}`.localeCompare(`${b.studentGroupId}${b.bucket}${b.extraGroupIds}`)),
      horizon: [...rows.horizon].sort((a, b) => a.masterLessonId.localeCompare(b.masterLessonId)),
      dates: [...rows.dates].sort((a, b) => a.date.localeCompare(b.date)),
    });
    const forAdmin = sorted(await read(admin));
    const forTeacher = sorted(await read(teacher));
    assert.deepEqual(forTeacher, forAdmin, 'a teacher’s statements answered differently from the admin’s');

    const bucket = (name: string, shared = false) =>
      forAdmin.audiences
        .filter((row) => row.bucket === name && (row.extraGroupIds.length > 0) === shared)
        .map((row) => [row.minutes, row.lessons]);
    assert.deepEqual(bucket('DELIVERED'), [[180, 3]], 'SCHEDULED and COMPLETED with a teacher row are delivered');
    assert.deepEqual(bucket('DELIVERED', true), [[120, 2]], 'two lessons with one audience are one signature row');
    assert.deepEqual(forAdmin.audiences.find((row) => row.extraGroupIds.length > 0)?.extraGroupIds, [eightA.id]);
    assert.deepEqual(bucket('TEACHERLESS'), [[60, 1]]);
    assert.deepEqual(bucket('CANCELLED_TEACHER_UNAVAILABLE'), [[60, 1]]);
    assert.deepEqual(bucket('CANCELLED_UNKNOWN'), [[60, 1]]);
    assert.deepEqual(bucket('CANCELLED_ON_BREAK'), [[60, 1]]);
    assert.deepEqual(bucket('OTHER'), [[60, 1]]);
    assert.deepEqual(bucket('AHEAD'), [[120, 2]]);
    assert.deepEqual(bucket('AHEAD_CANCELLED'), [[60, 1]]);
    assert.deepEqual(bucket('AHEAD_CANCELLED_ON_BREAK'), [[60, 1]], 'a cancelled row on a lov ahead read as cancelled ahead');
    assert.ok(!forAdmin.audiences.some((row) => row.subjectId === mentor.id), 'a subject that does not count reached a bucket');
    assert.deepEqual(forAdmin.published, { from: dayAt(-14), through: dayAt(15) });
    // Every date holding a row, of any subject and status: the gaps are the rest.
    assert.deepEqual(
      forAdmin.publishedDays,
      [-14, -13, -12, -11, -10, -9, -7, -6, -5, -4, -3, 1, 8, 9, 15].map(dayAt),
    );
    assert.deepEqual(
      forAdmin.horizon.map((row) => [row.masterLessonId, row.aheadRows, row.lastDate]),
      [
        [published.id, 2, dayAt(8)],
        [parked.id, 1, dayAt(9)],
      ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
    assert.deepEqual(forAdmin.dates, [{ studentGroupId: sevenA.id, date: dayAt(-14), minutes: 60 }]);

    // The service: the hand counts, for the admin with the pupil and the teacher without.
    const answer = await coverage.delivered({ academicYearId: year.id, layer: 'delivered', studentGroupId: sevenA.id }, admin);
    const line = answer.groups.find((g) => g.studentGroupId === sevenA.id)!.lines.find((l) => l.subjectId === subject.id)!;
    assert.deepEqual(
      [line.deliveredMinutes, line.lostMinutes, line.publishedMinutes, line.creditedMinutes],
      [300, 240, 540, 120],
      JSON.stringify(line),
    );
    const projection = (line as DeliveredLineDetail).projection;
    assert.equal(projection.calendarAhead, 120);
    assert.equal(projection.aheadCancelled, 60, 'the cancelled row on the lov ahead counted as cancelled ahead');
    assert.equal((line as DeliveredLineDetail).cancelledOnBreak, 120);
    assert.ok(projection.masterAhead > 0, 'the master lesson with no calendar row was not projected');
    assert.deepEqual(answer.drift?.lessons, 1, `the parked lesson's standing row is not drift: ${JSON.stringify(answer.drift)}`);
    // The drill-down answers for 7A alone; 8A's line is the overview's.
    assert.deepEqual(answer.groups.map((g) => g.studentGroupId), [sevenA.id]);
    const overview = await coverage.delivered({ academicYearId: year.id, layer: 'delivered' }, admin);
    const eighth = overview.groups.find((g) => g.studentGroupId === eightA.id)!.lines.find((l) => l.subjectId === subject.id)!;
    assert.equal(eighth.deliveredMinutes, 120, 'the extra group’s line did not count the shared lessons');
    assert.ok(answer.verdicts.some((v) => v.code === 'TIMPLAN_CREDIT_OVERLAPS_DELIVERED'));
    assert.equal(answer.pupils?.find((p) => p.pupilId === pupil.id)?.lines[0]?.deliveredMinutes, 300);
    const forTeacherAnswer = await coverage.delivered({ academicYearId: year.id, layer: 'delivered', studentGroupId: sevenA.id }, teacher);
    assert.equal(forTeacherAnswer.pupils, null);
    assert.ok(!JSON.stringify(forTeacherAnswer).includes(pupil.id), 'a pupil id reached the teacher');
    // The admin's answers named the pupil and are recorded (TEACHING_TIME), once within the
    // quarter-hour; the teacher's named nobody.
    const timeReads = await owner.query<{ actor: string }>(
      `SELECT "actorId"::text AS actor FROM "PersonalDataAccess" WHERE kind = 'TEACHING_TIME' AND $1::uuid = ANY("subjectIds")`,
      [pupil.id],
    );
    assert.deepEqual(timeReads.rows.map((row) => row.actor), [admin.userId]);
    assert.deepEqual(
      forTeacherAnswer.groups.map((g) => g.totals),
      answer.groups.map((g) => g.totals),
      'a teacher’s group figures differ from the admin’s',
    );
    void unpublished;

    await owner.query('DELETE FROM "AcademicYears" WHERE id = $1', [year.id]);
    await owner.query('DELETE FROM "Users" WHERE id = $1', [pupil.id]);
    await owner.query('DELETE FROM "Subjects" WHERE id IN ($1, $2)', [subject.id, mentor.id]);
  });

  await check('(v) a läsårsrullning link the database refuses is a 409 through the real adapter, and the deletes that clear one pass', async () => {
    const years = new AcademicYearsService(api);
    const groups = new StudentGroupsService(api);
    const isCode = (code: string) => (error: unknown) => {
      assert.ok(error instanceof ConflictException, `expected ConflictException, got ${summarise(error)}`);
      assert.equal((error.getResponse() as { code?: string }).code, code, summarise(error));
      return true;
    };
    /** A write past every service, as PostgREST would send it, mapped as a service maps it. */
    const direct = async (state: string, write: (tx: PrismaClient) => Promise<unknown>) => {
      try {
        await api.withRls(admin, write);
      } catch (error) {
        assert.equal(sqlStateOf(error), state, summarise(error));
        rethrowPrismaError(error);
      }
      assert.fail('the write went through');
    };

    // A year and its successor, a class and its successor, as the rollover
    // will write them: the link columns through the model API, under RLS.
    const first = await years.create(
      { name: `${MARKER} rull 1`, startDate: '2095-08-15', endDate: '2096-06-10' },
      admin,
    );
    const second = await api.withRls(admin, (tx) =>
      tx.academicYear.create({
        data: {
          schoolId: fixture.schoolId,
          name: `${MARKER} rull 2`,
          startDate: new Date('2096-08-15T00:00:00Z'),
          endDate: new Date('2097-06-10T00:00:00Z'),
          predecessorId: first.id,
          graduatingGradeLevel: 9,
        },
      }),
    );
    assert.equal(second.predecessorId, first.id);
    assert.equal(second.graduatingGradeLevel, 9);
    const seventh = await groups.create({ academicYearId: first.id, name: `${MARKER} 7A`, gradeLevel: 7 }, admin);
    const eighth = await api.withRls(admin, (tx) =>
      tx.studentGroup.create({
        data: {
          schoolId: fixture.schoolId,
          academicYearId: second.id,
          name: `${MARKER} 8A`,
          gradeLevel: 8,
          predecessorId: seventh.id,
        },
      }),
    );
    assert.equal(eighth.predecessorId, seventh.id);

    // The groups PATCH takes academicYearId: moving a linked group is the
    // service's own rethrowPrismaError answering the trigger's LR409.
    await assert.rejects(
      groups.update(eighth.id, { academicYearId: first.id }, admin),
      isCode('ROLLOVER_GROUP_IS_LINKED'),
    );
    await assert.rejects(
      groups.update(seventh.id, { academicYearId: second.id }, admin),
      isCode('ROLLOVER_GROUP_IS_LINKED'),
    );
    // Past every service: clearing a standing link, and a predecessor outside
    // the year before. DETAIL carries the written row's own id.
    await assert.rejects(
      direct('LR409', (tx) => tx.academicYear.update({ where: { id: second.id }, data: { predecessorId: null } })),
      isCode('ROLLOVER_LINK_IS_FIXED'),
    );
    const parallel = await groups.create({ academicYearId: first.id, name: `${MARKER} 7B`, gradeLevel: 7 }, admin);
    const mismatch = await api
      .withRls(admin, (tx) =>
        tx.studentGroup.create({
          data: { schoolId: fixture.schoolId, academicYearId: first.id, name: `${MARKER} fel år`, predecessorId: parallel.id },
        }),
      )
      .then(
        () => null,
        (error: unknown) => error,
      );
    assert.equal(rolloverLinkRefusal(mismatch)?.reason, 'ROLLOVER_LINK_MISMATCH', summarise(mismatch));
    assert.match(String(rolloverLinkRefusal(mismatch)?.studentGroupId), /^[0-9a-f-]{36}$/);
    assert.throws(() => rethrowPrismaError(mismatch), isCode('ROLLOVER_LINK_MISMATCH'));

    // A second successor is the unique key's P2002, which the rollover will
    // turn into YEAR_HAS_SUCCESSOR; pinned here so it can rely on the target.
    const twice = await api
      .withRls(admin, (tx) =>
        tx.academicYear.create({
          data: {
            schoolId: fixture.schoolId,
            name: `${MARKER} rull 2 igen`,
            startDate: new Date('2096-08-15T00:00:00Z'),
            endDate: new Date('2097-06-10T00:00:00Z'),
            predecessorId: first.id,
          },
        }),
      )
      .then(
        () => null,
        (error: unknown) => error,
      );
    assert.ok(twice instanceof Prisma.PrismaClientKnownRequestError && twice.code === 'P2002', summarise(twice));
    assert.match(JSON.stringify(twice.meta), /predecessorId/, `the P2002 did not name the predecessor key: ${summarise(twice)}`);

    // The predecessor year deleted as the gateway deletes it: its class
    // cascades, the successor year and class stand with the links cleared.
    await years.remove(first.id, admin);
    const after = await owner.query<{ year: string | null; group: string | null; grade: number | null }>(
      `SELECT y."predecessorId" AS year, g."predecessorId" AS "group", y."graduatingGradeLevel" AS grade
         FROM "AcademicYears" y JOIN "StudentGroups" g ON g."academicYearId" = y.id
        WHERE y.id = $1 AND g.id = $2`,
      [second.id, eighth.id],
    );
    assert.deepEqual(after.rows, [{ year: null, group: null, grade: 9 }]);
    await years.remove(second.id, admin);

    // A school with a three-year chain, deleted whole as the owner (the API
    // has no DELETE on Schools; prisma/seed.ts --reset and a leaving tenant
    // do this): every SET NULL the cascade provokes reaches a row already
    // gone or a parent already gone, and nothing raises.
    const [school] = (
      await owner.query<{ id: string }>(
        `INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
         VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`,
        [`${MARKER} rullning`, `${MARKER}-rullning`],
      )
    ).rows;
    let previousYear: string | null = null;
    let previousGroup: string | null = null;
    for (const [index, grade] of [7, 8, 9].entries()) {
      const [year]: { id: string }[] = (
        await owner.query<{ id: string }>(
          `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "predecessorId", "updatedAt")
           VALUES ($1, $2, make_date(2095 + $3::int, 8, 15), make_date(2096 + $3::int, 6, 10), $4, now()) RETURNING id`,
          [school.id, `År ${index + 1}`, index, previousYear],
        )
      ).rows;
      const [group]: { id: string }[] = (
        await owner.query<{ id: string }>(
          `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "predecessorId", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, now()) RETURNING id`,
          [school.id, year.id, `${grade}A`, grade, previousGroup],
        )
      ).rows;
      previousYear = year.id;
      previousGroup = group.id;
    }
    const removed = await owner.query('DELETE FROM "Schools" WHERE id = $1', [school.id]);
    assert.equal(removed.rowCount, 1);
    const left = await owner.query<{ n: number }>(
      `SELECT ((SELECT count(*) FROM "AcademicYears" WHERE "schoolId" = $1)
             + (SELECT count(*) FROM "StudentGroups" WHERE "schoolId" = $1))::int AS n`,
      [school.id],
    );
    assert.equal(left.rows[0].n, 0, 'a deleted school left years or groups behind');
  });

  // (w) and (x) run in a school of their own: the activation hands the
  // active flag over and moves pupils, which in the demo school would move
  // the seed's pupils and take its active year away from every later check.
  const rull = await givenRolloverSchool(owner, fixture.grundskola2028VersionId);
  const rullAdmin: AuthenticatedUser = {
    authId: rull.adminAuthId,
    userId: rull.adminId,
    schoolId: rull.schoolId,
    role: Role.SCHOOL_ADMIN,
    adminProfile: 'FULL',
  };
  const rollover = new YearRolloverService(api);
  const rullYears = new AcademicYearsService(api);
  let targetYearId = '';
  let thirdYearId = '';
  const rolloverOptions = {
    name: `${MARKER} rull mål`,
    startDate: '2094-08-16',
    endDate: '2095-06-11',
    breaks: [{ sourceBreakId: rull.breakId }],
  };

  await check('(w) a läsårsrullning writes the new year in one transaction, through the real adapter, and leaves the source untouched', async () => {
    const before = await sourceChecksum(owner, rull.sourceYearId);
    const targetRows = async () =>
      (
        await owner.query<{ n: number }>(
          `SELECT ((SELECT count(*) FROM "AcademicYears" WHERE "schoolId" = $1 AND name = $2)
                 + (SELECT count(*) FROM "StudentGroups" g JOIN "AcademicYears" y ON y.id = g."academicYearId"
                     WHERE y."schoolId" = $1 AND y.name = $2))::int AS n`,
          [rull.schoolId, rolloverOptions.name],
        )
      ).rows[0].n;

    const preview = await rollover.previewRollover(rull.sourceYearId, rolloverOptions, rullAdmin);
    assert.equal(preview.blocking, false, JSON.stringify(preview.problems));
    assert.equal(preview.graduatingGradeLevel, 9);
    const execute = { ...rolloverOptions, graduatingGradeLevel: 9, planHash: preview.planHash };

    // A stale hash: a 409 before anything is written.
    await assert.rejects(
      rollover.executeRollover(rull.sourceYearId, { ...execute, planHash: 'f'.repeat(64) }, rullAdmin),
      (error: unknown) => {
        assert.ok(error instanceof ConflictException, summarise(error));
        assert.equal((error.getResponse() as { code?: string }).code, 'ROLLOVER_PREVIEW_STALE');
        return true;
      },
    );
    assert.equal(await targetRows(), 0, 'a stale rollover left rows behind');

    // Atomicity: the requirements step fails after the year and the groups
    // were inserted, and the whole rollover is gone with it.
    await owner.query(`
      CREATE FUNCTION public.probe_rull_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'probe: the requirements step refuses'; END $$`);
    await owner.query(
      `CREATE TRIGGER probe_rull_refuse BEFORE INSERT ON "TeachingRequirements"
         FOR EACH ROW WHEN (NEW."schoolId" = '${rull.schoolId}'::uuid) EXECUTE FUNCTION public.probe_rull_refuse()`,
    );
    try {
      await assert.rejects(rollover.executeRollover(rull.sourceYearId, execute, rullAdmin), /refuses/);
    } finally {
      await dropRolloverTrigger(owner);
    }
    assert.equal(await targetRows(), 0, 'a rollover that failed half-way left rows behind');

    const result = await rollover.executeRollover(rull.sourceYearId, execute, rullAdmin);
    targetYearId = result.academicYear.id;
    assert.deepEqual(result.counts, { groups: 2, members: 1, requirements: 1, breaks: 1, classRules: 1, timplans: 3 });
    // Timplan per årskurs by cohort, through the adapter's createMany: åk 8
    // keeps the draft its cohort followed in åk 7; åk 7 (the entry grade) and
    // åk 9 (no row for åk 8 below it) take the newest decided plan; åk 9's
    // own cohort graduates and carries nothing. Nothing else: not the grades
    // 1–6 a new year's create would have defaulted.
    const carried = (
      await owner.query<{ grade: number; plan: string }>(
        `SELECT "gradeLevel" AS grade, "localTimplanId" AS plan FROM "AcademicYearTimplans"
          WHERE "academicYearId" = $1 ORDER BY "gradeLevel"`,
        [targetYearId],
      )
    ).rows;
    assert.deepEqual(carried, [
      { grade: 7, plan: rull.decidedPlanId },
      { grade: 8, plan: rull.draftPlanId },
      { grade: 9, plan: rull.decidedPlanId },
    ]);
    assert.deepEqual(
      preview.timplans.map((row) => [row.gradeLevel, row.reason, row.planStatus]),
      [
        [7, 'DEFAULT', 'DECIDED'],
        [8, 'CARRIED', 'DRAFT'],
        [9, 'DEFAULT', 'DECIDED'],
      ],
    );
    const groups = (
      await owner.query<{ name: string; grade: number; predecessor: string | null }>(
        `SELECT name, "gradeLevel" AS grade, "predecessorId" AS predecessor FROM "StudentGroups"
          WHERE "academicYearId" = $1 ORDER BY name`,
        [targetYearId],
      )
    ).rows;
    assert.deepEqual(groups, [
      { name: `${MARKER} 8A`, grade: 8, predecessor: rull.group7a },
      { name: `${MARKER} Ma8`, grade: 8, predecessor: rull.groupMa7 },
    ]);
    const year = (
      await owner.query<{ predecessor: string; grade: number; active: boolean }>(
        `SELECT "predecessorId" AS predecessor, "graduatingGradeLevel" AS grade, "isActive" AS active FROM "AcademicYears" WHERE id = $1`,
        [targetYearId],
      )
    ).rows[0];
    assert.deepEqual(year, { predecessor: rull.sourceYearId, grade: 9, active: false });
    // The vårtermin ended the day the source year ended, and ends the day the new one does.
    const period = (
      await owner.query<{ start: string; end: string; teacher: string | null }>(
        `SELECT "startDate"::text AS start, "endDate"::text AS end, "teacherId" AS teacher
           FROM "TeachingRequirements" WHERE "academicYearId" = $1`,
        [targetYearId],
      )
    ).rows;
    assert.deepEqual(period, [{ start: '2095-01-10', end: '2095-06-11', teacher: rull.teacherId }]);

    assert.equal(await sourceChecksum(owner, rull.sourceYearId), before, 'the rollover changed the source year');

    await assert.rejects(
      rollover.previewRollover(rull.sourceYearId, { ...rolloverOptions, name: `${MARKER} rull igen` }, rullAdmin),
      (error: unknown) => {
        assert.ok(error instanceof ConflictException, summarise(error));
        assert.equal((error.getResponse() as { code?: string }).code, 'YEAR_HAS_SUCCESSOR');
        assert.match(error.message, /har redan rullats vidare till prisma-adapter-probe rull mål/);
        return true;
      },
    );
  });

  /*
   * FÖRBERÄKNADE KLASSLISTOR, through the real adapter: what each roster
   * reader computes for the new year before the activation, on the projected
   * rosters, is what it computes after (x) has really moved the pupils.
   * Canonical (ids sorted, nothing anonymous), so Postgres moving the updated
   * tuples cannot make two equal answers look different.
   */
  const rullTeacher: AuthenticatedUser = {
    authId: rull.teacherAuthId,
    userId: rull.teacherId,
    schoolId: rull.schoolId,
    role: Role.TEACHER,
  };
  let projectedReads: Record<string, unknown> | null = null;
  const sortedEntries = (map: Map<string, unknown>) =>
    [...map].map(([key, value]) => [key, value instanceof Set ? [...value].sort() : value]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
  const targetGroup = async (name: string) =>
    (
      await owner.query<{ id: string }>('SELECT id FROM "StudentGroups" WHERE "academicYearId" = $1 AND name = $2', [targetYearId, `${MARKER} ${name}`])
    ).rows[0].id;
  const rosterReads = async (): Promise<{ basis: RosterBasis['kind']; reads: Record<string, unknown> }> => {
    const groups = (
      await owner.query<{ id: string; gradeLevel: number | null }>(
        'SELECT id, "gradeLevel" FROM "StudentGroups" WHERE "academicYearId" = $1 ORDER BY id',
        [targetYearId],
      )
    ).rows;
    const [g8a, ma8] = [await targetGroup('8A'), await targetGroup('Ma8')];
    const proxy = new OptimizationProxyService(
      api,
      { post: () => { throw new Error('the engine was called'); } } as never,
      { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 1 }) } as never,
    );
    const lessons = new MasterLessonsService(api, { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService, {} as NotificationsService);
    const { basis, reads } = await api.withRls(rullAdmin, async (tx) => {
      const basis = await rostersOfYear(tx, rullAdmin, targetYearId);
      const rosters = await loadRosters(tx, basis, groups.map((group) => group.id), groups);
      const payload = await (
        proxy as unknown as { fetchAndAnonymize: (...args: unknown[]) => Promise<{ headcountByGroup: Map<string, number> }> }
      ).fetchAndAnonymize(tx, targetYearId, rull.schoolId, basis);
      const conflicts = await (
        lessons as unknown as { findConflicts: (...args: unknown[]) => Promise<{ kind: string; message: string }[]> }
      ).findConflicts(
        tx,
        basis,
        { id: null, academicYearId: targetYearId, studentGroupId: g8a, subjectId: rull.subjectId },
        { dayOfWeek: 1, startMinutes: 8 * 60, endMinutes: 9 * 60, teacherId: null, roomId: null },
      );
      const planned = await readPlannedInput(tx, rullAdmin, targetYearId, true);
      return {
        basis,
        reads: {
          rosters: {
            membersByGroup: sortedEntries(rosters.membersByGroup),
            groupsByStudent: sortedEntries(rosters.groupsByStudent),
            homeMembers: [...rosters.homeMembers].sort((a, b) => (a.id < b.id ? -1 : 1)),
            homeClassOf: sortedEntries(rosters.homeClassOf),
          },
          headcountByGroup: sortedEntries(payload.headcountByGroup),
          conflicts: conflicts.map((conflict) => [conflict.kind, conflict.message]).sort(),
          span: await attendanceSpan(tx, { academicYearId: targetYearId, groupIds: [ma8], rosters: basis }),
          pupils: planned!.pupils.map((pupil) => ({ ...pupil, groupIds: [...pupil.groupIds].sort() })).sort((a, b) => (a.id < b.id ? -1 : 1)),
          count8a: await countHomePupils(tx, basis, { role: 'STUDENT', isActive: true }, g8a),
        },
      };
    });
    const proposal = await new RoomOptimizationService(
      api,
      proxy,
      {} as ScheduleVersionsService,
      { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
      {} as NotificationsService,
    ).propose({ academicYearId: targetYearId, walkers: 'BOTH' } as never, rullAdmin);
    return { basis: basis.kind, reads: { ...reads, roomBasis: proposal.basis } };
  };
  const rosterChecksum = async () =>
    (
      await owner.query<{ sum: string }>(
        `SELECT md5(coalesce(string_agg(x, '|' ORDER BY x), '')) AS sum FROM (
           SELECT to_jsonb(u)::text AS x FROM "Users" u WHERE u."schoolId" = $1
           UNION ALL SELECT to_jsonb(m)::text FROM "StudentGroupMembers" m WHERE m."schoolId" = $1
         ) rows`,
        [rull.schoolId],
      )
    ).rows[0].sum;

  await check('(w2) the new year reads the class lists its activation would leave, for the admin and a teacher, writing nothing, and a lesson placed by hand meets the coming pupils', async () => {
    assert.ok(targetYearId, '(w) did not roll the year');
    const [g8a, ma8] = [await targetGroup('8A'), await targetGroup('Ma8')];
    const homes = await api.withRls(rullAdmin, (tx) => rostersOfYear(tx, rullAdmin, targetYearId));
    assert.equal(homes.kind, 'PROJECTED');
    const pupilId = async (name: string) =>
      (await owner.query<{ id: string }>('SELECT id FROM "Users" WHERE email = $1', [`${MARKER}-${name}@example.invalid`])).rows[0].id;
    const [p1, p2, p3] = [await pupilId('rull-p1'), await pupilId('rull-p2'), await pupilId('rull-p3')];
    assert.deepEqual(
      sortedEntries(homes.kind === 'PROJECTED' ? new Map(homes.homeOf) : new Map()),
      [[p1, g8a], [p2, g8a], [p3, null]].sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
    );
    // A teacher computes the same projection from rows the staff policies
    // already let them read.
    const asTeacher = await api.withRls(rullTeacher, (tx) => rostersOfYear(tx, rullTeacher, targetYearId));
    assert.equal(asTeacher.kind, 'PROJECTED');
    assert.deepEqual(sortedEntries(new Map(asTeacher.kind === 'PROJECTED' ? asTeacher.homeOf : [])), sortedEntries(new Map(homes.homeOf)));

    // Ma8 on Monday morning, placed by hand; then 8A at the same hour is a
    // pupil clash, because p1 will be in both.
    const lessons = new MasterLessonsService(api, { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService, {} as NotificationsService);
    await lessons.create({ academicYearId: targetYearId, subjectId: rull.subjectId, studentGroupId: ma8, dayOfWeek: 1, startTime: '08:00', endTime: '09:00' }, rullAdmin);
    await assert.rejects(
      lessons.create({ academicYearId: targetYearId, subjectId: rull.subjectId, studentGroupId: g8a, dayOfWeek: 1, startTime: '08:00', endTime: '09:00' }, rullAdmin),
      (error: unknown) => {
        assert.ok(error instanceof ConflictException, summarise(error));
        assert.match(error.message, /Elever i klassen har redan /);
        return true;
      },
    );

    const before = await rosterChecksum();
    const read = await rosterReads();
    assert.equal(read.basis, 'PROJECTED');
    assert.equal(await rosterChecksum(), before, 'a projected read wrote Users or StudentGroupMembers');
    assert.equal(read.reads['count8a'], 2);
    assert.deepEqual(read.reads['span'], { min: 8, max: 8 });
    assert.equal((read.reads['conflicts'] as unknown[]).length, 1);
    projectedReads = read.reads;
  });

  await check('(x) the activation moves the planned pupils by id through the real adapter, once, not while the old year runs, and the year form cannot go around it', async () => {
    const homes = async () =>
      Object.fromEntries(
        (
          await owner.query<{ email: string; group: string | null }>(
            `SELECT u.email, g.name AS "group" FROM "Users" u LEFT JOIN "StudentGroups" g ON g.id = u."studentGroupId"
              WHERE u."schoolId" = $1 AND u.role = 'STUDENT' ORDER BY u.email`,
            [rull.schoolId],
          )
        ).rows.map((row) => [row.email.replace(`${MARKER}-`, '').replace('@example.invalid', ''), row.group]),
      );

    const refusedWith = (code: string) => (error: unknown) => {
      assert.ok(error instanceof ConflictException, summarise(error));
      assert.equal((error.getResponse() as { code?: string }).code, code, summarise(error));
      return true;
    };
    // Before the activation: the year form cannot flip the flag past the
    // moves, the source cannot be deleted from under its pupils, and the new
    // year cannot be moved to start before the old one ends.
    await assert.rejects(rullYears.update(targetYearId, { isActive: true }, rullAdmin), refusedWith('YEAR_ACTIVATION_HAS_MOVES'));
    await assert.rejects(rullYears.remove(rull.sourceYearId, rullAdmin), refusedWith('YEAR_HAS_HOME_PUPILS'));
    await assert.rejects(rullYears.update(targetYearId, { startDate: '2094-06-01' }, rullAdmin), BadRequestException);

    const early = await rollover.previewActivation(targetYearId, rullAdmin, { today: '2094-06-12' });
    await assert.rejects(
      rollover.executeActivation(targetYearId, { planHash: early.planHash }, rullAdmin, { today: '2094-06-12' }),
      (error: unknown) => {
        assert.ok(error instanceof ConflictException, summarise(error));
        assert.equal((error.getResponse() as { code?: string }).code, 'YEAR_ACTIVATION_TOO_EARLY');
        return true;
      },
    );

    const today = { today: '2094-06-13' };
    const preview = await rollover.previewActivation(targetYearId, rullAdmin, today);
    assert.deepEqual(
      preview.moves.map((move) => [move.fromGroupName, move.toGroupName, move.count]),
      [[`${MARKER} 7A`, `${MARKER} 8A`, 2]],
    );
    assert.equal(preview.graduates.count, 1);
    const result = await rollover.executeActivation(targetYearId, { planHash: preview.planHash }, rullAdmin, today);
    assert.deepEqual(result, { year: { id: targetYearId, name: rolloverOptions.name, isActive: true }, moved: 2, graduated: 1, unplaced: 0 });
    assert.deepEqual(await homes(), {
      'rull-p1': `${MARKER} 8A`,
      'rull-p2': `${MARKER} 8A`,
      'rull-p3': null,
      'rull-p4': `${MARKER} 7A`,
    });
    // Every reader reads, on the rows the activation wrote, what (w2) read on
    // the projection of them.
    assert.ok(projectedReads, '(w2) did not read the projection');
    const current = await rosterReads();
    assert.equal(current.basis, 'CURRENT');
    assert.deepEqual(current.reads, projectedReads);
    const active = (
      await owner.query<{ id: string }>(`SELECT id FROM "AcademicYears" WHERE "schoolId" = $1 AND "isActive"`, [rull.schoolId])
    ).rows;
    assert.deepEqual(active, [{ id: targetYearId }]);

    // Twice is once.
    const again = await rollover.previewActivation(targetYearId, rullAdmin, today);
    assert.equal(again.moves.length, 0);
    assert.deepEqual(
      await rollover.executeActivation(targetYearId, { planHash: again.planHash }, rullAdmin, today),
      { year: { id: targetYearId, name: rolloverOptions.name, isActive: true }, moved: 0, graduated: 0, unplaced: 0 },
    );

    // The old year again: superseded, by the activation and by the year form;
    // and the new year now holds the home classes, so it is not deleted.
    await assert.rejects(rullYears.update(rull.sourceYearId, { isActive: true }, rullAdmin), refusedWith('YEAR_IS_SUPERSEDED'));
    await assert.rejects(rullYears.remove(targetYearId, rullAdmin), refusedWith('YEAR_HAS_HOME_PUPILS'));
    const back = await rollover.previewActivation(rull.sourceYearId, rullAdmin, today);
    await assert.rejects(
      rollover.executeActivation(rull.sourceYearId, { planHash: back.planHash }, rullAdmin, today),
      (error: unknown) => {
        assert.ok(error instanceof ConflictException, summarise(error));
        assert.equal((error.getResponse() as { code?: string }).code, 'YEAR_IS_SUPERSEDED');
        return true;
      },
    );
  });

  await check('(x2) a year two links back stays superseded, a stale activation moves nobody, and an inactive pupil holds the year it is in', async () => {
    const refusedWith = (code: string) => (error: unknown) => {
      assert.ok(error instanceof ConflictException, summarise(error));
      assert.equal((error.getResponse() as { code?: string }).code, code, summarise(error));
      return true;
    };
    const pupil = async (name: string) =>
      (
        await owner.query<{ id: string; group: string | null }>(
          `SELECT u.id, g.name AS "group" FROM "Users" u LEFT JOIN "StudentGroups" g ON g.id = u."studentGroupId"
            WHERE u.email = $1`,
          [`${MARKER}-${name}@example.invalid`],
        )
      ).rows[0];

    // p4, inactive, was left in the source's 7A by the activation: the source
    // is still somebody's year, and deleting it would clear that silently.
    await assert.rejects(rullYears.remove(rull.sourceYearId, rullAdmin), (error: unknown) => {
      refusedWith('YEAR_HAS_HOME_PUPILS')(error);
      assert.deepEqual((error as ConflictException).getResponse(), {
        message:
          'Läsåret har klasser som är hemklass för 1 elever, varav 1 inaktiva. ' +
          'Flytta dem under Personer (markera dem och välj Redigera), eller aktivera ett annat läsår som tar över dem, innan läsåret tas bort.',
        code: 'YEAR_HAS_HOME_PUPILS',
        params: { pupils: 1, inactive: 1 },
      });
      return true;
    });

    // Roll the new year on: A → B → C.
    const third = { name: `${MARKER} rull tre`, startDate: '2095-08-15', endDate: '2096-06-10', graduatingGradeLevel: 9 };
    const rolled = await rollover.previewRollover(targetYearId, third, rullAdmin);
    assert.equal(rolled.blocking, false, JSON.stringify(rolled.problems));
    const yearC = (await rollover.executeRollover(targetYearId, { ...third, planHash: rolled.planHash }, rullAdmin)).academicYear.id;
    thirdYearId = yearC;

    // A stale activation: p2 leaves B's 8A between the preview and the
    // execute. Nobody moves, the flag stays, and a fresh preview moves both.
    const today = { today: '2095-06-12' };
    const preview = await rollover.previewActivation(yearC, rullAdmin, today);
    const p2 = await pupil('rull-p2');
    const b8a = (await owner.query<{ id: string }>('SELECT "studentGroupId" AS id FROM "Users" WHERE id = $1', [p2.id])).rows[0].id;
    await owner.query('UPDATE "Users" SET "studentGroupId" = NULL WHERE id = $1', [p2.id]);
    await assert.rejects(
      rollover.executeActivation(yearC, { planHash: preview.planHash }, rullAdmin, today),
      refusedWith('ACTIVATION_PREVIEW_STALE'),
    );
    assert.equal((await pupil('rull-p1')).group, `${MARKER} 8A`, 'a stale activation moved a pupil');
    const stillActive = (await owner.query<{ id: string }>(`SELECT id FROM "AcademicYears" WHERE "schoolId" = $1 AND "isActive"`, [rull.schoolId])).rows;
    assert.deepEqual(stillActive, [{ id: targetYearId }], 'a stale activation handed the flag over');
    await owner.query('UPDATE "Users" SET "studentGroupId" = $2 WHERE id = $1', [p2.id, b8a]);
    const fresh = await rollover.previewActivation(yearC, rullAdmin, today);
    assert.deepEqual(
      (await rollover.executeActivation(yearC, { planHash: fresh.planHash }, rullAdmin, today)).moved,
      2,
    );

    // A, two links back from where the pupils are, with B empty: superseded.
    await assert.rejects(rullYears.update(rull.sourceYearId, { isActive: true }, rullAdmin), refusedWith('YEAR_IS_SUPERSEDED'));
    const back = await rollover.previewActivation(rull.sourceYearId, rullAdmin, today);
    assert.deepEqual(
      back.problems.map((problem) => [problem.code, problem.params['successor']]),
      [['YEAR_IS_SUPERSEDED', third.name]],
    );
  });

  await check('(x3) an active year with a straggler in last year\'s class names it instead of calling itself not activated, and its own activation moves them', async () => {
    const pupil = async (name: string) =>
      (
        await owner.query<{ id: string; group: string | null }>(
          `SELECT u.id, g.name AS "group" FROM "Users" u LEFT JOIN "StudentGroups" g ON g.id = u."studentGroupId"
            WHERE u.email = $1`,
          [`${MARKER}-${name}@example.invalid`],
        )
      ).rows[0];
    const refusedWith = (code: string) => (error: unknown) => {
      assert.ok(error instanceof ConflictException, summarise(error));
      assert.equal((error.getResponse() as { code?: string }).code, code, summarise(error));
      return true;
    };
    const today = { today: '2095-06-12' };
    assert.ok(thirdYearId, '(x2) did not roll the third year');
    // p4 comes back: a straggler in A's 7A while C is active. The rollover of
    // C names that, the activation of the active C moves them, and then C rolls.
    const p4 = await pupil('rull-p4');
    await owner.query('UPDATE "Users" SET "isActive" = true WHERE id = $1', [p4.id]);
    const fourth = { name: `${MARKER} rull fyra`, startDate: '2096-08-13', endDate: '2097-06-09', graduatingGradeLevel: 9 };
    await assert.rejects(rollover.previewRollover(thirdYearId, fourth, rullAdmin), (error: unknown) => {
      refusedWith('ROLLOVER_SOURCE_HAS_STRAGGLERS')(error);
      assert.deepEqual(((error as ConflictException).getResponse() as { params?: unknown }).params, { year: `${MARKER} rull tre`, pupils: 1 });
      return true;
    });
    const stragglers = await rollover.previewActivation(thirdYearId, rullAdmin, today);
    assert.deepEqual(
      stragglers.moves.map((move) => [move.fromGroupName, move.toGroupName, move.studentIds]),
      [[`${MARKER} 7A`, `${MARKER} 9A`, [p4.id]]],
    );
    await rollover.executeActivation(thirdYearId, { planHash: stragglers.planHash }, rullAdmin, today);
    assert.equal((await pupil('rull-p4')).group, `${MARKER} 9A`);
    assert.equal((await rollover.previewRollover(thirdYearId, fourth, rullAdmin)).blocking, false);
  });

  /*
   * TJÄNSTER OCH UPPDRAG FÖLJER MED (staffing Fas 5), through the real
   * adapter, in a school of their own: (å) the rollover with the option, (ä)
   * the carry into a year rolled without it. The school has three teachers
   * with posts in the source year (the third deactivated after their rows
   * were written), a fourth with none, and two classes: 7A, which continues,
   * and 9A, which graduates.
   */
  const tj = await givenStaffingSchool(owner);
  const tjAdmin: AuthenticatedUser = { authId: tj.adminAuthId, userId: tj.adminId, schoolId: tj.schoolId, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL' };
  const tjTeacher = (who: { id: string; authId: string }): AuthenticatedUser => ({
    authId: who.authId,
    userId: who.id,
    schoolId: tj.schoolId,
    role: Role.TEACHER,
  });
  const tjYears = new AcademicYearsService(api);
  const tjOptions = { name: `${MARKER} tj mål`, startDate: '2094-08-16', endDate: '2095-06-11', graduatingGradeLevel: 9 };
  const schoolConstraints = async () =>
    (await owner.query<{ n: number }>('SELECT count(*)::int AS n FROM "AvailabilityConstraints" WHERE "schoolId" = $1', [tj.schoolId])).rows[0].n;
  const staffingOf = async (yearId: string) => ({
    employments: (
      await owner.query<Record<string, unknown>>(
        `SELECT "userId", "employmentPercent"::text AS percent, "reductionPercent"::text AS reduction, "contractKind"::text AS kind,
                "teachingTargetMinutesPerWeek" AS target, signature, note
           FROM "TeacherEmployments" WHERE "academicYearId" = $1 ORDER BY "userId"`,
        [yearId],
      )
    ).rows,
    duties: (
      await owner.query<Record<string, unknown>>(
        `SELECT d."userId", d.kind::text AS kind, d.label, d."minutesPerWeek" AS minutes, d."countsAsTeaching" AS counts,
                d.note, g.name AS "group", c.id AS "slotId", c."resourceType"::text AS "slotKind", c.type::text AS "slotType",
                c."userId" AS "slotUser", c."dayOfWeek" AS day, c."startTime"::text AS start, c."endTime"::text AS "end",
                c.reason, c."roomId" AS room, c."studentGroupId" AS "slotGroup", c.date
           FROM "TeacherDuties" d
           LEFT JOIN "StudentGroups" g ON g.id = d."studentGroupId"
           LEFT JOIN "TeacherDutySlots" s ON s."teacherDutyId" = d.id
           LEFT JOIN "AvailabilityConstraints" c ON c.id = s."availabilityConstraintId"
          WHERE d."academicYearId" = $1 ORDER BY d.kind, d.label`,
        [yearId],
      )
    ).rows,
  });
  /** The TEACHER rows the engine is handed for a year, at one weekday and start. */
  const enginesTeacherSlots = async (yearId: string, day: number, start: string) =>
    api.withRls(tjAdmin, async (tx) => {
      const proxy = new OptimizationProxyService(
        api,
        { post: () => { throw new Error('the engine was called'); } } as never,
        { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 1 }) } as never,
      );
      const basis = await rostersOfYear(tx, tjAdmin, yearId);
      const payload = await (
        proxy as unknown as {
          fetchAndAnonymize: (...args: unknown[]) => Promise<{ constraints: { resourceKind: string; dayOfWeek: number | null; startTime: string }[] }>;
        }
      ).fetchAndAnonymize(tx, yearId, tj.schoolId, basis);
      return payload.constraints.filter((c) => c.resourceKind === 'TEACHER' && c.dayOfWeek === day && c.startTime.startsWith(start)).length;
    });
  const tjRefusedWith = (code: string) => (error: unknown) => {
    assert.ok(error instanceof ConflictException, summarise(error));
    assert.equal((error.getResponse() as { code?: string }).code, code, summarise(error));
    return true;
  };

  await check('(å) a läsårsrullning with tjänster carries posts, uppdrag and NEW slots through the real adapter, in one transaction, and leaves the source untouched', async () => {
    const rollover = new YearRolloverService(api);
    const before = await sourceChecksum(owner, tj.sourceYearId);
    const sourceSlots = (await staffingOf(tj.sourceYearId)).duties.map((duty) => duty.slotId).filter((id) => id !== null);
    assert.equal(sourceSlots.length, 2, 'the fixture lost a slot');
    const constraintsBefore = await schoolConstraints();
    const leftBehind = async () =>
      (
        await owner.query<{ n: number }>(
          `SELECT ((SELECT count(*) FROM "AcademicYears" WHERE "schoolId" = $1 AND name = $2)
                 + (SELECT count(*) FROM "TeacherEmployments" WHERE "schoolId" = $1 AND "academicYearId" <> $3)
                 + (SELECT count(*) FROM "TeacherDuties" WHERE "schoolId" = $1 AND "academicYearId" <> $3))::int AS n`,
          [tj.schoolId, tjOptions.name, tj.sourceYearId],
        )
      ).rows[0].n + ((await schoolConstraints()) - constraintsBefore);

    // Without the option the preview is today's: no staffing, the old skip.
    const without = await rollover.previewRollover(tj.sourceYearId, tjOptions, tjAdmin);
    assert.equal(without.staffing, null);
    assert.ok(without.problems.some((problem) => problem.code === 'DUTY_SLOTS_NOT_CARRIED'));

    const preview = await rollover.previewRollover(tj.sourceYearId, { ...tjOptions, carryStaffing: true }, tjAdmin);
    assert.equal(preview.blocking, false, JSON.stringify(preview.problems));
    assert.notEqual(preview.planHash, without.planHash, 'the option did not reach the hash');
    const staffing = preview.staffing!;
    assert.equal(staffing.employments.carried, 2);
    assert.deepEqual(staffing.employments.notCarried, [{ userId: tj.t3.id, reason: 'INACTIVE' }]);
    assert.deepEqual(staffing.employments.withReduction, [tj.t1.id]);
    assert.deepEqual(staffing.employments.withTargetOverride, [tj.t2.id]);
    assert.equal(staffing.duties.carried, 2);
    assert.equal(staffing.duties.slots, 2);
    assert.equal(staffing.duties.followedGroup, 1);
    assert.deepEqual(
      staffing.duties.relabelled.map((row) => [row.from, row.to]),
      [[`Mentor ${MARKER} 7A`, `Mentor ${MARKER} 8A`]],
    );
    assert.deepEqual(
      staffing.duties.notCarried.map((row) => [row.userId, row.kind, row.reason]).sort(),
      [
        [tj.t2.id, 'MENTORSKAP', 'GROUP_LEAVES'],
        [tj.t3.id, 'ANNAT', 'TEACHER_NOT_CARRIED'],
      ].sort(),
    );
    const codes = preview.problems.map((problem) => problem.code);
    for (const code of ['STAFFING_MENTORSKAP_NOT_CARRIED', 'STAFFING_TEACHERS_NOT_CARRIED', 'STAFFING_PER_YEAR_TERMS_CARRIED']) {
      assert.ok(codes.includes(code as never), `${code} missing from ${JSON.stringify(codes)}`);
    }
    assert.ok(!codes.includes('DUTY_SLOTS_NOT_CARRIED'), 'the old skip warning stayed with the option on');
    const execute = { ...tjOptions, carryStaffing: true, planHash: preview.planHash };

    // A hash from the preview without tjänster does not execute with them.
    await assert.rejects(
      rollover.executeRollover(tj.sourceYearId, { ...execute, planHash: without.planHash }, tjAdmin),
      tjRefusedWith('ROLLOVER_PREVIEW_STALE'),
    );
    assert.equal(await leftBehind(), 0, 'a stale rollover left rows behind');

    // Atomicity: the uppdrag step fails after the year, the groups, the posts
    // and the slots were inserted, and all of it is gone.
    await owner.query(`
      CREATE FUNCTION public.probe_tj_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'probe: the duties step refuses'; END $$`);
    await owner.query(
      `CREATE TRIGGER probe_tj_refuse BEFORE INSERT ON "TeacherDuties"
         FOR EACH ROW WHEN (NEW."schoolId" = '${tj.schoolId}'::uuid) EXECUTE FUNCTION public.probe_tj_refuse()`,
    );
    try {
      await assert.rejects(rollover.executeRollover(tj.sourceYearId, execute, tjAdmin), /refuses/);
    } finally {
      await dropStaffingTriggers(owner);
    }
    assert.equal(await leftBehind(), 0, 'a rollover that failed in its uppdrag step left rows behind');

    // The Fas 2 guard, met by the carry: a time that is no longer the duty
    // teacher's own when its link lands (re-pointed after its insert) is
    // TD409 from TeacherDutySlots_are_the_teachers, a 409, and the whole
    // rollover goes.
    await owner.query(`
      CREATE FUNCTION public.probe_tj_repoint() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN
        UPDATE "AvailabilityConstraints" SET "userId" = '${tj.t2.id}'::uuid WHERE id = NEW.id;
        RETURN NULL;
      END $$`);
    await owner.query(
      `CREATE TRIGGER probe_tj_repoint AFTER INSERT ON "AvailabilityConstraints"
         FOR EACH ROW WHEN (NEW."schoolId" = '${tj.schoolId}'::uuid AND NEW."userId" = '${tj.t1.id}'::uuid AND NEW.reason = 'Uppdrag')
         EXECUTE FUNCTION public.probe_tj_repoint()`,
    );
    try {
      await assert.rejects(rollover.executeRollover(tj.sourceYearId, execute, tjAdmin), tjRefusedWith('TEACHER_DUTY_BLOCK_MISMATCH'));
    } finally {
      await dropStaffingTriggers(owner);
    }
    assert.equal(await leftBehind(), 0, 'a rollover refused by TD409 left rows behind');

    const result = await rollover.executeRollover(tj.sourceYearId, execute, tjAdmin);
    tj.targetYearId = result.academicYear.id;
    assert.deepEqual(result.staffing, { employments: 2, duties: 2, dutySlots: 2 });
    assert.equal(result.counts.groups, 1);

    const target = await staffingOf(tj.targetYearId);
    const source = await staffingOf(tj.sourceYearId);
    // Staffing Fas 3: every carried post and uppdrag is a CREATE version of
    // the new year, written in the rollover's transaction by the admin who ran it.
    const carriedVersions = (
      await owner.query<{ entity: string; action: string; actorId: string | null }>(
        `SELECT entity::text AS entity, action::text AS action, "actorId" FROM "TeacherEmploymentLogs"
          WHERE "academicYearId" = $1 ORDER BY "userId", version`,
        [tj.targetYearId],
      )
    ).rows;
    assert.equal(carriedVersions.filter((v) => v.entity === 'EMPLOYMENT' && v.action === 'CREATE').length, 2, 'a carried post is no version');
    assert.equal(carriedVersions.filter((v) => v.entity === 'DUTY' && v.action === 'CREATE').length, 2, 'a carried uppdrag is no version');
    assert.ok(carriedVersions.every((v) => v.actorId === tjAdmin.userId), 'a carried version names another actor than the admin');
    assert.deepEqual(target.employments, [
      { userId: tj.t1.id, percent: '100.000', reduction: '10.000', kind: 'FERIE', target: null, signature: 'TJ1', note: 'probe tj ett' },
      { userId: tj.t2.id, percent: '80.000', reduction: '0.000', kind: 'SEMESTER', target: 900, signature: 'TJ2', note: null },
    ].sort((a, b) => (a.userId < b.userId ? -1 : 1)));
    const slotShape = { slotKind: 'TEACHER', slotType: 'UNAVAILABLE', slotUser: tj.t1.id, reason: 'Uppdrag', room: null, slotGroup: null, date: null };
    assert.deepEqual(
      target.duties.map(({ slotId: _slotId, ...duty }) => duty),
      [
        { userId: tj.t1.id, kind: 'MENTORSKAP', label: `Mentor ${MARKER} 8A`, minutes: 60, counts: false, note: null, group: `${MARKER} 8A`, ...slotShape, day: 2, start: '15:00:00', end: '15:30:00' },
        { userId: tj.t1.id, kind: 'RASTVAKT', label: 'Rastvakt', minutes: 30, counts: true, note: 'probe tj vakt', group: null, ...slotShape, day: 4, start: '12:00:00', end: '12:30:00' },
      ],
    );
    for (const duty of target.duties) {
      assert.ok(!sourceSlots.includes(duty.slotId as string), 'a carried uppdrag holds the source year’s slot');
    }
    assert.equal(source.duties.filter((duty) => duty.slotId !== null).length, 2, 'the source year lost a slot');
    assert.equal(await sourceChecksum(owner, tj.sourceYearId), before, 'the rollover changed the source year');

    // The engine: each year blocks the teacher with its own slot only.
    assert.equal(await enginesTeacherSlots(tj.sourceYearId, 2, '15:00'), 1, 'the source year’s payload has not exactly its own APT slot');
    assert.equal(await enginesTeacherSlots(tj.targetYearId, 2, '15:00'), 1, 'the new year’s payload has not exactly its carried slot');
    assert.equal(await enginesTeacherSlots(tj.targetYearId, 4, '12:00'), 1);

    // The year deleted as the gateway deletes it: its posts and uppdrag go,
    // and the carried slots with them; the source keeps its own.
    await tjYears.remove(tj.targetYearId, tjAdmin);
    const carriedSlots = target.duties.map((duty) => duty.slotId);
    assert.equal(
      (await owner.query('SELECT 1 FROM "AvailabilityConstraints" WHERE id = ANY($1::uuid[])', [carriedSlots])).rowCount,
      0,
      'a deleted year’s carried uppdrag left their slots behind',
    );
    assert.equal(await schoolConstraints(), constraintsBefore);
    assert.equal(await sourceChecksum(owner, tj.sourceYearId), before, 'deleting the new year changed the source year');
    assert.equal(
      (await owner.query('SELECT 1 FROM "TeacherEmploymentLogs" WHERE "academicYearId" = $1', [tj.targetYearId])).rowCount,
      0,
      'a deleted year left its tjänsters history behind',
    );
    tj.targetYearId = '';
  });

  await check('(ä) a year rolled without tjänster gets them once, through the real adapter: a post written first makes it stale, a carry locked first is updated after, a signature taken meanwhile is a 409', async () => {
    const rollover = new YearRolloverService(api);
    const plain = await rollover.previewRollover(tj.sourceYearId, tjOptions, tjAdmin);
    const yearId = (await rollover.executeRollover(tj.sourceYearId, { ...tjOptions, planHash: plain.planHash }, tjAdmin)).academicYear.id;
    tj.targetYearId = yearId;
    const before = await sourceChecksum(owner, tj.sourceYearId);
    const constraintsBefore = await schoolConstraints();
    assert.deepEqual(await staffingOf(yearId), { employments: [], duties: [] }, 'a rollover without the option carried tjänster');

    const carry = new StaffingRolloverService(api);
    const other = open(withConnectionLimit(appUrl, 1));
    await other.onModuleInit();
    const rivalCarry = new StaffingRolloverService(other);
    const clearTarget = async () => {
      await owner.query('DELETE FROM "TeacherDuties" WHERE "academicYearId" = $1', [yearId]);
      await owner.query('DELETE FROM "TeacherEmployments" WHERE "academicYearId" = $1', [yearId]);
      assert.equal(await schoolConstraints(), constraintsBefore, 'clearing the target left carried slots');
    };
    /** Polls until some backend waits on `pid`; returns the waiting backend's pid. */
    const waiterOn = async (pid: number, what: string): Promise<number> => {
      for (let tries = 0; ; tries++) {
        const { rows } = await owner.query<{ pid: number }>(
          'SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid)) LIMIT 1',
          [pid],
        );
        if (rows[0]) return rows[0].pid;
        if (tries > 500) throw new Error(`${what} never waited`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };

    // The preview: the same carry the rollover would have made.
    const preview = await carry.preview(yearId, tjAdmin);
    assert.deepEqual(preview.source, { id: tj.sourceYearId, name: `${MARKER} tj källa` });
    assert.equal(preview.employments.carried, 2);
    assert.equal(preview.duties.carried, 2);
    assert.equal(preview.duties.slots, 2);
    assert.deepEqual(preview.duties.relabelled.map((row) => row.to), [`Mentor ${MARKER} 8A`]);

    // (a) A post written first, under the person's lock: the carry waits on
    // that lock, then plans again, finds the post, and is stale with nothing written.
    const touched = deferred<number>();
    const release = deferred<void>();
    const holder = api.withRls(tjAdmin, async (tx) => {
      await lockStaffRow(tx, tj.t1.id, 'tjänst');
      await tx.teacherEmployment.create({ data: { schoolId: tj.schoolId, userId: tj.t1.id, academicYearId: yearId, employmentPercent: 60 } });
      const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      touched.resolve(pid);
      await release.promise;
    });
    const holderSettled = holder.then(() => null, (error: unknown) => error);
    const holderPid = await Promise.race([
      touched.promise,
      holderSettled.then((error) => {
        throw error ?? new Error('the holder committed before it parked');
      }),
    ]);
    const staleSettled = rivalCarry.execute(yearId, preview.planHash, tjAdmin).then(() => null, (error: unknown) => error);
    await waiterOn(holderPid, 'the carry, on the post writer’s lock of the teacher,');
    release.resolve();
    const [holderError, staleError] = await Promise.all([holderSettled, staleSettled]);
    assert.equal(holderError, null, `the holder failed: ${summarise(holderError)}`);
    tjRefusedWith('STAFFING_ROLLOVER_PREVIEW_STALE')(staleError);
    const afterA = await staffingOf(yearId);
    assert.deepEqual(afterA.employments.map((row) => [row.userId, row.percent]), [[tj.t1.id, '60.000']]);
    assert.deepEqual(afterA.duties, [], 'a stale carry wrote uppdrag');
    assert.equal(await schoolConstraints(), constraintsBefore, 'a stale carry wrote slots');
    await clearTarget();

    // (b) The carry locks first, held at its uppdrag lock by a table lock
    // of the owner's; the real upsert of the same teacher waits on the carry's
    // lock of the person, and after the carry commits it updates the carried
    // post by its own key: no P2002, and the stored row is the upsert's.
    const fresh = await carry.preview(yearId, tjAdmin);
    const blocker = new Client({ connectionString: ownerUrl });
    await blocker.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('LOCK TABLE "TeacherDuties" IN EXCLUSIVE MODE');
      const [{ pid: blockerPid }] = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows;
      const carried = carry.execute(yearId, fresh.planHash, tjAdmin).then(
        (value) => ({ value, error: null as unknown }),
        (error: unknown) => ({ value: null, error }),
      );
      const carryPid = await waiterOn(blockerPid, 'the carry, on the owner’s lock of TeacherDuties,');
      const upserted = new TeacherEmploymentsService(other)
        .upsert(tj.t1.id, yearId, { employmentPercent: 60, note: 'probe tj upsert' }, tjAdmin)
        .then(() => null, (error: unknown) => error);
      await waiterOn(carryPid, 'the upsert, on the carry’s lock of the teacher,');
      await blocker.query('COMMIT');
      const carriedResult = await carried;
      assert.equal(carriedResult.error, null, `the carry failed: ${summarise(carriedResult.error)}`);
      assert.deepEqual(carriedResult.value?.counts, { employments: 2, duties: 2, dutySlots: 2 });
      assert.equal(await upserted, null, 'the upsert after the carry failed');
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      await blocker.end();
    }
    const afterB = await staffingOf(yearId);
    const t1Post = afterB.employments.find((row) => row.userId === tj.t1.id);
    assert.deepEqual(
      t1Post && { percent: t1Post.percent, reduction: t1Post.reduction, signature: t1Post.signature, note: t1Post.note },
      { percent: '60.000', reduction: '0.000', signature: null, note: 'probe tj upsert' },
    );
    assert.equal(afterB.employments.length, 2);
    assert.equal(afterB.duties.length, 2);

    // Twice is once: everybody is set up, the second run writes nothing.
    const again = await carry.preview(yearId, tjAdmin);
    assert.equal(again.employments.carried, 0);
    assert.equal(again.duties.carried, 0);
    assert.deepEqual(
      again.employments.notCarried.map((row) => [row.userId, row.reason]).sort(),
      [
        [tj.t1.id, 'ALREADY_PRESENT'],
        [tj.t2.id, 'ALREADY_PRESENT'],
        [tj.t3.id, 'INACTIVE'],
      ].sort(),
    );
    assert.deepEqual(
      (await carry.execute(yearId, again.planHash, tjAdmin)).counts,
      { employments: 0, duties: 0, dutySlots: 0 },
    );
    assert.equal((await staffingOf(yearId)).duties.length, 2, 'a second carry wrote uppdrag');

    // HR stays HR: each teacher reads their own carried rows and nothing of a
    // colleague's, and the load report cuts to their own row.
    for (const [who, duties] of [[tj.t1, 2], [tj.t2, 0]] as const) {
      const principal = tjTeacher(who);
      const seen = await api.withRls(principal, async (tx) => ({
        employments: await tx.teacherEmployment.findMany({ where: { academicYearId: yearId }, select: { userId: true } }),
        duties: await tx.teacherDuty.findMany({ where: { academicYearId: yearId }, select: { userId: true } }),
      }));
      assert.deepEqual(seen.employments.map((row) => row.userId), [who.id]);
      assert.deepEqual(seen.duties.map((row) => row.userId), Array(duties).fill(who.id));
      const load = await new StaffingLoadService(api).load(yearId, 'planned', principal);
      assert.deepEqual(load.teachers.map((row) => row.userId), [who.id]);
      // Undervisningsuppdragets omfattning (20270301090000) is read through the API's own role and the school principal's
      // arm (app.current_school_id()), as a teacher, in the report's transaction: the lydelse and its bands come back as
      // rows of two tables, the year's first day picks one or none, and the block is cut to the teacher's own row.
      assert.ok(load.scope, 'the load report carries the ordinance\'s omfattning');
      assert.ok(load.scope.teachers.every((row) => row.userId === who.id), 'a teacher reads their own omfattning and nobody else\'s');
      // The year starts in 2094, long after the ordinance is in force, so the lydelse must COME BACK: a null here is the arm
      // letting no row through (zero rows are no error), and the block would say "not in force" in a school the ordinance reaches.
      assert.equal(load.scope.version?.code, 'SFS2026:1487', 'the lydelse did not come back to a teacher through app.current_school_id()');
      // A year from 2028-07-01 that states no numbering is TIOARIG (the AcademicYears trigger), which the version has no band for;
      // so the verdict path is not asked here, and the bands are read below, as the teacher and as the administrator.
      assert.equal(load.scope.yearReason, 'NUMBERING_NOT_COVERED');
      for (const reader of [principal, tjAdmin]) {
        const lydelser = await api.withRls(reader, (tx) => readScopeVersions(tx, load.year.startDate));
        assert.deepEqual(lydelser.map((one) => one.code), ['SFS2026:1487'], `${reader.role} read the lydelser`);
        assert.deepEqual(
          lydelser[0]!.bands.map((band) => [band.schoolForm, band.gradeNumbering, band.gradeFrom, band.gradeTo, band.teachingHoursLow, band.teachingHoursHigh, band.planningFloorPercent]),
          [['GRUNDSKOLA', 'NIOARIG', 1, 6, 550, 650, 100], ['GRUNDSKOLA', 'NIOARIG', 7, 9, 500, 600, 110]],
          `${reader.role} read the bands of the lydelse (the second table's own arm)`,
        );
      }
    }

    // Rektorns bedömning (20270306090000) through the real adapter, in a nine-year läsår the ordinance reaches (one of its own: a year from 2028-07-01 is tioårig, which has no bands):
    // the upsert (INSERT ... ON CONFLICT) with its BEFORE trigger, the day as a @db.Date, the enum cast, and who decided from the
    // session and never from the call. A teacher reads their own assessment through the report (the own-row arm, TO app_authenticated)
    // and no colleague's, and no teacher writes one.
    {
      const ownerClient = new Client({ connectionString: ownerUrl });
      await ownerClient.connect();
      let niYear: string;
      try {
        niYear = (
          await ownerClient.query<{ id: string }>(
            `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
             VALUES ($1, $2, '2027-08-16', '2028-06-09', false, 'NIOARIG', now()) RETURNING id`,
            [tj.schoolId, `${MARKER} tj bedömning`],
          )
        ).rows[0]!.id;
      } finally {
        await ownerClient.end();
      }
      // A teacher with a post has a row in the report even with no teaching, and that row carries the assessment.
      const posts = new TeacherEmploymentsService(api);
      await posts.upsert(tj.t1.id, niYear, { employmentPercent: 100 }, tjAdmin);
      await posts.upsert(tj.t2.id, niYear, { employmentPercent: 80 }, tjAdmin);
      const assessments = new ScopeAssessmentsService(api);
      const written = await assessments.upsert(
        tj.t1.id,
        niYear,
        { teachingLevelHours: 560, exceptionKind: 'OWN_INITIATIVE', ownInitiativeOn: '2026-10-14', note: 'probe bedömning' },
        tjAdmin,
      );
      assert.deepEqual(
        [written.teachingLevelHours, written.exceptionKind, written.ownInitiativeOn, written.decidedById],
        [560, 'OWN_INITIATIVE', '2026-10-14', tjAdmin.userId],
        'the row goes through the adapter as it was written, with the one who wrote it from the session',
      );
      const rewritten = await assessments.upsert(tj.t1.id, niYear, { teachingLevelHours: 540 }, tjAdmin);
      assert.deepEqual([rewritten.teachingLevelHours, rewritten.exceptionKind, rewritten.ownInitiativeOn], [540, null, null], 'a second PUT replaces the row');
      await assessments.upsert(tj.t1.id, niYear, { exceptionKind: 'OWN_INITIATIVE', ownInitiativeOn: '2026-10-14', note: 'probe bedömning' }, tjAdmin);
      const reportOf = async (who: { id: string; authId: string }) =>
        (await new StaffingLoadService(api).load(niYear, 'planned', tjTeacher(who))).scope?.teachers ?? [];
      const own = (await reportOf(tj.t1)).find((row) => row.userId === tj.t1.id);
      assert.deepEqual(
        own?.assessment && [own.assessment.levelHours, own.assessment.exceptionKind, own.assessment.ownInitiativeOn, own.assessment.note],
        [null, 'OWN_INITIATIVE', '2026-10-14', 'probe bedömning'],
        'a teacher reads their own assessment through the report',
      );
      assert.ok((await reportOf(tj.t2)).every((row) => row.assessment === undefined), 'a teacher reads no colleague\'s assessment');
      await assert.rejects(
        assessments.upsert(tj.t1.id, niYear, { teachingLevelHours: 500 }, tjTeacher(tj.t1)),
        'no teacher writes an assessment',
      );
      assert.deepEqual((await assessments.list(niYear, tjAdmin)).map((row) => row.userId), [tj.t1.id]);
      // The day of an own initiative lies in the läsår or at most a year before it (2026-08-16 to 2028-06-09 here): the bounds come from
      // the läsår row read FOR SHARE, as a raw read through the adapter (the numbering is an enum), and 2093 is outside it. The day
      // 2026-10-14 is one that has passed in every run from the day this was written (an initiative is registered after it was taken),
      // and one the window holds in every run too, since it is the window's own start that is a year before the läsår's.
      await assert.rejects(
        assessments.upsert(tj.t1.id, niYear, { exceptionKind: 'OWN_INITIATIVE', ownInitiativeOn: '2093-05-02' }, tjAdmin),
        (error) => error instanceof BadRequestException && error.message.includes('från 2026-08-16 till och med 2028-06-09'),
        'a day outside the läsår is refused with the bounds in the sentence',
      );
      assert.equal(
        (await assessments.list(niYear, tjAdmin)).find((row) => row.userId === tj.t1.id)?.ownInitiativeOn,
        '2026-10-14',
        'a refused write left the row as it was',
      );
      // A year that is not the school's is a 404 in the list, as it is in the write, and not an empty list.
      await assert.rejects(
        assessments.list('00000000-0000-4000-8000-0000000000ff', tjAdmin),
        (error) => error instanceof NotFoundException,
        'the list of a year that is not the school\'s is a 404',
      );
      await assessments.remove(tj.t1.id, niYear, tjAdmin);
      assert.deepEqual(await assessments.list(niYear, tjAdmin), [], 'the assessment is gone');
    }
    await clearTarget();

    // (c) A signature taken in the target by a teacher outside the carried
    // set, after the carry read and before it inserted: the insert meets the
    // uncommitted row on the per-year signature key, waits, and once that
    // commits gets a P2002, which is the stale 409 with nothing written.
    const third = await carry.preview(yearId, tjAdmin);
    const blocker2 = new Client({ connectionString: ownerUrl });
    await blocker2.connect();
    try {
      await blocker2.query('BEGIN');
      await blocker2.query(
        `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", signature, "updatedAt")
         VALUES ($1, $2, $3, 100, 'TJ1', now())`,
        [tj.schoolId, tj.t4.id, yearId],
      );
      const [{ pid: blockerPid }] = (await blocker2.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows;
      const taken = carry.execute(yearId, third.planHash, tjAdmin).then(() => null, (error: unknown) => error);
      await waiterOn(blockerPid, 'the carry, on the signature the other insert holds,');
      await blocker2.query('COMMIT');
      tjRefusedWith('STAFFING_ROLLOVER_PREVIEW_STALE')(await taken);
    } finally {
      await blocker2.query('ROLLBACK').catch(() => undefined);
      await blocker2.end();
    }
    const afterC = await staffingOf(yearId);
    assert.deepEqual(afterC.employments.map((row) => [row.userId, row.signature]), [[tj.t4.id, 'TJ1']]);
    assert.deepEqual(afterC.duties, [], 'a carry refused on a signature wrote uppdrag');
    assert.equal(await schoolConstraints(), constraintsBefore, 'a carry refused on a signature wrote slots');

    // The re-preview shows the signature taken, and carries the post without it.
    const dropped = await carry.preview(yearId, tjAdmin);
    assert.deepEqual(dropped.employments.signaturesDropped, [{ userId: tj.t1.id, signature: 'TJ1' }]);
    assert.ok(dropped.problems.some((problem) => problem.code === 'STAFFING_SIGNATURE_TAKEN'));
    assert.deepEqual((await carry.execute(yearId, dropped.planHash, tjAdmin)).counts, { employments: 2, duties: 2, dutySlots: 2 });
    assert.equal(await sourceChecksum(owner, tj.sourceYearId), before, 'the carry changed the source year');
    // Staffing Fas 3: the staffing-rollover endpoint's writes are versions by the admin.
    const endpointVersions = (
      await owner.query<{ actorId: string | null }>(
        `SELECT "actorId" FROM "TeacherEmploymentLogs" WHERE "academicYearId" = $1 AND action = 'CREATE'`,
        [yearId],
      )
    ).rows;
    // The probe's own owner-written rows (the signature taken meanwhile) carry no actor.
    const byAdmin = endpointVersions.filter((v) => v.actorId === tjAdmin.userId).length;
    assert.ok(byAdmin >= 4, `the carry wrote ${byAdmin} version(s) by the admin, expected its posts and uppdrag`);
    assert.ok(endpointVersions.every((v) => v.actorId === tjAdmin.userId || v.actorId === null), 'a version names an actor nobody was');
  });

  await check('(y) the SS12000 sync keeps a pupil whose roster still names last year\'s class, under the service principal', async () => {
    // After (x2)/(x3): C is active, rolled from B; p1 is in C's 9A, the
    // promoted B-8A. A register that has not rolled yet still sends "8A".
    const sync = new Ss12000Service(api);
    const home = async () =>
      (
        await owner.query<{ group: string | null }>(
          `SELECT g.name AS "group" FROM "Users" u LEFT JOIN "StudentGroups" g ON g.id = u."studentGroupId" WHERE u.email = $1`,
          [`${MARKER}-rull-p1@example.invalid`],
        )
      ).rows[0].group;
    assert.equal(await home(), `${MARKER} 9A`);
    const stale = await sync.importPersons(rull.schoolId, [
      { email: `${MARKER}-rull-p1@example.invalid`, groupDisplayName: `${MARKER} 8A` },
    ]);
    assert.deepEqual(stale, { updated: 1, groupsCreated: 0, guardianLinks: 0, classesKept: 1, needsProvisioning: [] });
    assert.equal(await home(), `${MARKER} 9A`, 'the sync moved a pupil back into last year\'s name');
    // The pupil's own class name is a plain match, and moves nothing either.
    const same = await sync.importPersons(rull.schoolId, [
      { email: `${MARKER}-rull-p1@example.invalid`, groupDisplayName: `${MARKER} 9A` },
    ]);
    assert.equal(same.classesKept, 0);
    assert.equal(await home(), `${MARKER} 9A`);
  });

  // ---- (u5) en elev minns sina klasser: every path that changes a pupil's
  // class writes its history in the same transaction, through the real
  // services and the real adapter, in a school of its own (the activation
  // moves pupils and hands the active flag over).
  {
    const eh = await givenEnrolmentSchool(owner);
    const ehAdmin: AuthenticatedUser = { authId: eh.adminAuthId, userId: eh.adminId, schoolId: eh.schoolId, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL' };
    const segmentsOf = async (email: string) =>
      (
        await owner.query<{ group: string | null; grade: number | null; from: string; to: string | null; source: string; year: string }>(
          `SELECT g.name AS "group", e."gradeLevel" AS grade, e."validFrom"::text AS "from", e."validTo"::text AS "to",
                  e.source::text AS source, y.name AS year
             FROM "StudentEnrollments" e JOIN "Users" u ON u.id = e."studentId"
             JOIN "AcademicYears" y ON y.id = e."academicYearId"
             LEFT JOIN "StudentGroups" g ON g.id = e."studentGroupId"
            WHERE u.email = $1 ORDER BY e."validFrom", e."createdAt"`,
          [`${MARKER}-eh-${email}@example.invalid`],
        )
      ).rows.map((row) => [row.year.replace(`${MARKER} eh `, ''), row.group?.replace(`${MARKER} eh `, '') ?? null, row.grade, row.from, row.to, row.source]);
    const today = eh.today;
    try {
      await check('(u5) en elevs klasshistorik: every writer of a pupil’s class records it in its own transaction — users, CSV, SS12000, the activation, a class deleted, a year deleted — and nobody else writes it', async () => {
        const users = new UsersService(api, { isConfigured: false } as unknown as SupabaseAdminService);
        const rollover = new YearRolloverService(api);
        const years = new AcademicYearsService(api);
        const groups = new StudentGroupsService(api);
        const sinceStart = eh.currentStart;

        // 9: the rollover writes no history.
        const before = (await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM "StudentEnrollments" WHERE "schoolId" = $1`, [eh.schoolId])).rows[0].n;
        const rolled = await rollover.previewRollover(eh.prevYearId, eh.rolloverOptions, ehAdmin);
        assert.ok(!rolled.problems.some((problem) => problem.code === 'ROLLOVER_2028_RENUMBERING'));
        const target = await rollover.executeRollover(eh.prevYearId, { ...eh.rolloverOptions, planHash: rolled.planHash }, ehAdmin);
        const after = (await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM "StudentEnrollments" WHERE "schoolId" = $1`, [eh.schoolId])).rows[0].n;
        assert.equal(after, before, 'the rollover wrote class history');
        const curYear = target.academicYear.id;
        await groups.create({ academicYearId: curYear, name: `${MARKER} eh 8B`, gradeLevel: 8 }, ehAdmin);
        const cls = async (name: string) =>
          (await owner.query<{ id: string }>(`SELECT id FROM "StudentGroups" WHERE "academicYearId" = $1 AND name = $2`, [curYear, `${MARKER} eh ${name}`])).rows[0].id;

        // 5: a FIRST activation, run after the new year began, records the
        // moved pupils from the year's first day; the graduate's open segment
        // closes; the pupil inactive at the activation is left where they are.
        const preview = await rollover.previewActivation(curYear, ehAdmin);
        await rollover.executeActivation(curYear, { planHash: preview.planHash }, ehAdmin);
        assert.deepEqual(await segmentsOf('p1'), [['i år', '8A', 8, sinceStart, null, 'RECORDED']]);
        assert.deepEqual(await segmentsOf('p2'), [['i år', '8A', 8, sinceStart, null, 'RECORDED']]);
        assert.deepEqual(await segmentsOf('p3'), [], 'the graduate kept a segment');
        assert.deepEqual(await segmentsOf('p4'), [], 'an inactive pupil got a segment');
        // The straggler: p4 comes back, still in last year's 7A, and the
        // ACTIVE year's activation moves them — recorded from today, no hint.
        // Börja igen asks for a class of a year that is open to them (users/placement.ts), so the straggler is made past the API.
        await assert.rejects(users.update(eh.p4, { isActive: true }, ehAdmin), BadRequestException);
        await owner.query(`UPDATE "Users" SET "isActive" = true, "deactivatedAt" = NULL WHERE id = $1`, [eh.p4]);
        assert.deepEqual(await segmentsOf('p4'), [['förra', '7A', 7, eh.prevEnd1, null, 'RECORDED']]);
        const straggler = await rollover.previewActivation(curYear, ehAdmin);
        await rollover.executeActivation(curYear, { planHash: straggler.planHash }, ehAdmin);
        assert.deepEqual(await segmentsOf('p4'), [['i år', '8A', 8, today, null, 'RECORDED']]);

        // 1 and 2: POST /users with a class, then PATCHes.
        const p5 = await users.create(
          { role: 'STUDENT', firstName: 'Probe', lastName: 'EH', email: `${MARKER}-eh-p5@example.invalid`, studentGroupId: await cls('8A') } as never,
          ehAdmin,
        );
        assert.deepEqual(await segmentsOf('p5'), [['i år', '8A', 8, today, null, 'RECORDED']]);
        await users.update(p5.id, { studentGroupId: await cls('8B') }, ehAdmin); // a same-day correction
        assert.deepEqual(await segmentsOf('p5'), [['i år', '8B', 8, today, null, 'RECORDED']]);
        // A move of a pupil who sat in 8A since the year began closes and opens at today.
        await users.update(eh.p1, { studentGroupId: await cls('8B') }, ehAdmin);
        assert.deepEqual(await segmentsOf('p1'), [
          ['i år', '8A', 8, sinceStart, today, 'RECORDED'],
          ['i år', '8B', 8, today, null, 'RECORDED'],
        ]);
        await users.update(eh.p1, { studentGroupId: await cls('8A') }, ehAdmin); // back, the same day
        assert.deepEqual(await segmentsOf('p1'), [['i år', '8A', 8, sinceStart, null, 'RECORDED']]);
        // Deactivation closes; reactivation re-opens (the same day: one segment again).
        await users.update(eh.p2, { isActive: false }, ehAdmin);
        assert.deepEqual(await segmentsOf('p2'), [['i år', '8A', 8, sinceStart, today, 'RECORDED']]);
        await users.update(eh.p2, { isActive: true }, ehAdmin);
        assert.deepEqual(await segmentsOf('p2'), [['i år', '8A', 8, sinceStart, null, 'RECORDED']]);
        // Another school's class is no class of this school: 400, nothing
        // written — the same answer as a class id that exists nowhere, for an
        // active pupil and for one being deactivated in the same write.
        const refusals: string[] = [];
        for (const data of [
          { studentGroupId: eh.foreignGroupId },
          { studentGroupId: randomUUID() },
          { studentGroupId: eh.foreignGroupId, isActive: false },
        ]) {
          await assert.rejects(users.update(eh.p2, data as never, ehAdmin), (error: unknown) => {
            assert.ok(error instanceof BadRequestException, summarise(error));
            refusals.push(error.message);
            return true;
          });
        }
        assert.deepEqual(refusals, Array(3).fill('studentGroupId: klassen finns inte i skolan.'));
        assert.deepEqual(await segmentsOf('p2'), [['i år', '8A', 8, sinceStart, null, 'RECORDED']]);

        // 8: a move whose transaction rolls back leaves no history.
        await assert.rejects(
          api.withRls(ehAdmin, async (tx) => {
            await tx.user.update({ where: { id: eh.p2 }, data: { studentGroupId: await cls('8B') } });
            throw new Error('probe: roll back');
          }),
          /roll back/,
        );
        assert.deepEqual(await segmentsOf('p2'), [['i år', '8A', 8, sinceStart, null, 'RECORDED']]);

        // 3: the CSV import (one row of a class the year has, one of none).
        const imports = new ImportService(api, users);
        const report = await imports.importStudents(
          {
            academicYearId: curYear,
            rows: [
              { firstName: 'Probe', lastName: 'EH', email: `${MARKER}-eh-csv@example.invalid`, className: `${MARKER} eh 8B` },
              { firstName: 'Probe', lastName: 'EH', email: `${MARKER}-eh-csv2@example.invalid`, className: 'Ingen sådan klass' },
            ],
          } as never,
          ehAdmin,
        );
        assert.equal(report.created, 1, JSON.stringify(report));
        assert.deepEqual(await segmentsOf('csv'), [['i år', '8B', 8, today, null, 'RECORDED']]);
        assert.deepEqual(await segmentsOf('csv2'), []);

        // 4: SS12000 under the service principal, into the active year's class by name.
        await owner.query(
          `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
           VALUES ($1, $2, 'Probe', 'EH', 'STUDENT', gen_random_uuid(), true, now())`,
          [eh.schoolId, `${MARKER}-eh-ss@example.invalid`],
        );
        const synced = await new Ss12000Service(api).importPersons(eh.schoolId, [
          { email: `${MARKER}-eh-ss@example.invalid`, groupDisplayName: `${MARKER} eh 8B` },
        ]);
        assert.equal(synced.updated, 1);
        assert.deepEqual(await segmentsOf('ss'), [['i år', '8B', 8, today, null, 'RECORDED']]);

        // The stage totals and the families' statement, on these rows: 8B's
        // matematik mapped to MA and planned 3 × 60.
        const stages = new TimplanStageService(api);
        const subject = (
          await owner.query<{ id: string }>(
            `INSERT INTO "Subjects" ("schoolId", name, code, "nationalCode", "updatedAt") VALUES ($1, $2, 'EHMA', 'MA', now()) RETURNING id`,
            [eh.schoolId, `${MARKER} eh matematik`],
          )
        ).rows[0].id;
        await owner.query(
          `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "lessonsPerWeek", "minutesPerLesson", "updatedAt")
           VALUES ($1, $2, $3, $4, 3, 60, now())`,
          [eh.schoolId, curYear, subject, await cls('8B')],
        );
        // 11: the statements sent do not grow with the pupils read — one class
        // or the whole school, the same reads per läsår. Since Läslogg fas 2
        // the class's drill-down, which lists its pupils, records them
        // (TEACHING_TIME) in one statement more, however many they are; the
        // school's overview names nobody and records nothing.
        const class8bId = await cls('8B');
        let drilled: string[] = [];
        const small = await statementsDuring(async () => {
          const answer = await stages.overview({ academicYearId: curYear, studentGroupId: class8bId }, ehAdmin);
          assert.ok(answer.pupils!.length >= 3, `8B holds ${answer.pupils!.length} pupils`);
          drilled = answer.pupils!.map((pupil) => pupil.pupilId);
        });
        const whole = await statementsDuring(() => stages.overview({ academicYearId: curYear }, ehAdmin));
        const logged = (sent: string[]) => sent.filter((statement) => statement.includes('app.personal_data_read('));
        assert.deepEqual([logged(small).length, logged(whole).length], [1, 0]);
        assert.equal(small.length - 1, whole.length, `one class sent ${small.length} statements, the school ${whole.length}`);
        const recorded = (
          await owner.query<{ ids: string[] }>(
            `SELECT ARRAY(SELECT x::text FROM unnest("subjectIds") x ORDER BY x) AS ids FROM "PersonalDataAccess"
              WHERE "schoolId" = $1 AND "actorId" = $2 AND kind = 'TEACHING_TIME'`,
            [eh.schoolId, eh.adminId],
          )
        ).rows.map((row) => row.ids);
        assert.deepEqual(recorded, [[...new Set(drilled)].sort()]);
        // 12: published under the admin, read under the pupil's own RLS and a guardian's.
        const published = await stages.publish({ academicYearId: curYear }, ehAdmin);
        assert.ok(published.rows > 0, JSON.stringify(published));
        const pupilUser = async (email: string) => {
          const row = (await owner.query<{ id: string; authId: string }>(`SELECT id, "authId" FROM "Users" WHERE email = $1`, [`${MARKER}-eh-${email}@example.invalid`])).rows[0];
          return { id: row.id, user: { authId: row.authId, userId: row.id, schoolId: eh.schoolId, role: Role.STUDENT } as AuthenticatedUser };
        };
        const csvPupil = await pupilUser('csv');
        const p5Pupil = await pupilUser('p5');
        const own = await stages.card({ studentId: p5Pupil.id }, csvPupil.user);
        assert.equal(own.statement?.studentId, csvPupil.id, 'a pupil read a classmate’s card');
        // Högstadiet, every cell bilaga 1 prints there (a cell nothing is planned
        // for is the clearest shortfall), and matematik with 8B's minutes.
        assert.deepEqual(own.statement!.stages.map((stage) => stage.stage), ['HOG']);
        const lines = own.statement!.stages[0]!.lines;
        assert.ok(lines.find((line) => line.subjectCode === 'MA')!.plannedHours > 0);
        assert.ok(lines.filter((line) => line.subjectCode !== 'MA').every((line) => line.plannedHours === 0));
        assert.equal(lines.find((line) => line.subjectCode === 'MA')!.nationalHours, 400);
        const guardian = (
          await owner.query<{ id: string; authId: string }>(
            `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
             VALUES ($1, $2, 'Probe', 'EH', 'GUARDIAN', gen_random_uuid(), true, now()) RETURNING id, "authId"`,
            [eh.schoolId, `${MARKER}-eh-guardian@example.invalid`],
          )
        ).rows[0];
        await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [eh.schoolId, guardian.id, p5Pupil.id]);
        const guardianUser = { authId: guardian.authId, userId: guardian.id, schoolId: eh.schoolId, role: Role.GUARDIAN } as AuthenticatedUser;
        assert.equal((await stages.card({ studentId: p5Pupil.id }, guardianUser)).statement?.studentId, p5Pupil.id);
        // The guardian's read of the child's statement is recorded (TEACHING_TIME); the pupil's own is not.
        const cards = await owner.query<{ actor: string; ids: string[] }>(
          `SELECT "actorId"::text AS actor, ARRAY(SELECT x::text FROM unnest("subjectIds") x) AS ids FROM "PersonalDataAccess"
            WHERE "schoolId" = $1 AND kind = 'TEACHING_TIME' AND "actorId" IN ($2, $3)`,
          [eh.schoolId, guardian.id, csvPupil.id],
        );
        assert.deepEqual(cards.rows, [{ actor: guardian.id, ids: [p5Pupil.id] }]);
        assert.deepEqual(await stages.card({ studentId: csvPupil.id }, guardianUser), { statement: null }, 'a guardian read a child not theirs');
        // A publication is a snapshot: the admin who published it can be removed, and it stays, unattributed.
        const admin2 = (
          await owner.query<{ id: string; authId: string }>(
            `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
             VALUES ($1, $2, 'Probe', 'EH', 'SCHOOL_ADMIN', gen_random_uuid(), true, now()) RETURNING id, "authId"`,
            [eh.schoolId, `${MARKER}-eh-admin2@example.invalid`],
          )
        ).rows[0];
        const admin2User = { authId: admin2.authId, userId: admin2.id, schoolId: eh.schoolId, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL' } as AuthenticatedUser;
        await stages.publish({ academicYearId: curYear }, admin2User);
        await users.remove(admin2.id, ehAdmin);
        assert.deepEqual(
          (await owner.query(`SELECT "publishedByUserId" FROM "TimplanStatementPublications" WHERE "schoolId" = $1`, [eh.schoolId])).rows,
          [{ publishedByUserId: null }],
        );
        // Two publishes at once: the second meets the unique key, 409, nothing half-written.
        await stages.withdraw(ehAdmin);
        const holder = new Client({ connectionString: ownerUrl });
        await holder.connect();
        try {
          await holder.query('BEGIN');
          await holder.query(`INSERT INTO "TimplanStatementPublications" ("schoolId", "academicYearId", "asOfDate", pupils) VALUES ($1, $2, current_date, 0)`, [eh.schoolId, curYear]);
          const holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;
          const racing = stages.publish({ academicYearId: curYear }, ehAdmin).then(() => null, (error: unknown) => error);
          for (let tries = 0; ; tries++) {
            const { rows } = await owner.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))', [holderPid]);
            if (rows[0].n > 0) break;
            if (tries > 1000) throw new Error('the racing publish never waited on the unique key');
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          await holder.query('COMMIT');
          const error = await racing;
          assert.ok(error instanceof ConflictException, summarise(error));
          assert.equal((error.getResponse() as { code?: string }).code, 'TIMPLAN_STAGE_PUBLISH_IN_PROGRESS');
        } finally {
          await holder.query('ROLLBACK').catch(() => undefined);
          await holder.end();
        }
        assert.equal((await owner.query(`SELECT 1 FROM "TimplanStatements" WHERE "schoolId" = $1`, [eh.schoolId])).rowCount, 0);
        await owner.query(`DELETE FROM "TimplanStatementPublications" WHERE "schoolId" = $1`, [eh.schoolId]);

        // C3: a class with history keeps its year — the service names it,
        // and the key refuses the PostgREST-equivalent write.
        // 8B, not 8A: 8A continues last year's 7A, and a linked class's year
        // is the rollover link trigger's to refuse (LR409) before this key.
        await assert.rejects(groups.update(await cls('8B'), { academicYearId: eh.prevYearId }, ehAdmin), (error: unknown) => {
          assert.ok(error instanceof ConflictException, summarise(error));
          assert.equal((error.getResponse() as { code?: string }).code, 'STUDENT_GROUP_HAS_ENROLMENT_HISTORY');
          return true;
        });
        const class8b = await cls('8B');
        await assert.rejects(
          api.withRls(ehAdmin, (tx) => tx.studentGroup.update({ where: { id: class8b }, data: { academicYearId: eh.prevYearId } })),
          (error: unknown) => {
            assert.equal(sqlStateOf(error), '23503', summarise(error));
            return true;
          },
        );

        // 6: a class deleted. Its pupils' segments close at today with no
        // class and keep their grade; their class is cleared.
        await users.update(eh.p4, { studentGroupId: await cls('8B') }, ehAdmin); // p4's same-day 8A segment is replaced
        await groups.remove(await cls('8A'), ehAdmin);
        assert.deepEqual(await segmentsOf('p1'), [['i år', null, 8, sinceStart, today, 'RECORDED']]);
        assert.deepEqual(await segmentsOf('p2'), [['i år', null, 8, sinceStart, today, 'RECORDED']]);

        // Nobody but the database writes it: the owner meets the guard (SE403),
        // TRUNCATE included, and the API role the grant (42501).
        for (const sql of [
          `INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "validFrom") VALUES ('${eh.schoolId}', '${eh.p1}', '${curYear}', DATE '2001-01-01')`,
          `UPDATE "StudentEnrollments" SET "validFrom" = DATE '2001-01-01' WHERE "schoolId" = '${eh.schoolId}'`,
          `DELETE FROM "StudentEnrollments" WHERE "schoolId" = '${eh.schoolId}'`,
          `TRUNCATE "StudentEnrollments"`,
        ]) {
          await assert.rejects(owner.query(sql), (error: unknown) => {
            assert.equal((error as { code?: string }).code, 'SE403', `${sql}: ${summarise(error)}`);
            return true;
          });
        }
        await assert.rejects(
          api.withRls(ehAdmin, (tx) => tx.$executeRaw`DELETE FROM "StudentEnrollments"`),
          (error: unknown) => {
            assert.equal(sqlStateOf(error), '42501', summarise(error));
            return true;
          },
        );
        // The constraints behind the trigger, with the guard set aside in a
        // transaction that is rolled back: an overlapping segment is 23P01,
        // a second open one 23505.
        await owner.query('BEGIN');
        try {
          await owner.query('ALTER TABLE "StudentEnrollments" DISABLE TRIGGER "StudentEnrollments_written_by_trigger"');
          for (const [sql, state] of [
            [`INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "validFrom", "validTo") VALUES ('${eh.schoolId}', '${eh.p1}', '${curYear}', '${sinceStart}', '${today}')`, '23P01'],
            [`INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "validFrom") VALUES ('${eh.schoolId}', '${p5.id}', '${eh.prevYearId}', DATE '2001-01-01')`, '23505'],
          ] as const) {
            await owner.query('SAVEPOINT s');
            await assert.rejects(owner.query(sql), (error: unknown) => {
              assert.equal((error as { code?: string }).code, state, `${sql}: ${summarise(error)}`);
              return true;
            });
            await owner.query('ROLLBACK TO SAVEPOINT s');
          }
        } finally {
          await owner.query('ROLLBACK');
        }

        // 7: a year deleted takes its history along, nothing raised — once its
        // pupils have left its classes (YEAR_HAS_HOME_PUPILS guards that).
        await owner.query(`UPDATE "Users" SET "studentGroupId" = NULL WHERE "schoolId" = $1 AND role = 'STUDENT'`, [eh.schoolId]);
        await owner.query(`UPDATE "AcademicYears" SET "isActive" = false WHERE id = $1`, [curYear]);
        await years.remove(curYear, ehAdmin);
        assert.equal(
          (await owner.query(`SELECT 1 FROM "StudentEnrollments" WHERE "academicYearId" = $1`, [curYear])).rowCount,
          0,
        );
      });

      await check('(u5) the backfill: every active pupil of the seeded school with a class has exactly one open segment, in that class', async () => {
        const { rows } = await owner.query<{ id: string; open: number; same: number }>(
          `SELECT u.id,
                  (SELECT count(*)::int FROM "StudentEnrollments" e WHERE e."studentId" = u.id AND e."validTo" IS NULL) AS open,
                  (SELECT count(*)::int FROM "StudentEnrollments" e WHERE e."studentId" = u.id AND e."validTo" IS NULL
                      AND e."studentGroupId" = u."studentGroupId") AS same
             FROM "Users" u
            WHERE u."schoolId" = $1 AND u.role = 'STUDENT' AND u."isActive" AND u."studentGroupId" IS NOT NULL`,
          [fixture.schoolId],
        );
        assert.ok(rows.length > 0);
        assert.deepEqual(rows.filter((row) => row.open !== 1 || row.same !== 1), []);
      });
    } finally {
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-elevhistorik'`, [MARKER]);
    }
  }

  // ---- (rg) Restid i generatorn: the Skolregler switch, and what the generator's fetch sends
  await check('(rg) the Skolregler walk switch round-trips the real adapter and a PUT without it keeps it; the generator’s fetch sends no site and no walk while it is off, and then every room’s site and the walks as tokens', async () => {
    const lunch = new LunchSettingsService(api);
    const before = await owner.query('SELECT * FROM "LunchSettings" WHERE "schoolId" = $1', [fixture.schoolId]);
    const roomsBefore = await owner.query<{ id: string; siteId: string | null }>(
      'SELECT id, "siteId" FROM "Rooms" WHERE "schoolId" = $1 ORDER BY id', [fixture.schoolId],
    );
    const [norra, sodra] = [0, 1].map(() => randomUUID());
    try {
      for (const [id, name] of [[norra, 'rg Norra'], [sodra, 'rg Södra']] as const) {
        await owner.query('INSERT INTO "Sites" (id, "schoolId", name) VALUES ($1, $2, $3)', [id, fixture.schoolId, `${MARKER} ${name}`]);
      }
      const [a, b] = [norra!, sodra!].sort();
      await owner.query('INSERT INTO "SiteTravelTimes" ("schoolId", "siteAId", "siteBId", minutes) VALUES ($1, $2, $3, 10)', [fixture.schoolId, a, b]);
      await owner.query('UPDATE "Rooms" SET "siteId" = $2 WHERE id = $1', [fixture.roomId, norra]);

      const fetch = () =>
        api.withRls(fixture.admin, async (tx) =>
          (
            new OptimizationProxyService(
              api,
              { post: () => { throw new Error('the engine was called'); } } as never,
              { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 1 }) } as never,
            ) as unknown as {
              fetchAndAnonymize: (...args: unknown[]) => Promise<{
                rooms: { id: string; siteId?: string }[];
                roomAnonMap: Map<string, string>;
                siteTravelTimes: { siteAId: string; siteBId: string; minutes: number }[];
              }>;
            }
          ).fetchAndAnonymize(tx, fixture.activeYearId, fixture.schoolId, await rostersOfYear(tx, fixture.admin, fixture.activeYearId)),
        );

      const base = { lunchEnabled: false, lunchStartTime: '11:00', lunchEndTime: '13:00', lunchMinutes: 30 };
      // Off: no site and no walk, whatever the school's sites say.
      const off = await lunch.upsert({ ...base, generatorKeepsTravelTime: false }, fixture.admin);
      assert.equal(off.generatorKeepsTravelTime, false);
      const quiet = await fetch();
      assert.deepEqual(quiet.siteTravelTimes, []);
      assert.ok(quiet.rooms.every((room) => !('siteId' in room)), 'a room carried its site with the walk off');

      // On, through the real adapter; a PUT from a tab before the switch keeps it.
      const on = await lunch.upsert({ ...base, generatorKeepsTravelTime: true }, fixture.admin);
      assert.equal(on.generatorKeepsTravelTime, true);
      const kept = await lunch.upsert(base, fixture.admin);
      assert.equal(kept.generatorKeepsTravelTime, true, 'a PUT without the switch turned it off');

      const sent = await fetch();
      assert.equal(sent.siteTravelTimes.length, 1);
      assert.equal(sent.siteTravelTimes[0]!.minutes, 10);
      const room = sent.rooms.find((row) => row.id === sent.roomAnonMap.get(fixture.roomId));
      assert.ok(room?.siteId, 'the room on Norra went without its site');
      assert.ok([sent.siteTravelTimes[0]!.siteAId, sent.siteTravelTimes[0]!.siteBId].includes(room!.siteId!));
      assert.ok(!([norra, sodra] as string[]).includes(room!.siteId!), 'a site went out under its own id');
    } finally {
      await owner.query('DELETE FROM "Sites" WHERE id = ANY($1::uuid[])', [[norra, sodra]]);
      for (const row of roomsBefore.rows) {
        await owner.query('UPDATE "Rooms" SET "siteId" = $2 WHERE id = $1', [row.id, row.siteId]);
      }
      await owner.query('DELETE FROM "LunchSettings" WHERE "schoolId" = $1', [fixture.schoolId]);
      for (const row of before.rows) {
        const columns = Object.keys(row);
        await owner.query(
          `INSERT INTO "LunchSettings" (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map((_c, i) => `$${i + 1}`).join(', ')})`,
          columns.map((c) => (row as Record<string, unknown>)[c]),
        );
      }
    }
  });

  // ---- (rh) Elevernas håltimmar: the Skolregler switch, and the cohorts the generator's fetch sends
  await check('(rh) the pupils\' håltimmar switch round-trips the real adapter and a PUT without it keeps it; the generator\'s fetch sends no cohort while it is off, and then counts and anonymous groups, never a pupil', async () => {
    const lunch = new LunchSettingsService(api);
    const before = await owner.query('SELECT * FROM "LunchSettings" WHERE "schoolId" = $1', [fixture.schoolId]);
    try {
      const fetch = () =>
        api.withRls(fixture.admin, async (tx) =>
          (
            new OptimizationProxyService(
              api,
              { post: () => { throw new Error('the engine was called'); } } as never,
              { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 1 }) } as never,
            ) as unknown as {
              fetchAndAnonymize: (...args: unknown[]) => Promise<{
                pupilGaps: { cohorts: { groupIds: string[]; fixedLessonIds: string[]; homeGroupId?: string; pupils: number }[] } | null;
                groupAnonMap: Map<string, string>;
              }>;
            }
          ).fetchAndAnonymize(tx, fixture.activeYearId, fixture.schoolId, await rostersOfYear(tx, fixture.admin, fixture.activeYearId)),
        );

      const base = { lunchEnabled: false, lunchStartTime: '11:00', lunchEndTime: '13:00', lunchMinutes: 30 };
      const off = await lunch.upsert({ ...base, generatorKeepsPupilGapsDown: false }, fixture.admin);
      assert.equal(off.generatorKeepsPupilGapsDown, false);
      assert.equal((await fetch()).pupilGaps, null, 'a cohort went out with the switch off');

      const on = await lunch.upsert({ ...base, generatorKeepsPupilGapsDown: true }, fixture.admin);
      assert.equal(on.generatorKeepsPupilGapsDown, true);
      const kept = await lunch.upsert(base, fixture.admin);
      assert.equal(kept.generatorKeepsPupilGapsDown, true, 'a PUT without the switch turned it off');

      const sent = await fetch();
      assert.ok(sent.pupilGaps && sent.pupilGaps.cohorts.length > 0, 'no cohort went out with the switch on');
      const anonymous = new Set(sent.groupAnonMap.values());
      for (const cohort of sent.pupilGaps!.cohorts) {
        assert.ok(cohort.pupils > 0);
        assert.ok(cohort.groupIds.length > 0 && cohort.groupIds.every((id) => anonymous.has(id)), 'a cohort named a group by a real id');
      }
      assert.ok(!JSON.stringify(sent.pupilGaps).includes(fixture.pupilId), 'a pupil id crossed');
    } finally {
      await owner.query('DELETE FROM "LunchSettings" WHERE "schoolId" = $1', [fixture.schoolId]);
      for (const row of before.rows) {
        const columns = Object.keys(row);
        await owner.query(
          `INSERT INTO "LunchSettings" (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map((_c, i) => `$${i + 1}`).join(', ')})`,
          columns.map((c) => (row as Record<string, unknown>)[c]),
        );
      }
    }
  });

  // ---- (pl) Placeringsregler: a partial PUT of the Skolregler, through the real service and adapter
  await check('(pl) a PUT that names rule 2\'s mode and no limit keeps the limit stored, off or on; the 400s with the code are still the 400s (the only limit cleared while on, a first row that is on with none, rule 1 or rule 2 asked to be HARD, which the database would refuse too); a PUT without the rules keeps them all', async () => {
    const lunch = new LunchSettingsService(api);
    const before = await owner.query('SELECT * FROM "LunchSettings" WHERE "schoolId" = $1', [fixture.schoolId]);
    const base = { lunchEnabled: false, lunchStartTime: '11:00', lunchEndTime: '13:00', lunchMinutes: 30 };
    const stored = async () =>
      (
        await owner.query<Record<string, unknown>>(
          `SELECT "placementEdgeMode", "placementEdgeWeight", "placementPlacesMode", "placementPlacesWeight",
                  "maxClassRoomsPerDay", "maxTeacherRoomsPerDay", "maxClassBuildingsPerDay", "maxTeacherBuildingsPerDay",
                  "placementSharedMode"
             FROM "LunchSettings" WHERE "schoolId" = $1`,
          [fixture.schoolId],
        )
      ).rows[0];
    const refused = async (body: Parameters<LunchSettingsService['upsert']>[0]) => {
      try {
        await lunch.upsert(body, fixture.admin);
      } catch (error) {
        return error as { status?: number; getResponse?: () => unknown };
      }
      return assert.fail('the PUT was accepted');
    };
    try {
      // A school with no row: the first save turns rule 2 on and names no limit.
      await owner.query('DELETE FROM "LunchSettings" WHERE "schoolId" = $1', [fixture.schoolId]);
      const first = await refused({ ...base, placementPlacesMode: 'SOFT' });
      assert.equal(first.status, 400);
      assert.equal((first.getResponse?.() as { code?: string }).code, 'PLACEMENT_PLACES_NEEDS_A_LIMIT');
      assert.equal(await stored(), undefined, 'a refused first save left a row');

      // A limit stored while the rule is off (the DTO and the migration allow it), and rule 1 beside it.
      await lunch.upsert(
        { ...base, placementPlacesMode: 'OFF', maxClassRoomsPerDay: 2, placementEdgeMode: 'SOFT', placementEdgeWeight: 400 },
        fixture.admin,
      );
      // The mode alone, off -> soft: the contract says absent keeps, and the
      // create half of the upsert is judged by the CHECK before the conflict.
      await lunch.upsert({ ...base, placementPlacesMode: 'SOFT' }, fixture.admin);
      const soft = await stored();
      assert.deepEqual(
        { mode: soft?.placementPlacesMode, limit: soft?.maxClassRoomsPerDay },
        { mode: 'SOFT', limit: 2 },
        'the mode alone turned the rule on and lost or refused the limit',
      );
      // Soft -> hard, the mode alone: rule 2 is not offered hard, so its own 400, and the row as it was.
      const placesHard = await refused({ ...base, placementPlacesMode: 'HARD' });
      assert.equal(placesHard.status, 400);
      assert.equal((placesHard.getResponse?.() as { code?: string }).code, 'PLACEMENT_PLACES_HARD_NOT_OFFERED');
      const hard = await stored();
      assert.deepEqual({ mode: hard?.placementPlacesMode, limit: hard?.maxClassRoomsPerDay }, { mode: 'SOFT', limit: 2 });
      // A limit named while the mode is absent keeps the mode and the other limits.
      await lunch.upsert({ ...base, maxTeacherBuildingsPerDay: 3 }, fixture.admin);
      const more = await stored();
      assert.deepEqual(
        { mode: more?.placementPlacesMode, classRooms: more?.maxClassRoomsPerDay, teacherBuildings: more?.maxTeacherBuildingsPerDay },
        { mode: 'SOFT', classRooms: 2, teacherBuildings: 3 },
      );

      // Still refused: clearing the only limit of a rule that is on (the service says it before the write).
      await lunch.upsert({ ...base, maxTeacherBuildingsPerDay: null }, fixture.admin);
      const cleared = await refused({ ...base, maxClassRoomsPerDay: null });
      assert.equal(cleared.status, 400);
      assert.equal((cleared.getResponse?.() as { code?: string }).code, 'PLACEMENT_PLACES_NEEDS_A_LIMIT');
      assert.equal((await stored())?.maxClassRoomsPerDay, 2, 'a refused PUT cleared the limit');

      // Rule 1 is not offered as HARD either: its own 400, and the row as it was. Rule 3 is, and goes through.
      const edgeHard = await refused({ ...base, placementEdgeMode: 'HARD' });
      assert.equal(edgeHard.status, 400);
      assert.equal((edgeHard.getResponse?.() as { code?: string }).code, 'PLACEMENT_EDGE_HARD_NOT_OFFERED');
      assert.equal((await stored())?.placementEdgeMode, 'SOFT', 'a refused PUT changed rule 1');
      await lunch.upsert({ ...base, placementSharedMode: 'HARD' }, fixture.admin);
      assert.equal((await stored())?.placementSharedMode, 'HARD');

      // Off with every limit cleared in one request is allowed; a PUT without the rules then keeps what it holds.
      await lunch.upsert({ ...base, placementPlacesMode: 'OFF', maxClassRoomsPerDay: null }, fixture.admin);
      await lunch.upsert(base, fixture.admin);
      const kept = await stored();
      assert.equal(kept?.placementPlacesMode, 'OFF');
      assert.equal(kept?.maxClassRoomsPerDay, null);
      assert.equal(kept?.placementEdgeMode, 'SOFT', 'a PUT without the rules turned rule 1 off');
      assert.equal(kept?.placementEdgeWeight, 400, 'a PUT without the rules reset the weight');
    } finally {
      await owner.query('DELETE FROM "LunchSettings" WHERE "schoolId" = $1', [fixture.schoolId]);
      for (const row of before.rows) {
        const columns = Object.keys(row);
        await owner.query(
          `INSERT INTO "LunchSettings" (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map((_c, i) => `$${i + 1}`).join(', ')})`,
          columns.map((c) => (row as Record<string, unknown>)[c]),
        );
      }
    }
  });

  await check('(z) the active year\'s hot paths send Postgres exactly f5ff8da\'s statements, the PATCH one fewer: the roster basis rides on reads they already make', async () => {
    // A school of its own, swept whole: an active year with 7A and 8A at the
    // same hour (no shared pupil or teacher), a published lesson, behörighet,
    // employments, a policy and lunch switched on.
    const budget = await givenBudgetSchool(owner);
    try {
      const admin = budget.admin;
      const notifications = {
        childrenToName: async () => new Map(),
        recipientsForLessons: async () => [],
        // A change of who attends asks for the roster before and after (two lists); the roster reads are the notification service's own, stubbed here as for the rest.
        recipientsPerLesson: async () => [[], []],
        notifyUsers: async () => undefined,
      } as unknown as NotificationsService;
      const lessons = new MasterLessonsService(
        api,
        { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
        notifications,
      );
      const calendar = new CalendarLessonsService(
        api,
        { notifyLessonChanged: async () => undefined } as unknown as RealtimeService,
        notifications,
      );
      const sent: Record<string, string[]> = {};
      const count = async (name: string, body: () => Promise<unknown>) => {
        sent[name] = await statementsDuring(body);
      };
      await count('suggest a substitute', () => calendar.suggestSubstitutes(budget.calendarLesson, admin));
      await count('assign a substitute', () =>
        calendar.assignSubstitute(budget.calendarLesson, { teacherId: budget.teachers[3] }, admin),
      );
      await count('PATCH a new teacher', () => lessons.update(budget.lesson7a, { teacherId: budget.teachers[1] }, admin));
      await count('PATCH a drag', () => lessons.update(budget.lesson7a, { dayOfWeek: 1 }, admin));
      await count('PATCH a drag back beside 8A', () => lessons.update(budget.lesson7a, { dayOfWeek: 3 }, admin));
      await count('place a meal', () =>
        new LunchSittingsService(api).place(
          { academicYearId: budget.yearId, studentGroupId: budget.class7a, dayOfWeek: 3, startTime: '11:30' },
          admin,
        ),
      );
      await count('give a timplanspost a teacher', () =>
        new TeachingRequirementsService(api).update(budget.requirement8a, { teacherId: budget.teachers[1] }, admin),
      );
      // Last, since each writes a lesson: 7A on Thursday and on Friday at
      // 10:00, where it meets nobody, once with a teacher and once without.
      const created = { academicYearId: budget.yearId, subjectId: budget.subject, studentGroupId: budget.class7a, startTime: '10:00', endTime: '11:00' };
      await count('POST a lesson with a teacher', () =>
        lessons.create({ ...created, dayOfWeek: 4, teacherId: budget.teachers[3] }, admin),
      );
      await count('POST a lesson without a teacher', () => lessons.create({ ...created, dayOfWeek: 5 }, admin));
      // A change of who attends a published lesson (E9), last for the same reason: a third class with a pupil, which nothing else counted here meets, is put on the
      // lesson as an extra class and its pupil is named. The lesson has one published row, and the rows' copy is rewritten with set statements whatever their number.
      const extra = (
        await owner.query<{ id: string }>(
          `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt") VALUES ($1, $2, $3, 9, 'CLASS', now()) RETURNING id`,
          [budget.schoolId, budget.yearId, `${MARKER} 9A`],
        )
      ).rows[0]!.id;
      const pupil = (
        await owner.query<{ id: string }>(
          `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
           VALUES ($1, $2, 'Probe', 'Budget', 'STUDENT', gen_random_uuid(), true, $3, now()) RETURNING id`,
          [budget.schoolId, `${MARKER}-budget-p9@example.invalid`, extra],
        )
      ).rows[0]!.id;
      await count('PATCH a change of participants', () => lessons.update(budget.lesson7a, { extraGroupIds: [extra], studentIds: [pupil] }, admin));
      // Counted at pg's Client.query, BEGIN, set_config and COMMIT included.
      // The same steps against the services of f5ff8da (a git archive of it,
      // run on the same database) sent 20, 21, 34, 21, 24, 7 and 22: the
      // refusal's scan of every läsår was the PATCH's one statement more. A
      // year's flags read as a SELECTED relation (a group's or a lesson's
      // `academicYear`) is a statement of its own under Prisma 7, and was +1
      // on the substitute paths and on every meal placed, until they asked
      // the year with a relation filter or counted it with `_count`.
      assert.deepEqual(
        Object.fromEntries(Object.entries(sent).map(([name, statements]) => [name, statements.length])),
        {
          // Vikarieplanering, both argued in its commit. The suggestion is
          // intersected with the hard cover rules (+10: the class's year,
          // the school's clock, the day's lessons of the candidates with
          // their rows, their closures, bookings, work rules, absences, pool
          // memberships and posts — one read each, for all candidates).
          // +1 since Rastvakt i vardagen (20261210090000): the candidates'
          // rastvaktspass of the day, their own or taken as vikarie, one
          // SELECT; the day's decisions on them are asked only when it
          // returns a pass, and this school has none.
          // +1 since Elevens lektion för dagen (20270122091000): the roster
          // reader asks which pupils were moved off the lesson for the day,
          // one indexed SELECT on LessonPupilMoves by fromLessonId, with the
          // named pupils it already reads. Nothing is read of the move when
          // the lesson's roster is the recorded one.
          // +1 since Behörighet som i ett annat ämne (20270225090000): the
          // subject's pointer, one indexed SELECT of the lesson's subject, read
          // before the behörigheter of it and of its source
          // (readHeldQualifications); a school that records no behörighet reads
          // none of it.
          // +1 since a shared teacher's day at the other school (20270421090000): where the candidates are at another school of the huvudman that date
          // (app.shared_teacher_day, one statement for all of them; empty here, where nobody is shared).
          'suggest a substitute': 34,
          // The assignment enters the publication lock and locks the lesson
          // row and the substitute (+3: two writers cannot both put one
          // person on two lessons at one hour, nor cover during a DRAFT
          // publish), reads the absences (+1: SUBSTITUTE_IS_ABSENT and the
          // decision), the substitute's day for the cover warnings (+8) and
          // the class's name for the substitute's own notice (+1).
          // +0 each since Lärarens dag (20261123090000), where no post limits
          // its days, as here: the cap and the wished day are columns of the
          // work-rule read above, the days a column of the post read, and the
          // week's teaching dates are asked only of a post with a limit —
          // two statements where one is, which (ld-b) counts.
          // +1 since Skolområden och restid: the cover warnings ask whether
          // the school has a travel figure (SiteTravelTimes, one indexed
          // SELECT), and a school without one, as here, asks nothing more.
          // +1 since Lektionslogg (20261203090000): whether the lesson's own
          // teacher left the substitute a note, for the booking's e-mail (one
          // SELECT by the unique calendarLessonId).
          // +1 since Rastvakt i vardagen (20261210090000): the substitute's
          // rastvaktspass of the day for the warning a pass then gives
          // (COVER_TEACHER_ON_SUPERVISION), one SELECT, as in the suggestion.
          // +1 since Elevens lektion för dagen, as in the suggestion: the
          // lesson's moves, read with its roster for the booking's notice.
          // +1 since Behörighet som i ett annat ämne: the subjects' pointers,
          // read beside the behörigheter the warning asks (one SELECT, and only
          // because the school has recorded a behörighet).
          // +2 since U14: the per-person cover locks of the absent and of the
          // substitute, then the absent people's rows, before anything is
          // written (lockAbsent), so that removing one waits and does not
          // deadlock; with nobody away, as here, the absences' statement is
          // not sent.
          // +1 since a released pass follows its lesson (20270415090000): before any row is touched, the pass keeps its lesson's teachers (held-passes.ts,
          // rememberLessonTeachers). In Direkt that is one statement, whatever the number of passes: it reads the passes that follow, their published
          // lesson and writes teachersWhenLeft. A school in utkast reads the publication's snapshot with statements of its own.
          // +1 since a shared teacher's day at the other school, as in the suggestion: the warning asks it of the substitute.
          'assign a substitute': 43,
          // +1 each since Publicering: app.enter_grundschema_write, the shared
          // publication lock and the mode in one statement, first (below).
          // +1 since Halvklasser on a PATCH that meets another group's lesson
          // at its hour, as these two beside 8A do: before the roster reads
          // it asks which groups in play are halves or have halves (one
          // StudentGroups SELECT by id and by halfOfId), since an empty half
          // has no membership row to be found by. A PATCH that meets nobody,
          // as the drag to Monday, asks nothing.
          // +1 each since Schemaförslag (20261125090000): after the lesson is
          // read, its year's share of the regeneration lock
          // (app.lock_years_for_grundschema_edit), one statement, so an edit
          // beside an apply answers 409 within 5 s and never deadlocks with it.
          // +1 since Behörighet som i ett annat ämne: the subjects' pointers,
          // read beside the behörigheter the new teacher is judged by (one
          // SELECT, and only because the school has recorded a behörighet).
          // +1 on 'a new teacher' and on 'a drag back beside 8A' since Veckor utan skoldag
          // (school-weeks.ts): the lesson shares its hour with a lesson of another class, so the clash rule asks
          // whether the two can meet only in the weeks of a lov, which is one SELECT of the year's breaks, and
          // (empty here, as in a school with no lov) nothing more; a school with a lov pays two more, the year's
          // days and its groups' years. 'a drag' lands on an hour nobody else has and asks nothing.
          // +2 since En domare med ord (lesson-judge.ts): a PATCH that changes who teaches a lesson asks the other schools'
          // holds on the new teacher (the siblings of the huvudman and the loans, one SELECT each; a school with neither
          // stops there). A PATCH that moves nothing asks none of it, and the board's rules only a PATCH that moves where
          // the lesson stands.
          // +1 on this one and on both drags since Frågan före en ändring i Direkt (P5, 20270312090000): a PATCH that reached published
          // lessons in a school that is in Direkt asks app.direct_reach_facts whether the school has answered the question before such a
          // change (one SELECT; this school has a published lesson, and no publication in the log, so nothing more follows). A PATCH
          // that reached no lesson, or in utkast, asks nothing of it.
          // +1 on this one and on both drags since the rows are held (E9, g558 L-3, propagate-template.ts holdLessonRows): the rows a change writes or takes are held in id
          // order in ONE statement (SELECT "id" FROM "CalendarLessons" WHERE "id" = ANY(...) ORDER BY "id" FOR NO KEY UPDATE) before the first set statement writes them, so that a
          // writer that holds several lessons in id order (lockLessons) queues behind the change and does not cross it. One statement, whatever the number of rows ((pb)
          // pins that), and none for a PATCH that writes or takes no row of the calendar. Counted at pg, the statement right before the UPDATE of the rows is the whole difference:
          // the lists of these three paths on the tree before the hold and on this one differ by that one line.
          // +1 on this one since växlingstiden (F1, changeover.ts): the new teacher's lesson stands within an hour of another, so the clash rule asks the school's ramtider whether a margin
          // holds between them (one SELECT, once for the transaction). A school whose ramtider write none stops there. The drags read the same rows for the board and send no more.
          // +1 on this one since a day's decision keeps the person it took off from being put back (20261231, keptOffRows): a PATCH that puts somebody on rows of the
          // calendar asks, once for all of them and before it writes their teachers, which decisions name whom as away (one indexed SELECT of TeacherAbsenceCovers by
          // lesson). A PATCH that changes no teacher, as the drags, asks nothing; a row that is left with nobody costs one count more, and only then.
          // +1 on this one, on both drags and on the change of participants since the lessons' teachers are told of a change of the week's timetable (teacher-notices.ts): the
          // accounts that are on, the subject's name and the first day the lesson shows are read in ONE statement, whatever the number of lessons and teachers.
          'PATCH a new teacher': 45,
          // +1 each since Ämnesfördelning: a drag to another weekday asks the
          // lesson's timplanspost for its distribution rule (one indexed
          // SELECT), and stops there when the post has none, as here. A
          // lesson nudged within its own day asks nothing.
          // +1 each since Block i schemat: a lesson that moves asks which
          // parallel block it is in, with the other members' lessons, in one
          // joined statement (block-lessons.ts); this school has no block.
          // +0 on all three since Lärarens dag (20261123090000): whether the
          // school has a cap and the lesson's year a day limit is counted in
          // the statement that reads the lesson's school (teacherDayCounts),
          // and with neither, as here, the warning sends nothing. Where the
          // gate is open the teachers' caps and their posts' limits are a
          // statement each, and the week one more once a teacher has either
          // ((ld-d)).
          // +1 each since the schemabrytande aktivitet (20270101090000): the
          // rows the drag moves to another day may land on a day a bulk
          // avbokning or an activity holds, where a publish would have
          // cancelled them with the rest (S7), so the edit asks which
          // unreversed batches overlap the days it moved rows to — one
          // indexed SELECT on CancellationBatches, empty for a school that
          // has made none. A PATCH that moves no row to another day (the new
          // teacher above, a new hour) asks nothing.
          // +10 each since En domare med ord: a drag is held to the rules a swap and a förläggning are held to. The year's
          // numbering of its stages (a PATCH reads no year row besides), the board's facts (the candidate's group, the ramtider,
          // the class's meals, the rules on whole årskurser, and the pupils whose years say which stage the group is: three
          // reads), and the other schools' holds (the siblings and the loans). The ramtid, the meal and the rule on årskurser
          // are rows of the school's, so no school is spared them; the roster reads are the stage's years, which the clash
          // rule's own reads of the same pupils do not carry.
          // +2 since Klassens lunchrast i elevrymden (class-lunch.ts): a lesson that moves is asked whether it leaves a class without the break the engine requires. The school's lunch rule
          // (one SELECT) and the meals the school placed that weekday (one SELECT) are all that is read for a landing outside the lunch window and next to no placed meal, as this one is.
          // +1 since the rows are held, as on the PATCH of a new teacher above (holdLessonRows).
          // +1 since NO TWIN (propagate-template.ts, g637): a row that changes day is not carried onto a day where the lesson has a row that stays, so the days the rows land on are
          // asked of CalendarLessons in one SELECT, once, and only when a row changes day (a new teacher or a new hour above asks nothing). The drag moves the published row to another day.
          // +1 since the day's edge (E12c): the lesson starts at 08:00 and lands on a weekday with nothing else on it, where its pupils' ombyte could start before the day
          // (marginPastTheDay), so their minutes are read there. On a day with another lesson the same read was made already.
          // +1 since Brädet håller rasterna (L2a): the school's rasts, one SELECT for the transaction (day-rules-judge.ts). The day's maximum is in the lunch rule's row, read already.
          'PATCH a drag': 43,
          // +2 since Klassens lunchrast i elevrymden (class-lunch.ts): a lesson that moves is asked whether it leaves a class without the break the engine requires. The school's lunch rule
          // (one SELECT) and the meals the school placed that weekday (one SELECT) are all that is read for a landing outside the lunch window and next to no placed meal, as this one is.
          // +1 since the rows are held, as on the PATCH of a new teacher above (holdLessonRows).
          // +1 since NO TWIN, as on the drag above: the published row changes day again.
          // +1 since Brädet håller rasterna (L2a): the school's rasts, one SELECT for the transaction (day-rules-judge.ts). The day's maximum is in the lunch rule's row, read already.
          'PATCH a drag back beside 8A': 47,
          // +1 since Klassens måltid per del av läsåret (20270209090000): a
          // class has one meal on a DATE, which the table's exclusion
          // constraint says, so the placing reads the class's meals of the
          // weekday first (one SELECT, on the constraint's index) and writes
          // after, in place of an upsert on the unique key that is gone.
          'place a meal': 8,
          // +1 since Tjänstens perioder (20261022120000): the year has posts,
          // so the load read asks for their periods (one indexed SELECT); a
          // year without a post asks nothing more.
          // +2 since Delade lektioner (20261205090000): the row's stored
          // shares, which a PATCH naming a teacher must still fit, and every
          // row's shares in the load read — each a selected relation, so a
          // statement of its own under Prisma 7, indexed on requirementId.
          // +1 since Behörighet som i ett annat ämne: the subjects' pointers,
          // read beside the behörigheter the load read asks (one SELECT, and
          // only because the school has recorded a behörighet).
          // +1 since Släppt för motorn (LÅG-4 of the review of #363): a teacher
          // chosen by hand takes the post's release back, so a PATCH that leaves
          // another lead looks for one (a SELECT on TeachingRequirementReleases by
          // requirementId, the primary key's first column); nothing more is sent
          // when the post is not released, as here, and a PATCH that leaves the
          // lead as it is sends nothing of it.
          // +2 since Undervisningsuppdragets omfattning (20270301090000): the
          // ordinance's highest level of teaching time is asked of a teacher with
          // a post, in the school's mode WARN (the default), so the lydelse that
          // holds on the year's first day is asked for, and its bands: two
          // statements in a läsår the ordinance reaches, as this school's is (a
          // relation read is a statement of its own under Prisma 7), and ONE in a
          // läsår that begins before 2027-07-01, which finds none and reads no
          // band. The post lock that precedes it was already sent for the
          // over-target question; a school that has turned both questions OFF
          // sends neither.
          // +1 since Rektorns bedömning (20270306090000): in a läsår the ordinance
          // reaches the rektor's levels and exceptions of the year are read too,
          // ONE statement on AssignmentScopeAssessments, because a teacher with a
          // registered exception is warned and not refused (11 §). Not sent in a
          // läsår that begins before 2027-07-01 (no lydelse holds: nothing to
          // judge), nor by a school that asks the question of nobody.
          'give a timplanspost a teacher': 30,
          // +1 since Lärarens dag (20261123090000) on a create that names a
          // teacher, in a school without a cap, as here, and the one thing a
          // create pays for it: the teachers' caps, one indexed SELECT,
          // which is the gate and the rule at once. A create reads no row the
          // school's caps could be counted in the way the PATCH counts them
          // in the school's statement — the year has no relation to the work
          // rules, and its school selected for a count would be the same +1
          // on every create, teacher or not. The day limits are a `_count` in
          // the year's read, +0. Pinned beside the budget spec's
          // (projected-rosters.budget.spec.ts), and below as the one SELECT
          // that the create without a teacher does not send.
          // +1 on both since Schemaförslag (20261125090000): after the year is
          // read, its share of the regeneration lock
          // (app.lock_years_for_grundschema_edit), as on a PATCH.
          // +9 each since En domare med ord: the board's facts and the other schools' holds, as on a drag, the year's numbering
          // riding on the year's own read (a create names no lesson to read it with).
          // +9 since Klassens lunchrast i elevrymden (class-lunch.ts): this lesson lies in the lunch window, so it is asked in full: the school's lunch rule, the meals the school placed that
          // weekday, the classes that eat, the lessons Generera keeps that weekday, the groups in play with their halves and their pupils (two SELECTs), all once for the call.
          // +1 each since Två samtidiga ändringar kan inte ta en klass enda rast (g557 L-3, regeneration-lock.ts lockLunchDays): this lesson lies in the lunch window, so before the weekday's locks are
          // read the transaction takes the weekday's lunch lock, after the year's: the lock_timeout read, its set to 5 s, the advisory lock and the lock_timeout put back are ONE statement (g568;
          // they were four). A landing outside the window takes none (probe-lunchdagen.ts (ld-6) counts it both ways).
          // +1 each since the förläggningar with a room are read as the locks the engine is sent (g568 M-5, placement-locks.ts): the year's rows with their posts in ONE statement, once for the
          // transaction, whether the school has förläggningar or none.
          // +1 since Brädet håller rasterna (L2a): the school's rasts, one SELECT for the transaction (day-rules-judge.ts). The day's maximum is in the lunch rule's row, read already.
          'POST a lesson with a teacher': 39,
          // +9 since Klassens lunchrast i elevrymden (class-lunch.ts): this lesson lies in the lunch window, so it is asked in full: the school's lunch rule, the meals the school placed that
          // weekday, the classes that eat, the lessons Generera keeps that weekday, the groups in play with their halves and their pupils (two SELECTs), all once for the call. +1 for the
          // weekday's lunch lock and +1 for the förläggningar's rows, as above.
          // +1 since Brädet håller rasterna (L2a): the school's rasts, one SELECT for the transaction (day-rules-judge.ts). The day's maximum is in the lunch rule's row, read already.
          'POST a lesson without a teacher': 38,
          // A change of who attends a lesson that has published rows (E9, pinned deliberately: new). Beside what the PATCH reads and writes of the lesson itself (the
          // lesson's lock and its two lists as they stand: +2; the lists replaced: +6; the response read again: +3) it rewrites the rows' copy under the lesson's lock,
          // and the rewrite is EIGHT statements whatever the number of rows (asserted below, and by (pb)/(pc) of the propagation and participants probes on 43 rows):
          // the rows held (1) and chosen again (1), the classes taken off and put on (2), the pupils moved back to their move, taken off and put on (4, two of them for
          // a pupil moved onto the row by a move). Beside it the P5 question (+1, as for any PATCH that reached a row), the change log and the subject's name.
          // +2 since Klassens lunchrast i elevrymden (class-lunch.ts): whom the lesson is for decides which classes' break it can take, so it is asked as a move is. This lesson lies
          // outside the lunch window and next to no placed meal, so only the school's lunch rule (one SELECT) and the meals placed that weekday (one SELECT) are read.
          // +1 since Brädet håller rasterna (L2a): the school's rasts, one SELECT for the transaction (day-rules-judge.ts). The day's maximum is in the lunch rule's row, read already.
          // +1 since a shared lesson counts against every class's post (lesson-posts.ts): the class the edit gives the lesson has it in its post from now, so that post's ämnesfördelning
          // is read, one SELECT per class that joins (one here). No statement this path already sends reads that class's post in the lesson's subject. A change of participants that
          // gives the lesson no new class reads no post.
          'PATCH a change of participants': 59,
        },
        JSON.stringify(sent, null, 1),
      );
      // The rows' copy is rewritten by eight statements, one set each, and not one for each row (E9).
      const copy = sent['PATCH a change of participants'].filter((statement) =>
        /^(SELECT c\."id" FROM "CalendarLessons"|(DELETE FROM|INSERT INTO) "CalendarLesson(Groups|Students)"|UPDATE "CalendarLessonStudents")/.test(statement),
      );
      assert.equal(copy.length, 8, JSON.stringify(copy));
      const caps = (name: string) => sent[name].filter((statement) => /^SELECT "public"\."TeacherWorkRules"/.test(statement));
      assert.deepEqual(
        [caps('POST a lesson with a teacher').length, caps('POST a lesson without a teacher').length],
        [1, 0],
        JSON.stringify({ with: sent['POST a lesson with a teacher'], without: sent['POST a lesson without a teacher'] }),
      );
      // The PATCH's first statement after BEGIN and the claims is the
      // publication lock with its argument, the school.
      for (const name of ['PATCH a new teacher', 'PATCH a drag', 'PATCH a drag back beside 8A']) {
        const first = sent[name].find((statement) => !/^(BEGIN|SELECT set_config)/.test(statement));
        assert.match(String(first), /app\.enter_grundschema_write\(\$1::uuid\)/, `${name} began with ${first}`);
      }
      // A drag reads no läsår row for the clash rule's roster basis or for a scan of every läsår: the one it reads is the year's numbering of its
      // stages, by id, for the board's rules (lesson-judge.ts), and nothing else of the year. Nor, in
      // a school without a cap or a day limit, a work rule or a post: the
      // gate rides on the school's statement.
      for (const name of ['PATCH a drag', 'PATCH a drag back beside 8A']) {
        const years = sent[name].filter((statement) => /^SELECT "public"\."AcademicYears"/.test(statement));
        assert.equal(years.length, 1, `${name} read AcademicYears ${years.length} times`);
        assert.match(years[0]!, /"gradeNumbering"/, `${name} read more of the year than its numbering`);
        const rules = sent[name].filter((statement) => /^SELECT "public"\."(TeacherWorkRules|TeacherEmployments)"/.test(statement));
        assert.deepEqual(rules, [], `${name} read a work rule or a post`);
      }
    } finally {
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-budget'`, [MARKER]);
    }
  });

  await check('(sö) Sök through the adapter: every word somewhere, case aside, a class and its pupils, and the people shown — no others — recorded as PEOPLE', async () => {
    const budget = await givenBudgetSchool(owner);
    try {
      const pupils = (await owner.query<{ id: string }>(`SELECT id FROM "Users" WHERE "studentGroupId" = $1 ORDER BY id`, [budget.class7a])).rows.map((row) => row.id);
      const search = new SearchService(api);
      // The marker is in every name and address of this school, "7a" only in the class's name: the teachers and 8A are left out.
      const view = await search.search(`${MARKER} 7a`, budget.admin);
      assert.deepEqual(view.groups.map((group) => group.name), [`${MARKER} 7A`]);
      assert.deepEqual(view.rooms, []);
      assert.deepEqual(view.people.map((person) => person.id).sort(), pupils);
      assert.deepEqual([...new Set(view.people.map((person) => person.className))], [`${MARKER} 7A`]);
      assert.equal(view.more, false);
      const recorded = (
        await owner.query<{ ids: string[] }>(
          `SELECT ARRAY(SELECT x::text FROM unnest("subjectIds") x ORDER BY x) AS ids FROM "PersonalDataAccess"
            WHERE "schoolId" = $1 AND "actorId" = $2 AND kind = 'PEOPLE'`,
          [budget.schoolId, budget.admin.userId],
        )
      ).rows.map((row) => row.ids);
      assert.deepEqual(recorded, [pupils]);
      // What ILIKE reads as a pattern is a letter like any other here, both ways: it finds the name that holds it and nothing that only the pattern would reach.
      await owner.query(`INSERT INTO "Rooms" (id, "schoolId", name, "updatedAt") VALUES (gen_random_uuid(), $1, $2, now())`, [budget.schoolId, `${MARKER} A_1 100% \\b`]);
      for (const text of ['a_1 100%', '\\b']) assert.deepEqual((await search.search(text, budget.admin)).rooms.map((room) => room.name), [`${MARKER} A_1 100% \\b`], text);
      for (const text of ['%%', `${MARKER.slice(0, -1)}_`, `${MARKER.slice(0, 2)}%7a`]) {
        const none = await search.search(text, budget.admin);
        assert.deepEqual([none.groups, none.rooms, none.people], [[], [], []], text);
      }
    } finally {
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-budget'`, [MARKER]);
    }
  });

  await check('(z2) the ordinance\'s lydelse is asked for by the year\'s first day: ONE statement for a läsår it does not reach, TWO for one it does, and the days at its edges are the right ones', async () => {
    // Counted at pg's Client.query, through the API's own role. A relation read is a statement of its own under Prisma 7 and is sent for
    // a parent that was not found too, so the bands are read as a query of their own, and only when a lydelse was found (review of #404, M-3).
    const budget = await givenBudgetSchool(owner);
    const earlier = `${MARKER}-earlier-lydelse`;
    try {
      const reach = async (day: string) => {
        let versions: Awaited<ReturnType<typeof readScopeVersions>> = [];
        const sent = await statementsDuring(async () => {
          versions = await api.withRls(budget.admin, (tx) => readScopeVersions(tx, day));
        });
        return {
          codes: versions.map((one) => one.code),
          bands: versions.map((one) => one.bands.length),
          statements: sent
            .filter((statement) => /^SELECT "public"\."AssignmentScope(Versions|Bands)"/.test(statement))
            .map((statement) => (/^SELECT "public"\."AssignmentScopeVersions"/.test(statement) ? 'versions' : 'bands')),
        };
      };
      const none = { codes: [], bands: [], statements: ['versions'] };
      const reached = { codes: ['SFS2026:1487'], bands: [2], statements: ['versions', 'bands'] };
      assert.deepEqual(await reach('2026-08-17'), none, 'a läsår before the ordinance sent more than the one statement');
      assert.deepEqual(await reach('2027-06-30'), none, 'the day before the ordinance takes effect');
      assert.deepEqual(await reach('2027-07-01'), reached, 'the day the ordinance takes effect');
      assert.deepEqual(await reach('2096-08-13'), reached, 'a läsår long after');
      // A lydelse that ends on 2027-06-30 holds that day (validTo is its last day, inclusive), and the next one takes over the day after.
      await owner.query(
        `INSERT INTO "AssignmentScopeVersions" (code, sfs, title, "validFrom", "validTo", source) VALUES ($1, 'x', 'x', '2020-01-01', '2027-06-30', 'x')`,
        [earlier],
      );
      assert.deepEqual((await reach('2027-06-30')).codes, [earlier], 'the last day of a lydelse is its own');
      assert.deepEqual((await reach('2027-07-01')).codes, ['SFS2026:1487'], 'the first day of the next is its own');
      assert.deepEqual((await reach('2020-01-01')).codes, [earlier], 'the first day of the earlier one');
      assert.deepEqual((await reach('2019-12-31')).codes, [], 'the day before the earlier one');
    } finally {
      await owner.query('DELETE FROM "AssignmentScopeVersions" WHERE code = $1', [earlier]);
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-budget'`, [MARKER]);
    }
  });

  await check('(z3) two admins giving one teacher a row each, the school asking only the ordinance\'s highest level: the second waits for the first and is refused (409 STAFF_TEACHER_OVER_SCOPE)', async () => {
    // The post lock has to be taken for THIS question alone: a school that has turned the over-target question OFF would otherwise let both
    // pass, each reading the teacher under the edge (review of #404). A 100 % post in åk 7 has the upper edge 600 h; a row of 8 lessons a
    // week of 60 minutes is about 350 h of the year, so one fits and two do not.
    const budget = await givenBudgetSchool(owner);
    try {
      await owner.query(
        `UPDATE "StaffingPolicies" SET "qualificationMode" = 'OFF', "overAllocationMode" = 'OFF', "assignmentScopeMode" = 'REFUSE' WHERE "schoolId" = $1`,
        [budget.schoolId],
      );
      const second = (
        await owner.query<{ id: string }>(
          `INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`,
          [budget.schoolId, `${MARKER} budget fysik`],
        )
      ).rows[0]!.id;
      const teacher = budget.teachers[2]!;
      const row = (subjectId: string) =>
        ({ academicYearId: budget.yearId, subjectId, studentGroupId: budget.class7a, teacherId: teacher, lessonsPerWeek: 8, minutesPerLesson: 60 }) as never;
      const parked = deferred<number>();
      const release = deferred<void>();
      const holder = new TeachingRequirementsService({
        withRls: <T>(user: AuthenticatedUser, fn: (tx: PrismaClient) => Promise<T>) =>
          api.withRls(user, async (tx) => {
            const result = await fn(tx);
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            parked.resolve(pid);
            await release.promise;
            return result;
          }),
      } as unknown as PrismaService).create(row(budget.subject), budget.admin);
      const holderPid = await parked.promise;
      const rival = new TeachingRequirementsService(api).create(row(second), budget.admin).then(() => null, (error: unknown) => error);
      for (let tries = 0; ; tries++) {
        const { rows } = await owner.query<{ pid: number }>('SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid)) LIMIT 1', [holderPid]);
        if (rows[0]) break;
        assert.ok(tries < 500, 'the second admin never waited for the first');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      release.resolve();
      await holder;
      const refused = await rival;
      assert.ok(refused instanceof ConflictException, summarise(refused));
      const body = refused.getResponse() as { code?: string; params?: { role?: string; limit?: string } };
      assert.equal(body.code, 'STAFF_TEACHER_OVER_SCOPE');
      assert.deepEqual([body.params?.role, body.params?.limit], ['TEACHER', '600']);
      const written = await owner.query('SELECT 1 FROM "TeachingRequirements" WHERE "academicYearId" = $1 AND "teacherId" = $2', [budget.yearId, teacher]);
      assert.equal(written.rowCount, 1, 'the second row was written beside the first');
    } finally {
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-budget'`, [MARKER]);
    }
  });

  // ---- Staffing Fas 3: avstämning, historik, faktor och /duties, in a school of their own.
  {
    const f3 = await givenFas3School(owner);
    const notifications = {
      childrenToName: async () => new Map(),
      recipientsForLessons: async () => [],
      recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []),
      notifyUsers: async () => undefined,
    } as unknown as NotificationsService;
    const realtime = { notifyMasterTimetableChanged: () => undefined, notifyLessonChanged: async () => undefined } as unknown as RealtimeService;
    try {
      await check('(ö1) avstämning: statement E credits the rows on held lessons through the real adapter — lead and co-teacher at their percentages, the vikarie at 100 %, a lead beside a vikarie nobody — and a teacher gets their own row alone', async () => {
        const loads = new StaffingLoadService(api);
        const range = { academicYearId: f3.yearId, from: f3.dayAt(-20), to: f3.dayAt(10) };
        const admin = await loads.delivered(range, f3.admin);
        const row = (userId: string) => admin.teachers.find((teacher) => teacher.userId === userId);
        assert.deepEqual(
          [row(f3.t1.id), row(f3.t2.id), row(f3.t3.id)].map((teacher) =>
            teacher && [teacher.delivered, teacher.substituteMinutes, teacher.coveredByOthersMinutes, teacher.lostMinutes, teacher.aheadMinutes, teacher.deliveredLessons, teacher.displacedLessons],
          ),
          [
            // t1: L1 and the mentorstid lesson held; L2 and L4 covered; L3 lost; L6 ahead; L4's LEAD displaced.
            // The legacy LEAD rows beside a vikarie on the cancelled L7 and the coming L8 charge t1 nothing.
            [120, 0, 120, 60, 60, 2, 1],
            // t2 at 50 %: L1; L2 and L4 covered; L3 lost; L6 ahead.
            [30, 0, 60, 30, 30, 1, 0],
            // t3 the vikarie: L2 and L4 at 100 %; L7 lost and L8 ahead, theirs alone.
            [120, 120, 0, 60, 60, 2, 0],
          ],
          'a LEAD beside a SUBSTITUTE was charged lost or coming minutes — one lesson counted twice',
        );
        assert.ok(admin.notices.some((notice) => notice.code === 'STAFFING_LEAD_BESIDE_SUBSTITUTE' && notice.params.lessons === 1));
        assert.deepEqual(
          admin.groupLosses.map((loss) => [loss.studentGroupId, loss.subjectId, loss.cancelledTeacherUnavailable, loss.lessons]),
          [[f3.class7a, f3.ma, 120, 2]],
        );
        // The teachers' bortfall is the group's, not twice it.
        assert.equal(admin.totals?.lostMinutes, 60 + 30 + 60);
        assert.equal(admin.totals?.delivered, 270);

        const own = await loads.delivered(range, f3.teacher(f3.t1));
        assert.deepEqual(own.teachers.map((teacher) => teacher.userId), [f3.t1.id]);
        assert.deepEqual(own.groupLosses, []);
        assert.equal(own.totals, null);
        const mine = own.teachers[0]!;
        const theirs = row(f3.t1.id)!;
        assert.deepEqual(
          [mine.planned, mine.scheduled, mine.delivered, mine.coveredByOthersMinutes, mine.lostMinutes, mine.displacedLessons],
          [theirs.planned, theirs.scheduled, theirs.delivered, theirs.coveredByOthersMinutes, theirs.lostMinutes, null],
        );
        // The rows Postgres hands back are the types the module reads.
        const rows = await api.withRls(f3.admin, (tx) =>
          tx.$queryRaw<{ minutes: unknown; lessons: unknown; extraGroupIds: unknown }[]>(
            staffingCreditStatement(
              { schoolId: f3.schoolId, academicYearId: f3.yearId, yearStart: f3.dayAt(-60), yearEnd: f3.dayAt(200), asOf: new Date() },
              { from: range.from, to: range.to },
              null,
            ),
          ),
        );
        assert.ok(rows.length > 0 && rows.every((r) => typeof r.minutes === 'number' && typeof r.lessons === 'number'));
        assert.ok(rows.every((r) => r.extraGroupIds === null || Array.isArray(r.extraGroupIds)));
      });

      await check('(ö2) a master lesson’s new teacher is not written beside a vikarie, and naming the vikarie as the lead is no longer a P2002 (C5b)', async () => {
        const lessons = new MasterLessonsService(api, realtime, notifications);
        const calendar = new CalendarLessonsService(api, realtime, notifications);
        await calendar.assignSubstitute(f3.future.withSub, { teacherId: f3.t3.id }, f3.admin);
        const rowsOf = async (lesson: string) =>
          (
            await owner.query<{ teacherId: string; role: string }>(
              `SELECT "teacherId", role::text AS role FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = $1 ORDER BY role, "teacherId"`,
              [lesson],
            )
          ).rows.map((r) => [r.teacherId, r.role]);
        assert.deepEqual(await rowsOf(f3.future.withSub), [[f3.t3.id, 'SUBSTITUTE']]);

        await lessons.update(f3.future.master, { teacherId: f3.t2.id }, f3.admin);
        assert.deepEqual(await rowsOf(f3.future.withSub), [[f3.t3.id, 'SUBSTITUTE']], 'the new lead was written beside the vikarie');
        assert.deepEqual(await rowsOf(f3.future.plain), [[f3.t2.id, 'LEAD']], 'a lesson without a vikarie did not get the new lead');

        // The vikarie as the new lead: one row each, no unique violation.
        await lessons.update(f3.future.master, { teacherId: f3.t3.id }, f3.admin);
        assert.deepEqual(await rowsOf(f3.future.withSub), [[f3.t3.id, 'SUBSTITUTE']]);
        assert.deepEqual(await rowsOf(f3.future.plain), [[f3.t3.id, 'LEAD']]);
      });

      await check('(ö3) a tjänst’s history through the real adapter: every service write a version by the admin, a no-op none, a teacher reads their own, the owner rewrites nothing, and a person deleted takes theirs', async () => {
        const employments = new TeacherEmploymentsService(api);
        const duties = new TeacherDutiesService(api);
        const versionsOf = async (userId: string) =>
          (
            await owner.query<{ version: number; entity: string; action: string; actorId: string | null }>(
              `SELECT version, entity::text AS entity, action::text AS action, "actorId" FROM "TeacherEmploymentLogs"
                WHERE "userId" = $1 AND "academicYearId" = $2 ORDER BY version`,
              [userId, f3.yearId],
            )
          ).rows;
        const startAt = (await versionsOf(f3.t2.id)).length;
        await employments.upsert(f3.t2.id, f3.yearId, { employmentPercent: 75 }, f3.admin);
        await employments.upsert(f3.t2.id, f3.yearId, { employmentPercent: 75 }, f3.admin);
        await employments.upsert(f3.t2.id, f3.yearId, { employmentPercent: 75, reductionPercent: 5 }, f3.admin);
        const duty = await duties.create(
          { userId: f3.t2.id, academicYearId: f3.yearId, kind: 'RASTVAKT', label: `${MARKER} f3 vakt`, minutesPerWeek: 30 },
          f3.admin,
        );
        await duties.update(duty.id, { minutesPerWeek: 45 }, f3.admin);
        await duties.remove(duty.id, f3.admin);
        const written = (await versionsOf(f3.t2.id)).slice(startAt);
        assert.deepEqual(
          written.map((v) => [v.entity, v.action, v.actorId]),
          [
            ['EMPLOYMENT', 'UPDATE', f3.admin.userId],
            ['EMPLOYMENT', 'UPDATE', f3.admin.userId],
            ['DUTY', 'CREATE', f3.admin.userId],
            ['DUTY', 'UPDATE', f3.admin.userId],
            ['DUTY', 'DELETE', f3.admin.userId],
          ],
          'the writes are not exactly five versions (the identical PUT must write none)',
        );
        const all = await versionsOf(f3.t2.id);
        assert.deepEqual(all.map((v) => v.version), all.map((_, i) => i + 1), 'versions have a gap');

        const history = await employments.history(f3.t2.id, f3.yearId, f3.admin);
        assert.equal(history.entries[0]!.version, all.length);
        assert.deepEqual(history.entries.find((e) => e.entity === 'EMPLOYMENT' && e.action === 'UPDATE' && e.changes.some((c) => c.field === 'reductionPercent'))!.changes, [
          { field: 'reductionPercent', before: 0, after: 5 },
        ]);
        // The teacher: their own through the service and through RLS; a colleague's 403.
        assert.equal((await employments.history(f3.t2.id, f3.yearId, f3.teacher(f3.t2))).entries.length, history.entries.length);
        await assert.rejects(employments.history(f3.t2.id, f3.yearId, f3.teacher(f3.t1)), ForbiddenException);
        const seen = await api.withRls(f3.teacher(f3.t1), (tx) => tx.teacherEmploymentLog.findMany({ select: { userId: true } }));
        assert.ok(seen.length > 0 && seen.every((r) => r.userId === f3.t1.id), 'a teacher read a colleague’s history through RLS');

        // The owner rewrites nothing: the guards hold for the role RLS does not bind.
        for (const statement of [
          `UPDATE "TeacherEmploymentLogs" SET "actorId" = NULL WHERE "userId" = $1`,
          `DELETE FROM "TeacherEmploymentLogs" WHERE "userId" = $1`,
          `INSERT INTO "TeacherEmploymentLogs" ("schoolId", "userId", "academicYearId", version, entity, "entityId", action, after)
           SELECT "schoolId", "userId", "academicYearId", 999, entity, "entityId", 'CREATE', '{}'::jsonb FROM "TeacherEmploymentLogs" WHERE "userId" = $1 ORDER BY id LIMIT 1`,
        ]) {
          await assert.rejects(owner.query(statement, [f3.t2.id]), (error: { code?: string }) => error.code === 'TL403');
        }
        // Nor empties it: TRUNCATE fires no row guard, the statement guard refuses it.
        await assert.rejects(owner.query(`TRUNCATE "TeacherEmploymentLogs"`), (error: { code?: string }) => error.code === 'TL403');

        // A note written is a version; its text is never in the history.
        await employments.upsert(f3.t2.id, f3.yearId, { employmentPercent: 75, reductionPercent: 5, note: `${MARKER} hemlig` }, f3.admin);
        const kept = await owner.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM "TeacherEmploymentLogs"
            WHERE "userId" = $1 AND (COALESCE(before::text, '') || COALESCE(after::text, '')) LIKE '%hemlig%'`,
          [f3.t2.id],
        );
        assert.equal(kept.rows[0]!.n, 0, 'a note’s text was kept in the history');
        const noted = await employments.history(f3.t2.id, f3.yearId, f3.admin);
        assert.deepEqual(noted.entries[0]!.changes, [{ field: 'noteChanged', before: null, after: true }]);

        // A person deleted, with a post, a slot-holding uppdrag and a mentorship: works, and takes their history.
        await owner.query(`DELETE FROM "Users" WHERE id = $1`, [f3.t4.id]);
        assert.equal((await versionsOf(f3.t4.id)).length, 0, 'a deleted person left history behind');
      });

      await check('(ö4) /ss12000/v1/duties under the service principal: the active year’s posts of active users as Duty objects, the mentorship, no nedsättning ever, the percentage only with the opt-in', async () => {
        const ss12000 = new Ss12000Service(api);
        const off = await ss12000.duties(f3.schoolId);
        const keys = (duty: object) => Object.keys(duty).sort();
        assert.ok(off.data.length >= 2);
        assert.ok(off.data.every((duty) => !('dutyPercent' in duty) && !('hoursPerYear' in duty) && duty.dutyRole === 'Lärare'));
        assert.ok(!JSON.stringify(off).includes('reduction'));
        const t1 = off.data.find((duty) => duty.person.id === f3.t1.id)!;
        assert.deepEqual(t1.assignmentRole, [
          { group: { id: f3.class7a }, assignmentRoleType: 'Mentor', startDate: f3.dayAt(-60), endDate: f3.dayAt(200) },
        ]);
        assert.ok(keys(t1).every((key) => ['id', 'meta', 'person', 'assignmentRole', 'dutyAt', 'dutyRole', 'signature', 'startDate', 'endDate'].includes(key)));
        assert.ok(!off.data.some((duty) => duty.person.id === f3.inactive.id), 'an inactive user’s post was exported');

        await owner.query(`UPDATE "StaffingPolicies" SET "shareEmploymentWithIntegrations" = true WHERE "schoolId" = $1`, [f3.schoolId]);
        const on = await ss12000.duties(f3.schoolId);
        const t1On = on.data.find((duty) => duty.person.id === f3.t1.id)!;
        // t1's post is 100 % with 20 % nedsättning: the post, never the difference.
        assert.equal(t1On.dutyPercent, 100);
        assert.equal(t1On.hoursPerYear, 1767);
        await owner.query(`UPDATE "StaffingPolicies" SET "shareEmploymentWithIntegrations" = false WHERE "schoolId" = $1`, [f3.schoolId]);
      });

      await check('(ö5) a subject’s Faktor round-trips as a number, and under FACTOR the load and the scheduled horizon charge minutes × factor through the real adapter', async () => {
        const subjects = new SubjectsService(api);
        const loads = new StaffingLoadService(api);
        const before = await loads.load(f3.yearId, 'planned', f3.admin);
        const updated = await subjects.update(f3.ma, { loadFactor: 0.7 }, f3.admin);
        assert.equal(updated.loadFactor, 0.7);
        const minutes = await loads.load(f3.yearId, 'planned', f3.admin);
        assert.deepEqual(JSON.stringify(minutes), JSON.stringify(before), 'a factor moved a MINUTES school’s figures');
        await owner.query(`UPDATE "StaffingPolicies" SET "loadModel" = 'FACTOR' WHERE "schoolId" = $1`, [f3.schoolId]);
        try {
          const factor = await loads.load(f3.yearId, 'planned', f3.admin);
          const t1 = (report: typeof factor) => report.teachers.find((teacher) => teacher.userId === f3.t1.id)!;
          assert.equal(factor.loadModel, 'FACTOR');
          assert.equal(t1(factor).assignedMinutesPerWeek, Math.round(t1(before).assignedMinutesPerWeek * 0.7));
          assert.equal(factor.totals.lessonMinutesPerWeek, before.totals.lessonMinutesPerWeek);
          const scheduled = await loads.load(f3.yearId, 'scheduled', f3.admin);
          assert.equal(scheduled.horizon, 'scheduled');
          assert.equal(scheduled.listsComputed, false);
          const own = await loads.load(f3.yearId, 'scheduled', f3.teacher(f3.t1));
          assert.deepEqual(own.teachers.map((teacher) => teacher.userId), [f3.t1.id]);
        } finally {
          await owner.query(`UPDATE "StaffingPolicies" SET "loadModel" = 'MINUTES' WHERE "schoolId" = $1`, [f3.schoolId]);
          await subjects.update(f3.ma, { loadFactor: 1 }, f3.admin);
        }
      });

      await check('(ö7) a post’s period through the real adapter (20261022120000): written under the post’s lock, its dates as days, an overlap a 409 from the service and from the EXCLUDE alike, read with the post by its teacher alone, a stretch in the report, and a version of its own', async () => {
        const employments = new TeacherEmploymentsService(api);
        const loads = new StaffingLoadService(api);
        const from = f3.dayAt(7);
        const created = await employments.createPeriod(f3.t2.id, f3.yearId, { validFrom: from, employmentPercent: 50 }, f3.admin);
        assert.deepEqual(
          { ...created, id: undefined, employmentId: undefined },
          { id: undefined, employmentId: undefined, validFrom: from, validTo: null, employmentPercent: 50, reductionPercent: 0, teachingTargetMinutesPerWeek: null },
        );
        // The service's own overlap answer, naming the other period.
        await assert.rejects(
          employments.createPeriod(f3.t2.id, f3.yearId, { validFrom: f3.dayAt(30), validTo: f3.dayAt(60), employmentPercent: 60 }, f3.admin),
          (error: unknown) => error instanceof ConflictException && JSON.stringify(error.getResponse()).includes('EMPLOYMENT_PERIOD_OVERLAP'),
        );
        // A writer past the service meets the EXCLUDE: 23P01 through the
        // adapter, the same 409 from rethrowPeriodError.
        const overlap = await api
          .withRls(f3.admin, (tx) =>
            tx.teacherEmploymentPeriod.create({
              data: {
                schoolId: f3.schoolId,
                employmentId: created.employmentId,
                userId: f3.t2.id,
                academicYearId: f3.yearId,
                validFrom: new Date(`${f3.dayAt(30)}T00:00:00.000Z`),
                employmentPercent: 60,
              },
            }),
          )
          .then(
            () => null,
            (error: unknown) => error,
          );
        assert.equal(sqlStateOf(overlap), '23P01', summarise(overlap));
        assert.throws(() => rethrowPeriodError(overlap), ConflictException);

        // Read with the post: by the admin, by its teacher, never by a colleague.
        const listed = (await employments.list(f3.yearId, f3.admin)).find((post) => post.userId === f3.t2.id)!;
        assert.deepEqual(listed.periods.map((period) => [period.validFrom, period.employmentPercent]), [[from, 50]]);
        assert.equal((await employments.list(f3.yearId, f3.teacher(f3.t2)))[0]!.periods.length, 1);
        const colleague = await api.withRls(f3.teacher(f3.t1), (tx) => tx.teacherEmploymentPeriod.findMany());
        assert.deepEqual(colleague, [], 'a teacher read a colleague’s period through RLS');

        // The report: the post in two stretches, the period's own target.
        const report = await loads.load(f3.yearId, 'planned', f3.admin);
        const t2 = report.teachers.find((teacher) => teacher.userId === f3.t2.id)!;
        // t2's post as (ö3) left it; the period's 50 % of the riktmärke 1080.
        const baseTarget = Math.round((1080 * (listed.employmentPercent - listed.reductionPercent)) / 100 / 5) * 5;
        assert.deepEqual(t2.periods.map((period) => [period.kind, period.targetMinutesPerWeek]), [['BASE', baseTarget], ['PERIOD', 540]]);
        assert.equal(t2.periods[1]!.from, from);

        // Its versions, and gone again.
        await employments.updatePeriod(created.id, { validFrom: from, employmentPercent: 60 }, f3.admin);
        await employments.removePeriod(created.id, f3.admin);
        const history = await employments.history(f3.t2.id, f3.yearId, f3.admin);
        assert.deepEqual(
          history.entries.filter((entry) => entry.entity === 'PERIOD').map((entry) => entry.action),
          ['DELETE', 'UPDATE', 'CREATE'],
        );
        assert.deepEqual(
          history.entries.find((entry) => entry.entity === 'PERIOD' && entry.action === 'UPDATE')!.changes,
          [{ field: 'employmentPercent', before: 50, after: 60 }],
        );
        assert.equal((await employments.list(f3.yearId, f3.admin)).find((post) => post.userId === f3.t2.id)!.periods.length, 0);
      });
    } finally {
      // (ö6) as the owner: a school with posts, uppdrag and their history deletes whole.
      await owner.query(`DELETE FROM "Schools" WHERE id = $1`, [f3.schoolId]);
    }
    await check('(ö6) a school with posts, uppdrag and history deletes whole, and leaves no history', async () => {
      assert.equal((await owner.query('SELECT 1 FROM "TeacherEmploymentLogs" WHERE "schoolId" = $1', [f3.schoolId])).rowCount, 0);
    });
  }

  await check('(j) raw reads the code relies on come back as the types it compares', async () => {
    // assertRlsIsEnforceable's statement. It tests the two attributes for
    // truth, so a 'f' string would refuse every boot, and it compares the
    // count with > 0, which a bigint would still pass but a string would not.
    const [role] = await api.$queryRaw<
      { name: unknown; rolsuper: unknown; rolbypassrls: unknown; unforcedOwnedTables: unknown }[]
    >`
      SELECT current_user::text AS name,
             r.rolsuper,
             r.rolbypassrls,
             (SELECT count(*)::int
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = 'public'
                 AND c.relkind = 'r'
                 AND NOT c.relforcerowsecurity
                 AND c.relowner = r.oid) AS "unforcedOwnedTables"
        FROM pg_roles r
       WHERE r.rolname = current_user
    `;
    assert.deepEqual(role, {
      name: 'app_authenticated',
      rolsuper: false,
      rolbypassrls: false,
      unforcedOwnedTables: 0,
    });

    // users.service.ts reads the stored role and class raw and compares them
    // with enum strings and uuids.
    const [pupil] = await api.withRls(admin, (tx) =>
      tx.$queryRaw<{ role: unknown; studentGroupId: unknown }[]>`
        SELECT "role", "studentGroupId"
        FROM "Users"
        WHERE "id" = ${fixture.pupilId}::uuid
        FOR NO KEY UPDATE
      `,
    );
    assert.equal(pupil?.role, 'STUDENT');
    assert.match(String(pupil?.studentGroupId), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.equal(typeof pupil?.studentGroupId, 'string');

    // No raw read in src/ returns a bigint, numeric or json column — every
    // count is cast ::int. These pin what an uncast one gives, the same as
    // Prisma 5 gave, so the next raw read written against them is not a guess.
    const [types] = await api.$queryRaw<{ n: unknown; amount: unknown; doc: unknown }[]>`
      SELECT count(*) AS n, 1.50::numeric AS amount, '{"a": [1, "b"]}'::jsonb AS doc
    `;
    assert.equal(typeof types.n, 'bigint', `count(*) came back as ${shapeOf(types.n)}`);
    assert.ok(types.amount instanceof Prisma.Decimal, `numeric came back as ${shapeOf(types.amount)}`);
    assert.equal((types.amount as Prisma.Decimal).toString(), '1.5');
    assert.deepEqual(types.doc, { a: [1, 'b'] });
  });

  await publicationChecks(owner, api);
  await pendingLessonsChecks(owner, api);
  await draftChecks(owner, api);
  await equivalenceCheck(owner, api);
  await weekEdgeChecks(owner, api);
  await mealChecks(owner, api);
  await pastRowChecks(owner, api);
  await batchChecks(owner, api);
  await batchMoveChecks(owner, api);
  await batchMoveDirectChecks(owner, api);
  await avbokningFlyttChecks(owner, api, MARKER, check);
  await transactionTimeChecks(owner, api, MARKER, check);
  await reversePlanChecks(owner, api, MARKER, check);
  await viewerChecks(owner, api);
  await coverChecks(owner, api, open, appUrl);
  await kravWritesChecks(owner, api, MARKER, check);
  await teacherDayChecks(owner, api);
  await familyPushChecks(owner, api, MARKER, check);
  await ss12000SyncChecks(owner, api, MARKER, check);
  await ss12000ProviderChecks(owner, api, MARKER, check);
  await gallringChecks(owner, api, MARKER, check);
  await lasloggChecks(owner, api, MARKER, check);
  await guardianAttendanceChecks(owner, api, MARKER, check);
  await ownAttendanceChecks(owner, api, MARKER, check);
  await ownAbsenceChecks(owner, api, MARKER, check);
  await pupilDayChecks(owner, api, MARKER, check);
  await callHomeChecks(owner, api, MARKER, check);
  await leftSchoolChecks(owner, api, MARKER, check);
  await absenceWatchChecks(owner, api, MARKER, check);
  await reportingRateChecks(owner, api, MARKER, check);
  await absenceStatsChecks(owner, api, MARKER, check);
  await calendarFeedChecks(owner, api, MARKER, check);
  await noticeChildrenChecks(owner, api, MARKER, check);
  await generateQueueChecks(owner, api, MARKER, check);
  await suggestionsChecks(owner, api, MARKER, check);
  await leaveChecks(owner, api, MARKER, check);
  await skolenheterChecks(owner, api, MARKER, check);
  await adminAreaChecks(owner, api, MARKER, check, open, appUrl);
  await huvudmanChecks(owner, api, check);
  await deladeChecks(owner, api, check);
  await scbFileChecks(owner, api, MARKER, check);
  await ss12000NarvaroChecks(owner, api, MARKER, check);
  await scheduleCandidateChecks(owner, api, MARKER, check, open, appUrl);
  await tioarigChecks(owner, api, MARKER, check);
  await lessonLogChecks(owner, api, MARKER, check);
  await scheduleActivityChecks(owner, api, MARKER, check);
  await scheduleActivityPublicationChecks(owner, api, MARKER, check);
  await examChecks(owner, api, MARKER, check);
  await rastvaktChecks(owner, api, MARKER, check);
  await rastvaktProposalChecks(owner, api, MARKER, check);
  await rastvaktReadingChecks(owner, api, MARKER, check);
  await tenantKeyChecks(owner, api, MARKER, check);
  await coverRequestsChecks(owner, api, MARKER, check);
  await krislageChecks(owner, api, MARKER, check);
  await kvittensChecks(owner, api, MARKER, check);
  await ledighetspolicyChecks(owner, api, MARKER, check);
  await lessonMoveChecks(owner, api, MARKER, check);
  await checklistorChecks(owner, api, MARKER, check);
  await skolansDagChecks(owner, api, MARKER, check);
  await klasslarareChecks(owner, api, MARKER, check);
  await elevlistanChecks(owner, api, MARKER, check);
  await massvalChecks(owner, api, MARKER, check);
  await pagingOrderChecks(owner, api, MARKER, check);
  // Förlägg i veckan: the year's week of förläggningar, as each profile reads it.
  await placementWeekChecks(owner, api, MARKER, check);
  // Förlägg i veckan: the judge against the contract fixture the web's mirror of it is held to (vv9).
  await placementMirrorChecks(owner, api, MARKER, check);
  // Generera and the grundschema point back to the week: the post's id on a refusal's line, and what the board says the grundschema holds (vv10, vv11).
  await placementBackChecks(owner, api, MARKER, check);
  // Administratör som lärare, gatewayens halva: what the gateway makes of the mark and of TE409 and TE410, and the deadlock of a mark.
  await teachesGatewayChecks(owner, api, MARKER, check, open, appUrl);
  // Administratör som lärare, del 4: krisläge, mentor och rapporteringsgrad som lärare, genom de riktiga tjänsterna.
  await teachesPr4Checks(owner, api, MARKER, check);
  // Kolumnmappning: a school's saved column mappings through the real service and the arms, and the requirements import by signature.
  await importTemplatesChecks(owner, api, MARKER, check);
  // Behörighet som i ett annat ämne: the pointer through the real service, the trigger's refusal through the adapter, two writers at once, and the readers on real rows.
  await behorighetChecks(owner, api, MARKER, check);
  // Släppt för motorn: a school's release of posts through the real service and the arms, and the second confirmation of Föreslå bemanning.
  await slapptChecks(owner, api, MARKER, check);
  // Lärarval F3: the search for the choice of teachers that eases the week, through the real services, the lease, the arms and the sweep's door.
  await sokningChecks(owner, api, MARKER, check);
  // Ägarbyte: a post that changed teacher at a date, its lesson cut in two, read by the load, Att lägga, Generera and Håll resten, in a school of its own.
  await agarbyteChecks(owner, api, check);
}


/** The throwaway school (w) and (x) roll and activate, created as the owner, filled as its admin. */
interface StaffingSchool {
  schoolId: string;
  adminId: string;
  adminAuthId: string;
  /** Posts in the source year: t1 with a nedsättning, t2 with a target override, t3 deactivated after. t4 has none. */
  t1: { id: string; authId: string };
  t2: { id: string; authId: string };
  t3: { id: string; authId: string };
  t4: { id: string; authId: string };
  sourceYearId: string;
  /** Set by (å) and (ä) while a successor exists, for the sweep's sake. */
  targetYearId: string;
}

/**
 * (å) and (ä)'s school: an active source year with 7A (continues) and 9A
 * (graduates), a pupil in each, and its staffing written through the real
 * services — so the slots are the builder's: t1 a mentorskap of 7A with an
 * APT-like Tuesday slot and a rastvakt with a Thursday slot, t2 a mentorskap
 * of 9A, t3 an ANNAT and then deactivated.
 */
async function givenStaffingSchool(owner: Client): Promise<StaffingSchool> {
  const one = async <T extends object>(sql: string, params: unknown[]): Promise<T> =>
    (await owner.query<T>(sql, params)).rows[0];
  const school = await one<{ id: string }>(
    `INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`,
    [`${MARKER} rulltj`, `${MARKER}-rulltj`],
  );
  const person = (role: string, email: string, groupId: string | null = null) =>
    one<{ id: string; authId: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, 'Probe', 'Tjänst', $3::"UserRole", gen_random_uuid(), true, $4, now()) RETURNING id, "authId"`,
      [school.id, `${MARKER}-${email}@example.invalid`, role, groupId],
    );
  const admin = await person('SCHOOL_ADMIN', 'tj-admin');
  const t1 = await person('TEACHER', 'tj-t1');
  const t2 = await person('TEACHER', 'tj-t2');
  const t3 = await person('TEACHER', 'tj-t3');
  const t4 = await person('TEACHER', 'tj-t4');
  const principal: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL' };
  const api = prismaServiceFor(requiredEnv('DATABASE_URL'));
  try {
    const year = await new AcademicYearsService(api).create(
      { name: `${MARKER} tj källa`, startDate: '2093-08-17', endDate: '2094-06-12', isActive: true },
      principal,
    );
    const groups = await api.withRls(principal, async (tx) => ({
      g7a: await tx.studentGroup.create({ data: { schoolId: school.id, academicYearId: year.id, name: `${MARKER} 7A`, gradeLevel: 7 } }),
      g9a: await tx.studentGroup.create({ data: { schoolId: school.id, academicYearId: year.id, name: `${MARKER} 9A`, gradeLevel: 9 } }),
    }));
    await person('STUDENT', 'tj-p1', groups.g7a.id);
    await person('STUDENT', 'tj-p2', groups.g9a.id);

    const employments = new TeacherEmploymentsService(api);
    await employments.upsert(t1.id, year.id, { employmentPercent: 100, reductionPercent: 10, signature: 'TJ1', note: 'probe tj ett' }, principal);
    await employments.upsert(
      t2.id,
      year.id,
      { employmentPercent: 80, contractKind: 'SEMESTER', teachingTargetMinutesPerWeek: 900, signature: 'TJ2' },
      principal,
    );
    await employments.upsert(t3.id, year.id, { employmentPercent: 50, signature: 'TJ3' }, principal);
    const duties = new TeacherDutiesService(api);
    await duties.create(
      {
        userId: t1.id,
        academicYearId: year.id,
        kind: 'MENTORSKAP',
        label: `Mentor ${MARKER} 7A`,
        minutesPerWeek: 60,
        studentGroupId: groups.g7a.id,
        blockedSlot: { dayOfWeek: 2, startTime: '15:00', endTime: '15:30' },
      },
      principal,
    );
    await duties.create(
      {
        userId: t1.id,
        academicYearId: year.id,
        kind: 'RASTVAKT',
        label: 'Rastvakt',
        minutesPerWeek: 30,
        countsAsTeaching: true,
        note: 'probe tj vakt',
        blockedSlot: { dayOfWeek: 4, startTime: '12:00', endTime: '12:30' },
      },
      principal,
    );
    await duties.create(
      { userId: t2.id, academicYearId: year.id, kind: 'MENTORSKAP', label: `Mentor ${MARKER} 9A`, minutesPerWeek: 60, studentGroupId: groups.g9a.id },
      principal,
    );
    await duties.create({ userId: t3.id, academicYearId: year.id, kind: 'ANNAT', label: 'Bibliotek', minutesPerWeek: 30 }, principal);
    await owner.query('UPDATE "Users" SET "isActive" = false WHERE id = $1', [t3.id]);
    return { schoolId: school.id, adminId: admin.id, adminAuthId: admin.authId, t1, t2, t3, t4, sourceYearId: year.id, targetYearId: '' };
  } finally {
    await api.$disconnect();
  }
}

async function dropStaffingTriggers(owner: Client): Promise<void> {
  await owner.query('DROP TRIGGER IF EXISTS probe_tj_refuse ON "TeacherDuties"');
  await owner.query('DROP FUNCTION IF EXISTS public.probe_tj_refuse()');
  await owner.query('DROP TRIGGER IF EXISTS probe_tj_repoint ON "AvailabilityConstraints"');
  await owner.query('DROP FUNCTION IF EXISTS public.probe_tj_repoint()');
}

interface EnrolmentSchool {
  schoolId: string;
  adminId: string;
  adminAuthId: string;
  prevYearId: string;
  p4: string;
  p1: string;
  p2: string;
  foreignGroupId: string;
  /** The school's local today, the start of the rolled year (50 days ago), and the old year's end + 1. */
  today: string;
  currentStart: string;
  prevEnd1: string;
  rolloverOptions: { name: string; startDate: string; endDate: string; graduatingGradeLevel: number; renumber2028: boolean };
}

/**
 * (u5)'s school: an ACTIVE year that ended 60 days ago, with 7A (p1, p2, and
 * p4, who is inactive) and 9A (p3, who graduates). Its rollover is a year
 * that began 50 days ago, so the activation is a late first one — the case
 * the class history's hint exists for. Dates relative to the real day: the
 * trigger's "today" is the database's, not an injected one.
 */
async function givenEnrolmentSchool(owner: Client): Promise<EnrolmentSchool> {
  const one = async <T extends object>(sql: string, params: unknown[]): Promise<T> =>
    (await owner.query<T>(sql, params)).rows[0];
  const day = await one<{ today: string; start: string; prevStart: string; prevEnd: string; prevEnd1: string; end: string }>(
    `SELECT t::text AS today, (t - 50)::text AS start, (t - 400)::text AS "prevStart", (t - 60)::text AS "prevEnd",
            (t - 59)::text AS "prevEnd1", (t + 250)::text AS "end"
       FROM (SELECT (now() AT TIME ZONE 'Europe/Stockholm')::date AS t) d`,
    [],
  );
  const school = await one<{ id: string }>(
    `INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`,
    [`${MARKER} elevhistorik`, `${MARKER}-elevhistorik`],
  );
  const year = await one<{ id: string }>(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, $2, $3::date, $4::date, true, 'NIOARIG', now()) RETURNING id`,
    [school.id, `${MARKER} eh förra`, day.prevStart, day.prevEnd],
  );
  const group = (name: string, grade: number) =>
    one<{ id: string }>(
      `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
       VALUES ($1, $2, $3, 'CLASS', $4, now()) RETURNING id`,
      [school.id, year.id, `${MARKER} eh ${name}`, grade],
    );
  const g7a = await group('7A', 7);
  const g9a = await group('9A', 9);
  const person = (role: string, email: string, groupId: string | null = null) =>
    one<{ id: string; authId: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, 'Probe', 'EH', $3::"UserRole", gen_random_uuid(), true, $4, now()) RETURNING id, "authId"`,
      [school.id, `${MARKER}-eh-${email}@example.invalid`, role, groupId],
    );
  const admin = await person('SCHOOL_ADMIN', 'admin');
  const p1 = await person('STUDENT', 'p1', g7a.id);
  const p2 = await person('STUDENT', 'p2', g7a.id);
  await person('STUDENT', 'p3', g9a.id);
  const p4 = await person('STUDENT', 'p4', g7a.id);
  await owner.query('UPDATE "Users" SET "isActive" = false WHERE id = $1', [p4.id]);
  const foreign = await one<{ id: string }>(
    `SELECT g.id FROM "StudentGroups" g JOIN "Schools" s ON s.id = g."schoolId"
      WHERE s.slug = 'rls-fixture-school' AND g.name = 'RLS Fixture Class'`,
    [],
  );
  return {
    schoolId: school.id,
    adminId: admin.id,
    adminAuthId: admin.authId,
    prevYearId: year.id,
    p1: p1.id,
    p2: p2.id,
    p4: p4.id,
    foreignGroupId: foreign.id,
    today: day.today,
    currentStart: day.start,
    prevEnd1: day.prevEnd1,
    // Dates follow the real day, so from 2028-08-20 to 2029-08-04 this
    // rollover crosses HT 2028. The school shows no form and keeps its
    // numbering then (ROLLOVER_2028_NOT_RENUMBERED); the reform is
    // probe-tioarig.ts's, on fixed dates.
    rolloverOptions: { name: `${MARKER} eh i år`, startDate: day.start, endDate: day.end, graduatingGradeLevel: 9, renumber2028: false },
  };
}

interface RolloverSchool {
  schoolId: string;
  adminId: string;
  adminAuthId: string;
  teacherId: string;
  teacherAuthId: string;
  sourceYearId: string;
  group7a: string;
  groupMa7: string;
  subjectId: string;
  breakId: string;
  /** Åk 7 of the source year follows this DRAFT, åk 9 the decided plan. */
  draftPlanId: string;
  decidedPlanId: string;
}

async function givenRolloverSchool(owner: Client, grundskolaVersionId: string): Promise<RolloverSchool> {
  const one = async <T extends object>(sql: string, params: unknown[]): Promise<T> =>
    (await owner.query<T>(sql, params)).rows[0];
  const school = await one<{ id: string }>(
    `INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`,
    [`${MARKER} rullgw`, `${MARKER}-rullgw`],
  );
  const person = (role: string, email: string, groupId: string | null = null) =>
    one<{ id: string; authId: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, 'Probe', 'Rull', $3::"UserRole", gen_random_uuid(), true, $4, now()) RETURNING id, "authId"`,
      [school.id, `${MARKER}-${email}@example.invalid`, role, groupId],
    );
  const admin = await person('SCHOOL_ADMIN', 'rull-admin');
  const teacher = await person('TEACHER', 'rull-teacher');
  const principal: AuthenticatedUser = {
    authId: admin.authId,
    userId: admin.id,
    schoolId: school.id,
    role: Role.SCHOOL_ADMIN,
    adminProfile: 'FULL',
  };
  const api = prismaServiceFor(requiredEnv('DATABASE_URL'));
  try {
    const year = await new AcademicYearsService(api).create(
      { name: `${MARKER} rull källa`, startDate: '2093-08-17', endDate: '2094-06-12', isActive: true },
      principal,
    );
    const made = await api.withRls(principal, async (tx) => {
      const group = (name: string, gradeLevel: number, kind: 'CLASS' | 'TEACHING_GROUP' = 'CLASS') =>
        tx.studentGroup.create({ data: { schoolId: school.id, academicYearId: year.id, name, gradeLevel, kind } });
      const g7a = await group(`${MARKER} 7A`, 7);
      const g9a = await group(`${MARKER} 9A`, 9);
      const ma7 = await group(`${MARKER} Ma7`, 7, 'TEACHING_GROUP');
      const subject = await tx.subject.create({ data: { schoolId: school.id, name: `${MARKER} matematik` } });
      const lov = await tx.schoolBreak.create({
        data: {
          schoolId: school.id,
          academicYearId: year.id,
          name: 'Höstlov',
          startDate: new Date('2093-10-26T00:00:00Z'),
          endDate: new Date('2093-10-30T00:00:00Z'),
        },
      });
      await tx.availabilityConstraint.create({
        data: {
          schoolId: school.id,
          resourceType: 'STUDENT_GROUP',
          studentGroupId: g7a.id,
          dayOfWeek: 5,
          startTime: new Date('1970-01-01T13:00:00Z'),
          endTime: new Date('1970-01-01T15:00:00Z'),
        },
      });
      return { g7a, g9a, ma7, subject, lov };
    });
    await new TeachingRequirementsService(api).create(
      {
        academicYearId: year.id,
        subjectId: made.subject.id,
        studentGroupId: made.g7a.id,
        teacherId: teacher.id,
        lessonsPerWeek: 2,
        minutesPerLesson: 60,
        startDate: '2094-01-11',
        endDate: '2094-06-12',
      },
      principal,
    );
    // Timplan per årskurs, written after the year exists (so the create's
    // defaults, with no decided plan yet, attached nothing): åk 7 on a draft,
    // åk 9 on a decided plan, åk 8 on none.
    const timplans = new LocalTimplansService(api);
    const draft = await timplans.create(
      { name: `${MARKER} rull utkast`, schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: grundskolaVersionId },
      principal,
    );
    const decided = await timplans.create(
      { name: `${MARKER} rull beslutad`, schoolForm: 'GRUNDSKOLA', nationalTimplanVersionId: grundskolaVersionId },
      principal,
    );
    await timplans.replaceEntries(
      decided.id,
      { entries: [{ subjectId: made.subject.id, gradeLevel: 9, minutesPerWeek: 120 }] },
      principal,
    );
    await timplans.decide(decided.id, { decisionNote: MARKER }, principal);
    await new AcademicYearTimplansService(api).replace(
      year.id,
      {
        timplans: [
          { gradeLevel: 7, localTimplanId: draft.id },
          { gradeLevel: 9, localTimplanId: decided.id },
        ],
      },
      principal,
    );
    // Pupils: two in 7A, one in 9A (who graduates), and one in Ma7 from 7A
    // and one from 9A (who is not carried into Ma8). p4 is in 7A but inactive.
    const p1 = await person('STUDENT', 'rull-p1', made.g7a.id);
    await person('STUDENT', 'rull-p2', made.g7a.id);
    const p3 = await person('STUDENT', 'rull-p3', made.g9a.id);
    const p4 = await person('STUDENT', 'rull-p4', made.g7a.id);
    await owner.query('UPDATE "Users" SET "isActive" = false WHERE id = $1', [p4.id]);
    await api.withRls(principal, (tx) =>
      tx.studentGroupMember.createMany({
        data: [p1, p3].map((pupil) => ({ schoolId: school.id, studentGroupId: made.ma7.id, studentId: pupil.id })),
      }),
    );
    return {
      schoolId: school.id,
      adminId: admin.id,
      adminAuthId: admin.authId,
      teacherId: teacher.id,
      teacherAuthId: teacher.authId,
      sourceYearId: year.id,
      group7a: made.g7a.id,
      groupMa7: made.ma7.id,
      subjectId: made.subject.id,
      breakId: made.lov.id,
      draftPlanId: draft.id,
      decidedPlanId: decided.id,
    };
  } finally {
    await api.$disconnect();
  }
}

/** Every row of the source year a rollover could touch, and the school's pupils, as one checksum. */
async function sourceChecksum(owner: Client, yearId: string): Promise<string> {
  const { rows } = await owner.query<{ sum: string }>(
    `WITH groups AS (SELECT id FROM "StudentGroups" WHERE "academicYearId" = $1)
     SELECT md5(coalesce(string_agg(x, '|' ORDER BY x), '')) AS sum FROM (
       SELECT to_jsonb(y)::text AS x FROM "AcademicYears" y WHERE y.id = $1
       UNION ALL SELECT to_jsonb(g)::text FROM "StudentGroups" g WHERE g."academicYearId" = $1
       UNION ALL SELECT to_jsonb(m)::text FROM "StudentGroupMembers" m WHERE m."studentGroupId" IN (SELECT id FROM groups)
       UNION ALL SELECT to_jsonb(r)::text FROM "TeachingRequirements" r WHERE r."academicYearId" = $1
       UNION ALL SELECT to_jsonb(b)::text FROM "SchoolBreaks" b WHERE b."academicYearId" = $1
       UNION ALL SELECT to_jsonb(c)::text FROM "AvailabilityConstraints" c WHERE c."studentGroupId" IN (SELECT id FROM groups)
       UNION ALL SELECT to_jsonb(t)::text FROM "AcademicYearTimplans" t WHERE t."academicYearId" = $1
       UNION ALL SELECT to_jsonb(e)::text FROM "TeacherEmployments" e WHERE e."academicYearId" = $1
       UNION ALL SELECT to_jsonb(d)::text FROM "TeacherDuties" d WHERE d."academicYearId" = $1
       UNION ALL SELECT to_jsonb(c)::text FROM "AvailabilityConstraints" c
         WHERE c.id IN (SELECT s."availabilityConstraintId" FROM "TeacherDutySlots" s
                          JOIN "TeacherDuties" d ON d.id = s."teacherDutyId" WHERE d."academicYearId" = $1)
       UNION ALL SELECT to_jsonb(s)::text FROM "TeacherDutySlots" s
         WHERE s."teacherDutyId" IN (SELECT id FROM "TeacherDuties" WHERE "academicYearId" = $1)
       UNION ALL SELECT to_jsonb(u)::text FROM "Users" u
         WHERE u."schoolId" = (SELECT "schoolId" FROM "AcademicYears" WHERE id = $1)
     ) rows`,
    [yearId],
  );
  return rows[0].sum;
}

async function dropRolloverTrigger(owner: Client): Promise<void> {
  await owner.query('DROP TRIGGER IF EXISTS probe_rull_refuse ON "TeachingRequirements"');
  await owner.query('DROP FUNCTION IF EXISTS public.probe_rull_refuse()');
}

// ---- setup

async function findFixture(owner: Client): Promise<Fixture> {
  const school = await onlyRow<{ id: string }>(
    owner,
    `SELECT id FROM "Schools" WHERE slug = 'demo-skola'`,
    [],
    'the demo school (npm run db:seed)',
  );
  const admin = await onlyRow<{ id: string; authId: string }>(
    owner,
    `SELECT id, "authId" FROM "Users"
      WHERE "schoolId" = $1 AND role = 'SCHOOL_ADMIN' AND "isActive" AND "authId" IS NOT NULL
      ORDER BY email LIMIT 1`,
    [school.id],
    'an active SCHOOL_ADMIN of the demo school',
  );
  const room = await onlyRow<{ id: string }>(
    owner,
    `SELECT id FROM "Rooms" WHERE "schoolId" = $1 AND NOT "requiresApproval" ORDER BY name LIMIT 1`,
    [school.id],
    'a room of the demo school that needs no approval',
  );
  const constraint = await onlyRow<{ id: string }>(
    owner,
    `SELECT id FROM "AvailabilityConstraints" WHERE "schoolId" = $1 ORDER BY id LIMIT 1`,
    [school.id],
    'an availability constraint of the demo school',
  );
  const activeYear = await onlyRow<{ id: string; endDate: string }>(
    owner,
    `SELECT id, "endDate"::text AS "endDate" FROM "AcademicYears" WHERE "schoolId" = $1 AND "isActive"`,
    [school.id],
    'the demo school’s active academic year',
  );
  const pupil = await onlyRow<{ id: string }>(
    owner,
    `SELECT id FROM "Users"
      WHERE "schoolId" = $1 AND role = 'STUDENT' AND "studentGroupId" IS NOT NULL
      ORDER BY email LIMIT 1`,
    [school.id],
    'a pupil with a class in the demo school',
  );
  const foreignYear = await onlyRow<{ id: string }>(
    owner,
    `SELECT y.id FROM "AcademicYears" y JOIN "Schools" s ON s.id = y."schoolId"
      WHERE s.slug = 'rls-fixture-school' AND y.name = 'RLS Fixture Year'`,
    [],
    'the RLS fixture school’s year (run scripts/test/run-rls-tests.sh first)',
  );

  const grundskola = await onlyRow<{ id: string }>(
    owner,
    `SELECT id FROM "NationalTimplanVersions" WHERE code = 'SFS2023:945/B1'`,
    [],
    'bilaga 1 of the national timplan (migration 20261006090000)',
  );
  const grundskola2028 = await onlyRow<{ id: string }>(
    owner,
    `SELECT id FROM "NationalTimplanVersions" WHERE code = 'SFS2025:729'`,
    [],
    'the 2028 grundskola total (migration 20261006090000)',
  );

  return {
    grundskolaVersionId: grundskola.id,
    grundskola2028VersionId: grundskola2028.id,
    schoolId: school.id,
    admin: {
      authId: admin.authId,
      userId: admin.id,
      schoolId: school.id,
      role: Role.SCHOOL_ADMIN,
      adminProfile: 'FULL',
    },
    roomId: room.id,
    constraintId: constraint.id,
    activeYearId: activeYear.id,
    activeYearEnd: activeYear.endDate,
    pupilId: pupil.id,
    foreignYearId: foreignYear.id,
  };
}

/** Removes what the probe writes. Narrow enough to touch nothing else. */
async function sweep(owner: Client, schoolId: string): Promise<void> {
  await owner.query('DELETE FROM "RoomBookings" WHERE title = $1', [MARKER]);
  // Elev- och vårdnadshavarytan's school, whole, for a run that stopped inside it.
  await sweepFamilySchool(owner, MARKER);
  // The SS12000 consumer's school, whole, likewise.
  await sweepSs12000School(owner, MARKER);
  // Gallring's school and its JobRuns row, likewise.
  await sweepGallringSchool(owner, MARKER);
  // The läslogg's school, likewise.
  await sweepLasloggSchool(owner, MARKER);
  await sweepGuardianAttendanceSchool(owner, MARKER);
  await sweepOwnAttendanceSchool(owner, MARKER);
  await sweepOwnAbsenceSchool(owner, MARKER);
  await sweepPupilDaySchool(owner, MARKER);
  await sweepCallHomeSchool(owner, MARKER);
  await sweepLeftSchoolSchool(owner, MARKER);
  // Frånvarobevakning's school, likewise.
  await sweepAbsenceWatchSchool(owner, MARKER);
  await sweepReportingRateSchool(owner, MARKER);
  // Frånvarostatistiks two schools, likewise.
  await sweepAbsenceStatsSchool(owner, MARKER);
  // Kalenderprenumeration's school, likewise.
  await sweepCalendarFeedSchool(owner, MARKER);
  await sweepNoticeChildrenSchool(owner, MARKER);
  await sweepGenerateQueueSchool(owner, MARKER);
  // Åtgärdsförslag vid vägran's two schools, likewise.
  await sweepSuggestionsSchools(owner, MARKER);
  // Mentorns ledighetsbeslut's two schools, likewise.
  await sweepLeaveSchool(owner, MARKER);
  // Skolenheter's school, likewise.
  await sweepSkolenheterSchool(owner, MARKER);
  // Roller i skolan's school, likewise.
  await sweepRollerSchool(owner, MARKER);
  // SCB-filen's school, likewise.
  await sweepScbSchool(owner, MARKER);
  // SS12000-närvaro's school, likewise.
  await sweepSs12000NarvaroSchool(owner, MARKER);
  // Tioårig grundskola's school, likewise.
  await sweepTioarigSchool(owner, MARKER);
  // Lektionslogg's school, likewise.
  await sweepLessonLogSchool(owner, MARKER);
  await sweepScheduleActivitySchool(owner, MARKER);
  await sweepScheduleActivityPublicationSchools(owner, MARKER);
  await sweepExamSchool(owner, MARKER);
  await sweepRastvaktSchool(owner, MARKER);
  // The tenant keys' two schools, likewise.
  await sweepTenantKeySchools(owner, MARKER);
  await sweepCoverRequestsSchool(owner, MARKER);
  // Krisläge's school, likewise.
  await sweepKrislageSchool(owner, MARKER);
  // Kvittens' school, likewise.
  await sweepKvittensSchool(owner, MARKER);
  // The order of a page's school, likewise.
  await sweepPagingSchool(owner, MARKER);
  // Ledighetspolicyns school, likewise.
  await sweepLedighetspolicySchool(owner, MARKER);
  // Elevens lektion för dagen's school, likewise.
  await sweepLessonMovesSchool(owner, MARKER);
  // Checklistor's school, likewise.
  await sweepChecklistorSchool(owner, MARKER);
  // Skolans dag's school, likewise.
  await sweepSkolansDagSchool(owner, MARKER);
  // Klasslärarens schema's school, likewise.
  await sweepKlasslarareSchool(owner, MARKER);
  // The schools of a batch taken back after a template moved, likewise.
  await sweepAvbokningFlyttSchools(owner, MARKER);
  await sweepTransactionTimeSchool(owner, MARKER);
  await sweepReversePlanSchool(owner, MARKER);
  // Kolumnmappning's three schools, likewise.
  await sweepImportTemplatesSchools(owner, MARKER);
  await sweepKravSchool(owner, MARKER);
  // Behörighet som i ett annat ämne's two schools, likewise.
  await sweepBehorighetSchools(owner, MARKER);
  // Släppt för motorn's three schools, likewise.
  await sweepSlapptSchools(owner, MARKER);
  await sweepSokningSchools(owner, MARKER);
  // Elevlistan i uppföljningen's school, likewise.
  await sweepElevlistanSchool(owner, MARKER);
  // Massåtgärder's school, likewise.
  await sweepMassvalSchool(owner, MARKER);
  // Förlägg i veckan's two schools, likewise.
  await sweepPlacementWeekSchools(owner, MARKER);
  // The contract fixture's schools, likewise.
  await sweepPlacementMirrorSchools(owner, MARKER);
  // The way back to the week's school, likewise.
  await sweepPlacementBackSchools(owner, MARKER);
  // Administratör som lärare, gatewayens halva: its school, likewise.
  await sweepTeachesGatewaySchool(owner, MARKER);
  await sweepTeachesPr4School(owner, MARKER);
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-vikarie'`, [MARKER]);
  // Lärarens dag's school, whole, likewise.
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-lararensdag'`, [MARKER]);
  // Duties first: each one's links cascade, and TeacherDutySlots_take_their_block
  // deletes the slot with its link (the service writes the slot's reason as the bare word "Uppdrag", so a
  // reason match could not find them, and must not: it would take the seed's).
  await owner.query(`DELETE FROM "TeacherDuties" WHERE "schoolId" = $1 AND label LIKE $2 || '%'`, [schoolId, MARKER]);
  await owner.query(`DELETE FROM "AvailabilityConstraints" WHERE "schoolId" = $1 AND reason LIKE $2 || '%'`, [schoolId, MARKER]);
  // (s)'s next year, for a run that stopped before deleting it; its duties and slots go with it.
  await owner.query(`DELETE FROM "AcademicYears" WHERE "schoolId" = $1 AND name = $2 || ' nästa år'`, [schoolId, MARKER]);
  // (u)'s year, for a run that stopped first: its groups, rows and attachments go with it.
  await owner.query(`DELETE FROM "AcademicYears" WHERE "schoolId" = $1 AND name = $2 || ' p2'`, [schoolId, MARKER]);
  // (u3)'s and (u4)'s years: their groups, credits and calendar rows go with them.
  await owner.query(`DELETE FROM "AcademicYears" WHERE "schoolId" = $1 AND name IN ($2 || ' kredit', $2 || ' genomfört')`, [
    schoolId,
    MARKER,
  ]);
  // (v)'s chain and its throwaway school, for a run that stopped half-way;
  // the groups cascade, and the link triggers let the foreign keys clear.
  await owner.query(`DELETE FROM "AcademicYears" WHERE "schoolId" = $1 AND name LIKE $2 || ' rull %'`, [schoolId, MARKER]);
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-rullning'`, [MARKER]);
  // (w)/(x)'s school, whole, and (w)'s temporary trigger if a run died inside it.
  await dropRolloverTrigger(owner);
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-rullgw'`, [MARKER]);
  // (å)/(ä)'s school, whole, and their temporary triggers if a run died inside one.
  await dropStaffingTriggers(owner);
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-rulltj'`, [MARKER]);
  // (z)'s school, whole, for a run that stopped inside it.
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-budget'`, [MARKER]);
  // (ö)'s school, whole, for a run that stopped inside it.
  // (u5)'s school, whole, for a run that stopped inside it.
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-elevhistorik'`, [MARKER]);
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-fas3'`, [MARKER]);
  // The publicering checks' schools, whole, for a run that stopped inside them.
  await owner.query(
    `DELETE FROM "Schools" WHERE slug IN ($1 || '-publicering', $1 || '-utkast', $1 || '-tvilling-a', $1 || '-tvilling-b', $1 || '-avbokning', $1 || '-visare', $1 || '-inte-i-kalendern')`,
    [MARKER],
  );
  // (u2d)'s pupils and year, for a run that stopped inside it.
  await owner.query(`DELETE FROM "Users" WHERE "schoolId" = $1 AND email LIKE $2 || '-halva-%'`, [schoolId, MARKER]);
  await owner.query(`DELETE FROM "AcademicYears" WHERE "schoolId" = $1 AND name = $2 || ' halvor'`, [schoolId, MARKER]);
  // (u4)'s pupil, for a run that stopped before deleting it.
  await owner.query(`DELETE FROM "Users" WHERE "schoolId" = $1 AND email = $2 || '-gf@example.invalid'`, [schoolId, MARKER]);
  // The throwaway person (p) deletes through the service; this is for a run that stopped first.
  await owner.query(`DELETE FROM "Users" WHERE "schoolId" = $1 AND email = $2 || '-duty@example.invalid'`, [schoolId, MARKER]);
  // (t)'s attachment, for a run that stopped before detaching it: the plan
  // key is ON DELETE RESTRICT, so the plans below would not go while it stands.
  await owner.query(
    `DELETE FROM "AcademicYearTimplans" a USING "LocalTimplans" p
      WHERE p.id = a."localTimplanId" AND p."schoolId" = $1 AND p.name LIKE $2 || '%'`,
    [schoolId, MARKER],
  );
  // Plans before ANY probe subject: a decided plan's entries refuse the
  // subject's cascade (TIMPLAN_IS_DECIDED), and the plans' own cascade passes
  // the trigger. (u)'s subjects sit in a decided plan and match the
  // "MARKER %" subject delete below, so a (u) that stopped before removing
  // its plan made every later run fail here until this came first.
  await owner.query(`DELETE FROM "LocalTimplans" WHERE "schoolId" = $1 AND name LIKE $2 || '%'`, [schoolId, MARKER]);
  // (r): the person (their post goes with them), the two subjects (their
  // timplansposter go with them) and the policy row the probe created.
  await owner.query(`DELETE FROM "Users" WHERE "schoolId" = $1 AND email = $2 || '-staff@example.invalid'`, [schoolId, MARKER]);
  await owner.query(`DELETE FROM "Subjects" WHERE "schoolId" = $1 AND name LIKE $2 || ' %'`, [schoolId, MARKER]);
  await owner.query('DELETE FROM "StaffingPolicies" WHERE "schoolId" = $1 AND "fullTimeAnnualHours" = $2', [
    schoolId,
    PROBE_ANNUAL_HOURS,
  ]);
  await owner.query('DELETE FROM "Subjects" WHERE "schoolId" = $1 AND name = $2', [schoolId, MARKER]);
  await owner.query('DELETE FROM "Rasts" WHERE "schoolId" = $1 AND name = $2', [schoolId, MARKER]);
  for (const table of ['FrameTimes', 'LunchServings']) {
    await owner.query(
      `DELETE FROM "${table}"
        WHERE "schoolId" = $1 AND "minGradeLevel" = $2 AND "maxGradeLevel" = $3
          AND "dayOfWeek" = $4 AND "startTime" = $5::time`,
      [
        schoolId,
        PROBE_WINDOW.minGradeLevel,
        PROBE_WINDOW.maxGradeLevel,
        PROBE_WINDOW.dayOfWeek,
        PROBE_WINDOW.startTime,
      ],
    );
  }
}

async function onlyRow<T extends object>(
  owner: Client,
  sql: string,
  params: unknown[],
  what: string,
): Promise<T> {
  const { rows } = await owner.query<T>(sql, params);
  if (rows.length !== 1) {
    throw new Error(`Setup: expected ${what}, found ${rows.length} rows.`);
  }
  return rows[0];
}

// ---- helpers

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set; see the header of scripts/test/prisma-adapter-probe.ts.`);
  }
  return value;
}

/** A PrismaService built as Nest builds it — from DATABASE_URL — for this URL. */

/** (z)'s school: one active year, the rows its hot paths read, and their ids. */
interface Fas3Person {
  id: string;
  authId: string;
}

interface Fas3School {
  schoolId: string;
  yearId: string;
  admin: AuthenticatedUser & { userId: string };
  t1: Fas3Person;
  t2: Fas3Person;
  t3: Fas3Person;
  t4: Fas3Person;
  inactive: Fas3Person;
  teacher: (person: Fas3Person) => AuthenticatedUser;
  class7a: string;
  ma: string;
  dayAt: (offset: number) => string;
  future: { master: string; withSub: string; plain: string };
}

/**
 * Staffing Fas 3's school, as the owner: an active year around today, 7A,
 * Ma and a mentorstid subject outside the timplan, a Ma row t1 leads at
 * 100 % and t2 co-teaches at 50 %, its master lesson, and a calendar of
 * held, substituted, cancelled and coming lessons (ö1); a second master
 * with two future lessons (ö2); posts and a mentorship (ö3, ö4).
 */
async function givenFas3School(owner: Client): Promise<Fas3School> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-fas3'`, [MARKER]);
  // The publicering checks' schools, whole, for a run that stopped inside them.
  await owner.query(
    `DELETE FROM "Schools" WHERE slug IN ($1 || '-publicering', $1 || '-utkast', $1 || '-tvilling-a', $1 || '-tvilling-b', $1 || '-avbokning', $1 || '-visare', $1 || '-inte-i-kalendern')`,
    [MARKER],
  );
  const one = async <T extends object>(sql: string, params: unknown[]): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const DAY = 24 * 60 * 60 * 1000;
  const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  const dayAt = (offset: number) => new Date(today.getTime() + offset * DAY).toISOString().slice(0, 10);
  const school = await one<{ id: string }>(
    `INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`,
    [`${MARKER} fas3`, `${MARKER}-fas3`],
  );
  const person = (role: string, email: string, active = true) =>
    one<Fas3Person>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
       VALUES ($1, $2, 'Probe', 'Fas3', $3::"UserRole", gen_random_uuid(), $4, now()) RETURNING id, "authId"`,
      [school.id, `${MARKER}-fas3-${email}@example.invalid`, role, active],
    );
  const admin = await person('SCHOOL_ADMIN', 'admin');
  const t1 = await person('TEACHER', 't1');
  const t2 = await person('TEACHER', 't2');
  const t3 = await person('TEACHER', 't3');
  const t4 = await person('TEACHER', 't4');
  const inactive = await person('TEACHER', 'inactive', false);
  const year = await one<{ id: string }>(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, $2, $3::date, $4::date, true, 'NIOARIG', now()) RETURNING id`,
    [school.id, `${MARKER} fas3`, dayAt(-60), dayAt(200)],
  );
  const class7a = await one<{ id: string }>(
    `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
     VALUES ($1, $2, '7A', 'CLASS', 7, now()) RETURNING id`,
    [school.id, year.id],
  );
  const ma = await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, 'Matematik', now()) RETURNING id`, [school.id]);
  const mentor = await one<{ id: string }>(
    `INSERT INTO "Subjects" ("schoolId", name, "countsTowardTimplan", "updatedAt") VALUES ($1, 'Mentorstid', false, now()) RETURNING id`,
    [school.id],
  );
  await owner.query(`INSERT INTO "StaffingPolicies" ("schoolId", "fullTimeTeachingMinutesPerWeek", "updatedAt") VALUES ($1, 1080, now())`, [school.id]);
  for (const [who, percent, reduction] of [[t1, 100, 20], [t2, 100, 0], [t3, 50, 0], [t4, 100, 0], [inactive, 100, 0]] as const) {
    await owner.query(
      `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "reductionPercent", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, now())`,
      [school.id, who.id, year.id, percent, reduction],
    );
  }
  await owner.query(
    `INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt")
     VALUES ($1, $2, $3, 'MENTORSKAP', 'Mentor 7A', 60, $4, now())`,
    [school.id, t1.id, year.id, class7a.id],
  );
  // t4, to be deleted with a post, a slot-holding uppdrag and a mentorship (ö3).
  const slot = await one<{ id: string }>(
    `INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "userId", "dayOfWeek", "startTime", "endTime", type, reason, "updatedAt")
     VALUES ($1, 'TEACHER', $2, 2, '15:00', '16:00', 'UNAVAILABLE', 'Uppdrag', now()) RETURNING id`,
    [school.id, t4.id],
  );
  const apt = await one<{ id: string }>(
    `INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "updatedAt")
     VALUES ($1, $2, $3, 'APT_KONFERENS', 'APT', 60, now()) RETURNING id`,
    [school.id, t4.id, year.id],
  );
  await owner.query(
    `INSERT INTO "TeacherDutySlots" ("schoolId", "teacherDutyId", "availabilityConstraintId") VALUES ($1, $2, $3)`,
    [school.id, apt.id, slot.id],
  );
  await owner.query(
    `INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt")
     VALUES ($1, $2, $3, 'MENTORSKAP', 'Mentor 7A bis', 30, $4, now())`,
    [school.id, t4.id, year.id, class7a.id],
  );
  await owner.query(
    `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "coTeacherId",
                                         "lessonsPerWeek", "minutesPerLesson", "teacherLoadPercent", "coTeacherLoadPercent", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6, 3, 60, 100, 50, now())`,
    [school.id, year.id, ma.id, class7a.id, t1.id, t2.id],
  );
  const master = (teacherId: string, coTeacherId: string | null, dayOfWeek: number) =>
    one<{ id: string }>(
      `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "coTeacherId", "dayOfWeek", "startTime", "endTime", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, '08:00', '09:00', now()) RETURNING id`,
      [school.id, year.id, ma.id, class7a.id, teacherId, coTeacherId, dayOfWeek],
    );
  const taught = await master(t1.id, t2.id, 1);
  const lesson = async (offset: number, status: string, rows: [Fas3Person, string][], options: { cause?: string; subjectId?: string; masterId?: string | null } = {}) => {
    const date = dayAt(offset);
    const row = await one<{ id: string }>(
      `INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "cancelCause", "updatedAt")
       VALUES ($1, $2, $3, $4, $5::date, $5::date + time '06:00', $5::date + time '07:00', $6::"LessonStatus", $7::"LessonCancelCause", now())
       RETURNING id`,
      [school.id, 'masterId' in options ? options.masterId : taught.id, options.subjectId ?? ma.id, class7a.id, date, status, options.cause ?? null],
    );
    for (const [who, role] of rows) {
      await owner.query(
        `INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, $4::"TeacherAssignmentRole")`,
        [school.id, row.id, who.id, role],
      );
    }
    return row.id;
  };
  await lesson(-14, 'SCHEDULED', [[t1, 'LEAD'], [t2, 'ASSISTANT']]);
  await lesson(-13, 'SCHEDULED', [[t3, 'SUBSTITUTE']]);
  await lesson(-12, 'CANCELLED', [[t1, 'LEAD'], [t2, 'ASSISTANT']], { cause: 'TEACHER_UNAVAILABLE' });
  await lesson(-11, 'SCHEDULED', [[t3, 'SUBSTITUTE'], [t1, 'LEAD']]);
  // Mentorstid, made by hand: no master, no row — t1's teaching at 100 %.
  await lesson(-10, 'SCHEDULED', [[t1, 'LEAD']], { subjectId: mentor.id, masterId: null });
  await lesson(5, 'SCHEDULED', [[t1, 'LEAD'], [t2, 'ASSISTANT']]);
  // Legacy rows (before C5b): a LEAD beside a vikarie on a lesson later
  // cancelled, and on one still ahead — the lost and coming minutes are the
  // vikarie's alone, never the lead's as well.
  await lesson(-9, 'CANCELLED', [[t3, 'SUBSTITUTE'], [t1, 'LEAD']], { cause: 'TEACHER_UNAVAILABLE' });
  await lesson(6, 'SCHEDULED', [[t3, 'SUBSTITUTE'], [t1, 'LEAD']]);
  // (ö2): a second master, t1 leading, with two lessons a month ahead.
  const second = await master(t1.id, null, 3);
  const withSub = await lesson(30, 'SCHEDULED', [[t1, 'LEAD']], { masterId: second.id });
  const plain = await lesson(37, 'SCHEDULED', [[t1, 'LEAD']], { masterId: second.id });
  return {
    schoolId: school.id,
    yearId: year.id,
    admin: { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL' },
    t1,
    t2,
    t3,
    t4,
    inactive,
    teacher: (who) => ({ authId: who.authId, userId: who.id, schoolId: school.id, role: Role.TEACHER }),
    class7a: class7a.id,
    ma: ma.id,
    dayAt,
    future: { master: second.id, withSub, plain },
  };
}

interface BudgetSchool {
  schoolId: string;
  admin: AuthenticatedUser;
  teachers: string[];
  lesson7a: string;
  requirement8a: string;
  class7a: string;
  calendarLesson: string;
  yearId: string;
  subject: string;
}

/** (z)'s school, as the owner: the paths it counts write nothing it needs again. */
async function givenBudgetSchool(owner: Client): Promise<BudgetSchool> {
  const one = async <T extends object>(sql: string, params: unknown[]): Promise<T> =>
    (await owner.query<T>(sql, params)).rows[0];
  const school = await one<{ id: string }>(
    `INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`,
    [`${MARKER} budget`, `${MARKER}-budget`],
  );
  const person = (role: string, email: string, groupId: string | null = null) =>
    one<{ id: string; authId: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, 'Probe', 'Budget', $3::"UserRole", gen_random_uuid(), true, $4, now()) RETURNING id, "authId"`,
      [school.id, `${MARKER}-budget-${email}@example.invalid`, role, groupId],
    );
  const admin = await person('SCHOOL_ADMIN', 'admin');
  const teachers = [await person('TEACHER', 't1'), await person('TEACHER', 't2'), await person('TEACHER', 't3'), await person('TEACHER', 't4')];
  const year = await one<{ id: string }>(
    // Nioårig by name: the school's 7A and its 7–9 behörigheter are that
    // numbering's, and a läsår from HT 2028 is otherwise filled in tioårig.
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, $2, '2096-08-13', '2097-06-11', true, 'NIOARIG', now()) RETURNING id`,
    [school.id, `${MARKER} budget`],
  );
  const group = (name: string, grade: number) =>
    one<{ id: string }>(
      `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt")
       VALUES ($1, $2, $3, $4, 'CLASS', now()) RETURNING id`,
      [school.id, year.id, `${MARKER} ${name}`, grade],
    );
  const g7a = await group('7A', 7);
  const g8a = await group('8A', 8);
  for (const [n, g] of [[1, g7a], [2, g7a], [3, g8a], [4, g8a]] as const) await person('STUDENT', `p${n}`, g.id);
  const subject = await one<{ id: string }>(
    `INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`,
    [school.id, `${MARKER} budget matematik`],
  );
  await owner.query(
    `INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt")
     VALUES ($1, true, '11:00', '13:00', 30, now())`,
    [school.id],
  );
  await owner.query(`INSERT INTO "StaffingPolicies" ("schoolId", "updatedAt") VALUES ($1, now())`, [school.id]);
  for (const teacher of teachers) {
    await owner.query(
      `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "updatedAt")
       VALUES ($1, $2, $3, 100, now())`,
      [school.id, teacher.id, year.id],
    );
    await owner.query(
      `INSERT INTO "TeacherSubjectQualifications" ("schoolId", "userId", "subjectId", "minGradeLevel", "maxGradeLevel", kind, "updatedAt")
       VALUES ($1, $2, $3, 7, 9, 'BEHORIG', now())`,
      [school.id, teacher.id, subject.id],
    );
  }
  const requirement = await one<{ id: string }>(
    `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, 2, 60, now()) RETURNING id`,
    [school.id, year.id, subject.id, g8a.id, teachers[0].id],
  );
  // 7A and 8A at the same hour, sharing no pupil and no teacher: a PATCH of
  // either reads both rosters and lands.
  const lesson = (groupId: string, teacherId: string) =>
    one<{ id: string }>(
      `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 3, '08:00', '09:00', now()) RETURNING id`,
      [school.id, year.id, subject.id, groupId, teacherId],
    );
  const l7a = await lesson(g7a.id, teachers[0].id);
  await lesson(g8a.id, teachers[2].id);
  const calendar = await one<{ id: string }>(
    `INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
     VALUES ($1, $2, $3, $4, '2096-10-17', '2096-10-17T06:00:00Z', '2096-10-17T07:00:00Z', now()) RETURNING id`,
    [school.id, l7a.id, subject.id, g7a.id],
  );
  await owner.query(
    `INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, 'LEAD')`,
    [school.id, calendar.id, teachers[0].id],
  );
  return {
    schoolId: school.id,
    admin: { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL' },
    teachers: teachers.map((teacher) => teacher.id),
    lesson7a: l7a.id,
    requirement8a: requirement.id,
    class7a: g7a.id,
    calendarLesson: calendar.id,
    yearId: year.id,
    subject: subject.id,
  };
}

/**
 * Every statement pg sends while `body` runs, counted at Client.query: what
 * reaches Postgres. Each cut to its first `width` characters, which name the
 * statement; a check that asks about a clause further in widens it.
 */
async function statementsDuring(body: () => Promise<unknown>, width = 120): Promise<string[]> {
  const sent: string[] = [];
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    sent.push(String(text).replace(/\s+/g, ' ').trim().slice(0, width));
    return query.apply(this, args);
  };
  try {
    await body();
  } finally {
    prototype.query = query;
  }
  return sent;
}

function prismaServiceFor(databaseUrl: string): PrismaService {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  try {
    return new PrismaService();
  } finally {
    process.env.DATABASE_URL = previous;
  }
}

function withConnectionLimit(databaseUrl: string, limit: number): string {
  const queryStart = databaseUrl.indexOf('?');
  const base = queryStart === -1 ? databaseUrl : databaseUrl.slice(0, queryStart);
  const params = new URLSearchParams(queryStart === -1 ? '' : databaseUrl.slice(queryStart + 1));
  params.set('connection_limit', String(limit));
  return `${base}?${params.toString()}`;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function sameInstant(label: string, model: unknown, raw: unknown): void {
  assert.ok(model instanceof Date, `${label}: the model API returned ${shapeOf(model)}, not a Date`);
  assert.ok(raw instanceof Date, `${label}: $queryRaw returned ${shapeOf(raw)}, not a Date`);
  assert.equal(
    raw.getTime(),
    model.getTime(),
    `${label}: $queryRaw read ${raw.toISOString()}, the model API ${model.toISOString()}`,
  );
}

/** The SQLSTATE a Prisma error carries, from the adapter's cause or the message. */
function sqlStateOf(error: unknown): string | undefined {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return undefined;
  const meta = error.meta as
    | { driverAdapterError?: { cause?: { originalCode?: unknown } } }
    | undefined;
  const original = meta?.driverAdapterError?.cause?.originalCode;
  if (typeof original === 'string') return original;
  return /Code: `([0-9A-Z]{5})`/.exec(error.message)?.[1];
}

function shapeOf(value: unknown): string {
  return `${typeof value} ${value instanceof Object ? value.constructor.name : ''} ${String(value)}`;
}

function summarise(error: unknown): string {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return `${error.name} ${error.code}: ${error.message} ${JSON.stringify(error.meta ?? {})}`;
  }
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

async function check(label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (error) {
    throw new ProbeFailure(label, error);
  }
  console.log(`ok   ${label}`);
}

// ---------------------------------------------------------------------------
// Vikarieplanering (20261012090000–20261012120000): absences, the board, its
// decisions and undo, the suggestions, the day proposal and its apply, the
// hour statement against Fas 3, the pool's place in readActiveStaff, the
// per-teacher lock under two connections, and the reason nowhere it must
// not be. In a school of its own, swept whole.
// ---------------------------------------------------------------------------

interface CoverSchool {
  schoolId: string;
  yearId: string;
  admin: AuthenticatedUser;
  teacher: (who: { id: string; authId: string }) => AuthenticatedUser;
  a: { id: string; authId: string };
  b: { id: string; authId: string };
  s1: { id: string; authId: string };
  s2: { id: string; authId: string };
  pool: { id: string; authId: string };
  class7a: string;
  class8a: string;
  ma: string;
  /** The coming school day the absence covers, and the lessons on it. */
  day: string;
  x1: string;
  x2: string;
  x3: string;
  y1: string;
  y2: string;
  /** A lesson three days ago, held. */
  held: string;
  heldDay: string;
}

async function givenCoverSchool(owner: Client): Promise<CoverSchool> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-vikarie'`, [MARKER]);
  const one = async <T extends object>(sql: string, params: unknown[]): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const DAY = 24 * 60 * 60 * 1000;
  const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  const dayAt = (offset: number) => new Date(today.getTime() + offset * DAY).toISOString().slice(0, 10);
  // A weekday at least two days ahead, so nothing about it has begun.
  let offset = 2;
  while ([0, 6].includes(new Date(`${dayAt(offset)}T00:00:00.000Z`).getUTCDay())) offset++;
  const day = dayAt(offset);
  const school = await one<{ id: string }>(
    `INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`,
    [`${MARKER} vikarie`, `${MARKER}-vikarie`],
  );
  const person = (role: string, email: string) =>
    one<{ id: string; authId: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
       VALUES ($1, $2, 'Probe', 'Vikarie', $3::"UserRole", gen_random_uuid(), true, now()) RETURNING id, "authId"`,
      [school.id, `${MARKER}-vik-${email}@example.invalid`, role],
    );
  const admin = await person('SCHOOL_ADMIN', 'admin');
  const a = await person('TEACHER', 'a');
  const b = await person('TEACHER', 'b');
  const s1 = await person('TEACHER', 's1');
  const s2 = await person('TEACHER', 's2');
  const pool = await person('TEACHER', 'pool');
  const year = await one<{ id: string }>(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, $2, $3::date, $4::date, true, 'NIOARIG', now()) RETURNING id`,
    [school.id, `${MARKER} vikarie`, dayAt(-60), dayAt(200)],
  );
  const group = (name: string, grade: number) =>
    one<{ id: string }>(
      `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
       VALUES ($1, $2, $3, 'CLASS', $4, now()) RETURNING id`,
      [school.id, year.id, name, grade],
    );
  const class7a = await group('7A', 7);
  const class8a = await group('8A', 8);
  // A subject weighed 1.5: the hour statement pays the clock, not the weight.
  const ma = await one<{ id: string }>(
    `INSERT INTO "Subjects" ("schoolId", name, "loadFactor", "updatedAt") VALUES ($1, 'Matematik', 1.5, now()) RETURNING id`,
    [school.id],
  );
  for (const who of [a, b, s1, s2]) {
    await owner.query(
      `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "updatedAt") VALUES ($1, $2, $3, 100, now())`,
      [school.id, who.id, year.id],
    );
  }
  await owner.query(`INSERT INTO "SubstitutePoolMembers" ("schoolId", "userId") VALUES ($1, $2)`, [school.id, pool.id]);
  await owner.query(
    `INSERT INTO "SubstituteAvailabilities" ("schoolId", "userId", date, "startTime", "endTime") VALUES ($1, $2, $3::date, '08:00', '16:00')`,
    [school.id, pool.id, day],
  );
  await owner.query(
    `INSERT INTO "TeacherSubjectQualifications" ("schoolId", "userId", "subjectId", "minGradeLevel", "maxGradeLevel", kind, "updatedAt")
     VALUES ($1, $2, $3, 7, 9, 'LEGITIMATION', now())`,
    [school.id, s2.id, ma.id],
  );
  const lesson = async (date: string, start: string, end: string, groupId: string, rows: [{ id: string }, string][]) => {
    const row = await one<{ id: string }>(
      `INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
       VALUES ($1, $2, $3, $4::date, ($4::date + $5::time) AT TIME ZONE 'Europe/Stockholm', ($4::date + $6::time) AT TIME ZONE 'Europe/Stockholm', 'SCHEDULED', now())
       RETURNING id`,
      [school.id, ma.id, groupId, date, start, end],
    );
    for (const [who, role] of rows) {
      await owner.query(
        `INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, $4::"TeacherAssignmentRole")`,
        [school.id, row.id, who.id, role],
      );
    }
    return row.id;
  };
  const x1 = await lesson(day, '09:00', '10:00', class7a.id, [[a, 'LEAD'], [b, 'ASSISTANT']]);
  const x2 = await lesson(day, '10:00', '11:00', class7a.id, [[a, 'LEAD']]);
  const x3 = await lesson(day, '11:00', '12:00', class8a.id, [[a, 'LEAD']]);
  await lesson(day, '09:00', '10:00', class8a.id, [[s1, 'LEAD']]);
  const y1 = await lesson(day, '13:00', '14:00', class7a.id, [[b, 'LEAD']]);
  const y2 = await lesson(day, '13:30', '14:30', class8a.id, [[b, 'LEAD']]);
  const heldDay = dayAt(-3);
  const held = await lesson(heldDay, '09:00', '10:00', class7a.id, [[a, 'LEAD']]);
  const principal = (who: { id: string; authId: string }, role: Role) => ({ authId: who.authId, userId: who.id, schoolId: school.id, role });
  return {
    schoolId: school.id,
    yearId: year.id,
    admin: principal(admin, Role.SCHOOL_ADMIN),
    teacher: (who) => principal(who, Role.TEACHER),
    a,
    b,
    s1,
    s2,
    pool,
    class7a: class7a.id,
    class8a: class8a.id,
    ma: ma.id,
    day,
    x1,
    x2,
    x3,
    y1,
    y2,
    held,
    heldDay,
  };
}

async function coverChecks(owner: Client, api: PrismaService, open: (url: string) => PrismaService, appUrl: string): Promise<void> {
  const school = await givenCoverSchool(owner);
  const realtime = {
    notifyLessonChanged: async () => undefined,
    notifyLessonsChanged: async () => undefined,
    notifyCoverBoardChanged: () => undefined,
  } as unknown as RealtimeService;
  const notifications = new NotificationsService(api, new NotificationDeliveryService(api));
  const calendar = new CalendarLessonsService(api, realtime, notifications);
  const cover = new CoverService(api, realtime, notifications, calendar);
  const absences = new TeacherAbsencesService(api, realtime, notifications, cover);
  const settings = new CoverSettingsService(api);
  const suggestions = new CoverSuggestionsService(api, cover);
  const reports = new CoverReportsService(api, cover);
  const rowsOf = async (lesson: string) =>
    (
      await owner.query<{ teacherId: string; role: string }>(
        `SELECT "teacherId", role::text AS role FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = $1 ORDER BY role, "teacherId"`,
        [lesson],
      )
    ).rows.map((r) => [r.teacherId, r.role]);
  const codeOf = (error: unknown) => {
    const body = (error as { getResponse?: () => unknown }).getResponse?.() as { code?: string } | undefined;
    return body?.code ?? summarise(error);
  };
  const outputs: unknown[] = [];
  let reasonId = '';
  let absenceId = '';

  try {
    await check('(æ1) an admin registers an absence through the real adapter: the school’s categories appear, the day’s lessons are derived OPEN, and a teacher without self-report is refused by the service and by RLS', async () => {
      const reasons = await settings.reasons(school.admin);
      assert.deepEqual(reasons.map((r) => r.builtin), ['SICK', 'CHILD_CARE', 'WORK_TRAVEL', 'PROFESSIONAL_DEVELOPMENT', 'OTHER']);
      assert.equal((await settings.reasons(school.admin)).length, 5, 'ensureDefaultReasons wrote the list twice');
      reasonId = reasons[0]!.id;
      const created = await absences.create({ userId: school.a.id, from: school.day, to: school.day, reasonId }, school.admin);
      absenceId = created.id;
      assert.equal(created.wholeDays, true);
      const [listed] = await absences.list({}, school.admin);
      assert.equal(listed?.reasonId, reasonId);
      assert.deepEqual(listed?.counts, { open: 3, covered: 0, cancelled: 0, handled: 0, passedOpen: 0 });

      await assert.rejects(
        absences.create({ userId: school.a.id, from: school.day, to: school.day }, school.teacher(school.a)),
        (error: unknown) => codeOf(error) === 'ABSENCE_SELF_REPORT_OFF',
      );
      // The database says the same, whatever the service says.
      await assert.rejects(
        api.withRls(school.teacher(school.b), (tx) =>
          tx.teacherAbsence.create({
            data: { schoolId: school.schoolId, userId: school.b.id, startsAt: new Date(Date.now() + 86_400_000), endsAt: new Date(Date.now() + 2 * 86_400_000), createdByUserId: school.b.id },
          }),
        ),
        (error: unknown) => /row-level security|42501/.test(summarise(error)),
      );
      // A colleague reads neither the absence nor its reason.
      const seen = await api.withRls(school.teacher(school.b), (tx) => tx.teacherAbsence.count());
      assert.equal(seen, 0);
      // An overlapping second absence is a 409 naming the period, never the reason.
      await assert.rejects(
        absences.create({ userId: school.a.id, from: school.day, to: school.day }, school.admin),
        (error: unknown) => {
          const body = (error as { getResponse: () => Record<string, unknown> }).getResponse();
          return body.code === 'ABSENCE_OVERLAPS' && !JSON.stringify(body).includes(reasonId);
        },
      );
    });

    await check('(æ2) the board derives the day’s pairs under the admin’s RLS and carries no reason; a TEACHER principal sees no absence and so no pair', async () => {
      const board = await cover.board(school.day, school.day, school.admin);
      outputs.push(board);
      assert.deepEqual(
        board.items.map((item) => [item.lessonId, item.status, item.absentRole]),
        [
          [school.x1, 'OPEN', 'LEAD'],
          [school.x2, 'OPEN', 'LEAD'],
          [school.x3, 'OPEN', 'LEAD'],
        ],
      );
      assert.deepEqual(board.summary, { open: 3, covered: 0, cancelled: 0, handled: 0, passedOpen: 0 });
      const asTeacher = await cover.board(school.day, school.day, school.teacher(school.b));
      assert.deepEqual([asTeacher.items, asTeacher.absences], [[], []]);
    });

    await check('(æ3) candidates never break a hard rule: the busy teacher and the absent one are excluded with their codes, the pool member inside their window is offered', async () => {
      let x1!: Awaited<ReturnType<CoverSuggestionsService['candidates']>>;
      const sent = await statementsDuring(async () => {
        x1 = await suggestions.candidates(school.x1, school.admin);
      });
      outputs.push(x1);
      // The läslogg: the candidates' load and counter (EMPLOYMENT), the absent one (STAFF_ABSENCES), last before COMMIT.
      const logs = sent.filter((statement) => statement.includes('app.personal_data_read('));
      assert.equal(logs.length, 2, JSON.stringify(sent));
      assert.equal(sent.lastIndexOf(logs[1]!), sent.length - 2);
      const employment = await owner.query<{ ids: string[] }>(
        `SELECT ARRAY(SELECT x::text FROM unnest("subjectIds") x) AS ids FROM "PersonalDataAccess"
          WHERE "schoolId" = $1 AND "actorId" = $2 AND kind = 'EMPLOYMENT'`,
        [school.schoolId, school.admin.userId],
      );
      assert.deepEqual(employment.rows.map((row) => [...row.ids].sort()), [x1.candidates.map((c) => c.userId).sort()]);
      const away = await owner.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM "PersonalDataAccess"
          WHERE "schoolId" = $1 AND "actorId" = $2 AND kind = 'STAFF_ABSENCES' AND $3::uuid = ANY("subjectIds")`,
        [school.schoolId, school.admin.userId, school.a.id],
      );
      assert.equal(away.rows[0]!.n, 1, 'the absent teacher was recorded more than once in the quarter-hour, or never');
      const excluded = new Map(x1.excluded.map((entry) => [entry.userId, entry.codes.map((c) => c.code)]));
      assert.deepEqual(excluded.get(school.s1.id), ['BUSY_LESSON']);
      assert.deepEqual(excluded.get(school.a.id), ['ON_LESSON', 'ABSENT']);
      assert.deepEqual(excluded.get(school.b.id), ['ON_LESSON']);
      const offered = x1.candidates.map((c) => c.userId);
      assert.ok(offered.includes(school.s2.id) && offered.includes(school.pool.id), JSON.stringify(x1.candidates));
      // The legitimerad colleague ahead of the pool vikarie.
      assert.equal(x1.candidates[0]!.userId, school.s2.id);
      assert.equal(x1.candidates[0]!.qualificationKind, 'LEGITIMATION');
      assert.equal(x1.candidates.find((c) => c.userId === school.pool.id)!.kind, 'POOL');
    });

    await check('(æ4) a board decision replaces only the absent teacher: the co-teacher stays, the decision holds exactly the removed row, the board says COVERED, and Ångra puts it back', async () => {
      await cover.decide(school.x1, { absenceId, kind: 'SUBSTITUTE', substituteId: school.s2.id, expected: 'OPEN' }, school.admin);
      assert.deepEqual(await rowsOf(school.x1), [[school.b.id, 'ASSISTANT'], [school.s2.id, 'SUBSTITUTE']]);
      const [decision] = (
        await owner.query<{ removedTeachers: unknown; decision: string; substituteId: string }>(
          `SELECT "removedTeachers", decision::text, "substituteId" FROM "TeacherAbsenceCovers" WHERE "calendarLessonId" = $1`,
          [school.x1],
        )
      ).rows;
      assert.deepEqual(decision, { removedTeachers: [{ teacherId: school.a.id, role: 'LEAD' }], decision: 'SUBSTITUTE', substituteId: school.s2.id });
      const board = await cover.board(school.day, school.day, school.admin);
      assert.equal(board.items.find((item) => item.lessonId === school.x1)?.status, 'COVERED');
      // The substitute's own notice: their cover, group and room, no reason.
      const notices = (
        await owner.query<{ type: string; meta: Record<string, unknown> }>(
          `SELECT type::text, meta FROM "Notifications" WHERE "userId" = $1 ORDER BY "createdAt"`,
          [school.s2.id],
        )
      ).rows;
      assert.deepEqual(notices.map((n) => [n.type, Object.keys(n.meta).sort()]), [
        ['LESSON_SUBSTITUTE', ['cover', 'groupName', 'roomName', 'startsAt', 'subjectName']],
      ]);
      // A stale expectation is refused and writes nothing.
      await assert.rejects(
        cover.decide(school.x1, { absenceId, kind: 'CANCELLED', expected: 'OPEN' }, school.admin),
        (error: unknown) => codeOf(error) === 'COVER_STALE',
      );
      await cover.undo(school.x1, absenceId, school.admin);
      assert.deepEqual(await rowsOf(school.x1), [[school.b.id, 'ASSISTANT'], [school.a.id, 'LEAD']]);
      const withdrawn = (
        await owner.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM "Notifications" WHERE "userId" = $1 AND type = 'LESSON_COVER_WITHDRAWN'`,
          [school.s2.id],
        )
      ).rows[0]!.n;
      assert.equal(withdrawn, 1, 'the removed substitute was not told');
    });

    await check('(æ5) the old PATCH without replacesTeacherId wipes both teachers as before, records the decision with both, and the board’s Ångra restores the co-teacher too', async () => {
      await calendar.assignSubstitute(school.x1, { teacherId: school.s2.id }, school.admin);
      assert.deepEqual(await rowsOf(school.x1), [[school.s2.id, 'SUBSTITUTE']]);
      const [decision] = (
        await owner.query<{ removedTeachers: { teacherId: string; role: string }[] }>(
          `SELECT "removedTeachers" FROM "TeacherAbsenceCovers" WHERE "calendarLessonId" = $1`,
          [school.x1],
        )
      ).rows;
      assert.deepEqual(
        [...decision!.removedTeachers].sort((p, q) => p.role.localeCompare(q.role)),
        [{ teacherId: school.b.id, role: 'ASSISTANT' }, { teacherId: school.a.id, role: 'LEAD' }],
      );
      await cover.undo(school.x1, absenceId, school.admin);
      assert.deepEqual(await rowsOf(school.x1), [[school.b.id, 'ASSISTANT'], [school.a.id, 'LEAD']]);
    });

    await check('(æ6) självstudier and the co-teacher: the note is the constant and comes back on undo; CO_TEACHER needs somebody present; a cancel writes TEACHER_UNAVAILABLE and undo reinstates', async () => {
      await cover.decide(school.x2, { absenceId, kind: 'SUPERVISED_STUDY', expected: 'OPEN' }, school.admin);
      const note = async (id: string) =>
        (await owner.query<{ note: string | null; status: string; cause: string | null }>(
          `SELECT note, status::text, "cancelCause"::text AS cause FROM "CalendarLessons" WHERE id = $1`,
          [id],
        )).rows[0]!;
      assert.equal((await note(school.x2)).note, 'Självstudier under tillsyn');
      assert.deepEqual(await rowsOf(school.x2), []);
      await assert.rejects(
        cover.decide(school.x3, { absenceId, kind: 'CO_TEACHER', expected: 'OPEN' }, school.admin),
        (error: unknown) => codeOf(error) === 'CO_TEACHER_MISSING',
      );
      await cover.bulk(
        { action: 'UNDO', items: [{ lessonId: school.x2, absenceId, expected: 'HANDLED' }] },
        school.admin,
      );
      assert.equal((await note(school.x2)).note, null);
      await cover.decide(school.x3, { absenceId, kind: 'CANCELLED', expected: 'OPEN' }, school.admin);
      assert.deepEqual(await note(school.x3), { note: null, status: 'CANCELLED', cause: 'TEACHER_UNAVAILABLE' });
      await cover.undo(school.x3, absenceId, school.admin);
      assert.deepEqual(await note(school.x3), { note: null, status: 'SCHEDULED', cause: null });
    });

    await check('(æ7) Fördela dagen proposes the open lessons within the rules, apply writes them in one transaction, and a basis that moved is a 409 that writes nothing', async () => {
      const proposal = await suggestions.proposal(school.day, [], school.admin);
      outputs.push(proposal);
      assert.deepEqual(proposal.items.map((item) => item.lessonId).sort(), [school.x1, school.x2, school.x3].sort());
      assert.equal(proposal.unassigned.length, 0);
      await assert.rejects(
        suggestions.apply(school.day, { basis: '0'.repeat(64), items: proposal.items.map(({ lessonId, absenceId: abs, userId }) => ({ lessonId, absenceId: abs, userId })) }, school.admin),
        (error: unknown) => codeOf(error) === 'COVER_PROPOSAL_STALE',
      );
      assert.equal((await owner.query(`SELECT 1 FROM "TeacherAbsenceCovers" WHERE "absenceId" = $1`, [absenceId])).rowCount, 0);
      await suggestions.apply(
        school.day,
        { basis: proposal.basis, items: proposal.items.map(({ lessonId, absenceId: abs, userId }) => ({ lessonId, absenceId: abs, userId })) },
        school.admin,
      );
      const board = await cover.board(school.day, school.day, school.admin);
      assert.deepEqual(board.summary, { open: 0, covered: 3, cancelled: 0, handled: 0, passedOpen: 0 });
      // Every apply's decisions undone, newest first per lesson.
      for (const item of proposal.items) await cover.undo(item.lessonId, absenceId, school.admin);
    });

    await check('(æ8) two admins putting one substitute on two overlapping lessons cannot both pass: the per-teacher lock waits, and the second is a 409', async () => {
      const other = open(withConnectionLimit(appUrl, 1));
      await other.onModuleInit();
      const rival = new CalendarLessonsService(other, realtime, notifications);
      const touched = deferred<number>();
      const release = deferred<void>();
      const holder = api.withRls(school.admin, async (tx) => {
        await calendar.assignInTransaction(tx, school.y1, school.s1.id, school.b.id, school.admin);
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        touched.resolve(pid);
        await release.promise;
      });
      const holderSettled = holder.then(() => null, (error: unknown) => error);
      const pid = await Promise.race([
        touched.promise,
        holderSettled.then((error) => {
          throw error ?? new Error('the holder committed before it parked');
        }),
      ]);
      const rivalSettled = rival
        .assignSubstitute(school.y2, { teacherId: school.s1.id }, school.admin)
        .then(() => null, (error: unknown) => error);
      for (let tries = 0; ; tries++) {
        const { rows } = await owner.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))',
          [pid],
        );
        if (rows[0]!.n > 0) break;
        if (tries > 500) throw new Error('the second assignment never waited on the first one’s lock');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      release.resolve();
      const [holderError, rivalError] = await Promise.all([holderSettled, rivalSettled]);
      assert.equal(holderError, null, `the holder failed: ${summarise(holderError)}`);
      assert.ok(rivalError instanceof ConflictException, `the rival passed or failed otherwise: ${summarise(rivalError)}`);
      assert.deepEqual(await rowsOf(school.y2), [[school.b.id, 'LEAD']]);
    });

    await check('(æ9) the hour statement through the real adapter equals statement E’s DELIVERED SUBSTITUTE rows in raw minutes on a subject weighed 1.5, and a withdrawal with a held decision is refused', async () => {
      // A second absence of A over the held day (an admin may backdate 30 days),
      // and the old PATCH covering the held lesson: efterregistrering, as today.
      const past = await absences.create({ userId: school.a.id, from: school.heldDay, to: school.heldDay }, school.admin);
      await calendar.assignSubstitute(school.held, { teacherId: school.s1.id }, school.admin);
      const from = school.heldDay;
      const to = new Date().toISOString().slice(0, 10);
      const hours = await reports.hours(from, to, undefined, school.admin);
      outputs.push(hours);
      assert.deepEqual(hours.rows.map((row) => [row.lessonId, row.userId, row.minutes, row.kind]), [[school.held, school.s1.id, 60, 'STAFF']]);
      const e = await api.withRls(school.admin, (tx) =>
        tx.$queryRaw<{ kind: string; personId: string; role: string; bucket: string; minutes: number }[]>(
          staffingCreditStatement(
            {
              schoolId: school.schoolId,
              academicYearId: school.yearId,
              yearStart: from,
              yearEnd: to,
              asOf: new Date(),
            },
            { from, to },
            null,
          ),
        ),
      );
      const substituteMinutes = e
        .filter((row) => row.kind === 'T' && row.role === 'SUBSTITUTE' && row.bucket === 'DELIVERED')
        .reduce((sum, row) => sum + Number(row.minutes), 0);
      assert.equal(hours.summary.reduce((sum, row) => sum + row.minutes, 0), substituteMinutes);
      await assert.rejects(absences.withdraw(past.id, true, school.admin), (error: unknown) => codeOf(error) === 'ABSENCE_HAS_HELD_DECISIONS');
      const counter = await reports.counter(school.day, school.admin);
      outputs.push(counter);
      assert.ok(counter.rows.some((row) => row.userId === school.pool.id && row.kind === 'POOL'));
    });

    await check('(æ10) readActiveStaff leaves a pool member without a post that year out of both lists, keeps one with a post, offers a post to a teacher and a marked administrator but not to an unmarked one, and is one statement', async () => {
      const staff = () => api.withRls(school.admin, (tx) => readActiveStaff(tx, school.yearId));
      const before = await staff();
      assert.ok(!before.staffIds.includes(school.pool.id) && !before.candidateIds.includes(school.pool.id));
      assert.ok(before.staffIds.includes(school.s1.id) && before.candidateIds.includes(school.s1.id));
      // An administrator without Users.teaches is staff (she can lead a post, so one she leads is not vacated) and is
      // offered nothing: staffIds hold her, candidateIds do not.
      assert.ok(before.staffIds.includes(school.admin.userId!) && !before.candidateIds.includes(school.admin.userId!));
      // One who teaches is both, read through the real column and row security. Made and removed here, so that the
      // checks after this one, which count the school's administrators, see the school as it was.
      const marked = (
        await owner.query<{ id: string }>(
          `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
           VALUES ($1, $2, 'Probe', 'Markerad', 'SCHOOL_ADMIN', gen_random_uuid(), true, now()) RETURNING id`,
          [school.schoolId, `${MARKER}-vik-markerad@example.invalid`],
        )
      ).rows[0]!;
      try {
        await owner.query(
          `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "updatedAt") VALUES ($1, $2, $3, 20, now())`,
          [school.schoolId, marked.id, school.yearId],
        );
        await owner.query(`UPDATE "Users" SET teaches = true WHERE id = $1`, [marked.id]);
        const withMark = await staff();
        assert.ok(withMark.staffIds.includes(marked.id) && withMark.candidateIds.includes(marked.id));
      } finally {
        await owner.query(`UPDATE "Users" SET teaches = false WHERE id = $1`, [marked.id]);
        await owner.query(`DELETE FROM "Users" WHERE id = $1`, [marked.id]);
      }
      await owner.query(
        `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "updatedAt") VALUES ($1, $2, $3, 20, now())`,
        [school.schoolId, school.pool.id, school.yearId],
      );
      const sent = await statementsDuring(staff);
      assert.equal(sent.filter((statement) => /^SELECT "public"\."Users"/.test(statement)).length, 1);
      const after = await staff();
      assert.ok(after.staffIds.includes(school.pool.id) && after.candidateIds.includes(school.pool.id));
    });

    await check('(æ11) self-report on: a teacher registers today’s absence, cannot change its reason (TA403), withdraws it within the hour, and the admins are told without a reason', async () => {
      await settings.putSettings({ poolPreference: 'NEUTRAL', teacherSelfReport: true }, school.admin);
      // The school's today, as the service reads it: from 00:00 to 02:00 in
      // Stockholm the UTC date is still yesterday, and a teacher cannot report
      // from yesterday.
      const today = todayInZone('Europe/Stockholm').toISOString().slice(0, 10);
      const own = await absences.create({ userId: school.b.id, from: today, to: today, reasonId }, school.teacher(school.b));
      await assert.rejects(
        api.withRls(school.teacher(school.b), (tx) => tx.teacherAbsence.update({ where: { id: own.id }, data: { reasonId: null } })),
        (error: unknown) => /TA403/.test(summarise(error)),
      );
      await absences.withdraw(own.id, false, school.teacher(school.b));
      const told = (
        await owner.query<{ meta: Record<string, unknown> }>(
          `SELECT meta FROM "Notifications" WHERE type = 'TEACHER_ABSENCE_REPORTED' AND "schoolId" = $1`,
          [school.schoolId],
        )
      ).rows;
      assert.equal(told.length, 1);
      assert.deepEqual(Object.keys(told[0]!.meta).sort(), ['absenceId', 'endsAt', 'startsAt', 'teacherName', 'userId', 'wholeDays']);
      assert.equal(told[0]!.meta.teacherName, 'Probe Vikarie');
    });

    await check('(æ12) no output of the board, the candidates, the proposal, the hours or the counter, and no notice, carries the reason', async () => {
      const metas = (
        await owner.query<{ meta: unknown }>(`SELECT meta FROM "Notifications" WHERE "schoolId" = $1`, [school.schoolId])
      ).rows;
      const text = JSON.stringify([outputs, metas]);
      assert.ok(!text.includes(reasonId), 'a reason id left the absence register');
      // The ranking's own "reasons" (why a candidate ranks where it does) are
      // not an absence's; a "reason" or a "reasonId" key would be.
      assert.ok(!/"reason(Id)?":/.test(text), 'a reason field left the absence register');
      const sickLabel = 'SICK';
      assert.ok(!text.includes(sickLabel), 'a reason category left the absence register');
    });

    await check('(æ13) a cancel from the old page "because the teacher cannot come" is the absence’s decision: ending the absence before the lesson is a 409, and undoDecisions holds the lesson again', async () => {
      const away = await absences.create({ userId: school.b.id, from: school.day, to: school.day }, school.admin);
      await calendar.cancel(school.y2, { cause: 'TEACHER_UNAVAILABLE' }, school.admin);
      const decided = (
        await owner.query<{ decision: string; removed: unknown }>(
          `SELECT decision::text, "removedTeachers" AS removed FROM "TeacherAbsenceCovers" WHERE "absenceId" = $1 AND "calendarLessonId" = $2`,
          [away.id, school.y2],
        )
      ).rows;
      assert.deepEqual(decided, [{ decision: 'CANCELLED', removed: [] }]);
      // 09:00 UTC is 10 or 11 in Stockholm: before y2 (13:30), after the day began.
      const early = `${school.day}T09:00:00.000Z`;
      await assert.rejects(absences.end(away.id, { at: early }, school.admin), (error: unknown) => codeOf(error) === 'ABSENCE_HAS_DECISIONS');
      await absences.end(away.id, { at: early, undoDecisions: true }, school.admin);
      const y2 = (
        await owner.query<{ status: string; cause: string | null }>(`SELECT status::text, "cancelCause"::text AS cause FROM "CalendarLessons" WHERE id = $1`, [school.y2])
      ).rows[0];
      assert.deepEqual(y2, { status: 'SCHEDULED', cause: null });
    });

    await check('(æ14) straight through the adapter, a teacher cannot withdraw an absence a decision references (TA403), and the database stamps createdAt and withdrawnAt', async () => {
      const later = new Date(`${school.day}T00:00:00.000Z`);
      later.setUTCDate(later.getUTCDate() + 7);
      const day = later.toISOString().slice(0, 10);
      const own = await api.withRls(school.teacher(school.s2), (tx) =>
        tx.teacherAbsence.create({
          data: {
            schoolId: school.schoolId,
            userId: school.s2.id,
            startsAt: new Date(`${day}T00:00:00.000Z`),
            endsAt: new Date(`${day}T22:00:00.000Z`),
            createdByUserId: school.s2.id,
            createdAt: new Date(Date.now() + 10 * 365 * 86_400_000),
          },
          select: { id: true, createdAt: true },
        }),
      );
      assert.ok(Math.abs(own.createdAt.getTime() - Date.now()) < 60_000, `createdAt stored as ${own.createdAt.toISOString()}`);
      await owner.query(
        `INSERT INTO "TeacherAbsenceCovers" ("schoolId", "absenceId", "calendarLessonId", "absentTeacherId", decision, "removedTeachers")
         VALUES ($1, $2, $3, $4, 'CO_TEACHER', jsonb_build_array(jsonb_build_object('teacherId', $5::text, 'role', 'LEAD')))`,
        [school.schoolId, own.id, school.y1, school.s2.id, school.s2.id],
      );
      await assert.rejects(
        api.withRls(school.teacher(school.s2), (tx) =>
          tx.teacherAbsence.update({
            where: { id: own.id },
            data: { status: 'WITHDRAWN', withdrawnAt: new Date(), withdrawnByUserId: school.s2.id },
          }),
        ),
        (error: unknown) => /TA403/.test(summarise(error)),
      );
      await owner.query(`DELETE FROM "TeacherAbsenceCovers" WHERE "absenceId" = $1`, [own.id]);
      const withdrawn = await api.withRls(school.teacher(school.s2), (tx) =>
        tx.teacherAbsence.update({
          where: { id: own.id },
          data: { status: 'WITHDRAWN', withdrawnAt: new Date('2001-01-01T00:00:00.000Z'), withdrawnByUserId: school.s2.id },
          select: { withdrawnAt: true },
        }),
      );
      assert.ok(Math.abs(withdrawn.withdrawnAt!.getTime() - Date.now()) < 60_000, `withdrawnAt stored as ${withdrawn.withdrawnAt?.toISOString()}`);
    });

    // Last in the section: it adds administrators to the school.
    await check('(æ15) an administrator’s own report is told to the other active administrators under the reporter’s own rules; a registration of somebody else tells nobody', async () => {
      const adminRow = async (name: string, profile: 'FULL' | 'EXPEDITION', active: boolean) =>
        (
          await owner.query<{ id: string; authId: string }>(
            `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
             VALUES ($1, $2, 'Probe', $3, 'SCHOOL_ADMIN', $4::"AdminProfile", gen_random_uuid(), $5, now()) RETURNING id, "authId"`,
            [school.schoolId, `${MARKER}-vik-${name}@example.invalid`, name, profile, active],
          )
        ).rows[0]!;
      // The reporter teaches and is of the office, a profile that writes drift and no planering.
      const office = await adminRow('expedition', 'EXPEDITION', true);
      const other = await adminRow('admin-tva', 'FULL', true);
      await adminRow('slutat', 'FULL', false);
      await owner.query(
        `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "updatedAt") VALUES ($1, $2, $3, 20, now())`,
        [school.schoolId, office.id, school.yearId],
      );
      await owner.query(`UPDATE "Users" SET "teaches" = true WHERE id = $1`, [office.id]);
      const reporter: AuthenticatedUser = { authId: office.authId, userId: office.id, schoolId: school.schoolId, role: Role.SCHOOL_ADMIN, adminProfile: 'EXPEDITION', teaches: true };
      const toldOf = async (absence: string) =>
        (
          await owner.query<{ userId: string }>(
            `SELECT "userId" FROM "Notifications" WHERE type = 'TEACHER_ABSENCE_REPORTED' AND meta->>'absenceId' = $1`,
            [absence],
          )
        ).rows
          .map((row) => row.userId)
          .sort();
      const dayAfter = (days: number) => new Date(Date.parse(`${school.day}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);

      const own = await absences.create({ userId: office.id, from: dayAfter(21), to: dayAfter(21) }, reporter);
      assert.deepEqual(await toldOf(own.id), [school.admin.userId, other.id].sort());
      const forAnother = await absences.create({ userId: school.a.id, from: dayAfter(28), to: dayAfter(28) }, reporter);
      assert.deepEqual(await toldOf(forAnother.id), []);
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-vikarie'`, [MARKER]);
  }
}

// ---------------------------------------------------------------------------
// Lärarens dag (20261123090000, 20261123090100): a teacher's cap on a day's
// teaching and wished free day on the work rule, and deltid in days on the
// post. What the unit specs mock and the RLS suite cannot reach is the layer
// between: the CHECKs and the trigger as the adapter hands them to
// prisma-errors.ts, Prisma's own upsert as the trigger judges it, and the
// three readers that judge with the days for every reader and word them per
// reader — the Vikarietavla (candidates and a manual pick), a hand edit of
// the grundschema, and a generator run read back — with the Läslogg each
// writes beside its answer. The readers are two schemaläggare who differ in
// HR-läs alone, so nothing but that flag can explain a difference in what
// they are told. In a school of its own, swept whole.
// ---------------------------------------------------------------------------

interface TeacherDayPerson {
  id: string;
  authId: string;
}

interface TeacherDaySchool {
  schoolId: string;
  yearId: string;
  /** Full: decides, so writes posts, and reads HR. */
  admin: AuthenticatedUser;
  /** A schemaläggare without HR-läs: plans, places, covers; reads no post's days. */
  planner: AuthenticatedUser;
  /**
   * Two more schemaläggare, one without HR-läs and one with, new for each
   * check that reads the Läslogg: it is append-only, and a second read of
   * one subject by one reader within the quarter-hour writes no row, so a
   * reader carried over from an earlier check would hide the row this one
   * is to prove.
   */
  readers: (label: string) => Promise<{ hidden: AuthenticatedUser; shown: AuthenticatedUser }>;
  teacher: (who: TeacherDayPerson) => AuthenticatedUser;
  /** The teacher away, on the lessons to cover. */
  a: TeacherDayPerson;
  /** Capped at 60 minutes a day by (ld-a); teaches the hour after the cover. */
  capped: TeacherDayPerson;
  /** A post limited to one day a week by (ld-a); teaches another day of the cover's week. */
  limited: TeacherDayPerson;
  /** A post and nothing else, until (ld-e) limits it to four days. */
  free: TeacherDayPerson;
  posts: { limited: string; free: string };
  /** a's lessons 09–10 on a coming school day, and on a later day of its ISO week. */
  x: string;
  xLater: string;
  /** Grundschema: capped's Tuesday 08–09 (beside their Monday 08–09), limited's Monday 11–12 (beside their 10–11). */
  cappedTuesday: string;
  limitedSecond: string;
}

async function givenTeacherDaySchool(owner: Client): Promise<TeacherDaySchool> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-lararensdag'`, [MARKER]);
  const one = async <T extends object>(sql: string, params: unknown[]): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const DAY = 24 * 60 * 60 * 1000;
  const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  const dayAt = (offset: number) => new Date(today.getTime() + offset * DAY).toISOString().slice(0, 10);
  // A weekday at least two days ahead, as (æ)'s, and two more weekdays of
  // its ISO week: the one after it (the one before, on a Friday), which is
  // at least tomorrow and so can still be covered, and a third the
  // part-timer already teaches on, which may lie in the past — a held
  // lesson counts as a taught day like any other.
  let offset = 2;
  while ([0, 6].includes(new Date(`${dayAt(offset)}T00:00:00.000Z`).getUTCDay())) offset++;
  const day = dayAt(offset);
  const weekday = new Date(`${day}T00:00:00.000Z`).getUTCDay();
  const ofWeek = (isoDay: number) => dayAt(offset - weekday + isoDay);
  const laterDay = ofWeek(weekday < 5 ? weekday + 1 : weekday - 1);
  const taughtDay = [1, 2, 3, 4, 5].map(ofWeek).find((date) => date !== day && date !== laterDay)!;

  const school = await one<{ id: string }>(
    `INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`,
    [`${MARKER} lärarens dag`, `${MARKER}-lararensdag`],
  );
  const person = (role: string, label: string, adminProfile: string | null = null, hrRead = false) =>
    one<TeacherDayPerson>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "hrRead", "authId", "isActive", "updatedAt")
       VALUES ($1, $2, $3, 'Probe', $4::"UserRole", $5::"AdminProfile", $6, gen_random_uuid(), true, now()) RETURNING id, "authId"`,
      [school.id, `${MARKER}-ld-${label.toLowerCase()}@example.invalid`, label, role, adminProfile, hrRead],
    );
  const admin = await person('SCHOOL_ADMIN', 'Rektor', 'FULL');
  const planner = await person('SCHOOL_ADMIN', 'Planerare', 'SCHEMALAGGARE');
  const a = await person('TEACHER', 'Borta');
  const capped = await person('TEACHER', 'Tak');
  const limited = await person('TEACHER', 'Deltid');
  const free = await person('TEACHER', 'Ledig');
  const year = await one<{ id: string }>(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, $2, $3::date, $4::date, true, 'NIOARIG', now()) RETURNING id`,
    [school.id, `${MARKER} lärarens dag`, dayAt(-60), dayAt(200)],
  );
  const group = (name: string, grade: number) =>
    one<{ id: string }>(
      `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
       VALUES ($1, $2, $3, 'CLASS', $4, now()) RETURNING id`,
      [school.id, year.id, name, grade],
    );
  const class7a = await group('7A', 7);
  const class8a = await group('8A', 8);
  const ma = await one<{ id: string }>(
    `INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, 'Matematik', now()) RETURNING id`,
    [school.id],
  );
  const posts: Record<string, string> = {};
  for (const who of [a, capped, limited, free]) {
    const post = await one<{ id: string }>(
      `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "updatedAt")
       VALUES ($1, $2, $3, 100, now()) RETURNING id`,
      [school.id, who.id, year.id],
    );
    posts[who.id] = post.id;
  }
  const lesson = async (date: string, start: string, end: string, groupId: string, lead: TeacherDayPerson) => {
    const row = await one<{ id: string }>(
      `INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
       VALUES ($1, $2, $3, $4::date, ($4::date + $5::time) AT TIME ZONE 'Europe/Stockholm', ($4::date + $6::time) AT TIME ZONE 'Europe/Stockholm', 'SCHEDULED', now())
       RETURNING id`,
      [school.id, ma.id, groupId, date, start, end],
    );
    await owner.query(
      `INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, 'LEAD')`,
      [school.id, row.id, lead.id],
    );
    return row.id;
  };
  const x = await lesson(day, '09:00', '10:00', class7a.id, a);
  const xLater = await lesson(laterDay, '09:00', '10:00', class7a.id, a);
  // The capped teacher's hour after the cover: an hour alone, two with it.
  await lesson(day, '10:00', '11:00', class8a.id, capped);
  // The part-timer's one day of the week, and it is not the cover's.
  await lesson(taughtDay, '09:00', '10:00', class8a.id, limited);
  const master = (groupId: string, teacher: TeacherDayPerson, dayOfWeek: number, start: string, end: string) =>
    one<{ id: string }>(
      `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7::time, $8::time, now()) RETURNING id`,
      [school.id, year.id, ma.id, groupId, teacher.id, dayOfWeek, start, end],
    );
  // The grundschema: the capped teacher an hour on Monday and an hour on
  // Tuesday, each within the cap; the part-timer two hours on Monday, one
  // day within their post's one.
  await master(class7a.id, capped, 1, '08:00', '09:00');
  const cappedTuesday = await master(class7a.id, capped, 2, '08:00', '09:00');
  await master(class8a.id, limited, 1, '10:00', '11:00');
  const limitedSecond = await master(class8a.id, limited, 1, '11:00', '12:00');
  const principal = (who: TeacherDayPerson, role: Role, adminProfile?: 'FULL' | 'SCHEMALAGGARE', hrRead = false): AuthenticatedUser => ({
    authId: who.authId,
    userId: who.id,
    schoolId: school.id,
    role,
    ...(adminProfile ? { adminProfile, hrRead } : {}),
  });
  return {
    schoolId: school.id,
    yearId: year.id,
    admin: principal(admin, Role.SCHOOL_ADMIN, 'FULL'),
    planner: principal(planner, Role.SCHOOL_ADMIN, 'SCHEMALAGGARE'),
    readers: async (label) => ({
      hidden: principal(await person('SCHOOL_ADMIN', `Planerare${label}`, 'SCHEMALAGGARE'), Role.SCHOOL_ADMIN, 'SCHEMALAGGARE'),
      shown: principal(await person('SCHOOL_ADMIN', `Hrplanerare${label}`, 'SCHEMALAGGARE', true), Role.SCHOOL_ADMIN, 'SCHEMALAGGARE', true),
    }),
    teacher: (who) => principal(who, Role.TEACHER),
    a,
    capped,
    limited,
    free,
    posts: { limited: posts[limited.id]!, free: posts[free.id]! },
    x,
    xLater,
    cappedTuesday: cappedTuesday.id,
    limitedSecond: limitedSecond.id,
  };
}

async function teacherDayChecks(owner: Client, api: PrismaService): Promise<void> {
  const school = await givenTeacherDaySchool(owner);
  const realtime = {
    notifyMasterTimetableChanged: () => undefined,
    notifyLessonChanged: async () => undefined,
    notifyLessonsChanged: async () => undefined,
    notifyCoverBoardChanged: () => undefined,
  } as unknown as RealtimeService;
  const notifications = {
    childrenToName: async () => new Map(),
    recipientsForLessons: async () => [],
    recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []),
    notifyUsers: async () => undefined,
  } as unknown as NotificationsService;
  const calendar = new CalendarLessonsService(api, realtime, notifications);
  const suggestions = new CoverSuggestionsService(api, new CoverService(api, realtime, notifications, calendar));
  const rules = new TeacherWorkRulesService(api);
  const posts = new TeacherEmploymentsService(api);
  const refusalOf = async (work: Promise<unknown>): Promise<unknown> => {
    try {
      await work;
    } catch (error) {
      return error;
    }
    return assert.fail('the write was not refused');
  };
  const bodyOf = (error: unknown) =>
    error instanceof HttpException ? (error.getResponse() as { message?: unknown; code?: unknown }) : { message: summarise(error) };
  // Who an actor's EMPLOYMENT rows name, one sorted list per row: a row per
  // read that named somebody new to the actor that quarter-hour.
  const employmentReadBy = async (actor: AuthenticatedUser) =>
    (
      await owner.query<{ ids: string[] }>(
        `SELECT ARRAY(SELECT x::text FROM unnest("subjectIds") x) AS ids FROM "PersonalDataAccess"
          WHERE "schoolId" = $1 AND "actorId" = $2 AND kind = 'EMPLOYMENT' ORDER BY at`,
        [school.schoolId, actor.userId],
      )
    ).rows.map((row) => [...row.ids].sort());
  const reads = (sent: string[], table: string) => sent.filter((statement) => statement.startsWith(`SELECT "public"."${table}"`)).length;
  const logs = (sent: string[]) => sent.filter((statement) => statement.includes('app.personal_data_read(')).length;

  try {
    await check('(ld-a) Lärarens dag on the work rule and the post through the real adapter: a CHECK past the DTO is a 400 naming its field, a planner without HR-läs sets the cap, and the teacher restates it but cannot change it — 403 WORK_RULE_DAY_IS_PLANNED from the service, and past it the trigger’s AR403 read as AREA_NOT_YOURS, on an update, Prisma’s own upsert, a delete and a fresh row; and a planner’s bare DELETE keeps the cap as the teacher’s does, the row going only with includeDay', async () => {
      const userId = school.capped.id;
      // The CHECKs, reached past the DTO (the service is called without the
      // pipe): each a 400 naming the field (prisma-errors.ts NAMED_CHECKS),
      // never a 500 — the off-grid cap, one above twelve hours, a weekday 8.
      for (const [dto, field] of [
        [{ maxTeachingMinutesPerDay: 122 }, 'maxTeachingMinutesPerDay'],
        [{ maxTeachingMinutesPerDay: 725 }, 'maxTeachingMinutesPerDay'],
        [{ preferredFreeDayOfWeek: 8 }, 'preferredFreeDayOfWeek'],
      ] as const) {
        const error = await refusalOf(rules.upsert(userId, dto, school.planner));
        assert.ok(error instanceof BadRequestException, `${JSON.stringify(dto)}: ${summarise(error)}`);
        assert.match(String(bodyOf(error).message), new RegExp(`^${field}: `));
      }
      // And the post's days through its own service, by one who decides.
      const tooMany = await refusalOf(
        posts.upsert(school.limited.id, school.yearId, { employmentPercent: 100, maxTeachingDaysPerWeek: 7 }, school.admin),
      );
      assert.ok(tooMany instanceof BadRequestException, summarise(tooMany));
      assert.match(String(bodyOf(tooMany).message), /^maxTeachingDaysPerWeek: /);
      assert.deepEqual(
        (await owner.query(`SELECT count(*)::int AS n FROM "TeacherWorkRules" WHERE "userId" = $1`, [userId])).rows,
        [{ n: 0 }],
        'a refused CHECK left a row behind',
      );

      // A planner without HR-läs sets the cap and the wish: planering's, not
      // HR. One who decides sets the part-timer's day.
      const set = await rules.upsert(userId, { maxTeachingMinutesPerDay: 60, preferredFreeDayOfWeek: 5 }, school.planner);
      assert.deepEqual([set.maxTeachingMinutesPerDay, set.preferredFreeDayOfWeek], [60, 5]);
      await posts.upsert(school.limited.id, school.yearId, { employmentPercent: 100, maxTeachingDaysPerWeek: 1 }, school.admin);

      // The teacher's own save of their rest leaves both as they are, and a
      // body restating them (the web sends the form whole) is no change.
      const own = school.teacher(school.capped);
      const rested = await rules.upsert(userId, { minDailyRestMinutes: 660 }, own);
      assert.deepEqual([rested.minDailyRestMinutes, rested.maxTeachingMinutesPerDay, rested.preferredFreeDayOfWeek], [660, 60, 5]);
      await rules.upsert(userId, { minDailyRestMinutes: 660, maxTeachingMinutesPerDay: 60, preferredFreeDayOfWeek: 5 }, own);
      for (const dto of [{ maxTeachingMinutesPerDay: 90 }, { maxTeachingMinutesPerDay: null }, { preferredFreeDayOfWeek: 1 }]) {
        const error = await refusalOf(rules.upsert(userId, dto, own));
        assert.ok(error instanceof ForbiddenException, `${JSON.stringify(dto)}: ${summarise(error)}`);
        assert.equal(bodyOf(error).code, WORK_RULE_DAY_IS_PLANNED);
      }

      // Past the service, straight through the adapter: the trigger's AR403,
      // which areaRefusal reads as AREA_NOT_YOURS with the trigger's own
      // sentence, and rethrowPrismaError answers 403 — not row security's
      // 42501, whose sentence is the generic one.
      const refusedByTrigger = async (who: AuthenticatedUser, write: (tx: PrismaClient) => Promise<unknown>) => {
        const error = await refusalOf(api.withRls(who, write));
        assert.equal(sqlStateOf(error), 'AR403', summarise(error));
        assert.deepEqual(areaRefusal(error), {
          code: 'AREA_NOT_YOURS',
          message: 'dagstaket och den önskade lediga dagen sätts av en administratör som planerar',
        });
        const answered = await refusalOf(Promise.resolve().then(() => rethrowPrismaError(error)));
        assert.ok(answered instanceof ForbiddenException, summarise(answered));
        assert.equal(bodyOf(answered).code, 'AREA_NOT_YOURS');
      };
      await refusedByTrigger(own, (tx) => tx.teacherWorkRule.update({ where: { userId }, data: { maxTeachingMinutesPerDay: 90 } }));
      await refusedByTrigger(own, (tx) => tx.teacherWorkRule.update({ where: { userId }, data: { preferredFreeDayOfWeek: null } }));
      await refusedByTrigger(own, (tx) => tx.teacherWorkRule.delete({ where: { userId } }));
      // Prisma's upsert is one INSERT … ON CONFLICT DO UPDATE, and the
      // trigger judges it as the update it becomes (20261123090000): the
      // teacher restating the cap passes, raising it is refused.
      const upsert = (cap: number) => (tx: PrismaClient) =>
        tx.teacherWorkRule.upsert({
          where: { userId },
          create: { schoolId: school.schoolId, userId, maxTeachingMinutesPerDay: cap, preferredFreeDayOfWeek: 5 },
          update: { maxTeachingMinutesPerDay: cap, preferredFreeDayOfWeek: 5 },
        });
      const restated = await statementsDuring(() => api.withRls(own, upsert(60)), 2000);
      assert.equal(
        restated.filter((statement) => /^INSERT INTO "public"\."TeacherWorkRules" .* ON CONFLICT /.test(statement)).length,
        1,
        `Prisma's upsert is not the INSERT … ON CONFLICT the trigger's branch is for: ${JSON.stringify(restated)}`,
      );
      await refusedByTrigger(own, upsert(90));
      // A fresh row carrying a cap, by a teacher who has none, is the insert it is.
      await refusedByTrigger(school.teacher(school.free), (tx) =>
        tx.teacherWorkRule.create({ data: { schoolId: school.schoolId, userId: school.free.id, maxTeachingMinutesPerDay: 60 } }),
      );

      // The teacher's DELETE through the service clears their rest and keeps the row, with its cap.
      await rules.remove(userId, own);
      assert.deepEqual(
        (
          await owner.query(
            `SELECT "minDailyRestMinutes", "maxTeachingMinutesPerDay", "preferredFreeDayOfWeek" FROM "TeacherWorkRules" WHERE "userId" = $1`,
            [userId],
          )
        ).rows,
        [{ minDailyRestMinutes: null, maxTeachingMinutesPerDay: 60, preferredFreeDayOfWeek: 5 }],
      );
      assert.deepEqual(
        (await owner.query(`SELECT count(*)::int AS n FROM "TeacherWorkRules" WHERE "userId" = $1`, [school.free.id])).rows,
        [{ n: 0 }],
      );

      // A planner's DELETE is the teacher's unless it asks for the day
      // fields too: a web from before them deletes when its four are empty,
      // and must not take a cap a colleague set. Bare, it clears the lunch
      // and the rest and keeps the row with its cap — past RLS and the
      // trigger, which let a planner do either; with includeDay the row goes.
      const rowOf = async (teacher: string) =>
        (
          await owner.query(
            `SELECT "lunchMinutes", "minDailyRestMinutes", "maxTeachingMinutesPerDay" FROM "TeacherWorkRules" WHERE "userId" = $1`,
            [teacher],
          )
        ).rows;
      await rules.upsert(
        school.free.id,
        { lunchMinutes: 30, lunchStartTime: '10:30', lunchEndTime: '13:30', minDailyRestMinutes: 660, maxTeachingMinutesPerDay: 120 },
        school.planner,
      );
      await rules.remove(school.free.id, school.planner);
      assert.deepEqual(await rowOf(school.free.id), [{ lunchMinutes: null, minDailyRestMinutes: null, maxTeachingMinutesPerDay: 120 }]);
      await rules.remove(school.free.id, school.planner, true);
      assert.deepEqual(await rowOf(school.free.id), []);
    });

    await check('(ld-b) the Vikarietavla’s candidates hold the cap and the deltid in days for every reader and word the days per reader: WORK_DAYS {days} with HR-läs, WORK_DAYS_HIDDEN and no figure without, the post’s verdict in the Läslogg (EMPLOYMENT) for both and the cap’s for neither, and the week’s teaching dates asked only while a post limits its days, in two statements', async () => {
      const { hidden: planner, shown: plannerHr } = await school.readers('B');
      type Candidates = Awaited<ReturnType<CoverSuggestionsService['candidates']>>;
      const read = async (user: AuthenticatedUser) => {
        let response!: Candidates;
        const sent = await statementsDuring(async () => {
          response = await suggestions.candidates(school.x, user);
        });
        return { response, sent };
      };
      const codesOf = (response: Candidates, who: TeacherDayPerson) => response.excluded.find((entry) => entry.userId === who.id)?.codes;
      const offered = (response: Candidates) => response.candidates.map((candidate) => candidate.userId);

      const hidden = await read(planner);
      const shown = await read(plannerHr);
      for (const { response } of [hidden, shown]) {
        // The cap is the work rule's, which every member of staff reads: its minutes to both.
        assert.deepEqual(codesOf(response, school.capped), [{ code: 'DAILY_CAP', params: { minutes: 60 } }]);
        assert.ok(offered(response).includes(school.free.id), JSON.stringify(response));
        assert.ok(!offered(response).includes(school.limited.id), JSON.stringify(response));
      }
      assert.deepEqual(codesOf(hidden.response, school.limited), [{ code: 'WORK_DAYS_HIDDEN', params: {} }]);
      assert.deepEqual(codesOf(shown.response, school.limited), [{ code: 'WORK_DAYS', params: { days: 1 } }]);
      assert.doesNotMatch(JSON.stringify(hidden.response), /"days"/);
      // The candidates' week and counter, and the part-timer the post leaves
      // out — to the reader shown the figure and to the one who is not —
      // and never the capped teacher, whose exclusion is the timetable's.
      // The reader is never their own subject (app.personal_data_read).
      for (const [reader, { response }] of [
        [planner, hidden],
        [plannerHr, shown],
      ] as const) {
        assert.deepEqual(await employmentReadBy(reader), [
          [...offered(response), school.limited.id].filter((id) => id !== reader.userId).sort(),
        ]);
      }

      // The week's teaching dates are asked only of a post with a limit
      // (cover-context.ts), so a school without one sends what it did — (z)
      // counts that — and one with a limit pays for the read here. It is ONE
      // READ OF TWO STATEMENTS: the limited teachers' rows of the week, and
      // their lessons' dates, which the rows reach as a selected relation —
      // a statement of its own under Prisma 7, as (z) says of a year's
      // flags. The date is the lesson's and not the row's, so a model call
      // cannot ask it in one. With the limit gone the part-timer is offered,
      // and the read is exactly those two statements shorter.
      await owner.query(`UPDATE "TeacherEmployments" SET "maxTeachingDaysPerWeek" = NULL WHERE id = $1`, [school.posts.limited]);
      try {
        const unlimited = await read(plannerHr);
        assert.ok(offered(unlimited.response).includes(school.limited.id), JSON.stringify(unlimited.response));
        assert.deepEqual(
          [
            shown.sent.length - unlimited.sent.length,
            reads(shown.sent, 'CalendarLessonTeachers') - reads(unlimited.sent, 'CalendarLessonTeachers'),
            reads(shown.sent, 'CalendarLessons') - reads(unlimited.sent, 'CalendarLessons'),
          ],
          [2, 1, 1],
          JSON.stringify({ limited: shown.sent, unlimited: unlimited.sent }),
        );
      } finally {
        await owner.query(`UPDATE "TeacherEmployments" SET "maxTeachingDaysPerWeek" = 1 WHERE id = $1`, [school.posts.limited]);
      }
    });

    await check('(ld-c) a manual pick past the post’s days is a warning worded per reader — COVER_BEYOND_WORK_DAYS_HIDDEN without HR-läs, COVER_BEYOND_WORK_DAYS {days} with — and the post’s read in the Läslogg (EMPLOYMENT) either way', async () => {
      const { hidden: planner, shown: plannerHr } = await school.readers('C');
      const dayWarnings = (result: Awaited<ReturnType<CalendarLessonsService['assignSubstitute']>>) =>
        result.warnings.filter((warning) => /WORK_DAYS|DAILY_CAP/.test(warning.code));
      // The part-timer's second day: the cover's.
      const toPlanner = await calendar.assignSubstitute(school.x, { teacherId: school.limited.id }, planner);
      assert.deepEqual(dayWarnings(toPlanner), [{ code: 'COVER_BEYOND_WORK_DAYS_HIDDEN', params: {} }]);
      // And a third, now that the cover has made the second one theirs.
      const toHr = await calendar.assignSubstitute(school.xLater, { teacherId: school.limited.id }, plannerHr);
      assert.deepEqual(dayWarnings(toHr), [{ code: 'COVER_BEYOND_WORK_DAYS', params: { days: 1 } }]);
      assert.deepEqual(await employmentReadBy(planner), [[school.limited.id]]);
      assert.deepEqual(await employmentReadBy(plannerHr), [[school.limited.id]]);
      assert.deepEqual(
        (
          await owner.query<{ teacherId: string; role: string }>(
            `SELECT "teacherId", role::text AS role FROM "CalendarLessonTeachers" WHERE "calendarLessonId" IN ($1, $2)`,
            [school.x, school.xLater],
          )
        ).rows,
        [
          { teacherId: school.limited.id, role: 'SUBSTITUTE' },
          { teacherId: school.limited.id, role: 'SUBSTITUTE' },
        ],
        'a warning stopped the pick',
      );
    });

    await check('(ld-d) a hand edit of the grundschema past a cap warns TEACHER_DAY_TOO_LONG with its figures to any planner and records nothing; one past a post’s days warns TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN without HR-läs and the figures with it, recorded (EMPLOYMENT) either way; and one back within both says nothing', async () => {
      const { hidden: planner, shown: plannerHr } = await school.readers('D');
      const lessons = new MasterLessonsService(api, realtime, notifications);
      type Updated = Awaited<ReturnType<MasterLessonsService['update']>>;
      const patch = async (id: string, dto: Parameters<MasterLessonsService['update']>[1], user: AuthenticatedUser) => {
        let result!: Updated;
        const sent = await statementsDuring(async () => {
          result = await lessons.update(id, dto, user);
        });
        return { warnings: result.warnings, sent };
      };

      // Monday 08–09 and now 09–10: two hours on a cap of one.
      const long = await patch(school.cappedTuesday, { dayOfWeek: 1, startTime: '09:00', endTime: '10:00' }, planner);
      assert.deepEqual(long.warnings, [
        { code: 'TEACHER_DAY_TOO_LONG', params: { role: 'LEAD', requirement: 'Matematik för 7A', day: 1, minutes: 120, cap: 60 } },
      ]);
      // The school has a cap and a day limit, so the gate is open: the
      // teacher's cap and their post's limit, one statement each, and no
      // Läslogg for a cap, which every member of staff reads. The lesson's
      // name, which the PATCH's reads do not select, is one joined statement
      // more, read because the warning names it.
      assert.deepEqual(
        [reads(long.sent, 'TeacherWorkRules'), reads(long.sent, 'TeacherEmployments'), logs(long.sent)],
        [1, 1, 0],
        JSON.stringify(long.sent),
      );
      assert.equal(long.sent.filter((statement) => /FROM "MasterLessons" m\s+JOIN "Subjects" s/.test(statement)).length, 1, JSON.stringify(long.sent));

      // The part-timer's second lesson off Monday: a second day on a post of one.
      const hidden = await patch(school.limitedSecond, { dayOfWeek: 2 }, planner);
      assert.deepEqual(hidden.warnings, [
        { code: 'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN', params: { role: 'LEAD', requirement: 'Matematik för 8A' } },
      ]);
      assert.equal(logs(hidden.sent), 1, JSON.stringify(hidden.sent));
      const shown = await patch(school.limitedSecond, { dayOfWeek: 3 }, plannerHr);
      assert.deepEqual(shown.warnings, [
        { code: 'TEACHER_WEEK_TOO_MANY_DAYS', params: { role: 'LEAD', requirement: 'Matematik för 8A', days: 2, max: 1 } },
      ]);
      assert.deepEqual(await employmentReadBy(planner), [[school.limited.id]]);
      assert.deepEqual(await employmentReadBy(plannerHr), [[school.limited.id]]);

      // Back beside its first lesson: one day again, nothing to say or record.
      const back = await patch(school.limitedSecond, { dayOfWeek: 1 }, plannerHr);
      assert.deepEqual([back.warnings, logs(back.sent)], [[], 0]);
    });

    await check('(ld-e) a run refused over posts’ days, stored as the job store stores it, read through OptimizationJobsService: one TEACHER_WORK_DAYS_HIDDEN for two, no teacher, no figure and not one statement more without HR-läs; each post’s days read back, its teacher named and the read in the Läslogg with it; a post since cleared hidden again; the server-only teachers in no view; and the synchronous refusal said the same way', async () => {
      const { hidden: planner, shown: plannerHr } = await school.readers('E');
      await owner.query(`UPDATE "TeacherEmployments" SET "maxTeachingDaysPerWeek" = 4 WHERE id = $1`, [school.posts.free]);
      const rule = (
        await owner.query<{ id: string }>(`SELECT id FROM "TeacherWorkRules" WHERE "userId" = $1`, [school.capped.id])
      ).rows[0]!.id;
      const ids = { requirementIds: [], roomIds: [], constraintIds: [] };
      // The engine's answer as OptimizationProxyService.realiseConflicts hands
      // it to the store: a days sentence already without its figure, the
      // English the hidden one, the post's teacher beside it (work-days.ts).
      const days = (post: string, teacher: TeacherDayPerson): AiEngineConflictDetail => ({
        category: 'TEACHER_OVERLAP',
        code: 'TEACHER_WORK_DAYS_CANNOT_BE_KEPT',
        params: { limit: post },
        message: WORK_DAYS_HIDDEN_MESSAGE,
        ...ids,
        resourceIds: [teacher.id],
        resourceNames: [],
        subjectIds: [teacher.id],
      });
      const cap: AiEngineConflictDetail = {
        category: 'TEACHER_OVERLAP',
        code: 'TEACHER_DAILY_CAP_CANNOT_BE_KEPT',
        params: { rule, minutes: 60, day: 1 },
        message: 'The cap of 60 minutes of teaching a day …',
        ...ids,
        resourceIds: [rule],
        resourceNames: [],
      };
      const refusal = () =>
        new WorkDaysRefusal(
          { message: WORK_DAYS_HIDDEN_MESSAGE, code: 'TEACHER_WORK_DAYS_TOO_FEW_FOR_WEEK', params: { limit: school.posts.limited, weekMinutes: 600 } },
          400,
          [school.limited.id],
        );
      const answers = [
        async (): Promise<AiEngineScheduleResponse> =>
          ({
            requestId: randomUUID(),
            status: 'INFEASIBLE',
            lessons: [],
            conflicts: {
              summary: 'No timetable satisfies every rule.',
              summaryCode: 'CONFLICT_CORE_SUMMARY',
              summaryParams: {},
              conflicts: [cap, days(school.posts.limited, school.limited), days(school.posts.free, school.free)],
            },
          }) as unknown as AiEngineScheduleResponse,
        async (): Promise<AiEngineScheduleResponse> => {
          throw refusal();
        },
      ];
      const jobs = new OptimizationJobsService(
        { triggerScheduling: () => answers.shift()!() } as unknown as OptimizationProxyService,
        api,
      );
      // run() is what start() fires and does not await; called here on a
      // PENDING row of the probe's, so the probe waits on the run's own
      // writes and on no clock.
      const run = async () => {
        const job = await owner.query<{ id: string }>(
          `INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", "actorId") VALUES ($1, $2, $3) RETURNING id`,
          [school.schoolId, school.yearId, school.admin.userId],
        );
        await (jobs as unknown as { run: (jobId: string, yearId: string, user: AuthenticatedUser) => Promise<void> }).run(
          job.rows[0]!.id,
          school.yearId,
          school.admin,
        );
        return job.rows[0]!.id;
      };
      const refused = await run();
      const failed = await run();
      // Stored as they came, with the teachers each days sentence is about
      // kept beside it for the server — inside errorParams for a failed run,
      // whose row has no column of its own for them.
      const stored = (
        await owner.query<{ status: string; conflicts: Array<{ code: string; params: object; subjectIds?: string[] }>; errorParams: object | null }>(
          `SELECT status::text, conflicts, "errorParams" FROM "OptimizationJobs" WHERE id IN ($1, $2) ORDER BY "createdAt", id`,
          [refused, failed],
        )
      ).rows;
      const byStatus = new Map(stored.map((row) => [row.status, row]));
      assert.deepEqual(
        byStatus.get('SUCCEEDED')?.conflicts.map((conflict) => [conflict.code, conflict.params, conflict.subjectIds ?? null]),
        [
          ['TEACHER_DAILY_CAP_CANNOT_BE_KEPT', { rule, minutes: 60, day: 1 }, null],
          ['TEACHER_WORK_DAYS_CANNOT_BE_KEPT', { limit: school.posts.limited }, [school.limited.id]],
          ['TEACHER_WORK_DAYS_CANNOT_BE_KEPT', { limit: school.posts.free }, [school.free.id]],
        ],
        JSON.stringify(stored),
      );
      assert.deepEqual(byStatus.get('FAILED')?.errorParams, {
        limit: school.posts.limited,
        weekMinutes: 600,
        subjectIds: [school.limited.id],
      });

      type View = Awaited<ReturnType<OptimizationJobsService['get']>>;
      const readAs = async (user: AuthenticatedUser) => {
        let one!: View;
        let all!: View[];
        const sent = await statementsDuring(async () => {
          one = await jobs.get(refused, user);
        });
        const listed = await statementsDuring(async () => {
          all = await jobs.list(school.yearId, user);
        });
        return { one, failed: all.find((job) => job.id === failed)!, sent, listed };
      };
      const capView = { category: 'TEACHER_OVERLAP', code: cap.code, params: cap.params, message: cap.message, resourceNames: [] };

      const hidden = await readAs(planner);
      assert.deepEqual(hidden.one.conflicts, [
        capView,
        { category: 'TEACHER_OVERLAP', code: TEACHER_WORK_DAYS_HIDDEN, params: {}, message: WORK_DAYS_HIDDEN_MESSAGE, resourceNames: [] },
      ]);
      assert.deepEqual([hidden.failed.errorCode, hidden.failed.errorParams, hidden.failed.error], [TEACHER_WORK_DAYS_HIDDEN, {}, WORK_DAYS_HIDDEN_MESSAGE]);
      assert.deepEqual(
        [hidden.failed.errorNames, hidden.failed.conflictSummaryNames, hidden.one.errorNames, hidden.one.conflictSummaryNames],
        [[], [], [], []],
      );
      assert.doesNotMatch(JSON.stringify([hidden.one, hidden.failed]), /subjectIds|"limit"|"days"|Deltid|Ledig/);
      // The Generera page's poll stays the one read it was: no post, no Läslogg.
      for (const sent of [hidden.sent, hidden.listed]) {
        assert.deepEqual([reads(sent, 'OptimizationJobs'), reads(sent, 'TeacherEmployments'), logs(sent)], [1, 0, 0], JSON.stringify(sent));
      }
      assert.deepEqual(await employmentReadBy(planner), []);

      const shown = await readAs(plannerHr);
      const daysView = (post: string, count: number, name: string) => ({
        category: 'TEACHER_OVERLAP',
        code: 'TEACHER_WORK_DAYS_CANNOT_BE_KEPT',
        params: { limit: post, days: count },
        message: WORK_DAYS_HIDDEN_MESSAGE,
        resourceNames: [name],
      });
      assert.deepEqual(shown.one.conflicts, [
        capView,
        daysView(school.posts.limited, 1, 'Deltid Probe'),
        daysView(school.posts.free, 4, 'Ledig Probe'),
      ]);
      assert.deepEqual(
        [shown.failed.errorCode, shown.failed.errorParams],
        ['TEACHER_WORK_DAYS_TOO_FEW_FOR_WEEK', { limit: school.posts.limited, weekMinutes: 600, days: 1 }],
      );
      // Whose post the failed run's pre-flight is about, named as a days
      // conflict names its teacher; the refused run's summary is no days
      // sentence and names nobody.
      assert.deepEqual(
        [shown.failed.errorNames, shown.failed.conflictSummaryNames, shown.one.errorNames, shown.one.conflictSummaryNames],
        [['Deltid Probe'], [], [], []],
      );
      assert.doesNotMatch(JSON.stringify([shown.one, shown.failed]), /subjectIds/);
      // A second transaction, and only for the reader shown a post's days: the posts, then the Läslogg.
      for (const sent of [shown.sent, shown.listed]) {
        assert.deepEqual([reads(sent, 'OptimizationJobs'), reads(sent, 'TeacherEmployments'), logs(sent)], [1, 1, 1], JSON.stringify(sent));
      }
      assert.deepEqual(await employmentReadBy(plannerHr), [[school.limited.id, school.free.id].sort()]);

      // A post whose limit has since been cleared has no figure to read back:
      // its sentence is the hidden one again, for this reader too.
      await owner.query(`UPDATE "TeacherEmployments" SET "maxTeachingDaysPerWeek" = NULL WHERE id = $1`, [school.posts.free]);
      const cleared = await jobs.get(refused, plannerHr);
      assert.deepEqual(
        cleared.conflicts.map((conflict) => [conflict.code, conflict.params]),
        [
          [cap.code, cap.params],
          ['TEACHER_WORK_DAYS_CANNOT_BE_KEPT', { limit: school.posts.limited, days: 1 }],
          [TEACHER_WORK_DAYS_HIDDEN, {}],
        ],
      );

      // The synchronous trigger's refusal, worded by the same rule before it is thrown.
      const said = async (user: AuthenticatedUser) => {
        const error = (await jobs.refusalForReader(refusal(), school.yearId, user)) as HttpException;
        return [error.getStatus(), error.getResponse()];
      };
      assert.deepEqual(await said(planner), [400, { message: WORK_DAYS_HIDDEN_MESSAGE, code: TEACHER_WORK_DAYS_HIDDEN, params: {} }]);
      assert.deepEqual(await said(plannerHr), [
        400,
        {
          message: WORK_DAYS_HIDDEN_MESSAGE,
          code: 'TEACHER_WORK_DAYS_TOO_FEW_FOR_WEEK',
          params: { limit: school.posts.limited, weekMinutes: 600, days: 1 },
        },
      ]);
      assert.deepEqual(await employmentReadBy(planner), []);
    });

    await check('(ld-f) a run that broke a free-day wish, stored as the job store stores it and read through OptimizationJobsService: the day in the sentence, the teacher’s Users id kept beside it and in no view, the teacher named for a reader without HR-läs and one with, in one statement more and nothing in the Läslogg', async () => {
      const { hidden: planner, shown: plannerHr } = await school.readers('F');
      // (ld-e)'s runs go, so the year's history is this run alone: theirs
      // would show the reader with HR-läs a post's days beside it.
      await owner.query(`DELETE FROM "OptimizationJobs" WHERE "schoolId" = $1`, [school.schoolId]);
      const rule = (
        await owner.query<{ id: string }>(`SELECT id FROM "TeacherWorkRules" WHERE "userId" = $1`, [school.capped.id])
      ).rows[0]!.id;
      // The notes as the proxy makes them from what it wrote: the capped
      // teacher wishes Fridays free (ld-a) and the timetable gives them one.
      const notes = unkeptFreeDayWishes(
        [{ ruleId: rule, userId: school.capped.id, day: 5 }],
        [{ teacherId: school.capped.id, coTeacherId: null, dayOfWeek: 5 }],
      );
      const jobs = new OptimizationJobsService(
        {
          triggerScheduling: async () =>
            ({ requestId: randomUUID(), status: 'OPTIMAL', lessons: [], conflicts: null, notes }) as unknown as AiEngineScheduleResponse,
        } as unknown as OptimizationProxyService,
        api,
      );
      const job = await owner.query<{ id: string }>(
        `INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", "actorId") VALUES ($1, $2, $3) RETURNING id`,
        [school.schoolId, school.yearId, school.admin.userId],
      );
      const id = job.rows[0]!.id;
      await (jobs as unknown as { run: (jobId: string, yearId: string, user: AuthenticatedUser) => Promise<void> }).run(
        id,
        school.yearId,
        school.admin,
      );

      // Stored with the teacher beside it, no name and no rule id.
      assert.deepEqual(
        (await owner.query<{ notes: unknown }>(`SELECT notes FROM "OptimizationJobs" WHERE id = $1`, [id])).rows[0]!.notes,
        [
          {
            category: 'AVAILABILITY',
            code: 'TEACHER_FREE_DAY_WISH_NOT_KEPT',
            params: { day: 5 },
            message: freeDayWishMessage(5),
            resourceNames: [],
            subjectIds: [school.capped.id],
          },
        ],
      );

      const noteView = {
        category: 'AVAILABILITY',
        code: 'TEACHER_FREE_DAY_WISH_NOT_KEPT',
        params: { day: 5 },
        message: freeDayWishMessage(5),
        resourceNames: ['Tak Probe'],
      };
      for (const reader of [planner, plannerHr]) {
        type View = Awaited<ReturnType<OptimizationJobsService['get']>>;
        let one!: View;
        let all!: View[];
        const sent = await statementsDuring(async () => {
          one = await jobs.get(id, reader);
        });
        const listed = await statementsDuring(async () => {
          all = await jobs.list(school.yearId, reader);
        });
        const inList = all.find((view) => view.id === id)!;
        assert.deepEqual([one.notes, inList.notes], [[noteView], [noteView]], JSON.stringify([one, inList]));
        assert.doesNotMatch(JSON.stringify([one, inList]), new RegExp(`subjectIds|${school.capped.id}|${rule}`));
        // The run, then the names: no post, and no Läslogg for a name.
        for (const statements of [sent, listed]) {
          assert.deepEqual(
            [reads(statements, 'OptimizationJobs'), reads(statements, 'Users'), reads(statements, 'TeacherEmployments'), logs(statements)],
            [1, 1, 0, 0],
            JSON.stringify(statements),
          );
        }
      }
      assert.deepEqual(
        (
          await owner.query(`SELECT count(*)::int AS n FROM "PersonalDataAccess" WHERE "schoolId" = $1 AND "actorId" = ANY($2::uuid[])`, [
            school.schoolId,
            [planner.userId, plannerHr.userId],
          ])
        ).rows,
        [{ n: 0 }],
      );
    });

    await check('(ld-g) Sammanhängande undervisning on the post, beside the days, through the real adapter: a CHECK past the DTO is a 400 naming its field and the CHECK that fired — the limit’s, the break’s and the pair’s — and never a 500; the ends of both ranges are stored; one who decides sets both, keeps them when a body leaves them out (absent keeps; Prisma’s own upsert of the API before, which names neither, is one statement and leaves them) and clears them; a planner writes no post and one without HR-läs reads it with the limit left out where one with HR-läs reads the figures; and the work rule holds no such column', async () => {
      const userId = school.free.id;
      const post = school.posts.free;
      const key = { schoolId_userId_academicYearId: { schoolId: school.schoolId, userId, academicYearId: school.yearId } };
      const stateOf = async () =>
        (
          await owner.query(
            `SELECT "maxConsecutiveTeachingMinutes" AS "limit", "consecutiveBreakMinutes" AS "break",
                    "maxTeachingDaysPerWeek" AS days, "employmentPercent"::int AS percent
               FROM "TeacherEmployments" WHERE id = $1`,
            [post],
          )
        ).rows;
      // (ld-e) cleared the days again; given back here, so that what follows is
      // judged beside a figure of the days that the limit must leave alone.
      await owner.query(`UPDATE "TeacherEmployments" SET "maxTeachingDaysPerWeek" = 3, "maxConsecutiveTeachingMinutes" = NULL, "consecutiveBreakMinutes" = NULL WHERE id = $1`, [post]);
      assert.deepEqual(await stateOf(), [{ limit: null, break: null, days: 3, percent: 100 }]);

      // The CHECKs, reached with Prisma straight on the adapter (no service,
      // no pipe), each by one who decides: the code is 23514, the CHECK that
      // fired is the one named in the driver's message, and rethrowPrismaError
      // answers a 400 with that CHECK's sentence — one for the limit, one for
      // the break, one for the pair, never a 500.
      const sentences = new Set<string>();
      for (const [limit, pause, constraint, field] of [
        [25, 10, 'TeacherEmployments_maxConsecutiveTeachingMinutes_check', 'maxConsecutiveTeachingMinutes'],
        [485, 10, 'TeacherEmployments_maxConsecutiveTeachingMinutes_check', 'maxConsecutiveTeachingMinutes'],
        // Inside the range, off the five-minute grid the engine plans on.
        [302, 10, 'TeacherEmployments_maxConsecutiveTeachingMinutes_check', 'maxConsecutiveTeachingMinutes'],
        [60, 3, 'TeacherEmployments_consecutiveBreakMinutes_check', 'consecutiveBreakMinutes'],
        [60, 125, 'TeacherEmployments_consecutiveBreakMinutes_check', 'consecutiveBreakMinutes'],
        [60, 12, 'TeacherEmployments_consecutiveBreakMinutes_check', 'consecutiveBreakMinutes'],
        [60, 0, 'TeacherEmployments_consecutiveBreakMinutes_check', 'consecutiveBreakMinutes'],
        // One half without the other, from either side.
        [60, null, 'TeacherEmployments_consecutive_is_a_pair_check', 'maxConsecutiveTeachingMinutes'],
        [null, 10, 'TeacherEmployments_consecutive_is_a_pair_check', 'maxConsecutiveTeachingMinutes'],
      ] as [number | null, number | null, string, string][]) {
        const error = await refusalOf(
          api.withRls(school.admin, (tx) =>
            tx.teacherEmployment.update({
              where: { id: post },
              data: { maxConsecutiveTeachingMinutes: limit, consecutiveBreakMinutes: pause },
            }),
          ),
        );
        assert.equal(sqlStateOf(error), '23514', `${limit}/${pause}: ${summarise(error)}`);
        assert.ok(summarise(error).includes(constraint), `${limit}/${pause} was not refused by ${constraint}: ${summarise(error)}`);
        const sentence = namedCheckViolation(error);
        assert.match(String(sentence), new RegExp(`^${field}: `), `${limit}/${pause}`);
        sentences.add(sentence!);
        const answered = await refusalOf(Promise.resolve().then(() => rethrowPrismaError(error)));
        assert.ok(answered instanceof BadRequestException, `${limit}/${pause}: ${summarise(answered)}`);
        assert.equal(bodyOf(answered).message, sentence);
      }
      assert.equal(sentences.size, 3, `the limit, the break and the pair do not each have a sentence of their own: ${[...sentences].join(' | ')}`);
      assert.deepEqual(await stateOf(), [{ limit: null, break: null, days: 3, percent: 100 }], 'a refused CHECK moved the post');

      // Both ends of both ranges are stored, and cleared again.
      for (const [limit, pause] of [
        [30, 5],
        [480, 120],
        [30, 120],
        [480, 5],
      ] as const) {
        await api.withRls(school.admin, (tx) =>
          tx.teacherEmployment.update({ where: { id: post }, data: { maxConsecutiveTeachingMinutes: limit, consecutiveBreakMinutes: pause } }),
        );
        assert.deepEqual(await stateOf(), [{ limit, break: pause, days: 3, percent: 100 }]);
        await api.withRls(school.admin, (tx) =>
          tx.teacherEmployment.update({ where: { id: post }, data: { maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null } }),
        );
      }

      // Through the service, which is called without the pipe: the range is the
      // table's, a 400 naming the field; a half rule never reaches the table.
      for (const [dto, field] of [
        [{ maxConsecutiveTeachingMinutes: 25, consecutiveBreakMinutes: 10 }, 'maxConsecutiveTeachingMinutes'],
        [{ maxConsecutiveTeachingMinutes: 485, consecutiveBreakMinutes: 10 }, 'maxConsecutiveTeachingMinutes'],
        [{ maxConsecutiveTeachingMinutes: 302, consecutiveBreakMinutes: 10 }, 'maxConsecutiveTeachingMinutes'],
        [{ maxConsecutiveTeachingMinutes: 60, consecutiveBreakMinutes: 3 }, 'consecutiveBreakMinutes'],
        [{ maxConsecutiveTeachingMinutes: 60, consecutiveBreakMinutes: 125 }, 'consecutiveBreakMinutes'],
      ] as const) {
        const error = await refusalOf(posts.upsert(userId, school.yearId, { employmentPercent: 100, ...dto }, school.admin));
        assert.ok(error instanceof BadRequestException, `${JSON.stringify(dto)}: ${summarise(error)}`);
        assert.match(String(bodyOf(error).message), new RegExp(`^${field}: `));
      }
      for (const dto of [
        { maxConsecutiveTeachingMinutes: 60 },
        { consecutiveBreakMinutes: 10 },
        { maxConsecutiveTeachingMinutes: 60, consecutiveBreakMinutes: null },
      ]) {
        const error = await refusalOf(posts.upsert(userId, school.yearId, { employmentPercent: 100, ...dto }, school.admin));
        assert.ok(error instanceof BadRequestException, `${JSON.stringify(dto)}: ${summarise(error)}`);
      }
      assert.deepEqual(await stateOf(), [{ limit: null, break: null, days: 3, percent: 100 }], 'a refused PUT moved the post');

      // One who decides sets both beside the days; a body that leaves them out
      // keeps them (the days too); null and null clears them.
      const set = await posts.upsert(userId, school.yearId, { employmentPercent: 100, maxConsecutiveTeachingMinutes: 150, consecutiveBreakMinutes: 15 }, school.admin);
      assert.deepEqual([set.maxConsecutiveTeachingMinutes, set.consecutiveBreakMinutes, set.maxTeachingDaysPerWeek], [150, 15, 3]);
      const kept = await posts.upsert(userId, school.yearId, { employmentPercent: 90 }, school.admin);
      assert.deepEqual([kept.maxConsecutiveTeachingMinutes, kept.consecutiveBreakMinutes, kept.maxTeachingDaysPerWeek, kept.employmentPercent], [150, 15, 3, 90]);
      assert.deepEqual(await stateOf(), [{ limit: 150, break: 15, days: 3, percent: 90 }]);

      // THE API BEFORE: its PUT is Prisma's upsert whose update names the
      // columns it knows (employmentData on origin/main) and neither of the
      // new two. One INSERT … ON CONFLICT DO UPDATE, which leaves a stored
      // limit as it is; and a post it writes fresh would carry null and null.
      const oldData = { employmentPercent: 80, reductionPercent: 0, contractKind: 'FERIE' as const, teachingTargetMinutesPerWeek: null, signature: null, note: null };
      const sent = await statementsDuring(
        () =>
          api.withRls(school.admin, (tx) =>
            tx.teacherEmployment.upsert({
              where: key,
              create: { schoolId: school.schoolId, userId, academicYearId: school.yearId, ...oldData },
              update: oldData,
            }),
          ),
        4000,
      );
      const upserts = sent.filter((statement) => /^INSERT INTO "public"\."TeacherEmployments" .* ON CONFLICT /.test(statement));
      assert.equal(upserts.length, 1, `Prisma's upsert of a post is not one INSERT … ON CONFLICT: ${JSON.stringify(sent)}`);
      const [naming] = upserts[0]!.split(' RETURNING ');
      assert.ok(!/ConsecutiveTeachingMinutes|consecutiveBreakMinutes/.test(naming!), `the old API's upsert names the new columns: ${naming}`);
      assert.deepEqual(await stateOf(), [{ limit: 150, break: 15, days: 3, percent: 80 }], "the old API's upsert moved the limit");

      // A planner (no HR-läs) writes no post: the arm's check, or no row. Their
      // read of it leaves the limit out and says so; one with HR-läs reads it.
      const { hidden, shown } = await school.readers('G');
      const refused = await refusalOf(
        api.withRls(hidden, (tx) => tx.teacherEmployment.update({ where: { id: post }, data: { maxConsecutiveTeachingMinutes: 300, consecutiveBreakMinutes: 20 } })),
      );
      assert.equal(sqlStateOf(refused), '42501', summarise(refused));
      assert.deepEqual(await stateOf(), [{ limit: 150, break: 15, days: 3, percent: 80 }], 'a planner moved the limit');
      const read = async (user: AuthenticatedUser) => (await posts.list(school.yearId, user)).find((row) => row.userId === userId)!;
      const masked = await read(hidden);
      assert.deepEqual(
        [masked.maxConsecutiveTeachingMinutes, masked.consecutiveBreakMinutes, masked.maxTeachingDaysPerWeek, (masked as { hrHidden?: boolean }).hrHidden],
        [null, null, null, true],
      );
      const unmasked = await read(shown);
      assert.deepEqual([unmasked.maxConsecutiveTeachingMinutes, unmasked.consecutiveBreakMinutes, unmasked.maxTeachingDaysPerWeek], [150, 15, 3]);

      // Cleared by one who decides, null and null; the days are the post's own.
      const cleared = await posts.upsert(userId, school.yearId, { employmentPercent: 100, maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null }, school.admin);
      assert.deepEqual([cleared.maxConsecutiveTeachingMinutes, cleared.consecutiveBreakMinutes, cleared.maxTeachingDaysPerWeek], [null, null, 3]);
      assert.deepEqual(await stateOf(), [{ limit: null, break: null, days: 3, percent: 100 }]);

      // And the work rule: nothing of this feature is there any more, so the
      // teacher's own save of it needs no sentence for it.
      assert.deepEqual(
        (
          await owner.query(
            `SELECT column_name FROM information_schema.columns
              WHERE table_name = 'TeacherWorkRules' AND column_name IN ('maxConsecutiveTeachingMinutes', 'consecutiveBreakMinutes')`,
          )
        ).rows,
        [],
      );
      await owner.query(`UPDATE "TeacherEmployments" SET "maxTeachingDaysPerWeek" = NULL WHERE id = $1`, [post]);
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-lararensdag'`, [MARKER]);
  }
}

// The process is ended here, not left to drain: a pool or a socket a failed check left open keeps Node 24 alive, and the step then stood
// until the job's time limit instead of failing. stderr is flushed first, so the FAIL line is in the log.
main().then(
  () => {
    console.log('==> Prisma adapter probe passed');
    process.exit(0);
  },
  (error: unknown) => {
    // A failed check has already been reported, before its cleanup; anything else (the fixture, the cleanup itself) is said here.
    if (typeof error !== 'object' || error === null || !reported.has(error)) reportFailure(error);
    process.stderr.write('', () => process.exit(1));
  },
);

// ---- Publicering (migrations 20261011090000 onwards), in a school of its own.

interface PublicationSchool {
  schoolId: string;
  yearId: string;
  admin: AuthenticatedUser;
  teacher: AuthenticatedUser;
  class7a: string;
  subject: string;
  room: string;
  teacherId: string;
  /** Monday 08:00 with a room, Wednesday 10:00 without one. */
  monday: string;
  wednesday: string;
}

/**
 * A school in 2096, so every day of its year lies ahead and nothing a check
 * writes is ever "the past": an active year, 7A with two pupils, a teacher, a
 * room, two weekly lessons and lunch switched on. Written as the owner; every
 * assertion then runs through the real services as app_authenticated.
 */
async function givenPublicationSchool(
  owner: Client,
  suffix = 'publicering',
  dates: { start: string; end: string } = { start: '2096-08-13', end: '2097-06-11' },
): Promise<PublicationSchool> {
  const one = async <T extends object>(sql: string, params: unknown[]): Promise<T> =>
    (await owner.query<T>(sql, params)).rows[0];
  const school = await one<{ id: string }>(
    `INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`,
    [`${MARKER} ${suffix}`, `${MARKER}-${suffix}`],
  );
  // The question before a change in Direkt that reaches families (P5): these checks edit published lessons, so the school has answered it.
  // (src/publication/direct-reach.ts; the question itself is asked in probe-direkt-fragan.ts.)
  await owner.query(`INSERT INTO "PublicationSettings" ("schoolId", "directReachAcknowledgedAt") VALUES ($1, now())`, [school.id]);
  const person = (role: string, email: string, groupId: string | null = null) =>
    one<{ id: string; authId: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, 'Probe', 'Publicering', $3::"UserRole", gen_random_uuid(), true, $4, now()) RETURNING id, "authId"`,
      [school.id, `${MARKER}-${suffix}-${email}@example.invalid`, role, groupId],
    );
  const admin = await person('SCHOOL_ADMIN', 'admin');
  const teacher = await person('TEACHER', 't1');
  const year = await one<{ id: string }>(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, $2, $3, $4, true, 'NIOARIG', now()) RETURNING id`,
    [school.id, `${MARKER} publicering`, dates.start, dates.end],
  );
  const g7a = await one<{ id: string }>(
    `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt")
     VALUES ($1, $2, $3, 7, 'CLASS', now()) RETURNING id`,
    [school.id, year.id, `${MARKER} 7A`],
  );
  await person('STUDENT', 'p1', g7a.id);
  await person('STUDENT', 'p2', g7a.id);
  const subject = await one<{ id: string }>(
    `INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`,
    [school.id, `${MARKER} publicering matematik`],
  );
  const room = await one<{ id: string }>(
    `INSERT INTO "Rooms" ("schoolId", name, capacity, "updatedAt") VALUES ($1, $2, 30, now()) RETURNING id`,
    [school.id, `${MARKER} sal 1`],
  );
  await owner.query(
    `INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt")
     VALUES ($1, true, '11:00', '13:00', 30, now())`,
    [school.id],
  );
  const lesson = (day: number, start: string, end: string, roomId: string | null) =>
    one<{ id: string }>(
      `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::time, $9::time, now()) RETURNING id`,
      [school.id, year.id, subject.id, g7a.id, teacher.id, roomId, day, start, end],
    );
  const monday = await lesson(1, '08:00', '09:00', room.id);
  const wednesday = await lesson(3, '10:00', '11:00', null);
  // A timplanspost and a post, so the teacher's figures have rows to show.
  await owner.query(
    `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, 2, 60, now())`,
    [school.id, year.id, subject.id, g7a.id, teacher.id],
  );
  await owner.query(
    `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "updatedAt")
     VALUES ($1, $2, $3, 100, now())`,
    [school.id, teacher.id, year.id],
  );
  return {
    schoolId: school.id,
    yearId: year.id,
    admin: { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL' },
    teacher: { authId: teacher.authId, userId: teacher.id, schoolId: school.id, role: Role.TEACHER },
    class7a: g7a.id,
    subject: subject.id,
    room: room.id,
    teacherId: teacher.id,
    monday: monday.id,
    wednesday: wednesday.id,
  };
}

function publicationServicesFor(api: PrismaService): { calendar: CalendarService; publications: PublicationsService } {
  const calendar = new CalendarService(api);
  const publications = new PublicationsService(
    api,
    calendar,
    new TimplanCoverageService(api),
    new StaffingLoadService(api),
    { childrenToName: async () => new Map(), recipientsForLessons: async () => [], recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => undefined } as unknown as NotificationsService,
    { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
    new RealScheduleVersionsService(api, silentNotices),
  );
  return { calendar, publications };
}

/**
 * The batches' notifications, told to no one. CancellationBatchesService sends its digest (sendDigest, which adds up what notifyUsers
 * answers) only for a batch made with `notify: true`, and none of these checks makes one; the stand-in is there so that the service is
 * built with the three arguments its constructor has (a missing one is TS2554, and an undefined at the first digest).
 */
const noNotifications = { notifyUsers: async () => 0 } as unknown as NotificationsService;

async function publicationChecks(owner: Client, api: PrismaService): Promise<void> {
  const school = await givenPublicationSchool(owner);
  const { publications } = publicationServicesFor(api);
  const rows = async (sql: string, params: unknown[] = [school.schoolId]) => (await owner.query(sql, params)).rows;
  const calendarRows = (from: string, to: string) =>
    rows(
      `SELECT "masterLessonId", date::text, "startsAt", "endsAt", status::text, "roomId", "cancelCause"::text
         FROM "CalendarLessons" WHERE "schoolId" = $1 AND date BETWEEN $2 AND $3 ORDER BY 1, 2`,
      [school.schoolId, from, to],
    );
  try {
    await check('(pub-a) a preview materialises in a transaction it rolls back: no lesson, no log row', async () => {
      const preview = await publications.preview(
        { academicYearId: school.yearId, validFrom: '2096-09-01', validTo: '2096-09-30' },
        school.admin,
      );
      // Four Mondays and four Wednesdays in September 2096.
      assert.equal(preview.result.created, 8);
      assert.deepEqual(
        preview.gates.map((gate) => [gate.code, gate.severity, gate.count]),
        [['PUB_NO_ROOM', 'WARN', 1]],
      );
      assert.equal((await rows(`SELECT 1 FROM "CalendarLessons" WHERE "schoolId" = $1`)).length, 0);
      assert.equal((await rows(`SELECT 1 FROM "TimetablePublications" WHERE "schoolId" = $1`)).length, 0);
    });

    await check('(pub-a) DIRECT publishes the window with its validity, and refuses a warning nobody acknowledged', async () => {
      const range = { academicYearId: school.yearId, validFrom: '2096-09-01', validTo: '2096-09-30' };
      await assert.rejects(publications.publish(range, school.admin), (error: unknown) =>
        error instanceof ConflictException && JSON.stringify(error.getResponse()).includes('PUBLISH_WARNINGS_UNACKNOWLEDGED'),
      );
      assert.equal((await rows(`SELECT 1 FROM "CalendarLessons" WHERE "schoolId" = $1`)).length, 0, 'the refused attempt left lessons');
      const outcome = await publications.publish({ ...range, acknowledgeWarnings: true }, school.admin);
      assert.equal(outcome.result.created, 8);
      const [log] = await rows(
        `SELECT kind::text, outcome::text, "publishMode"::text, "validFrom"::text, "validTo"::text, created, "acknowledgedWarnings"
           FROM "TimetablePublications" WHERE "schoolId" = $1`,
      );
      assert.deepEqual(log, {
        kind: 'PUBLISH',
        outcome: 'PUBLISHED',
        publishMode: 'DIRECT',
        validFrom: '2096-09-01',
        validTo: '2096-09-30',
        created: 8,
        acknowledgedWarnings: true,
      });
      assert.equal((await calendarRows('2096-09-01', '2096-09-30')).length, 8);
    });

    await check('(pub-a) the new DIRECT publish writes the rows the old route writes, byte for byte', async () => {
      await publications.publish(
        { academicYearId: school.yearId, validFrom: '2096-10-01', validTo: '2096-10-31', acknowledgeWarnings: true },
        school.admin,
      );
      const viaNew = await calendarRows('2096-10-01', '2096-10-31');
      await owner.query(`DELETE FROM "CalendarLessons" WHERE "schoolId" = $1 AND date BETWEEN '2096-10-01' AND '2096-10-31'`, [
        school.schoolId,
      ]);
      const legacy = await publications.legacyPublish(
        { academicYearId: school.yearId, fromDate: '2096-10-01', toDate: '2096-10-31' },
        school.admin,
      );
      assert.deepEqual(Object.keys(legacy).sort(), ['cancelled', 'created', 'fromDate', 'skipped', 'toDate']);
      assert.deepEqual(await calendarRows('2096-10-01', '2096-10-31'), viaNew);
      const kinds = await rows(`SELECT kind::text FROM "TimetablePublications" WHERE "schoolId" = $1 ORDER BY "publishedAt", id`);
      assert.deepEqual(kinds.map((row) => row.kind), ['PUBLISH', 'PUBLISH', 'LEGACY_PUBLISH']);
    });

    await check('(pub-a) a REFUSE the school set stops the publish, logs the refusal and writes no lesson', async () => {
      await publications.upsertSettings({ gateMissingRoom: 'REFUSE' }, school.admin);
      await assert.rejects(
        publications.publish(
          { academicYearId: school.yearId, validFrom: '2096-11-01', validTo: '2096-11-30', acknowledgeWarnings: true },
          school.admin,
        ),
        (error: unknown) => error instanceof ConflictException && JSON.stringify(error.getResponse()).includes('PUB_NO_ROOM'),
      );
      // The old route asks the same REFUSE, now that the school has one.
      await assert.rejects(
        publications.legacyPublish({ academicYearId: school.yearId, fromDate: '2096-11-01', toDate: '2096-11-30' }, school.admin),
        (error: unknown) => error instanceof ConflictException,
      );
      assert.equal((await calendarRows('2096-11-01', '2096-11-30')).length, 0);
      const refused = await rows(
        `SELECT kind::text, created, gates->0->>'code' AS code FROM "TimetablePublications" WHERE "schoolId" = $1 AND outcome = 'REFUSED' ORDER BY "publishedAt"`,
      );
      assert.deepEqual(refused, [
        { kind: 'PUBLISH', created: 0, code: 'PUB_NO_ROOM' },
        { kind: 'LEGACY_PUBLISH', created: 0, code: 'PUB_NO_ROOM' },
      ]);
      await publications.upsertSettings({ gateMissingRoom: 'WARN' }, school.admin);
    });

    await check('(pub-a) the timeline says which publication is valid when; a teacher cannot publish', async () => {
      const timeline = await publications.timeline(school.yearId, school.admin);
      assert.deepEqual(
        timeline.segments.map((segment) => [segment.from, segment.to]),
        [
          ['2096-09-01', '2096-09-30'],
          ['2096-10-01', '2096-10-31'],
        ],
      );
      assert.equal(timeline.publications.length, 5);
      await assert.rejects(
        api.withRls(school.teacher, (tx) =>
          tx.timetablePublication.create({
            data: {
              schoolId: school.schoolId,
              academicYearId: school.yearId,
              kind: 'PUBLISH',
              outcome: 'PUBLISHED',
              publishMode: 'DIRECT',
              validFrom: new Date('2096-09-01T00:00:00Z'),
              validTo: new Date('2096-09-02T00:00:00Z'),
            },
          }),
        ),
      );
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-publicering'`, [MARKER]);
  }
}

/**
 * DRAFT (20261011100000), end to end against Postgres, in a school of its own:
 * the empty draft changes nothing a teacher or SS12000 reads (S8); a draft
 * edit and a draft delete move no published row and no teacher figure (B2);
 * the publish carries both over and only then do the figures move; the mode
 * switch back is refused while the draft differs; discard, the legacy
 * route's refusal, a restore that keeps the lessons it holds, the adoption
 * of a lesson made again, and the refill.
 */
async function draftChecks(owner: Client, api: PrismaService): Promise<void> {
  const school = await givenPublicationSchool(owner, 'utkast');
  const { publications, calendar } = publicationServicesFor(api);
  const drafts = new DraftService(
    api,
    calendar,
    new RealScheduleVersionsService(api, silentNotices),
    { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
  );
  const silent = {
    childrenToName: async () => new Map(),
    recipientsForLessons: async () => [],
    recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []),
    notifyUsers: async () => undefined,
  } as unknown as NotificationsService;
  const announced: Array<{ schoolId: string; draft: boolean; lessonIds?: readonly string[] }> = [];
  const lessons = new MasterLessonsService(
    api,
    {
      notifyMasterTimetableChanged: (schoolId: string, options?: { draft?: boolean; lessonIds?: readonly string[] }) =>
        announced.push({ schoolId, draft: options?.draft === true, lessonIds: options?.lessonIds }),
    } as unknown as RealtimeService,
    silent,
  );
  const rows = async (sql: string, params: unknown[] = [school.schoolId]) => (await owner.query(sql, params)).rows;
  const calendarRows = () =>
    rows(
      `SELECT "masterLessonId", date::text, to_char("startsAt" AT TIME ZONE 'Europe/Stockholm', 'Dy HH24:MI') AS at, status::text
         FROM "CalendarLessons" WHERE "schoolId" = $1 ORDER BY date, "startsAt"`,
    );
  const ss12000 = new Ss12000Service(api);
  const load = new StaffingLoadService(api);
  const coverage = new TimplanCoverageService(api);
  const range = { academicYearId: school.yearId, from: '2096-09-01', to: '2096-12-31' };
  /** Everything a teacher and the kommun read about the grundschema, in one object. */
  const nonAdminReads = async () => ({
    loadScheduled: await load.load(school.yearId, 'scheduled', school.teacher),
    delivered: await load.delivered(range, school.teacher),
    coverageScheduled: await coverage.scheduled({ academicYearId: school.yearId, layer: 'scheduled' }, school.teacher),
    coverageDelivered: await coverage.delivered({ academicYearId: school.yearId, layer: 'delivered' }, school.teacher),
    activities: await ss12000.activities(school.schoolId).then((page) => ({
      ...page,
      data: [...page.data].sort((a, b) => (a.id < b.id ? -1 : 1)),
    })),
    events: await ss12000.calendarEvents(school.schoolId, '2096-08-13', '2097-06-11', '500'),
  });
  // asOf/generated instants differ between two reads; everything else must not.
  const stable = (value: unknown) => JSON.parse(JSON.stringify(value, (key, v) => (key === 'asOf' ? undefined : v)));
  try {
    // A published year in DIRECT, as the school has today.
    await publications.legacyPublish({ academicYearId: school.yearId, fromDate: '2096-08-13' }, school.admin);
    const before = stable(await nonAdminReads());
    const publishedBefore = await calendarRows();

    await check('(pub-b) S8: switching to DRAFT with no edit changes nothing a teacher or SS12000 reads', async () => {
      const switched = await drafts.switchMode('DRAFT', school.admin);
      assert.equal(switched.baselines.length, 1);
      assert.equal(switched.baselines[0]!.lessonCount, 2);
      assert.deepEqual(stable(await nonAdminReads()), before);
      // The teacher's RLS now shows no master lesson; the admin's shows both.
      const teacherSees = await api.withRls(school.teacher, (tx) => tx.masterLesson.count({ where: { academicYearId: school.yearId } }));
      const adminSees = await api.withRls(school.admin, (tx) => tx.masterLesson.count({ where: { academicYearId: school.yearId } }));
      assert.deepEqual([teacherSees, adminSees], [0, 2]);
    });

    await check('(pub-b) a draft edit and a draft delete move no published row and no teacher figure (B2)', async () => {
      const moved = await lessons.update(school.monday, { dayOfWeek: 2 }, school.admin);
      assert.deepEqual([moved.propagatedLessons, moved.removedCalendarLessons], [0, 0]);
      // Said once the transaction has committed, on a later turn (PrismaService.onCommit), and with the lesson it changed.
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(announced.at(-1), { schoolId: school.schoolId, draft: true, lessonIds: [school.monday] });
      const removed = await lessons.remove(school.wednesday, school.admin);
      assert.equal(removed.removedCalendarLessons, 0);
      // The deleted lesson's published rows are kept, their key nulled, and recorded.
      const pending = await rows(`SELECT count(*)::int AS n FROM "PublicationPendingRemovals" WHERE "schoolId" = $1`);
      const wednesdays = publishedBefore.filter((row) => row.masterLessonId === school.wednesday).length;
      assert.ok(wednesdays > 30, `only ${wednesdays} published Wednesdays`);
      assert.equal(pending[0].n, wednesdays);
      assert.deepEqual(
        (await calendarRows()).map((row) => [row.date, row.at, row.status]),
        publishedBefore.map((row) => [row.date, row.at, row.status]),
      );
      assert.deepEqual(stable(await nonAdminReads()), before);
      const state = await drafts.state(school.yearId, school.admin);
      assert.deepEqual([state.added.length, state.changed.length, state.removed.length, state.pendingRemovals], [0, 1, 1, wednesdays]);
    });

    await check('(pub-b) the old route answers 409 in DRAFT; switching back is refused while the draft differs', async () => {
      await assert.rejects(
        publications.legacyPublish({ academicYearId: school.yearId }, school.admin),
        (error: unknown) => error instanceof ConflictException && JSON.stringify(error.getResponse()).includes('PUBLISH_MODE_DRAFT'),
      );
      await assert.rejects(
        drafts.switchMode('DIRECT', school.admin),
        (error: unknown) => error instanceof ConflictException && JSON.stringify(error.getResponse()).includes('PUBLISH_DRAFT_PENDING'),
      );
    });

    await check('(pub-b) the publish carries the draft over from its validFrom, and only then do the figures move', async () => {
      const preview = await publications.preview({ academicYearId: school.yearId, validFrom: '2096-09-07' }, school.admin);
      assert.equal(preview.publishMode, 'DRAFT');
      assert.equal((await rows(`SELECT count(*)::int AS n FROM "PublicationPendingRemovals" WHERE "schoolId" = $1`))[0].n > 0, true);
      const outcome = await publications.publish(
        { academicYearId: school.yearId, validFrom: '2096-09-07', acknowledgeWarnings: true, expectedDigest: preview.digest },
        school.admin,
      );
      assert.deepEqual(outcome.draft, preview.draft);
      const after = await calendarRows();
      // Before 7 September: as published. From it: Tuesday, no Wednesday.
      const early = (list: typeof after) => list.filter((row) => row.date < '2096-09-07');
      assert.deepEqual(early(after), early(publishedBefore).map((row) =>
        row.masterLessonId === school.wednesday ? { ...row, masterLessonId: null } : row,
      ));
      const late = after.filter((row) => row.date >= '2096-09-07');
      assert.ok(late.length > 30);
      assert.ok(late.every((row) => row.at.startsWith('Tue 08:00') && row.masterLessonId === school.monday), JSON.stringify(late.slice(0, 3)));
      const [log] = await rows(
        `SELECT kind::text, "publishMode"::text, "validFrom"::text, "lessonCount", moved, removed, adopted
           FROM "TimetablePublications" WHERE "schoolId" = $1 AND kind = 'PUBLISH'`,
      );
      assert.deepEqual(log, {
        kind: 'PUBLISH',
        publishMode: 'DRAFT',
        validFrom: '2096-09-07',
        lessonCount: 1,
        moved: outcome.draft!.moved,
        removed: outcome.draft!.removed,
        adopted: 0,
      });
      assert.ok(outcome.draft!.moved > 30 && outcome.draft!.removed > 30);
      // The deleted lesson's four Wednesdays before validFrom stay published,
      // and recorded, until a publish covers them.
      const left = await rows(
        `SELECT cl.date::text FROM "PublicationPendingRemovals" p JOIN "CalendarLessons" cl ON cl.id = p."calendarLessonId"
          WHERE p."schoolId" = $1 ORDER BY 1`,
      );
      assert.deepEqual(left.map((row) => row.date), ['2096-08-15', '2096-08-22', '2096-08-29', '2096-09-05']);
      // A reader is shown the grundschema valid today, else the nearest one
      // ahead: in this 2096 school that is still the BASELINE's first weeks.
      assert.deepEqual(stable(await nonAdminReads()).activities, before.activities);
    });

    await check('(pub-b) with the draft published to the year’s end, the school may go back to DIRECT, and a DIRECT edit moves the calendar at once', async () => {
      await assert.rejects(drafts.switchMode('DIRECT', school.admin), (error: unknown) => error instanceof ConflictException);
      const all = await publications.publish({ academicYearId: school.yearId, acknowledgeWarnings: true }, school.admin);
      assert.equal(all.publication.validFrom, '2096-08-13');
      assert.equal((await rows(`SELECT count(*)::int AS n FROM "PublicationPendingRemovals" WHERE "schoolId" = $1`))[0].n, 0);
      // Now the published grundschema the readers are shown is the draft's.
      const now = stable(await nonAdminReads());
      assert.equal(now.activities.data.length, 1);
      assert.equal(now.activities.data[0].dayOfWeek, 2);
      assert.notDeepEqual(now.delivered, before.delivered);
      const back = await drafts.switchMode('DIRECT', school.admin);
      assert.equal(back.publishMode, 'DIRECT');
      // Back in Direkt is a new decision about who is reached (P5): the switch took the school's answer back, so the first edit that reaches
      // published lessons is refused and rolled back, and goes once the school has answered again.
      await assert.rejects(
        lessons.update(school.monday, { startTime: '09:00', endTime: '10:00' }, school.admin),
        (error: unknown) => error instanceof ConflictException && JSON.stringify(error.getResponse()).includes('DIRECT_REACH_UNANSWERED'),
      );
      await new DirectReachService(api).acknowledge(school.admin);
      const moved = await lessons.update(school.monday, { startTime: '09:00', endTime: '10:00' }, school.admin);
      assert.ok(moved.propagatedLessons > 30);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(announced.at(-1), { schoolId: school.schoolId, draft: false, lessonIds: [school.monday] });
    });

    await check('(pub-b) a restore in DRAFT keeps the lessons it holds under their ids: nothing is recorded or adopted, a vikarie stays and no twin is written (E9, g534)', async () => {
      const versions = new RealScheduleVersionsService(api, silentNotices);
      const saved = await versions.create(school.yearId, `${MARKER} före`, school.admin);
      await drafts.switchMode('DRAFT', school.admin);
      const [target] = await rows(
        `SELECT id, date::text FROM "CalendarLessons" WHERE "schoolId" = $1 AND "masterLessonId" = $2 AND date >= '2096-10-01' ORDER BY date LIMIT 1`,
        [school.schoolId, school.monday],
      );
      await owner.query(`DELETE FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = $1`, [target.id]);
      await owner.query(
        `INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, 'SUBSTITUTE')`,
        [school.schoolId, target.id, school.teacherId],
      );
      const idsBefore = await rows(`SELECT id FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`);
      // The restore keeps every lesson the version holds unchanged under its id: this version is what the draft is, so it changes nothing. It used to delete
      // every master and make them anew, which recorded every published row (30 and more) for the publication to adopt by what it looks like.
      await versions.restore(saved.id, school.admin);
      assert.deepEqual(await rows(`SELECT id FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`), idsBefore, 'the same lessons under the same ids');
      const pending = (await rows(`SELECT count(*)::int AS n FROM "PublicationPendingRemovals" WHERE "schoolId" = $1`))[0].n;
      assert.equal(pending, 0, `${pending} recorded`);
      // The same timetable is no change to the admin either, and no pending row makes the draft look as if it had one.
      const state = await drafts.state(school.yearId, school.admin);
      assert.deepEqual([state.added.length, state.changed.length, state.removed.length, state.pendingRemovals], [0, 0, 0, 0]);
      const outcome = await publications.publish({ academicYearId: school.yearId, acknowledgeWarnings: true }, school.admin);
      assert.deepEqual([outcome.draft!.adopted, outcome.draft!.moved, outcome.draft!.removed], [0, 0, 0], JSON.stringify(outcome.draft));
      const kept = await rows(`SELECT role::text FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = $1`, [target.id]);
      assert.deepEqual(kept, [{ role: 'SUBSTITUTE' }]);
      const twins = await rows(
        `SELECT date::text, count(*)::int AS n FROM "CalendarLessons" WHERE "schoolId" = $1 AND date >= '2096-10-01' GROUP BY date HAVING count(*) > 1`,
      );
      assert.deepEqual(twins, []);
    });

    await check('(pub-b) a lesson deleted and made again with the same content (a regeneration, in DRAFT) is adopted by the publication: the vikarie stays and no twin is written', async () => {
      const [target] = await rows(
        `SELECT id, date::text FROM "CalendarLessons" WHERE "schoolId" = $1 AND "masterLessonId" = $2 AND date >= '2096-10-01' ORDER BY date LIMIT 1`,
        [school.schoolId, school.monday],
      );
      // What Generera does to a lesson it lays again: a new row with the same content, the old one deleted (its published rows are recorded by the trigger).
      const old = (await rows(`SELECT id FROM "MasterLessons" WHERE "schoolId" = $1`)).map((row) => row.id);
      // In ONE transaction: for a moment each lesson stands beside its own twin, and the database judges the state at COMMIT (D1, 20270331090000).
      await owner.query('BEGIN');
      await owner.query(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "coTeacherId", "roomId", "dayOfWeek", "startTime", "endTime",
                                     recurrence, "startDate", "endDate", "isLocked", "isParked", "isGenerated", "fromPlacement", "exemptFrom", "updatedAt")
         SELECT "schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "coTeacherId", "roomId", "dayOfWeek", "startTime", "endTime",
                recurrence, "startDate", "endDate", "isLocked", "isParked", "isGenerated", "fromPlacement", "exemptFrom", now()
           FROM "MasterLessons" WHERE id = ANY($1)`,
        [old],
      );
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1)`, [old]);
      await owner.query('COMMIT');
      const pending = (await rows(`SELECT count(*)::int AS n FROM "PublicationPendingRemovals" WHERE "schoolId" = $1`))[0].n;
      assert.ok(pending > 30, `${pending} recorded`);
      const outcome = await publications.publish({ academicYearId: school.yearId, acknowledgeWarnings: true }, school.admin);
      assert.ok(outcome.draft!.adopted >= pending - 1, JSON.stringify(outcome.draft));
      const kept = await rows(`SELECT role::text FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = $1`, [target.id]);
      assert.deepEqual(kept, [{ role: 'SUBSTITUTE' }]);
      const twins = await rows(
        `SELECT date::text, count(*)::int AS n FROM "CalendarLessons" WHERE "schoolId" = $1 AND date >= '2096-10-01' GROUP BY date HAVING count(*) > 1`,
      );
      assert.deepEqual(twins, []);
    });

    await check('(pub-b) a refill re-materialises the PUBLISHED snapshot, never the draft, and changes no validity', async () => {
      await owner.query(`DELETE FROM "CalendarLessons" WHERE "schoolId" = $1 AND date BETWEEN '2096-11-02' AND '2096-11-08'`, [school.schoolId]);
      // A draft edit the refill must not publish.
      const [master] = await rows(`SELECT id FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id LIMIT 1`);
      await lessons.update(master.id, { dayOfWeek: 4 }, school.admin);
      const refill = await drafts.refill(
        { academicYearId: school.yearId, validFrom: '2096-11-02', validTo: '2096-11-08' },
        school.admin,
      );
      assert.equal(refill.result.created, 1);
      const week = await rows(
        `SELECT to_char("startsAt" AT TIME ZONE 'Europe/Stockholm', 'Dy') AS day FROM "CalendarLessons" WHERE "schoolId" = $1 AND date BETWEEN '2096-11-02' AND '2096-11-08'`,
      );
      assert.deepEqual(week, [{ day: 'Tue' }]);
      const timeline = await publications.timeline(school.yearId, school.admin);
      assert.ok(timeline.publications.some((row) => row.kind === 'REFILL'));
      assert.ok(timeline.segments.every((segment) => timeline.publications.find((row) => row.id === segment.publicationId)?.kind !== 'REFILL'));
    });

    await check('(pub-b) discard puts the masters back under their own ids, and the school may leave DRAFT', async () => {
      const discarded = await drafts.discard(school.yearId, school.admin);
      assert.ok(discarded.restored >= 1);
      const state = await drafts.state(school.yearId, school.admin);
      assert.deepEqual([state.added.length, state.changed.length, state.removed.length], [0, 0, 0]);
      // Next läsår's grundschema, built in DRAFT and never published: leaving
      // DRAFT would publish it whole without a gate, so it is refused, named.
      const next = await owner.query(
        `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
         VALUES ($1, $2, '2097-08-12', '2098-06-10', false, now()) RETURNING id`,
        [school.schoolId, `${MARKER} nästa`],
      );
      const nextGroup = await owner.query(
        `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt")
         VALUES ($1, $2, $3, 8, 'CLASS', now()) RETURNING id`,
        [school.schoolId, next.rows[0].id, `${MARKER} 8A`],
      );
      await owner.query(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "updatedAt")
         VALUES ($1, $2, $3, $4, 2, '08:00', '09:00', now())`,
        [school.schoolId, next.rows[0].id, school.subject, nextGroup.rows[0].id],
      );
      const teacherSeesNext = await api.withRls(school.teacher, (tx) => tx.masterLesson.count({ where: { academicYearId: next.rows[0].id } }));
      assert.equal(teacherSeesNext, 0);
      await assert.rejects(
        drafts.switchMode('DIRECT', school.admin),
        (error: unknown) =>
          error instanceof ConflictException &&
          JSON.stringify(error.getResponse()).includes('PUBLISH_DRAFT_PENDING') &&
          JSON.stringify(error.getResponse()).includes(`${MARKER} nästa`),
      );
      await owner.query(`DELETE FROM "AcademicYears" WHERE id = $1`, [next.rows[0].id]);
      assert.equal((await drafts.switchMode('DIRECT', school.admin)).publishMode, 'DIRECT');
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-utkast'`, [MARKER]);
  }
}

/**
 * The equivalence the DRAFT publish is built to: the same edits made in a
 * DIRECT school (each reaching the calendar at once, then the old publish)
 * and in a DRAFT school (kept as a draft, then published from today to the
 * year's end) leave the same calendar. Two twin schools, compared on what a
 * row is — date, times, status, room, subject — since their ids differ. The
 * fixture has no day operations and no lov, so none of the documented
 * divergences applies.
 */
async function equivalenceCheck(owner: Client, api: PrismaService): Promise<void> {
  const direct = await givenPublicationSchool(owner, 'tvilling-a');
  const draft = await givenPublicationSchool(owner, 'tvilling-b');
  const { publications, calendar } = publicationServicesFor(api);
  const drafts = new DraftService(
    api,
    calendar,
    new RealScheduleVersionsService(api, silentNotices),
    { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
  );
  const lessons = new MasterLessonsService(
    api,
    { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
    { childrenToName: async () => new Map(), recipientsForLessons: async () => [], recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => undefined } as unknown as NotificationsService,
  );
  const shape = async (schoolId: string) =>
    (
      await owner.query(
        `SELECT cl.date::text, cl."startsAt", cl."endsAt", cl.status::text, (cl."roomId" IS NULL) AS "noRoom",
                cl."masterLessonId" IS NULL AS orphan, (SELECT count(*)::int FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = cl.id) AS teachers
           FROM "CalendarLessons" cl WHERE cl."schoolId" = $1 ORDER BY cl."startsAt", cl.date`,
        [schoolId],
      )
    ).rows;
  try {
    await check('(pub-c) DRAFT edits and a publish to the year’s end leave the calendar DIRECT edits and the old publish leave', async () => {
      for (const school of [direct, draft]) {
        await publications.legacyPublish({ academicYearId: school.yearId, fromDate: '2096-08-13' }, school.admin);
      }
      await drafts.switchMode('DRAFT', draft.admin);
      for (const school of [direct, draft]) {
        await lessons.update(school.monday, { dayOfWeek: 2, startTime: '10:00', endTime: '11:00', roomId: null }, school.admin);
        await lessons.remove(school.wednesday, school.admin);
      }
      await publications.legacyPublish({ academicYearId: direct.yearId }, direct.admin);
      await publications.publish({ academicYearId: draft.yearId, acknowledgeWarnings: true }, draft.admin);
      const a = await shape(direct.schoolId);
      const b = await shape(draft.schoolId);
      assert.ok(a.length > 30, `${a.length} rows`);
      assert.deepEqual(b, a);
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug IN ($1 || '-tvilling-a', $1 || '-tvilling-b')`, [MARKER]);
  }
}

/**
 * The edges of a DRAFT publish's range inside a week. A publish carries a
 * changed master's rows only inside [validFrom, validTo]: a weekday move that
 * would take a row across either edge removes it (that week's lesson is
 * dropped, and PUB_WEEK_SPLIT said so), and never writes it into a day
 * another publication owns. Two consecutive partial publishes then never
 * carry one row twice — the shift is from the row's own weekday.
 */
async function weekEdgeChecks(owner: Client, api: PrismaService): Promise<void> {
  const school = await givenPublicationSchool(owner, 'veckokant');
  const { publications, calendar } = publicationServicesFor(api);
  const drafts = new DraftService(
    api,
    calendar,
    new RealScheduleVersionsService(api, silentNotices),
    { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
  );
  const lessons = new MasterLessonsService(
    api,
    { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
    { childrenToName: async () => new Map(), recipientsForLessons: async () => [], recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => undefined } as unknown as NotificationsService,
  );
  const rows = async (from: string, to: string, masterLessonId: string) =>
    (
      await owner.query(
        `SELECT date::text, to_char("startsAt" AT TIME ZONE 'Europe/Stockholm', 'Dy HH24:MI') AS at
           FROM "CalendarLessons" WHERE "schoolId" = $1 AND "masterLessonId" = $2 AND date BETWEEN $3 AND $4 ORDER BY date`,
        [school.schoolId, masterLessonId, from, to],
      )
    ).rows.map((row) => `${row.date} ${row.at}`);
  try {
    await check('(pub-f) a mid-week validTo drops the week\'s lesson, and the next publish carries no row twice', async () => {
      await publications.legacyPublish({ academicYearId: school.yearId, fromDate: '2096-08-13' }, school.admin);
      await drafts.switchMode('DRAFT', school.admin);
      // Monday 08:00 → Thursday 08:00 in the draft.
      await lessons.update(school.monday, { dayOfWeek: 4 }, school.admin);
      // Mon 15 Oct .. Wed 21 Nov 2096: Mon 19 Nov's row would land on Thu 22 Nov.
      const first = await publications.publish(
        { academicYearId: school.yearId, validFrom: '2096-10-15', validTo: '2096-11-21', acknowledgeWarnings: true },
        school.admin,
      );
      assert.ok(first.gates.some((gate) => gate.code === 'PUB_WEEK_SPLIT'), JSON.stringify(first.gates.map((gate) => gate.code)));
      assert.deepEqual(await rows('2096-11-19', '2096-11-25', school.monday), []);
      assert.deepEqual(await rows('2096-11-12', '2096-11-18', school.monday), ['2096-11-15 Thu 08:00']);
      assert.deepEqual(await rows('2096-11-26', '2096-12-02', school.monday), ['2096-11-26 Mon 08:00']);
      // The rest of the year from Thu 22 Nov: the BASELINE's Mondays move once.
      await publications.publish({ academicYearId: school.yearId, validFrom: '2096-11-22', acknowledgeWarnings: true }, school.admin);
      assert.deepEqual(await rows('2096-11-19', '2096-12-02', school.monday), ['2096-11-22 Thu 08:00', '2096-11-29 Thu 08:00']);
      const weekend = await owner.query(
        `SELECT date::text FROM "CalendarLessons" WHERE "schoolId" = $1 AND extract(isodow FROM date) >= 6`,
        [school.schoolId],
      );
      assert.deepEqual(weekend.rows, []);
    });

    await check('(pub-f) a mid-week validFrom never writes a day before it: the week\'s lesson is dropped instead', async () => {
      const before = await rows('2096-08-13', '2096-12-04', school.wednesday);
      // Wednesday 10:00 → Monday 10:00, published from Wed 5 Dec.
      await lessons.update(school.wednesday, { dayOfWeek: 1 }, school.admin);
      const outcome = await publications.publish(
        { academicYearId: school.yearId, validFrom: '2096-12-05', acknowledgeWarnings: true },
        school.admin,
      );
      assert.ok(outcome.gates.some((gate) => gate.code === 'PUB_WEEK_SPLIT'));
      assert.deepEqual(await rows('2096-08-13', '2096-12-04', school.wednesday), before);
      assert.deepEqual(await rows('2096-12-05', '2096-12-16', school.wednesday), ['2096-12-10 Mon 10:00']);
    });

    await check('(pub-f) a teacher reads no row of the log — no refusal, no gates naming the draft — only the snapshot ranges', async () => {
      await publications.upsertSettings({ gateWeekSplit: 'REFUSE' }, school.admin);
      // Thursday 08:00 (as published) → Monday in the draft, published from Wed 16 Jan 2097: refused.
      await lessons.update(school.monday, { dayOfWeek: 1 }, school.admin);
      await assert.rejects(
        publications.publish({ academicYearId: school.yearId, validFrom: '2097-01-16', acknowledgeWarnings: true }, school.admin),
        (error: unknown) => error instanceof ConflictException && JSON.stringify(error.getResponse()).includes('PUBLISH_GATES_REFUSED'),
      );
      const refused = await owner.query(
        `SELECT gates::text FROM "TimetablePublications" WHERE "schoolId" = $1 AND outcome = 'REFUSED'`,
        [school.schoolId],
      );
      assert.ok(refused.rows.some((row) => row.gates.includes('PUB_WEEK_SPLIT')), JSON.stringify(refused.rows));
      const seen = await api.withRls(school.teacher, async (tx) => ({
        log: await tx.timetablePublication.findMany({ select: { id: true, gates: true } }),
        ranges: await snapshotRanges(tx, school.yearId),
      }));
      assert.deepEqual(seen.log, []);
      const asAdmin = await api.withRls(school.admin, (tx) => snapshotRanges(tx, school.yearId));
      // The BASELINE and the three publishes above; the refusal is none of them.
      assert.equal(asAdmin.length, 4);
      assert.deepEqual(seen.ranges, asAdmin);
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-veckokant'`, [MARKER]);
  }
}

/**
 * The meals in DRAFT (20261011130000). The lunch sittings are part of the
 * draft and the calendar's meals are the published ones: a regeneration in
 * DRAFT leaves the meals pupils and guardians read alone; a refill writes the
 * meals its segment published, never a draft sitting; a DRAFT publish
 * replaces its window's meals from the sittings it publishes.
 */
async function mealChecks(owner: Client, api: PrismaService): Promise<void> {
  const school = await givenPublicationSchool(owner, 'maltider');
  const { publications, calendar } = publicationServicesFor(api);
  const drafts = new DraftService(
    api,
    calendar,
    new RealScheduleVersionsService(api, silentNotices),
    { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
  );
  const one = async (sql: string, params: unknown[]) => (await owner.query(sql, params)).rows[0];
  const pupil = await one(
    `SELECT id, "authId" FROM "Users" WHERE "schoolId" = $1 AND role = 'STUDENT' ORDER BY email LIMIT 1`,
    [school.schoolId],
  );
  const guardian = await one(
    `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
     VALUES ($1, $2, 'Probe', 'Vårdnadshavare', 'GUARDIAN', gen_random_uuid(), true, now()) RETURNING id, "authId"`,
    [school.schoolId, `${MARKER}-maltider-g1@example.invalid`],
  );
  await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [
    school.schoolId,
    guardian.id,
    pupil.id,
  ]);
  for (let day = 1; day <= 5; day++) {
    await owner.query(
      `INSERT INTO "LunchSittings" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", headcount, "isGenerated", "updatedAt")
       VALUES ($1, $2, $3, $4, '11:30', '12:00', 2, true, now())`,
      [school.schoolId, school.yearId, school.class7a, day],
    );
  }
  const student = { authId: pupil.authId, userId: pupil.id, schoolId: school.schoolId, role: Role.STUDENT };
  const parent = { authId: guardian.authId, userId: guardian.id, schoolId: school.schoolId, role: Role.GUARDIAN };
  const mealsSeenBy = (user: AuthenticatedUser, from = '2096-08-13', to = '2097-06-11') =>
    api.withRls(user, (tx) =>
      tx.calendarLunch
        .findMany({
          where: { date: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } },
          select: { date: true, startsAt: true, endsAt: true },
          orderBy: { date: 'asc' },
        })
        .then((rows) => rows.map((row) => `${row.date.toISOString().slice(0, 10)} ${row.startsAt.toISOString().slice(11, 16)}`)),
    );
  try {
    await publications.legacyPublish({ academicYearId: school.yearId, fromDate: '2096-08-13' }, school.admin);
    await drafts.switchMode('DRAFT', school.admin);
    const published = { student: await mealsSeenBy(student), guardian: await mealsSeenBy(parent) };
    assert.ok(published.student.length > 150, `${published.student.length} meals`);

    await check('(pub-g) a regeneration in DRAFT leaves the published meals a pupil and a guardian read as they were', async () => {
      const proxy = new OptimizationProxyService(
        api,
        { post: () => { throw new Error('the engine was called'); } } as never,
        { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 1 }) } as never,
      );
      // The engine's answer: no lessons, and 7A eating at 12:30 on Tuesdays only.
      await api.withRls(school.admin, (tx) =>
        (proxy as unknown as {
          persistMasterLessons: (...args: unknown[]) => Promise<unknown>;
        }).persistMasterLessons(
          tx,
          school.yearId,
          school.admin,
          { status: 'OPTIMAL', lessons: [] },
          // No demand and no post written at another's times.
          [],
          [],
          new Map(),
          new Map(),
          [{ studentGroupId: school.class7a, dayOfWeek: 2, startTime: '12:30:00', endTime: '13:00:00' }],
          new Map([[school.class7a, 2]]),
          // The draft's own masters as the fetch saw them: none, the school's
          // lessons are handmade.
          [],
          // No fetch of its own, so nothing to read again: the basis argument
          // is required, and a caller with none says so.
          null,
        ),
      );
      assert.deepEqual({ student: await mealsSeenBy(student), guardian: await mealsSeenBy(parent) }, published);
    });

    await check('(pub-g) a refill writes the meals its segment published, never the draft\'s sittings', async () => {
      await owner.query(
        `DELETE FROM "CalendarLunches" WHERE "schoolId" = $1 AND date BETWEEN '2096-11-05' AND '2096-11-11'`,
        [school.schoolId],
      );
      await drafts.refill(
        { academicYearId: school.yearId, validFrom: '2096-11-05', validTo: '2096-11-11', acknowledgeWarnings: true },
        school.admin,
      );
      assert.deepEqual(
        await mealsSeenBy(student, '2096-11-05', '2096-11-11'),
        published.student.filter((meal) => meal >= '2096-11-05' && meal < '2096-11-12'),
      );
    });

    await check('(pub-g) a DRAFT publish replaces its window\'s meals with the sittings it publishes', async () => {
      await publications.publish(
        { academicYearId: school.yearId, validFrom: '2096-11-12', validTo: '2096-11-18', acknowledgeWarnings: true },
        school.admin,
      );
      // 13 Nov 2096 is a Tuesday: the draft's one sitting, 12:30 Stockholm.
      assert.deepEqual(await mealsSeenBy(student, '2096-11-12', '2096-11-18'), ['2096-11-13 11:30']);
      // Outside the window the published meals stand.
      assert.deepEqual(
        await mealsSeenBy(student, '2096-11-19', '2096-11-25'),
        published.student.filter((meal) => meal >= '2096-11-19' && meal < '2096-11-26'),
      );
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-maltider'`, [MARKER]);
  }
}

/**
 * A batch reversed after the grundschema moved one of its lessons. The
 * publish moves the template and materialises the new day, which the batch
 * still in force takes (S7); the old day's row stays cancelled by the batch.
 * Reversing gives back only the row at the slot the lesson runs at now, and
 * deletes the old slot's — else the class would have it twice that week, or
 * an "Inställd" for an event taken back.
 */
async function batchMoveChecks(owner: Client, api: PrismaService): Promise<void> {
  const school = await givenPublicationSchool(owner, 'avbokning-flytt');
  const { publications, calendar } = publicationServicesFor(api);
  const drafts = new DraftService(
    api,
    calendar,
    new RealScheduleVersionsService(api, silentNotices),
    { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
  );
  const lessons = new MasterLessonsService(
    api,
    { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
    { childrenToName: async () => new Map(), recipientsForLessons: async () => [], recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => undefined } as unknown as NotificationsService,
  );
  const batches = new CancellationBatchesService(
    api,
    { notifyLessonsChanged: async () => undefined } as unknown as RealtimeService,
    noNotifications,
  );
  const week = async () =>
    (
      await owner.query(
        `SELECT date::text, to_char("startsAt" AT TIME ZONE 'Europe/Stockholm', 'Dy HH24:MI') AS at, status::text
           FROM "CalendarLessons" WHERE "schoolId" = $1 AND "masterLessonId" = $2 AND date BETWEEN '2096-11-05' AND '2096-11-11' ORDER BY date`,
        [school.schoolId, school.monday],
      )
    ).rows.map((row) => `${row.date} ${row.at} ${row.status}`);
  try {
    await check('(pub-d) a reversal after a publish moved one of the batch\'s lessons gives back only the row where it runs now and deletes the old slot\'s', async () => {
      await publications.legacyPublish({ academicYearId: school.yearId, fromDate: '2096-08-13' }, school.admin);
      await drafts.switchMode('DRAFT', school.admin);
      const selection = {
        academicYearId: school.yearId,
        name: 'Prao åk 7',
        cause: 'EVENT' as const,
        fromDate: '2096-11-05',
        toDate: '2096-11-09',
        scope: 'GROUPS' as const,
        groupIds: [school.class7a],
      };
      const preview = await batches.preview(selection, school.admin);
      const created = await batches.create({ ...selection, expectedDigest: preview.digest }, school.admin);
      // Monday 08:00 → Tuesday 08:00, published from the batch's Monday on.
      await lessons.update(school.monday, { dayOfWeek: 2 }, school.admin);
      await publications.publish({ academicYearId: school.yearId, validFrom: '2096-10-15', acknowledgeWarnings: true }, school.admin);
      assert.deepEqual(await week(), ['2096-11-05 Mon 08:00 CANCELLED', '2096-11-06 Tue 08:00 CANCELLED']);
      const reversal = await batches.reversePreview(created.batch.id, school.admin);
      assert.deepEqual(reversal.removedTemplateMoved.map((entry) => entry.date), ['2096-11-05']);
      await batches.reverse(created.batch.id, school.admin);
      assert.deepEqual(await week(), ['2096-11-06 Tue 08:00 SCHEDULED']);
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-avbokning-flytt'`, [MARKER]);
  }
}

/**
 * A batch reversed after a DIRECT school's edit of the template moved one of its lessons. The edit moves the rows it can carry (the
 * SCHEDULED ones) and writes none for the new day, so the row the batch cancelled is the class's lesson that week: reversing carries
 * it to the template's slot instead of deleting it, and the class has the lesson (review of #286: it was deleted, and the day stood
 * without it until the next publication). A batch still on over the new day takes it (S7).
 */
async function batchMoveDirectChecks(owner: Client, api: PrismaService): Promise<void> {
  const school = await givenPublicationSchool(owner, 'avbokning-flytt-direkt');
  const { publications } = publicationServicesFor(api);
  const realtime = { notifyMasterTimetableChanged: () => undefined, notifyLessonsChanged: async () => undefined } as unknown as RealtimeService;
  const lessons = new MasterLessonsService(
    api,
    realtime,
    { childrenToName: async () => new Map(), recipientsForLessons: async () => [], recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => undefined } as unknown as NotificationsService,
  );
  const batches = new CancellationBatchesService(api, realtime, noNotifications);
  const week = async () =>
    (
      await owner.query(
        `SELECT date::text, to_char("startsAt" AT TIME ZONE 'Europe/Stockholm', 'Dy HH24:MI') AS at, status::text
           FROM "CalendarLessons" WHERE "schoolId" = $1 AND "masterLessonId" = $2 AND date BETWEEN '2096-11-05' AND '2096-11-11' ORDER BY date`,
        [school.schoolId, school.monday],
      )
    ).rows.map((row) => `${row.date} ${row.at} ${row.status}`);
  const selection = (name: string, from: string, to: string) => ({
    academicYearId: school.yearId,
    name,
    cause: 'EVENT' as const,
    fromDate: from,
    toDate: to,
    scope: 'GROUPS' as const,
    groupIds: [school.class7a],
  });
  try {
    await check('(pub-d2) a reversal after a DIRECT edit moved the lesson carries the cancelled row to the new slot, where a batch still on takes it', async () => {
      await publications.legacyPublish({ academicYearId: school.yearId, fromDate: '2096-08-13' }, school.admin);
      const first = selection('Prao åk 7', '2096-11-05', '2096-11-05');
      const created = await batches.create({ ...first, expectedDigest: (await batches.preview(first, school.admin)).digest }, school.admin);
      // Monday 08:00 → Tuesday 08:00 by the editor, in a school that publishes at once: the Monday of the batch stays where it stands
      // (cancelled rows are not carried) and no row is written for the Tuesday of that week.
      await lessons.update(school.monday, { dayOfWeek: 2 }, school.admin);
      assert.deepEqual(await week(), ['2096-11-05 Mon 08:00 CANCELLED']);
      // A second batch holds Tuesday and Wednesday: it takes the Wednesday lesson of the class now and nothing of this lesson's yet.
      const second = selection('Prao åk 7, tisdag och onsdag', '2096-11-06', '2096-11-07');
      const other = await batches.create({ ...second, expectedDigest: (await batches.preview(second, school.admin)).digest }, school.admin);
      assert.equal(other.cancelled, 1);
      const reversal = await batches.reversePreview(created.batch.id, school.admin);
      assert.equal(reversal.reinstate, 0);
      assert.deepEqual(reversal.removedTemplateMoved, []);
      assert.deepEqual(reversal.relocated.map((move) => [move.from, move.to]), [['2096-11-05', '2096-11-06']]);
      const reversed = await batches.reverse(created.batch.id, school.admin);
      assert.deepEqual(reversed.relocated.map((move) => [move.from, move.to]), [['2096-11-05', '2096-11-06']]);
      // The lesson is Tuesday's, and the second batch, still on over Tuesday, took it.
      assert.deepEqual(await week(), ['2096-11-06 Tue 08:00 CANCELLED']);
      // Taking the second one back puts the lesson where it runs now, and nothing is left at Monday.
      await batches.reverse(other.batch.id, school.admin);
      assert.deepEqual(await week(), ['2096-11-06 Tue 08:00 SCHEDULED']);
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-avbokning-flytt-direkt'`, [MARKER]);
  }
}

/**
 * A school with a past (20261011132000). The 2096 school above has none, so
 * it cannot see what a draft delete does to rows that have been held: the
 * calendar's ON DELETE SET NULL takes their key at once. The trigger records
 * them too, so every reader on the published key — SS12000 calendarEvents,
 * the teacher's delivered figures — answers as before until the deletion is
 * published, and the publish then releases them as DIRECT's orphans.
 */
async function pastRowChecks(owner: Client, api: PrismaService): Promise<void> {
  // Eight weeks back to the Monday, thirty-eight weeks ahead: today is inside.
  const monday = new Date();
  monday.setUTCHours(0, 0, 0, 0);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7) - 56);
  const end = new Date(monday);
  end.setUTCDate(end.getUTCDate() + 7 * 38 - 3);
  const dates = { start: monday.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
  const school = await givenPublicationSchool(owner, 'dagens', dates);
  const { publications, calendar } = publicationServicesFor(api);
  const drafts = new DraftService(
    api,
    calendar,
    new RealScheduleVersionsService(api, silentNotices),
    { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
  );
  const lessons = new MasterLessonsService(
    api,
    { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService,
    { childrenToName: async () => new Map(), recipientsForLessons: async () => [], recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => undefined } as unknown as NotificationsService,
  );
  const ss12000 = new Ss12000Service(api);
  const load = new StaffingLoadService(api);
  const stable = (value: unknown) => JSON.parse(JSON.stringify(value, (key, v) => (key === 'asOf' ? undefined : v)));
  const reads = async () =>
    stable({
      events: await ss12000.calendarEvents(school.schoolId, dates.start, dates.end, '500'),
      delivered: await load.delivered({ academicYearId: school.yearId, from: dates.start, to: dates.end }, school.teacher),
    });
  const pastWednesdays = async () =>
    (
      await owner.query(
        `SELECT count(*)::int AS n FROM "CalendarLessons" WHERE "schoolId" = $1 AND "startsAt" <= now()
            AND extract(isodow FROM date) = 3`,
        [school.schoolId],
      )
    ).rows[0].n as number;
  try {
    await check('(pub-b) a draft delete on a school with a past changes no published key of a held lesson until it is published', async () => {
      await publications.legacyPublish({ academicYearId: school.yearId, fromDate: dates.start }, school.admin);
      // A substitute on one held Wednesday, so statement C has a past row to key.
      await owner.query(
        `UPDATE "CalendarLessonTeachers" SET role = 'SUBSTITUTE' WHERE "calendarLessonId" = (
           SELECT id FROM "CalendarLessons" WHERE "schoolId" = $1 AND "masterLessonId" = $2 AND "startsAt" <= now() ORDER BY date LIMIT 1)`,
        [school.schoolId, school.wednesday],
      );
      const held = await pastWednesdays();
      assert.ok(held >= 7, `${held} held Wednesdays`);
      await drafts.switchMode('DRAFT', school.admin);
      const before = await reads();
      await lessons.remove(school.wednesday, school.admin);
      assert.deepEqual(await reads(), before);
      const recorded = await owner.query(
        `SELECT count(*) FILTER (WHERE cl."startsAt" <= now())::int AS past, count(*) FILTER (WHERE NOT p.reconcilable AND cl."startsAt" <= now())::int AS kept
           FROM "PublicationPendingRemovals" p JOIN "CalendarLessons" cl ON cl.id = p."calendarLessonId" WHERE p."schoolId" = $1`,
        [school.schoolId],
      );
      assert.deepEqual(recorded.rows[0], { past: held, kept: held });
      // The draft state counts only what a publish will settle.
      const state = await drafts.state(school.yearId, school.admin);
      const ahead = await owner.query(
        `SELECT count(*)::int AS n FROM "PublicationPendingRemovals" p JOIN "CalendarLessons" cl ON cl.id = p."calendarLessonId"
          WHERE p."schoolId" = $1 AND cl."startsAt" > now()`,
        [school.schoolId],
      );
      assert.equal(state.pendingRemovals, ahead.rows[0].n);
    });

    await check('(pub-b) the publish of the deletion releases the held rows: they are DIRECT\'s orphans, and nothing is left pending', async () => {
      await publications.publish({ academicYearId: school.yearId, acknowledgeWarnings: true }, school.admin);
      const left = await owner.query(`SELECT count(*)::int AS n FROM "PublicationPendingRemovals" WHERE "schoolId" = $1`, [
        school.schoolId,
      ]);
      assert.equal(left.rows[0].n, 0);
      // The held Wednesdays now answer as DIRECT answers for a deleted template.
      const events = await ss12000.calendarEvents(school.schoolId, dates.start, dates.end, '500');
      const held = events.data.filter((event) => new Date(event.startTime) <= new Date() && new Date(event.startTime).getUTCDay() === 3);
      assert.ok(held.length >= 7);
      assert.ok(held.every((event) => event.activityId === null), JSON.stringify(held.slice(0, 2)));
      assert.equal((await drafts.switchMode('DIRECT', school.admin)).publishMode, 'DIRECT');
    });

    await check('(pub-e) a share link shows this week and last week, never further back', async () => {
      await publications.upsertSettings({ viewerAudience: 'EVERYONE', viewerClassMode: 'LIST', viewerGroupMode: 'LIST' }, school.admin);
      const link = await new PublicLinksService(api).create(
        { academicYearId: school.yearId, kind: 'GROUP', targetId: school.class7a },
        school.admin,
      );
      const view = (date: string | null) =>
        api.withPublicViewer(async (tx) => {
          const [row] = await tx.$queryRaw<{ doc: unknown }[]>`
            SELECT app.public_timetable(${tokenHashOf(link.token)}, ${null}::uuid, ${date}::date) AS "doc"`;
          return row?.doc ?? null;
        });
      // Days back from the school's today, or from this week's Monday, as the
      // viewer counts them: the school-local date, on the database's clock,
      // in the statement that asks. For an hour or two after midnight the
      // UTC date is a day behind it, and on a Monday that day is in the week
      // before: seven days before Sunday is the week before last.
      const { timezone } = (await owner.query<{ timezone: string }>(`SELECT timezone FROM "Schools" WHERE id = $1`, [school.schoolId])).rows[0]!;
      const back = (days: number, from: 'today' | 'monday' = 'today') =>
        api.withPublicViewer(async (tx) => {
          const [row] = await tx.$queryRaw<{ doc: unknown }[]>`
            SELECT app.public_timetable(${tokenHashOf(link.token)}, ${null}::uuid,
                   CASE ${from}::text WHEN 'monday' THEN today - (extract(isodow FROM today)::int - 1) ELSE today END - ${days}::int) AS "doc"
              FROM (SELECT (now() AT TIME ZONE ${timezone})::date AS today) AS here`;
          return row?.doc ?? null;
        });
      assert.ok(await view(null), 'today');
      assert.ok(await back(7), 'last week');
      assert.ok(await back(7, 'monday'), 'last week\'s Monday');
      assert.equal(await back(8, 'monday'), null, 'the Sunday before last week');
      assert.equal(await back(15), null);
      assert.equal(await view(dates.start), null);
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-dagens'`, [MARKER]);
  }
}

/**
 * "Inte i kalendern" (G2, PublicationsService.pendingLessons) against Postgres,
 * in a school of its own: the figure is the preview's `created` over the same
 * days, nothing is written in counting, and the statement that asks whether
 * anything is to be counted (lessons-not-laid.ts) says yes where a lesson has
 * no row at all.
 */
async function pendingLessonsChecks(owner: Client, api: PrismaService): Promise<void> {
  const school = await givenPublicationSchool(owner, 'inte-i-kalendern');
  const { publications } = publicationServicesFor(api);
  const written = async () =>
    (
      await owner.query(
        `SELECT (SELECT count(*) FROM "CalendarLessons" WHERE "schoolId" = $1)::int AS lessons,
                (SELECT count(*) FROM "CalendarLunches" WHERE "schoolId" = $1)::int AS lunches,
                (SELECT count(*) FROM "CalendarRasts" WHERE "schoolId" = $1)::int AS rasts`,
        [school.schoolId],
      )
    ).rows[0] as { lessons: number; lunches: number; rasts: number };
  const pending = async () => (await publications.pendingLessons(school.yearId, school.admin)).created;
  const previewed = async () => (await publications.preview({ academicYearId: school.yearId }, school.admin)).result.created;
  try {
    await check('(pub-p) with nothing in the calendar the count is the preview\'s, and counting writes nothing', async () => {
      const count = await pending();
      assert.ok(count > 0, 'an empty calendar was answered 0');
      assert.equal(count, await previewed());
      assert.deepEqual(await written(), { lessons: 0, lunches: 0, rasts: 0 });
    });

    await check('(pub-p) a year that is all out answers 0, and a lesson with no row at all is counted as the preview counts it', async () => {
      await publications.publish({ academicYearId: school.yearId, acknowledgeWarnings: true }, school.admin);
      assert.equal(await pending(), 0);
      const removed = await owner.query(`DELETE FROM "CalendarLessons" WHERE "schoolId" = $1 AND "masterLessonId" = $2`, [school.schoolId, school.wednesday]);
      assert.ok((removed.rowCount ?? 0) > 1);
      assert.equal(await pending(), removed.rowCount);
      assert.equal(await previewed(), removed.rowCount);
    });

    await check('(pub-p) a lesson that has rows and lacks one day is not seen by the board, only by the preview', async () => {
      await publications.publish({ academicYearId: school.yearId, acknowledgeWarnings: true }, school.admin);
      await owner.query(
        `DELETE FROM "CalendarLessons" WHERE id = (SELECT id FROM "CalendarLessons" WHERE "schoolId" = $1 AND "masterLessonId" = $2 ORDER BY date LIMIT 1)`,
        [school.schoolId, school.monday],
      );
      assert.equal(await pending(), 0);
      assert.equal(await previewed(), 1);
    });

    await check('(pub-p) a parked lesson is not counted, and a lesson of a period later in the year is', async () => {
      await publications.publish({ academicYearId: school.yearId, acknowledgeWarnings: true }, school.admin);
      const added = (day: number, start: string, end: string, parked: boolean, from: string | null, to: string | null) =>
        owner.query(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isParked", "startDate", "endDate", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7::time, $8::time, $9, $10::date, $11::date, now())`,
          [school.schoolId, school.yearId, school.subject, school.class7a, school.teacherId, day, start, end, parked, from, to],
        );
      await added(4, '08:00', '09:00', true, null, null);
      assert.equal(await pending(), 0);
      assert.equal(await previewed(), 0);
      // Inside the year at both ends: neither the window's first day nor its last is of the period.
      await added(2, '13:00', '14:00', false, '2097-01-07', '2097-03-01');
      const count = await pending();
      assert.ok(count > 0, 'a lesson of a period later in the year was answered 0');
      assert.equal(count, await previewed());
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-inte-i-kalendern'`, [MARKER]);
  }
}

/**
 * Bulk avbokning (20261011110000) against Postgres, in a school of its own:
 * the batch takes a class's week in one transaction with the cause the
 * timplan counts and the note pupils read; a credit is handed off and linked;
 * the reversal leaves a row whose room was booked meanwhile, restores the
 * notes and deletes the credits ahead; a second reversal is refused; and a
 * publish into a batch still in force cancels what it writes there (S7).
 */
async function batchChecks(owner: Client, api: PrismaService): Promise<void> {
  const school = await givenPublicationSchool(owner, 'avbokning');
  const { publications } = publicationServicesFor(api);
  const broadcast: string[][] = [];
  const batches = new CancellationBatchesService(
    api,
    {
      notifyLessonsChanged: async (_tx: unknown, ids: readonly string[]) => {
        broadcast.push([...ids]);
      },
    } as unknown as RealtimeService,
    noNotifications,
  );
  const rows = async (sql: string, params: unknown[] = [school.schoolId]) => (await owner.query(sql, params)).rows;
  const week = {
    academicYearId: school.yearId,
    name: 'Prao åk 7',
    cause: 'EVENT' as const,
    fromDate: '2096-10-01',
    toDate: '2096-10-07',
    scope: 'GRADES' as const,
    minGradeLevel: 7,
    maxGradeLevel: 7,
  };
  try {
    await publications.legacyPublish({ academicYearId: school.yearId, fromDate: '2096-09-01', toDate: '2096-10-31' }, school.admin);
    // A note somebody wrote on one of the week's lessons, to be given back.
    await owner.query(
      `UPDATE "CalendarLessons" SET note = 'Ta med miniräknare' WHERE "schoolId" = $1 AND date = '2096-10-01'`,
      [school.schoolId],
    );

    await check('(pub-d) a batch takes a class\'s week in one transaction, EVENT and the note, and hands off its credits', async () => {
      const preview = await batches.preview(week, school.admin);
      // 1–7 Oct 2096: Mon 1 and Wed 3 (the school's two weekly lessons).
      assert.equal(preview.matched, 2);
      assert.deepEqual(preview.creditDates, ['2096-10-01', '2096-10-03']);
      const created = await batches.create({ ...week, expectedDigest: preview.digest, credit: { minutes: 300 } }, school.admin);
      assert.deepEqual([created.cancelled, created.credits], [2, 2]);
      const cancelled = await rows(
        `SELECT status::text, "cancelCause"::text AS cause, note FROM "CalendarLessons" WHERE "schoolId" = $1 AND date BETWEEN '2096-10-01' AND '2096-10-07' ORDER BY date`,
      );
      assert.deepEqual(cancelled, [
        { status: 'CANCELLED', cause: 'EVENT', note: 'Inställd: Prao åk 7' },
        { status: 'CANCELLED', cause: 'EVENT', note: 'Inställd: Prao åk 7' },
      ]);
      const credits = await rows(
        `SELECT c.date::text, c.minutes, c."minGradeLevel", c."maxGradeLevel" FROM "TimplanCredits" c
           JOIN "CancellationBatchCredits" l ON l."creditId" = c.id WHERE c."schoolId" = $1 ORDER BY c.date`,
      );
      assert.deepEqual(credits, [
        { date: '2096-10-01', minutes: 300, minGradeLevel: 7, maxGradeLevel: 7 },
        { date: '2096-10-03', minutes: 300, minGradeLevel: 7, maxGradeLevel: 7 },
      ]);
      assert.deepEqual(broadcast.at(-1)!.length, 2);
      // The same digest again: the rows have changed, so it is stale.
      await assert.rejects(
        batches.create({ ...week, expectedDigest: preview.digest }, school.admin),
        (error: unknown) => error instanceof ConflictException && JSON.stringify(error.getResponse()).includes('CANCELLATION_STALE'),
      );
    });

    await check('(pub-d) a publish into a batch still in force cancels what it writes there (S7)', async () => {
      // A third lesson that week, published after the batch was made.
      await owner.query(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 5, '13:00', '14:00', now())`,
        [school.schoolId, school.yearId, school.subject, school.class7a, school.teacherId],
      );
      await publications.publish(
        { academicYearId: school.yearId, validFrom: '2096-10-01', validTo: '2096-10-07', acknowledgeWarnings: true },
        school.admin,
      );
      const friday = await rows(
        `SELECT status::text, "cancelCause"::text AS cause FROM "CalendarLessons" WHERE "schoolId" = $1 AND date = '2096-10-05'`,
      );
      assert.deepEqual(friday, [{ status: 'CANCELLED', cause: 'EVENT' }]);
      const list = await batches.list(school.yearId, school.admin);
      assert.equal(list[0]!.cancelled, 3);
      assert.equal(list[0]!.addedSince, 0);
    });

    await check('(pub-d) the reversal leaves a row whose room was booked meanwhile, gives the notes back and deletes the credits ahead; once', async () => {
      const [monday] = await rows(
        `SELECT id, "startsAt", "endsAt", "roomId" FROM "CalendarLessons" WHERE "schoolId" = $1 AND date = '2096-10-01'`,
      );
      await owner.query(
        `INSERT INTO "RoomBookings" ("schoolId", "roomId", "bookedById", title, "startsAt", "endsAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, now())`,
        [school.schoolId, monday.roomId, school.teacherId, MARKER, monday.startsAt, monday.endsAt],
      );
      const [batch] = await batches.list(school.yearId, school.admin);
      const preview = await batches.reversePreview(batch!.id, school.admin);
      assert.equal(preview.reinstate, 2);
      assert.deepEqual(preview.skippedRoomTaken.map((entry) => [entry.date, entry.by]), [['2096-10-01', 'BOOKING']]);
      assert.equal(preview.creditsDeleted, 2);
      const result = await batches.reverse(batch!.id, school.admin);
      assert.equal(result.reinstate, 2);
      const after = await rows(
        `SELECT date::text, status::text, "cancelCause"::text AS cause, note FROM "CalendarLessons" WHERE "schoolId" = $1 AND date BETWEEN '2096-10-01' AND '2096-10-07' ORDER BY date`,
      );
      assert.deepEqual(after, [
        { date: '2096-10-01', status: 'CANCELLED', cause: 'EVENT', note: 'Inställd: Prao åk 7' },
        { date: '2096-10-03', status: 'SCHEDULED', cause: null, note: null },
        { date: '2096-10-05', status: 'SCHEDULED', cause: null, note: null },
      ]);
      assert.equal((await rows(`SELECT count(*)::int AS n FROM "TimplanCredits" WHERE "schoolId" = $1`))[0].n, 0);
      await assert.rejects(
        batches.reverse(batch!.id, school.admin),
        (error: unknown) => error instanceof ConflictException && JSON.stringify(error.getResponse()).includes('CANCELLATION_REVERSED'),
      );
    });

    await check('(pub-d) a teacher reads the delivered layer of a school with batches, and no batch row', async () => {
      const coverage = new TimplanCoverageService(api);
      const delivered = await coverage.delivered({ academicYearId: school.yearId, layer: 'delivered' }, school.teacher);
      assert.ok(delivered);
      const seen = await api.withRls(school.teacher, (tx) => tx.cancellationBatch.count());
      assert.equal(seen, 0);
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-avbokning'`, [MARKER]);
  }
}

/**
 * The public viewer (20261011120000) against Postgres: what the one door,
 * app.public_timetable(), answers through PrismaService.withPublicViewer — no
 * principal, a 2 s statement timeout — for a class, a room and a teacher, and
 * that it answers nothing for every link that does not resolve. The payload
 * is asserted on its exact keys and searched for every pupil's name and
 * e-mail, and for the cancelled lesson's note, which must never appear.
 */
/**
 * Schemavisaren's lägen (20270118090000) as the viewer's checks below want
 * them: the school's pages open to everyone, classes, groups and rooms with a
 * list, teachers by code (their links name them; a list of them is another
 * check's) — what the four old switches meant — and everything off.
 */
const VIEWER_ON = { viewerAudience: 'EVERYONE', viewerClassMode: 'LIST', viewerGroupMode: 'LIST', viewerRoomMode: 'LIST', viewerTeacherMode: 'CODE' } as const;
const VIEWER_OFF = { viewerClassMode: 'OFF', viewerGroupMode: 'OFF', viewerRoomMode: 'OFF', viewerTeacherMode: 'OFF', viewerStudentMode: 'OFF' } as const;

async function viewerChecks(owner: Client, api: PrismaService): Promise<void> {
  const one = async <T extends object>(sql: string, params: unknown[]): Promise<T> => (await owner.query<T>(sql, params)).rows[0];
  const school = await givenPublicationSchool(owner, 'visare');
  const links = new PublicLinksService(api);
  const { publications } = publicationServicesFor(api);
  // A second teacher, hidden later; signatures on both posts.
  const hidden = await one<{ id: string }>(
    `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
     VALUES ($1, $2, 'Skyddad', 'Lärare', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id`,
    [school.schoolId, `${MARKER}-visare-hidden@example.invalid`],
  );
  await owner.query(`UPDATE "TeacherEmployments" SET signature = 'ANLI' WHERE "userId" = $1`, [school.teacherId]);
  await owner.query(
    `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", signature, "updatedAt")
     VALUES ($1, $2, $3, 100, 'SKYD', now())`,
    [school.schoolId, hidden.id, school.yearId],
  );
  // A teaching group of one pupil, named after him, and a big one.
  const pupils = (await owner.query<{ id: string; firstName: string; lastName: string; email: string }>(
    `SELECT id, "firstName", "lastName", email FROM "Users" WHERE "schoolId" = $1 AND role = 'STUDENT'`,
    [school.schoolId],
  )).rows;
  await owner.query(`UPDATE "Users" SET "firstName" = 'Ahmed', "lastName" = 'Probesson' WHERE id = $1`, [pupils[0]!.id]);
  const small = await one<{ id: string }>(
    `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "updatedAt")
     VALUES ($1, $2, 'Sva – Ahmed', 'TEACHING_GROUP', now()) RETURNING id`,
    [school.schoolId, school.yearId],
  );
  await owner.query(`INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES ($1, $2, $3)`, [
    school.schoolId,
    small.id,
    pupils[0]!.id,
  ]);
  const lesson = (groupId: string, day: number, start: string, end: string, teacherId: string) =>
    one<{ id: string }>(
      `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::time, $9::time, now()) RETURNING id`,
      [school.schoolId, school.yearId, school.subject, groupId, teacherId, school.room, day, start, end],
    );
  await lesson(small.id, 2, '10:00', '11:00', school.teacherId);
  const named = await lesson(school.class7a, 4, '09:00', '10:00', school.teacherId);
  await owner.query(`INSERT INTO "MasterLessonStudents" ("schoolId", "masterLessonId", "studentId") VALUES ($1, $2, $3)`, [
    school.schoolId,
    named.id,
    pupils[1]!.id,
  ]);
  await lesson(school.class7a, 5, '08:00', '09:00', hidden.id);
  // The week of Monday 1 October 2096, published.
  await publications.legacyPublish({ academicYearId: school.yearId, fromDate: '2096-10-01', toDate: '2096-10-07' }, school.admin);
  await owner.query(
    `INSERT INTO "CalendarLunches" ("schoolId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
     VALUES ($1, $2, '2096-10-01', '2096-10-01T10:30:00Z', '2096-10-01T11:00:00Z', now())`,
    [school.schoolId, school.class7a],
  ).catch(() => undefined);
  await owner.query(
    `UPDATE "CalendarLessons" SET status = 'CANCELLED', "cancelCause" = 'TEACHER_UNAVAILABLE', note = 'Läraren är sjukskriven'
      WHERE "schoolId" = $1 AND date = '2096-10-05'`,
    [school.schoolId],
  );
  const view = (token: string, target: string | null = null, date = '2096-10-03') =>
    api.withPublicViewer(async (tx) => {
      const [row] = await tx.$queryRaw<{ doc: Record<string, unknown> | null }[]>`
        SELECT app.public_timetable(${tokenHashOf(token)}, ${target}::uuid, ${date}::date) AS "doc"`;
      return row?.doc ?? null;
    });
  const secrets = (doc: unknown) => {
    const text = JSON.stringify(doc);
    for (const pupil of pupils) {
      for (const value of [pupil.email, pupil.firstName, pupil.lastName, 'Ahmed', 'Probesson']) {
        assert.ok(!text.includes(value), `the viewer leaked ${value}`);
      }
    }
    for (const value of ['sjukskriven', 'TEACHER_UNAVAILABLE', 'Skyddad', 'SKYD', 'Sva – Ahmed', 'cancelCause', 'note', 'id"']) {
      assert.ok(!text.includes(value), `the viewer leaked ${value}`);
    }
  };
  try {
    await publications.upsertSettings(
      { ...VIEWER_ON, publicTeacherDisplay: 'SIGNATURE' },
      school.admin,
    );
    await links.setHidden(hidden.id, true, school.admin);
    const klass = await links.create({ academicYearId: school.yearId, kind: 'GROUP', targetId: school.class7a }, school.admin);
    const room = await links.create({ academicYearId: school.yearId, kind: 'ROOM', targetId: school.room }, school.admin);
    const teacher = await links.create({ academicYearId: school.yearId, kind: 'TEACHER', targetId: school.teacherId }, school.admin);
    const index = await links.create({ academicYearId: school.yearId, kind: 'GROUP' }, school.admin);

    await check('(pub-e) a class\'s week: the whitelist\'s keys, a hidden teacher unnamed, a cancelled lesson without its cause, no pupil anywhere', async () => {
      const doc = (await view(klass.token)) as {
        days: Array<{ date: string; lessons: Array<Record<string, unknown>>; meals?: unknown[] }>;
      } & Record<string, unknown>;
      assert.ok(doc, 'the class link did not resolve');
      assert.deepEqual(Object.keys(doc).sort(), ['days', 'kind', 'school', 'title', 'week']);
      assert.deepEqual(doc.week, { from: '2096-10-01', to: '2096-10-07', isoWeek: '2096-W40' });
      assert.equal(doc.days.length, 7);
      assert.deepEqual(Object.keys(doc.days[0]!).sort(), ['date', 'lessons', 'meals']);
      const lessons: Array<Record<string, unknown>> = doc.days.flatMap((day) => day.lessons.map((entry) => ({ date: day.date, ...entry })));
      for (const entry of lessons) {
        assert.deepEqual(Object.keys(entry).sort(), ['cancelled', 'date', 'end', 'groups', 'room', 'start', 'subject', 'teachers']);
      }
      // Monday and Wednesday as published; Thursday's is a named pupil's (left out); Friday's teacher is hidden.
      assert.deepEqual(
        lessons.map((entry) => [entry.date, entry.start, entry.teachers, entry.cancelled]),
        [
          ['2096-10-01', '08:00', ['ANLI'], false],
          ['2096-10-03', '10:00', ['ANLI'], false],
          ['2096-10-05', '08:00', [], true],
        ],
      );
      secrets(doc);
    });

    await check('(pub-e) a room\'s week shows a named pupil\'s lesson as busy, and a one-pupil group without its name', async () => {
      const doc = (await view(room.token)) as { days: Array<{ date: string; lessons: Array<Record<string, unknown>> }> };
      const lessons: Array<Record<string, unknown>> = doc.days.flatMap((day) => day.lessons.map((entry) => ({ date: day.date, ...entry })));
      const thursday = lessons.find((entry) => entry.date === '2096-10-04');
      assert.deepEqual(thursday, { date: '2096-10-04', start: '09:00', end: '10:00', busy: true });
      const tuesday = lessons.find((entry) => entry.date === '2096-10-02');
      assert.deepEqual(tuesday?.groups, [null]);
      assert.ok(!('meals' in doc.days[0]!), 'a room has no meals');
      secrets(doc);
    });

    await check('(pub-e) a teacher\'s week shows only what is held as scheduled, with no cancelled field', async () => {
      const doc = (await view(teacher.token)) as { title: string; days: Array<{ lessons: Array<Record<string, unknown>> }> };
      assert.equal(doc.title, 'ANLI');
      const lessons = doc.days.flatMap((day) => day.lessons);
      assert.equal(lessons.length, 3);
      for (const entry of lessons) assert.ok(!('cancelled' in entry), 'a teacher\'s page says a lesson is cancelled');
      secrets(doc);
    });

    await check('(pub-e) an index lists classes and big enough groups only; a small group and a hidden teacher cannot be linked', async () => {
      const doc = (await view(index.token)) as { targets: Array<{ id: string; label: string }> };
      assert.deepEqual(doc.targets.map((target) => target.label), [`${MARKER} 7A`]);
      // A list names its entries by its own handle, and the handle opens the class. An old bookmark with the database's id of it still opens what
      // the list itself shows, the very document the handle gives, and nothing the list does not show (20270118090000).
      assert.ok(await view(index.token, doc.targets[0]!.id));
      assert.notEqual(doc.targets[0]!.id, school.class7a);
      assert.deepEqual(await view(index.token, school.class7a), await view(index.token, doc.targets[0]!.id));
      assert.ok(await view(index.token, school.class7a));
      assert.equal(await view(index.token, small.id), null);
      await assert.rejects(
        links.create({ academicYearId: school.yearId, kind: 'GROUP', targetId: small.id }, school.admin),
        (error: unknown) => JSON.stringify((error as { getResponse?: () => unknown }).getResponse?.()).includes('PUBLIC_GROUP_TOO_SMALL'),
      );
      await assert.rejects(
        links.create({ academicYearId: school.yearId, kind: 'TEACHER', targetId: hidden.id }, school.admin),
        (error: unknown) => JSON.stringify((error as { getResponse?: () => unknown }).getResponse?.()).includes('PUBLIC_TEACHER_NOT_SHOWABLE'),
      );
    });

    await check('(pub-e) a class\'s and a room\'s week name no teacher on a cancelled lesson and never a vikarie; no week outside the link\'s year', async () => {
      // Monday's lesson cancelled for the teacher's absence; Wednesday's taken by a vikarie.
      await owner.query(
        `UPDATE "CalendarLessons" SET status = 'CANCELLED', "cancelCause" = 'TEACHER_UNAVAILABLE' WHERE "schoolId" = $1 AND date = '2096-10-01'`,
        [school.schoolId],
      );
      await owner.query(
        `UPDATE "CalendarLessonTeachers" SET role = 'SUBSTITUTE'
          WHERE "calendarLessonId" IN (SELECT id FROM "CalendarLessons" WHERE "schoolId" = $1 AND date = '2096-10-03')`,
        [school.schoolId],
      );
      const week = async (token: string) => {
        const doc = (await view(token)) as { days: Array<{ date: string; lessons: Array<Record<string, unknown>> }> };
        secrets(doc);
        return new Map(doc.days.map((day) => [day.date, day.lessons.map((entry) => [entry.teachers, entry.cancelled])]));
      };
      const classWeek = await week(klass.token);
      assert.deepEqual(classWeek.get('2096-10-01'), [[[], true]]);
      assert.deepEqual(classWeek.get('2096-10-03'), [[[], false]]);
      // The room holds Monday's lesson (Wednesday's has no room).
      assert.deepEqual((await week(room.token)).get('2096-10-01'), [[[], true]]);
      // A week before the link's läsår, or after it: the one not-found.
      assert.equal(await view(room.token, null, '2019-10-14'), null);
      assert.equal(await view(klass.token, null, '2097-09-01'), null);
      assert.ok(await view(klass.token, null, '2097-06-09'));
    });

    await check('(pub-e) självstudier under tillsyn (Vikarieplanering) is no new leak: a class\'s week names no teacher on it and carries no note', async () => {
      // Wednesday's lesson, its teacher put back as LEAD: the class's week
      // names them by signature.
      const [target] = (
        await owner.query<{ id: string }>(
          `SELECT id FROM "CalendarLessons" WHERE "schoolId" = $1 AND "studentGroupId" = $2 AND date = '2096-10-03'`,
          [school.schoolId, school.class7a],
        )
      ).rows;
      assert.ok(target, 'the class has no Wednesday lesson');
      await owner.query(`UPDATE "CalendarLessonTeachers" SET role = 'LEAD' WHERE "calendarLessonId" = $1`, [target.id]);
      const wednesday = async () => {
        const doc = (await view(klass.token)) as { days: Array<{ date: string; lessons: Array<Record<string, unknown>> }> };
        secrets(doc);
        return { doc, lessons: doc.days.find((entry) => entry.date === '2096-10-03')?.lessons ?? [] };
      };
      const before = await wednesday();
      assert.deepEqual(before.lessons.map((entry) => entry.teachers), [['ANLI']]);
      // What the board's SUPERVISED_STUDY writes: the absent teacher's row
      // gone and the constant note.
      await owner.query(`DELETE FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = $1`, [target.id]);
      await owner.query(`UPDATE "CalendarLessons" SET note = 'Självstudier under tillsyn' WHERE id = $1`, [target.id]);
      const { doc, lessons } = await wednesday();
      assert.deepEqual(lessons.map((entry) => [entry.teachers, entry.cancelled]), [[[], false]]);
      assert.ok(!JSON.stringify(doc).includes('Självstudier'), 'the viewer carried the note');
      assert.ok(!JSON.stringify(doc).includes('ANLI'), 'the viewer named the absent teacher');
    });

    await check('(pub-e) the link list says which links answer, by the same rule as the viewer, and why the others do not', async () => {
      const agree = async () => {
        const listed = await links.list(school.yearId, school.admin);
        const byId = new Map(listed.map((entry) => [entry.id, entry.notShownBecause]));
        const out: Record<string, string | null> = {};
        for (const [name, made] of Object.entries({ klass, room, teacher, index })) {
          const reason = byId.get(made.link.id) ?? null;
          assert.equal(reason === null, (await view(made.token)) !== null, `${name}: listed ${reason}`);
          out[name] = reason;
        }
        return out;
      };
      assert.deepEqual(await agree(), { klass: null, room: null, teacher: null, index: null });
      await owner.query(`UPDATE "TeacherEmployments" SET signature = NULL WHERE "userId" = $1`, [school.teacherId]);
      assert.equal((await agree()).teacher, 'NO_SIGNATURE');
      await owner.query(`UPDATE "TeacherEmployments" SET signature = 'ANLI' WHERE "userId" = $1`, [school.teacherId]);
      await links.setHidden(school.teacherId, true, school.admin);
      assert.equal((await agree()).teacher, 'TEACHER_HIDDEN');
      await links.setHidden(school.teacherId, false, school.admin);
      await publications.upsertSettings({ viewerRoomMode: 'OFF' }, school.admin);
      assert.equal((await agree()).room, 'SCOPE_OFF');
      await publications.upsertSettings({ viewerRoomMode: 'LIST' }, school.admin);
      await publications.upsertSettings(VIEWER_OFF, school.admin);
      assert.deepEqual(await agree(), { klass: 'VIEWER_OFF', room: 'VIEWER_OFF', teacher: 'VIEWER_OFF', index: 'VIEWER_OFF' });
      await publications.upsertSettings(VIEWER_ON, school.admin);
    });

    // Utskrift och inbäddning (20261102090000), against this school's week as the checks above left it.
    await printChecks({
      owner,
      api,
      check,
      school,
      links,
      publications,
      made: { klass, room, teacher, index },
      view,
      secrets,
      hiddenTeacherId: hidden.id,
      smallGroupId: small.id,
    });

    await check('(pub-e) nothing for a revoked link, a scope switched off, the viewer switched off, an unknown token; and 2 s at most', async () => {
      const timeout = await api.withPublicViewer((tx) => tx.$queryRaw<{ statement_timeout: string }[]>`SHOW statement_timeout`);
      assert.equal(timeout[0]!.statement_timeout, '2s');
      await links.revoke(room.link.id, school.admin);
      assert.equal(await view(room.token), null);
      await publications.upsertSettings({ viewerTeacherMode: 'OFF' }, school.admin);
      assert.equal(await view(teacher.token), null);
      await publications.upsertSettings(VIEWER_OFF, school.admin);
      assert.equal(await view(klass.token), null);
      assert.equal(await view('A'.repeat(43)), null);
      // Without a principal the API role reads no link and no setting itself.
      const direct = await api.withPublicViewer((tx) => tx.publicTimetableLink.count());
      assert.equal(direct, 0);
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1 || '-visare'`, [MARKER]);
  }
}
