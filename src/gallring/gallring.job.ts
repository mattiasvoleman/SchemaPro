import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { outOfTime } from '../common/bulk';
import type { GallringConfig } from '../config/configuration';
import { PrismaService } from '../database/prisma.service';
import { errorName, JobRunner, type JobCounts } from '../jobs/job-runner';
import { SupabaseAdminService } from '../users/supabase-admin.service';
import { GALLRING_HOUR_LOCAL, ROW_KINDS, type RetentionDataTypeValue } from './retention';

/** The job's name in the runner, in JobRuns and in JobClaims. */
export const GALLRING_JOB = 'gallring';
/** The tick: whether a school's night is due is the claim's question, asked every five minutes. */
export const GALLRING_INTERVAL_MS = 5 * 60 * 1000;
/** Schools claimed per tick, run one after another; the next tick takes the next five. */
export const SCHOOLS_PER_TICK = 5;
/** Rows per app.gallring_purge call, each its own short transaction. */
export const PURGE_BATCH = 2000;
/** Rows per kind per school per night. A first period over years of data is spread over nights. */
export const NIGHTLY_ROW_CAP = 100_000;
/** People pseudonymised per school per night: each invited one costs a call to the auth provider. */
export const NIGHTLY_PEOPLE_CAP = 200;
/**
 * A batch that runs out of its time (5 s a statement, 10 s a transaction) is
 * tried again at a quarter of the size, down to one row, before its kind is
 * left for the next pass. A batch counts the rows it deletes itself: the rows
 * that go with them (a question's receipts, an alarm's pupils) are not in the
 * count, and one question to the whole school holds thousands.
 */
export const PURGE_BATCH_SHRINK = 4;
/**
 * A shrunk batch doubles again after this many full batches in a row at its
 * size, up to a full batch: a slow minute (a vacuum, a busy host) must not
 * leave the rest of a night's 100 000 rows at a few dozen a statement, and a
 * size that is really too large times out again and is shrunk once more.
 */
export const PURGE_BATCH_REGROW_AFTER = 16;
/**
 * How long a batch waits for a row another transaction holds, before the kind is left for the next pass. A batch's own time is 5 s: a lock
 * wait that is allowed all of it looks, to the clock, like a batch that is too large, and the job shrank it five times (2 000, 500, 125, 31, 7, 1)
 * for 31 s and left the kind anyway, since a smaller batch does not make the lock go (g582-L-4). Shorter than the batch's time, so that the
 * database says which of the two it was (55P03, and not 57014).
 */
export const PURGE_LOCK_WAIT = '2s';

/** 55P03 lock_not_available: the lock_timeout of PURGE_LOCK_WAIT ran out (as the driver adapter reports a SQLSTATE). */
function lockWaitRanOut(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  const cause = (error.meta as { driverAdapterError?: { cause?: { originalCode?: unknown } } } | undefined)?.driverAdapterError?.cause;
  return cause?.originalCode === '55P03';
}

/**
 * How many NIGHTS a departed person's login may fail to be deleted before it is PARKED (20270330090000), and how often the provider is asked after that.
 * A parked login stands on the page as something a human does (`waiting.DEPARTED_PEOPLE_LOGIN_PARKED`), and the provider is asked only every fourteenth night after
 * the last try (`LOGIN_PARKED_RETRY_NIGHTS`) instead of every night. The nights are app.gallring_login_failed's count, in GallringLoginFailures (a table of its own), and
 * whether to try tonight is app.gallring_claim_person's `attempt`; the numbers here say the same to the one who reads the job.
 *
 * WHY SEVEN AND FOURTEEN (the choice is ours, g670-673 M1). A provider's outage, a rate limit or a login that is held somewhere else mends itself within days; one that
 * has failed seven nights in a row (a week, every school day of it) is not that any more, and a person's login left past the school's period is personal data kept, so a
 * human has to be told, once, on the page. Fourteen nights is the slowest retry that still takes a login somebody has put right at the provider within a fortnight
 * without a button to press, and it holds the calls to the provider at one in fourteen nights for a login nobody puts right (before this, one every two hours, all day,
 * for ever, for each such person). Both are the same two numbers in the SQL: the seventh night sets `parkedOn`, and the claim's `attempt` counts fourteen days.
 */
export const LOGIN_PARKED_AFTER_NIGHTS = 7;
export const LOGIN_PARKED_RETRY_NIGHTS = 14;

/** What went wrong in a school's night, by kind: the kinds that could not be taken (DEPARTED_PEOPLE for the people). */
export interface SchoolNight {
  rows: number;
  people: number;
  failed: RetentionDataTypeValue[];
  /** Logins the provider would not delete tonight, or that were not tried (parked): each is tried again on a later night, not tonight. */
  loginsWaiting: number;
  /** Of them, the logins parked for a human (seven nights): the provider is no longer asked every night. */
  loginsParked: number;
}

/** JobRuns.lastError of a pass in which a school's night failed or left something untaken. */
export const SCHOOL_NIGHT_FAILED = 'SchoolNightFailed';
/** JobRuns.lastError of a pass in which a login stands parked: a human has something to do. The night itself finished. */
export const LOGIN_PARKED = 'LoginParked';

/** app.gallring_claim_person's one row, while the person is still due. */
interface ClaimedPerson {
  auth_id: string;
  invited: boolean;
  /** Whether the job should try the login tonight: not for one that failed tonight already (the school's night taken again), nor for one parked after seven nights and tried within the last fourteen. */
  attempt: boolean; parked: boolean;
}

/** What became of a departed person's login tonight. */
type LoginOutcome = 'none' | 'failed' | 'parked';

/**
 * The nightly gallring (20261021110000, 20261021120000), a job of the
 * JobRunner. Off when GALLRING_BACKGROUND=off (the test setup). With no
 * school having recorded a period it is one query every five minutes and
 * removes nothing.
 *
 * Each tick:
 *   1. app.gallring_schools(): the schools whose current decision for some
 *      kind is PURGE_AFTER;
 *   2. JobRunner.claimNightly: those of them past 03:00 local time with no
 *      run tonight, at most five, each claimed by exactly one API instance;
 *   3. per school, one after another:
 *      - app.gallring_begin opens the run with the periods in force (a
 *        decision that gallrar more waits 24 hours) and their cutoffs;
 *      - each row kind in batches of 2 000, each batch its own transaction
 *        counted on the run, until fewer than a batch remain or 100 000 went.
 *        A batch that runs out of its time is tried again at a quarter of the
 *        size (down to one row); a kind that still fails is left for the next
 *        pass and the other kinds go on;
 *      - departed people, one at a time: app.gallring_claim_person locks
 *        the person's row and asks whether they are still due, so whoever
 *        was reactivated or spared since the list was read keeps their
 *        login; an invited one's login is then deleted at the auth provider,
 *        and the person is pseudonymised at once. app.gallring_pseudonymise
 *        locks the row before it asks again (20261021130000), so whoever is
 *        made active in between is waited for and kept whole, and the job
 *        logs it. Whoever's login could not be deleted stays as they were
 *        (counted as waiting) and the school is retried in two hours;
 *      - app.gallring_finish closes the run; the claim is done if none is left.
 *
 * A school that fails, or that leaves a kind (or a person) it could not take,
 * is logged by id and error class (a kind by its name) and left for the claim
 * to retry (two hours later, the same day); the next school still runs, and
 * the pass is settled as failed, not ok. Logs carry school ids, kinds and
 * counts, never a name or a person.
 */
@Injectable()
export class GallringJob implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GallringJob.name);
  private running: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly supabaseAdmin: SupabaseAdminService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly jobs?: JobRunner,
  ) {}

  onModuleInit(): void {
    if (this.config?.get<GallringConfig>('gallring')?.background !== true || !this.jobs) return;
    this.jobs.register({ name: GALLRING_JOB, intervalMs: GALLRING_INTERVAL_MS, tick: () => this.tick() });
  }

  onModuleDestroy(): void {
    this.jobs?.unregister(GALLRING_JOB);
  }

  get scheduled(): boolean {
    return this.jobs?.isScheduled(GALLRING_JOB) ?? false;
  }

  /** One pass; a tick while the last one runs waits for it instead. Never throws. */
  async tick(now?: Date): Promise<void> {
    if (this.running) return this.running;
    const started = new Date();
    this.running = this.pass(now)
      .then((counts) =>
        this.jobs?.settled(
          GALLRING_JOB,
          started,
          counts['failed'] ? { ok: false, error: SCHOOL_NIGHT_FAILED, counts } : counts['loginsParked'] ? { ok: false, error: LOGIN_PARKED, counts } : { ok: true, counts },
        ),
      )
      .catch((error: unknown) => {
        this.logger.warn(`Gallring tick failed [${errorName(error)}]`);
        this.jobs?.settled(GALLRING_JOB, started, { ok: false, error: errorName(error) });
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async pass(now?: Date): Promise<JobCounts> {
    const at = now ?? new Date();
    const candidates = await this.prisma.withDeliveryService((tx) =>
      tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT id FROM app.gallring_schools() AS id`),
    );
    const ids = (candidates ?? []).map((row) => row.id);
    if (ids.length === 0 || !this.jobs) return { schools: 0 };
    const claimed = await this.jobs.claimNightly(GALLRING_JOB, GALLRING_HOUR_LOCAL, ids, SCHOOLS_PER_TICK, at);
    const total: JobCounts = { schools: claimed.length, failed: 0, kindsFailed: 0, rows: 0, people: 0, loginsWaiting: 0, loginsParked: 0 };
    for (const claim of claimed) {
      try {
        const counts = await this.runSchool(claim.schoolId);
        total['rows'] = (total['rows'] ?? 0) + counts.rows;
        total['people'] = (total['people'] ?? 0) + counts.people;
        total['loginsWaiting'] = (total['loginsWaiting'] ?? 0) + counts.loginsWaiting;
        total['loginsParked'] = (total['loginsParked'] ?? 0) + counts.loginsParked;
        if (counts.failed.length > 0) {
          // Not finished: the claim is retried in two hours, and the run says
          // (complete: false) which kinds are not taken.
          total['failed'] = (total['failed'] ?? 0) + 1;
          total['kindsFailed'] = (total['kindsFailed'] ?? 0) + counts.failed.length;
          this.logger.warn(`Gallring left kinds untaken [school=${claim.schoolId}, kinds=${counts.failed.join(',')}]`);
          continue;
        }
        await this.jobs.finishNightly(GALLRING_JOB, claim.schoolId, claim.localDay, new Date());
      } catch (error) {
        total['failed'] = (total['failed'] ?? 0) + 1;
        this.logger.warn(`Gallring failed [school=${claim.schoolId}, ${errorName(error)}]`);
      }
    }
    return total;
  }

  /**
   * One school's night. Throws on a database failure the night cannot go on
   * from (opening or closing the run); the run is then left RUNNING and the
   * next begin marks it INTERRUPTED. A kind (or the people) that cannot be
   * taken is not one of them: it is named in `failed`, the rest of the night
   * goes on, and the run closes with that kind not complete.
   */
  async runSchool(schoolId: string): Promise<SchoolNight> {
    // The run's time is the database's now, give or take: gallring_begin
    // refuses one more than ten minutes away.
    const [begun] = await this.prisma.withDeliveryService((tx) =>
      tx.$queryRaw<Array<{ run: string }>>(Prisma.sql`SELECT app.gallring_begin(${schoolId}::uuid, ${new Date()}::timestamptz) AS run`),
    );
    const run = begun?.run;
    if (!run) throw new Error('gallring_begin returned no run');

    const byKind: Partial<Record<RetentionDataTypeValue, number>> = {};
    const failed: RetentionDataTypeValue[] = [];
    let rows = 0;
    for (const kind of ROW_KINDS) {
      const { taken, left, refused } = await this.purgeKind(schoolId, run, kind);
      if (taken > 0) byKind[kind] = taken;
      if (left) failed.push(kind);
      rows += taken;
      // A row the database refuses stays past the school's period, and the pass is a settled one: said here, a school, a kind and a number, for whoever runs the system.
      if (refused > 0) this.logger.warn(`Gallring left rows the database refuses [school=${schoolId}, kind=${kind}, rows=${refused}]`);
    }

    let people = 0;
    let loginsWaiting = 0;
    let loginsParked = 0;
    let peopleLeft = false;
    let due: Array<{ user_id: string }> = [];
    try {
      due =
        (await this.prisma.withDeliveryService((tx) =>
          tx.$queryRaw<Array<{ user_id: string }>>(
            Prisma.sql`SELECT user_id FROM app.gallring_departed_due(${run}::uuid, ${NIGHTLY_PEOPLE_CAP}::integer)`,
          ),
        )) ?? [];
    } catch (error) {
      peopleLeft = true;
      this.logger.warn(`Gallring could not list the departed [school=${schoolId}, ${errorName(error)}]`);
    }
    for (const { user_id: userId } of due) {
      // One person's failure is that person's: the others still go.
      try {
        const done = await this.pseudonymise(schoolId, run, userId);
        people += done.people;
        if (done.login === 'failed') loginsWaiting += 1;
        if (done.login === 'parked') loginsParked += 1;
      } catch (error) {
        peopleLeft = true;
        this.logger.warn(`Gallring could not pseudonymise a person [school=${schoolId}, ${errorName(error)}]`);
      }
    }
    // A login the provider would not delete leaves the person as they were, personal data past the school's period. It is tried again NEXT NIGHT, and not in two hours
    // (the claim is finished): a provider that is down for a day was asked eleven times for each such person, and the page's twenty runs held two days
    // (g670-673 M1). The night says so on the run (`waiting`), and the pass is not a clean one: it is settled as LoginParked once a login stands parked.
    if (peopleLeft) failed.push('DEPARTED_PEOPLE');

    const waiting = {
      ...(loginsWaiting > 0 ? { DEPARTED_PEOPLE_LOGIN: loginsWaiting } : {}),
      ...(loginsParked > 0 ? { DEPARTED_PEOPLE_LOGIN_PARKED: loginsParked } : {}),
    };
    await this.prisma.withDeliveryService((tx) =>
      tx.$executeRaw(
        Prisma.sql`SELECT app.gallring_finish(${run}::uuid, ${JSON.stringify(waiting)}::jsonb, ${new Date()}::timestamptz)`,
      ),
    );
    const parts = Object.entries(byKind).map(([kind, n]) => `${kind}=${n}`);
    if (people > 0) parts.push(`DEPARTED_PEOPLE=${people}`);
    if (parts.length > 0) this.logger.log(`Gallring [school=${schoolId}, ${parts.join(', ')}]`);
    return { rows, people, failed, loginsWaiting, loginsParked };
  }

  /**
   * One row kind, in batches. A batch that runs out of its time is tried again
   * at a quarter of the size (a kind's rows that go with the ones counted, a
   * question's receipts or an alarm's pupils, are what make one too large) and
   * doubles back after sixteen full batches at a size; any other failure, or
   * one at a single row, leaves the kind (`left`) with what it took before.
   * `refused` is the most rows a call found the database refusing (the same rows
   * are met by every call). Never throws.
   */
  private async purgeKind(schoolId: string, run: string, kind: RetentionDataTypeValue): Promise<{ taken: number; left: boolean; refused: number }> {
    let batch = PURGE_BATCH;
    let steady = 0;
    let taken = 0;
    let refused = 0;
    while (taken < NIGHTLY_ROW_CAP) {
      // A batch never asks for more than the night has left of its cap: batches of 31, 62, ... do not add up to the cap, and the last of them
      // would take it past (up to a batch over), which the sakbeskrivning's "högst 100 000 rader per slag" does not say.
      const ask = Math.min(batch, NIGHTLY_ROW_CAP - taken);
      let n: number;
      try {
        const answer = await this.prisma.withDeliveryService(async (tx) => {
          await tx.$executeRaw(Prisma.sql`SET LOCAL lock_timeout = '${Prisma.raw(PURGE_LOCK_WAIT)}'`);
          const [purged] = await tx.$queryRaw<Array<{ n: number }>>(
            Prisma.sql`SELECT app.gallring_purge(${run}::uuid, ${kind}::"RetentionDataType", ${ask}::integer) AS n`,
          );
          // What the call left because the database refused it (20270330090000): the transaction's own setting.
          const [left] = await tx.$queryRaw<Array<{ rows: string | null }>>(Prisma.sql`SELECT current_setting('app.gallring_last_refused', true) AS rows`);
          return { n: Number(purged?.n ?? 0), refused: Number(left?.rows ?? 0) };
        });
        n = answer.n;
        refused = Math.max(refused, answer.refused);
      } catch (error) {
        if (lockWaitRanOut(error)) {
          // Not a question of size: a row of the kind is held by somebody else's transaction, and a smaller batch holds it too. Left for
          // the next pass (two hours), after the lock wait and not after five shrinks.
          this.logger.warn(`Gallring found a kind locked [school=${schoolId}, kind=${kind}]`);
          return { taken, left: true, refused };
        }
        if (outOfTime(error) === 'ran out' && ask > 1) {
          batch = Math.max(1, Math.floor(ask / PURGE_BATCH_SHRINK));
          steady = 0;
          this.logger.warn(`Gallring batch ran out of time [school=${schoolId}, kind=${kind}, next batch=${batch}]`);
          continue;
        }
        this.logger.warn(`Gallring could not take a kind [school=${schoolId}, kind=${kind}, ${errorName(error)}]`);
        return { taken, left: true, refused };
      }
      taken += n;
      // On until a call takes nothing, and not until one comes back short: a row the database refuses (a trigger, a key) is left by app.gallring_take and
      // counted on the run (`waiting.<kind>_REFUSED`, and the kind is not complete), and the batch that held it came back short with rows still due behind it
      // (g670-673, g582-L-4). The cost is one more call for each kind, which says there is nothing more.
      if (n === 0) break;
      if (n < ask) continue;
      steady += 1;
      if (batch < PURGE_BATCH && steady >= PURGE_BATCH_REGROW_AFTER) {
        batch = Math.min(PURGE_BATCH, batch * 2);
        steady = 0;
      }
    }
    return { taken, left: false, refused };
  }

  /**
   * One departed person: claimed again right before the login goes, with the
   * row locked (the list is minutes old by the last person, and a login is not
   * undone); the login deleted if the person was invited; then pseudonymised
   * at once. A login the provider would not delete is counted against the person
   * (app.gallring_login_failed: one failure for a night), and the person waits for
   * the next night: `failed`. After seven nights the login is `parked`: the provider
   * is not asked again until fourteen nights have gone by (the claim says `attempt`).
   */
  private async pseudonymise(schoolId: string, run: string, userId: string): Promise<{ people: number; login: LoginOutcome }> {
    const [claimed] = await this.prisma.withDeliveryService((tx) =>
      tx.$queryRaw<ClaimedPerson[]>(
        Prisma.sql`SELECT auth_id, invited, attempt, parked FROM app.gallring_claim_person(${run}::uuid, ${userId}::uuid)`,
      ),
    );
    if (!claimed) return { people: 0, login: 'none' };
    // A person never invited has a placeholder authId that matches no
    // login (UsersService); there is nothing to delete.
    if (claimed.invited) {
      // A login that failed tonight already, or a parked one tried within the last fourteen nights, is not tried: the person waits (a parked login says a human has something to do).
      if (!claimed.attempt) return { people: 0, login: claimed.parked ? 'parked' : 'failed' };
      try {
        // A service without the provider's admin key answers a delete with nothing (the setting for a developer's own machine), and the login would count as gone while it
        // stands: unconfigured is a login that was not deleted, counted and parked as any other (g673 I2).
        if (!this.supabaseAdmin.isConfigured) throw new Error('Supabase admin client is not configured.');
        await this.supabaseAdmin.deleteUser(claimed.auth_id);
      } catch (error) {
        const [counted] = await this.prisma.withDeliveryService((tx) =>
          tx.$queryRaw<Array<{ nights: number }>>(Prisma.sql`SELECT app.gallring_login_failed(${run}::uuid, ${userId}::uuid) AS nights`),
        );
        const nights = Number(counted?.nights ?? 0);
        const parked = nights >= LOGIN_PARKED_AFTER_NIGHTS;
        this.logger.warn(`Gallring could not delete a login [school=${schoolId}, nights=${nights}, ${errorName(error)}]`);
        // The night it was parked is said once, by the count: no person, a school and a number.
        if (nights === LOGIN_PARKED_AFTER_NIGHTS) this.logger.warn(`Gallring parked a login: a human has to act [school=${schoolId}, nights=${nights}]`);
        return { people: 0, login: parked ? 'parked' : 'failed' };
      }
    }
    // At once, so a reactivation has one call to the provider to fall
    // into rather than the rest of the list.
    const [done] = await this.prisma.withDeliveryService((tx) =>
      tx.$queryRaw<Array<{ n: number }>>(Prisma.sql`SELECT app.gallring_pseudonymise(${run}::uuid, ${[userId]}::uuid[]) AS n`),
    );
    const n = Number(done?.n ?? 0);
    // Made active again (or spared) after the claim: the person keeps
    // their row whole, and an invited one has lost their login.
    if (n === 0) {
      this.logger.warn(
        claimed.invited
          ? `Gallring removed the login of a person no longer due [school=${schoolId}]`
          : `Gallring did not pseudonymise a person no longer due [school=${schoolId}]`,
      );
    }
    return { people: n, login: 'none' };
  }
}
