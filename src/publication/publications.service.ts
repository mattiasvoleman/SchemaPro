import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { recordRead } from '../access-log/access-log';
import { PrismaService } from '../database/prisma.service';
import { requireSchoolId } from '../common/utils/request-context';
import { todayInZone } from '../common/utils/time';
import { readLunchYear } from '../common/lunch-year-reads';
import { YEAR_PLACEMENT_COUNTS } from '../common/placement-locks';
import { CalendarService, publishWindow, type PublishResult } from '../calendar/calendar.service';
import { ScheduleVersionsService } from '../calendar/schedule-versions.service';
import type { PublishScheduleDto } from '../calendar/dto/publish-schedule.dto';
import { scopeOf } from '../calendar/lesson-roster';
import { StaffingLoadService } from '../staffing/staffing-load.service';
import { readCheckPolicy } from '../staffing/staffing-enforcement';
import type { PeriodLoad } from '../staffing/teacher-load';
import { readsHr } from '../staffing/hr-visibility';
import { TimplanCoverageService } from '../timplan/timplan-coverage.service';
import { NotificationsService, type NoticeChildren } from '../notifications/notifications.service';
import { flagAfterPublication } from '../local/external-clashes';
import { RealtimeService } from '../realtime/realtime.service';
import { audienceRecipients, type PreviousAudience } from '../calendar/lesson-audience';
import { carryDraft, draftWindow, type DraftCarry } from './draft-publish';
import { reapplyActiveBatches } from './cancellation-batches.service';
import { readDraftMasters, snapshotMasters, snapshotSittings, type PublishedMaster } from './published-grundschema';
import { rearrangedLessons, scopeOfLaid, type LaidLesson } from './rearranged-lessons';
import { taughtChange, tellTeachers } from '../calendar/teacher-notices';
import { claimYearPublication, enterGrundschemaWrite, enterPublication, publishModeOf } from './publish-mode';
import { anyLessonNotLaid } from './lessons-not-laid';
import { teacherHandoverRunning, yearHasRunningHandover } from '../teacher-handover/teacher-handover.running';
import {
  DEFAULT_GATE_POLICY,
  GATE_POLICY_KEYS,
  gatesFor,
  gateVerdict,
  refusesAnything,
  settleGates,
  type GateFinding,
  type GateItem,
  type GatePolicy,
} from './publication-gates';
import { parseDay } from '../calendar/school-weeks';
import {
  clashFindings,
  exemptionFinding,
  extraLessonsFinding,
  lessonFindings,
  blockSplitFinding,
  emptyHalfFinding,
  dayRulesFindings,
  weekRulesFindings,
  sharedOverFinding,
  weeklyClosedOfYear,
  lunchBreakFinding,
  lunchFinding,
  readGateLessons,
  unstaffedFinding,
  type GateLesson,
} from './publication-gates.reader';
import { movedClashFinding } from './moved-clashes';
import { parkedClashFinding } from './parked-clashes';
import { otherSchoolFinding } from './other-school-finding';
import { deviationsFinding } from './deviation-finding';
import {
  classifyOverlap,
  effectiveSegments,
  nextDay,
  uncoveredRanges,
  type PublicationRange,
  type ValiditySegment,
} from './publication-validity';
import { DEFAULT_VIEWER_MODES, legacySwitches, MODE_KEYS, modesRefusal, PUBLIC_TEACHERS_UNNAMED, type ViewerModes } from './viewer-modes';
import type {
  PublicationRangeDto,
  PublishTimetableDto,
  UpsertPublicationSettingsDto,
} from './dto/publication.dto';
import { ACADEMIC_YEAR_NOT_FOUND } from '../common/problems';

export type PublishModeName = 'DIRECT' | 'DRAFT';

export interface PublicViewerSettings extends ViewerModes {
  publicTeacherDisplay: 'NONE' | 'SIGNATURE' | 'NAME';
  publicShowMeals: boolean;
  publicMinGroupSize: number;
  /** Embedding (20261102090000): per scope, and the websites that may frame the viewer. */
  publicEmbedGroups: boolean;
  publicEmbedTeachers: boolean;
  publicEmbedRooms: boolean;
  publicEmbedOrigins: string[];
  /** Kalenderprenumeration (20261112091000): per audience; turning one off revokes its feeds. */
  calendarFeedTeachers: boolean;
  calendarFeedStudents: boolean;
  calendarFeedGuardians: boolean;
}

export const DEFAULT_VIEWER_SETTINGS: PublicViewerSettings = {
  ...DEFAULT_VIEWER_MODES,
  publicTeacherDisplay: 'NONE',
  publicShowMeals: true,
  publicMinGroupSize: 5,
  publicEmbedGroups: false,
  publicEmbedTeachers: false,
  publicEmbedRooms: false,
  publicEmbedOrigins: [],
  calendarFeedTeachers: false,
  calendarFeedStudents: false,
  calendarFeedGuardians: false,
};

const VIEWER_KEYS = Object.keys(DEFAULT_VIEWER_SETTINGS) as (keyof PublicViewerSettings)[];

export interface PublicationSettingsResponse extends GatePolicy, PublicViewerSettings {
  publishMode: PublishModeName;
  /** False when the school has no row: every value above is the default. */
  stored: boolean;
}

export interface PublicationRow {
  id: string;
  kind: 'PUBLISH' | 'LEGACY_PUBLISH' | 'BASELINE' | 'REFILL';
  outcome: 'PUBLISHED' | 'REFUSED';
  publishMode: PublishModeName;
  validFrom: string;
  validTo: string;
  publishedAt: string;
  publishedByUserId: string | null;
  created: number;
  cancelled: number;
  skipped: number;
  moved: number;
  removed: number;
  adopted: number;
  lessonCount: number | null;
  gates: GateItem[];
  acknowledgedWarnings: boolean;
}

export interface PublicationTimeline {
  academicYearId: string;
  /** The school's today: "valid now" is judged on it. */
  today: string;
  publications: PublicationRow[];
  /** Which publication is valid when, earliest first (publication-validity.ts). */
  segments: ValiditySegment[];
  /** The publication valid today, or null. */
  validNow: string | null;
}

/** What the board in Direkt says is not in the calendar (pendingLessons). */
export interface PendingLessons {
  academicYearId: string;
  publishMode: PublishModeName;
  /** The preview's `result.created` over the web's default window: from today to the läsår's end. 0 in Utkast, where nothing is counted. */
  created: number;
}

export interface PublicationPreview {
  academicYearId: string;
  publishMode: PublishModeName;
  validFrom: string;
  validTo: string;
  /** What the calendar would answer: the materialiser's own counts, rolled back. */
  result: PublishResult;
  /** DRAFT: what carrying the draft over moves, removes and adopts. */
  draft?: DraftCounts;
  gates: GateItem[];
  refused: boolean;
  needsAcknowledgement: boolean;
  /** Send back as expectedDigest to publish exactly what was previewed. */
  digest: string;
}

export interface PublicationOutcome {
  publication: PublicationRow;
  result: PublishResult;
  draft?: DraftCounts;
  gates: GateItem[];
}

/** The problem codes this module answers with. */
export const PUBLISH_GATES_REFUSED = 'PUBLISH_GATES_REFUSED';
export const PUBLISH_WARNINGS_UNACKNOWLEDGED = 'PUBLISH_WARNINGS_UNACKNOWLEDGED';
export const PUBLISH_STALE = 'PUBLISH_STALE';
export const PUBLISH_MODE_DRAFT = 'PUBLISH_MODE_DRAFT';
export const PUBLISH_FROM_IN_PAST = 'PUBLISH_FROM_IN_PAST';
export const PUBLISH_RANGE_EMPTY = 'PUBLISH_RANGE_EMPTY';
export const PUBLISH_DRAFT_PENDING = 'PUBLISH_DRAFT_PENDING';
export const PUBLISH_NOT_DRAFT = 'PUBLISH_NOT_DRAFT';
export const PUBLISH_NOTHING_PUBLISHED = 'PUBLISH_NOTHING_PUBLISHED';
export { PUBLIC_TEACHERS_UNNAMED };

/**
 * The school switched publication mode while this publication waited for the publication lock: the settings it read before the lock are not the school's any more, and the road
 * they chose is the wrong one (a Direct publication laid into a school that is now in Utkast wrote the draft out, g560b L-6). The mode the lock answers is read after it is got.
 */
const modeSwitched = () =>
  new ConflictException({ message: 'Skolan har bytt publiceringsläge under tiden. Granska igen innan du publicerar.', code: PUBLISH_STALE });

/** The old route in a school that publishes through Utkast. */
const publishesThroughDraft = () =>
  new ConflictException({
    message: 'Skolan publicerar via utkast. Publicera från Publicering, där utkastet granskas först.',
    code: PUBLISH_MODE_DRAFT,
  });

/** What a DRAFT publish did beside materialising. */
export interface DraftCounts {
  moved: number;
  removed: number;
  adopted: number;
  /** Rows whose copy of who else attends them was rewritten: the lesson's extra classes or named pupils changed (E9). Not stored on the publication. */
  audience: number;
  /** Rows moved onto a closure and written CANCELLED. */
  cancelledByMove: number;
  /** Rows an unreversed bulk avbokning took again after the publish wrote them (S7). */
  cancelledByBatch: number;
}

/** Thrown inside a transaction to roll it back while carrying its answer out. */
class Rollback<T> extends Error {
  constructor(readonly value: T) {
    super('rollback');
  }
}

/** run's answer, or the answer a Rollback carried out of it. */
async function settle<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Rollback) return error.value as T;
    throw error;
  }
}

const asDay = (value: Date): string => value.toISOString().slice(0, 10);

const PUBLICATION_SELECT = {
  id: true,
  kind: true,
  outcome: true,
  publishMode: true,
  validFrom: true,
  validTo: true,
  publishedAt: true,
  publishedByUserId: true,
  created: true,
  cancelled: true,
  skipped: true,
  moved: true,
  removed: true,
  adopted: true,
  lessonCount: true,
  gates: true,
  acknowledgedWarnings: true,
} as const;

/**
 * The name of the version a publication leaves (E9): "Publicering 2026-08-17–2026-12-18", the window it is valid for as the publication log gives it
 * (Giltighet). The version list says when it was saved, so the day is not in the name, and two publications of one window have one name. A window of one
 * day is one day: "Publicering 2026-12-01" (g520 L-6).
 */
export const publicationVersionName = (validFrom: string, validTo: string): string =>
  validFrom === validTo ? `Publicering ${validFrom}` : `Publicering ${validFrom}–${validTo}`;

type StoredPublication = Prisma.TimetablePublicationGetPayload<{ select: typeof PUBLICATION_SELECT }>;

function toRow(row: StoredPublication): PublicationRow {
  return {
    ...row,
    validFrom: asDay(row.validFrom),
    validTo: asDay(row.validTo),
    publishedAt: row.publishedAt.toISOString(),
    gates: (row.gates as unknown as GateItem[]) ?? [],
  };
}

/**
 * What a publication and its dry run get in Utkast (E9, beslutet 2026-12-06): carryDraft moves the published rows of each moved lesson, and a year that was restored in Utkast
 * moves them all. It holds and reads the rows of all of them first, writes one statement a lesson and the lead teachers of all of them in two (hold-lesson-rows.ts, g631 F2):
 * lesson by lesson it was about four, 220 s for 60 classes with 20 ms held on each statement. 240 s is under the 300 s of the platform's public road (DEPLOYMENT.md §5.3). Direkt keeps the
 * 120 s.
 */
const DRAFT_PUBLISH_TIMEOUT_MS = 240_000;
const PUBLISH_TIMEOUT_MS = 120_000;

/** The teachers an answer names for a limit of their post (PUB_TEACHER_DAY, HR data). Asked of the gates as the reader is given them (gatesFor): one without HR-läs is given no name. */
const postTeachersOf = (gates: readonly GateItem[]): string[] =>
  gates.filter((gate) => gate.code === 'PUB_TEACHER_DAY').flatMap((gate) => gate.items.flatMap((item) => (item.post && item.teacherId ? [item.teacherId] : [])));

/**
 * Publicering: the validity-dated record of what was published, the school's
 * gate policy, and the gated publish itself (migration 20261011090000).
 *
 * DIRECT — the default, and every school that never opens the settings — is
 * today's behaviour exactly: POST /publications runs the gates and then
 * CalendarService.materialise over the window the old route would have
 * materialised, and writes one log row. The old POST /calendar/publish writes
 * what it always wrote and the same log row (LEGACY_PUBLISH); it asks the
 * gates only when the school has set one to REFUSE, so a school that has not
 * is refused nothing it could do before.
 */
@Injectable()
export class PublicationsService {
  private readonly logger = new Logger(PublicationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly calendar: CalendarService,
    private readonly coverage: TimplanCoverageService,
    private readonly load: StaffingLoadService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeService,
    /** The version a publication leaves (E9): the grundschema as it was published, kept with the publication's own name. */
    private readonly versions: ScheduleVersionsService,
  ) {}

  // ---------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------

  async settings(user: AuthenticatedUser): Promise<PublicationSettingsResponse> {
    const schoolId = requireSchoolId(user);
    const row = await this.prisma.queryWithRls(user, (db) =>
      db.publicationSettings.findUnique({ where: { schoolId } }),
    );
    return toSettings(row);
  }

  async upsertSettings(
    dto: UpsertPublicationSettingsDto,
    user: AuthenticatedUser,
  ): Promise<PublicationSettingsResponse> {
    const schoolId = requireSchoolId(user);
    const gates: Partial<GatePolicy> = {};
    for (const key of GATE_POLICY_KEYS) {
      if (dto[key] !== undefined) gates[key] = dto[key];
    }
    const viewer: Partial<PublicViewerSettings> = {};
    for (const key of VIEWER_KEYS) {
      if (dto[key] !== undefined) (viewer as Record<string, unknown>)[key] = dto[key];
    }
    const row = await this.prisma.withRls(user, async (tx) => {
      const current = toSettings(await tx.publicationSettings.findUnique({ where: { schoolId } }));
      const merged = { ...current, ...viewer };
      // The table's CHECKs, said with the fields named: a teacher's page that
      // names nobody would be a grid of anonymous lessons, and a list of
      // pupils would be a register of where they are.
      const refusal = modesRefusal(merged, merged.publicTeacherDisplay);
      if (refusal) throw new BadRequestException(refusal);
      // The four switches the viewer had before its modes stay in step, for
      // the API that runs beside a deploy and for a rollback; the viewer
      // reads only the modes (20270118090000).
      const mirror = legacySwitches(merged);
      // The create half is the whole viewer, not just what was sent: the upsert
      // is INSERT … ON CONFLICT, and a CHECK is judged on the row proposed
      // before the conflict is found, so a mode sent without its teacher
      // display would fail on a row that exists and is fine.
      const whole = Object.fromEntries(VIEWER_KEYS.map((key) => [key, merged[key]])) as Partial<PublicViewerSettings>;
      return tx.publicationSettings.upsert({
        where: { schoolId },
        create: { schoolId, ...gates, ...whole, ...mirror },
        // A write that says no mode leaves the viewer's old switches where they are.
        update: { ...gates, ...viewer, ...(MODE_KEYS.some((key) => viewer[key] !== undefined) ? mirror : {}) },
      });
    });
    return toSettings(row);
  }

  // ---------------------------------------------------------------------
  // Timeline
  // ---------------------------------------------------------------------

  async timeline(academicYearId: string, user: AuthenticatedUser): Promise<PublicationTimeline> {
    requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const year = await this.requireYear(tx, academicYearId);
      const rows = await tx.timetablePublication.findMany({
        where: { academicYearId },
        orderBy: [{ publishedAt: 'asc' }, { id: 'asc' }],
        select: PUBLICATION_SELECT,
      });
      const publications = rows.map(toRow).map((publication) => ({ ...publication, gates: gatesFor(publication.gates, readsHr(user)) }));
      // A refused publication keeps the gates it was refused with, and a
      // staffing gate names the teachers it stopped on with their minutes or
      // their missing behörighet: read back here, recorded as the preview
      // and the publish record them (EMPLOYMENT).
      await recordRead(
        tx,
        'EMPLOYMENT',
        publications.flatMap((publication) => [
          ...publication.gates
            .filter((gate) => gate.code === 'PUB_STAFFING_REFUSE')
            .flatMap((gate) => gate.items.map((item) => item.teacherId)),
          ...postTeachersOf(publication.gates),
        ]),
        user.channel,
      );
      const segments = effectiveSegments(publications.filter(countsForValidity));
      const today = asDay(todayInZone(year.timezone));
      const now = segments.find((segment) => segment.from <= today && today <= segment.to);
      return {
        academicYearId,
        today,
        publications,
        segments,
        validNow: now?.publicationId ?? null,
      };
    });
  }

  /**
   * How many lessons of the läsår are not in the calendar from today to its
   * end, for the board in Direkt (G2): the materialiser's own `created`, as
   * the review shows it, counted without writing. In Utkast the board has its
   * own word (`publications/state`), and nothing is counted.
   *
   * Asked in two steps (lessons-not-laid.ts): where no lesson of the
   * grundschema is wholly missing from the calendar, the answer is 0 and
   * nothing is counted. No lock: it reads, and a publication under way is
   * counted as far as it is committed.
   */
  async pendingLessons(academicYearId: string, user: AuthenticatedUser): Promise<PendingLessons> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(
      user,
      async (tx) => {
        const publishMode = await publishModeOf(tx, schoolId);
        const nothing = { academicYearId, publishMode, created: 0 };
        if (publishMode === 'DRAFT') return nothing;
        const year = await this.requireYear(tx, academicYearId);
        // A läsår that is over has no day from today, though publishWindow would clamp to its last one.
        if (asDay(todayInZone(year.timezone)) > asDay(year.endDate)) return nothing;
        const { fromDate, toDate } = publishWindow(year, {});
        if (!(await anyLessonNotLaid(tx, schoolId, academicYearId, fromDate, toDate))) return nothing;
        const { created } = await this.calendar.materialise(tx, schoolId, { academicYearId, fromDate, toDate }, { countOnly: true });
        return { ...nothing, created };
      },
      { timeoutMs: 30_000 },
    );
  }

  // ---------------------------------------------------------------------
  // Preview and publish
  // ---------------------------------------------------------------------

  /**
   * Everything a publish would do and say, in a transaction that is rolled
   * back: the gates, and the materialiser's own counts (in DRAFT also what the
   * draft moves, adopts and removes). Nothing is written but one läslogg row:
   * the teachers a REFUSE staffing check stops on, whom the preview names as
   * a publish would (EMPLOYMENT, externalFindings). The load report is read
   * whole to judge and not recorded as such: the only figures of it the
   * preview hands out are those teachers' minutes, recorded with their names.
   * The timplan coverage hands out group lines and verdicts that name no
   * pupil, and is not recorded.
   */
  async preview(dto: PublicationRangeDto, user: AuthenticatedUser): Promise<PublicationPreview> {
    const schoolId = requireSchoolId(user);
    const timeoutMs = await this.publishTimeout(schoolId, user);
    const external = await this.externalFindings(dto.academicYearId, schoolId, user);
    const preview = await settle<PublicationPreview>(() =>
      this.prisma.withRls(
        user,
        async (tx) => {
          const attempt = await this.attempt(tx, user, schoolId, dto, external, { dryRun: true });
          throw new Rollback<PublicationPreview>({
            academicYearId: dto.academicYearId,
            publishMode: attempt.context.mode,
            validFrom: attempt.context.validFrom,
            validTo: attempt.context.validTo,
            result: attempt.result,
            ...(attempt.draft ? { draft: attempt.draft } : {}),
            gates: attempt.gates,
            refused: attempt.verdict.refused,
            needsAcknowledgement: attempt.verdict.needsAcknowledgement,
            digest: attempt.context.digest,
          });
        },
        // The dry run carries the draft as the publication does.
        { timeoutMs },
      ),
    );
    const gates = gatesFor(preview.gates, readsHr(user));
    await this.recordPostReads(user, gates);
    return { ...preview, gates };
  }

  async publish(dto: PublishTimetableDto, user: AuthenticatedUser): Promise<PublicationOutcome> {
    const schoolId = requireSchoolId(user);
    const timeoutMs = await this.publishTimeout(schoolId, user);
    const external = await this.externalFindings(dto.academicYearId, schoolId, user);
    type Attempt =
      | { kind: 'published'; outcome: PublicationOutcome; mode: PublishModeName }
      | { kind: 'refused'; gates: GateItem[]; context: PublishContext }
      | { kind: 'unacknowledged'; gates: GateItem[] };

    const attempt = await settle<Attempt>(() =>
      this.prisma.withRls(
        user,
        async (tx): Promise<Attempt> => {
          const run = await this.attempt(tx, user, schoolId, dto, external, {
            dryRun: false,
            expectedDigest: dto.expectedDigest,
          });
          const { context, result, gates, verdict, draft } = run;
          if (verdict.refused) throw new Rollback<Attempt>({ kind: 'refused', gates, context });
          if (verdict.needsAcknowledgement && dto.acknowledgeWarnings !== true) {
            throw new Rollback<Attempt>({ kind: 'unacknowledged', gates });
          }
          const row = await tx.timetablePublication.create({
            data: {
              schoolId,
              academicYearId: dto.academicYearId,
              kind: 'PUBLISH',
              outcome: 'PUBLISHED',
              publishMode: context.mode,
              validFrom: new Date(`${context.validFrom}T00:00:00.000Z`),
              validTo: new Date(`${context.validTo}T00:00:00.000Z`),
              publishedByUserId: user.userId ?? null,
              created: result.created,
              cancelled: result.cancelled + (draft?.cancelledByMove ?? 0) + (draft?.cancelledByBatch ?? 0) + run.batchCancelled,
              skipped: result.skipped,
              moved: draft?.moved ?? 0,
              removed: draft?.removed ?? 0,
              adopted: draft?.adopted ?? 0,
              lessonCount: run.masters ? run.masters.length : null,
              gates: gates as unknown as Prisma.InputJsonValue,
              acknowledgedWarnings: gates.some((gate) => gate.severity === 'WARN'),
            },
            select: PUBLICATION_SELECT,
          });
          // A version of the grundschema as it is published, in the publication's own transaction (E9): a publication that is refused or rolled back
          // leaves none, and one that stands has its restore point, named by the window it is valid for as the log names it.
          await this.versions.snapshotInTransaction(tx, dto.academicYearId, publicationVersionName(context.validFrom, context.validTo), user);
          if (run.masters) {
            await snapshotMasters(tx, { id: row.id, schoolId, academicYearId: dto.academicYearId }, run.masters);
            await snapshotSittings(tx, { id: row.id, schoolId, academicYearId: dto.academicYearId });
            await this.tellClasses(tx, schoolId, run.masters, run.changedMasterIds ?? [], run.previousAudience, run.publishedBefore, { from: context.validFrom, to: context.validTo }, user.userId, run.carried);
          }
          this.flagExternalClashesAfterCommit(tx, user, schoolId);
          return {
            kind: 'published',
            mode: context.mode,
            outcome: { publication: toRow(row), result, ...(draft ? { draft } : {}), gates },
          };
        },
        { timeoutMs },
      ),
    );

    if (attempt.kind === 'published') {
      // Only an answer that shows the lines is a read of them: a 409 below carries the checks' codes and nothing of a teacher.
      const gates = gatesFor(attempt.outcome.gates, readsHr(user));
      await this.recordPostReads(user, gates);
      const { publication } = attempt.outcome;
      this.logger.log(
        `Timetable published [publication=${publication.id}, ${publication.validFrom}..${publication.validTo}, created=${publication.created}, moved=${publication.moved}, removed=${publication.removed}]`,
      );
      // A DRAFT publish is the moment the staff room hears of the draft. A publication in Direkt leaves a version, and an administrator who has
      // Versioner open reads the list again on hearing of it (g520 L-7): only the administrators hear, for the staff room's timetable has not changed.
      if (attempt.mode === 'DRAFT') this.realtime.notifyMasterTimetableChanged(schoolId);
      else this.realtime.notifyMasterTimetableChanged(schoolId, { draft: true });
      const { outcome } = attempt;
      return { ...outcome, gates, publication: { ...publication, gates: gatesFor(publication.gates, readsHr(user)) } };
    }
    if (attempt.kind === 'unacknowledged') {
      throw new ConflictException({
        message:
          'Publiceringen har varningar. Läs dem i förhandsgranskningen och välj "Publicera ändå" för att publicera.',
        code: PUBLISH_WARNINGS_UNACKNOWLEDGED,
        params: { warnings: attempt.gates.filter((gate) => gate.severity === 'WARN').map((gate) => gate.code).join(',') },
      });
    }
    const refusedRow = await this.logRefusal(user, schoolId, dto.academicYearId, 'PUBLISH', attempt.context, attempt.gates);
    throw refusedConflict(attempt.gates, refusedRow);
  }

  /**
   * One attempt, preview or publish, inside the caller's transaction: the
   * context (and in DRAFT the exclusive publication lock, before the masters
   * are read), the gates, the calendar work, and the gates that can only be
   * known after it. Nothing here writes the log or the snapshot.
   */
  private async attempt(
    tx: PrismaClient,
    user: AuthenticatedUser,
    schoolId: string,
    dto: PublicationRangeDto,
    external: GateFinding[],
    options: { dryRun: boolean; expectedDigest?: string },
  ): Promise<{
    context: PublishContext;
    result: PublishResult;
    draft?: DraftCounts;
    masters?: PublishedMaster[];
    changedMasterIds?: string[];
    /** What a lesson whose audience changed had before (carryDraft): those who leave it are told too. */
    previousAudience?: Map<string, PreviousAudience>;
    /** The lessons as published before this publication (carryDraft): for the notices of those gone or made again under another id. */
    publishedBefore?: LaidLesson[];
    /** What the notices ask beside it (carryDraft). */
    carried?: Pick<DraftCarry, 'taughtBefore' | 'newToWeeks' | 'takenFromTray' | 'exchanged'>;
    /** DIRECT: rows an unreversed bulk avbokning took again (DRAFT carries it in `draft`). */
    batchCancelled: number;
    gates: GateItem[];
    verdict: ReturnType<typeof gateVerdict>;
  }> {
    // Before anything is read: whoever gets it reads what the publication before it committed (publish-mode.ts). The preview writes nothing that stays.
    if (!options.dryRun) await claimYearPublication(tx, schoolId, dto.academicYearId);
    // A publication in the middle of a handover would give the families half of it (V2b2). The preview says nothing about it: it publishes nothing.
    if (!options.dryRun && (await yearHasRunningHandover(tx, dto.academicYearId))) throw teacherHandoverRunning();
    const context = await this.contextOf(tx, schoolId, dto);
    if (options.expectedDigest && options.expectedDigest !== context.digest) {
      throw new ConflictException({
        message:
          'Grundschemat eller publiceringarna har ändrats sedan förhandsgranskningen. Granska igen innan du publicerar.',
        code: PUBLISH_STALE,
      });
    }
    const findings: GateFinding[] = [...external, ...(await this.internalFindings(tx, user, context))];
    const empty: PublishResult = { created: 0, cancelled: 0, skipped: 0, fromDate: context.validFrom, toDate: context.validTo };
    let result = empty;
    let draft: DraftCounts | undefined;
    let masters: PublishedMaster[] | undefined;
    let changedMasterIds: string[] | undefined;
    let previousAudience: Map<string, PreviousAudience> | undefined;
    let publishedBefore: LaidLesson[] | undefined;
    let carried: Pick<DraftCarry, 'taughtBefore' | 'newToWeeks' | 'takenFromTray' | 'exchanged'> | undefined;
    let batchCancelled = 0;
    try {
      if (context.mode === 'DRAFT') {
        const now = new Date();
        const draftMasters = await readDraftMasters(tx, context.year.id);
        masters = draftMasters;
        const carry = await carryDraft(tx, {
          schoolId,
          academicYearId: context.year.id,
          timezone: context.year.timezone,
          validFrom: context.validFrom,
          validTo: context.validTo,
          yearEnd: context.year.end,
          masters,
          now,
        });
        // The draft's lunch sittings are published with it. Their meals in the
        // window are replaced, as a DIRECT regeneration clears every future
        // meal for the next publish to re-derive: a sitting the draft dropped
        // takes its published meals with it rather than leaving them for ever.
        await tx.calendarLunch.deleteMany({
          where: {
            studentGroup: { is: { academicYearId: context.year.id } },
            date: { gte: new Date(`${context.validFrom}T00:00:00.000Z`), lte: new Date(`${context.validTo}T00:00:00.000Z`) },
          },
        });
        result = await this.calendar.materialise(tx, schoolId, this.windowDto(context), { notBefore: now });
        draft = {
          moved: carry.moved,
          removed: carry.removed,
          adopted: carry.adopted,
          audience: carry.audience,
          cancelledByMove: carry.cancelled,
          cancelledByBatch: (
            await reapplyActiveBatches(tx, schoolId, context.year.id, context.validFrom, context.validTo, context.year.timezone)
          ).length,
        };
        changedMasterIds = carry.changedMasterIds;
        previousAudience = carry.previousAudience;
        publishedBefore = carry.publishedBefore;
        carried = carry;
        findings.push(
          { code: 'PUB_WEEK_SPLIT', count: carry.weekSplit.length, entries: carry.weekSplit, params: { validFrom: context.validFrom } },
          {
            code: 'PUB_DAY_OPS_LOST',
            count: carry.lostDayOperations.length,
            entries: carry.lostDayOperations.map((operation) => ({
              label: `${operation.date}: ${[
                operation.substitute ? 'vikarie' : null,
                operation.roomChanged ? 'ändrad sal' : null,
                operation.pupilMove ? 'elevflytt' : null,
                operation.absenceCover ? 'lärarfrånvaro' : null,
                operation.coverRequest ? 'öppen vikariefråga' : null,
                operation.dayMoved ? 'flyttad lektion' : null,
                operation.note ? 'anteckning' : null,
                operation.lessonLog ? 'lektionslogg' : null,
              ]
                .filter(Boolean)
                .join(', ')}`,
              calendarLessonId: operation.calendarLessonId,
            })),
          },
          // A row that has happened (begun, or with attendance) on the time of a lesson made again with another audience stays with the participants it has, and no
          // second row is laid on its time (g549 L-2): said, never asked about. A cancelled row ahead is the lesson's too, and is given its participants (nothing to say).
          {
            code: 'PUB_ROWS_KEPT',
            count: carry.keptRows.length,
            entries: carry.keptRows.map((kept) => {
              const master = draftMasters.find((candidate) => candidate.id === kept.masterLessonId);
              return {
                label: `${kept.date}: ${master ? `${master.subject.name} · ${master.studentGroup.name}` : ''}`.trimEnd(),
                calendarLessonId: kept.calendarLessonId,
                masterLessonId: kept.masterLessonId,
              };
            }),
            info: true,
          },
        );
      } else {
        result = await this.calendar.materialise(tx, schoolId, this.windowDto(context));
        // A bulk avbokning still in force takes what this materialised into
        // its range (S7). A school that never made one asks one statement.
        const batched = await reapplyActiveBatches(
          tx,
          schoolId,
          context.year.id,
          context.validFrom,
          context.validTo,
          context.year.timezone,
        );
        batchCancelled = batched.length;
      }
      // Asked of the rows as this publication leaves them: in Utkast it is the publication that moves them.
      findings.push(...(await this.rowClashes(tx, user, context)));
    } catch (error) {
      if (!options.dryRun || error instanceof Rollback) throw error;
      // The database refused the dry run (a booked room, a key): the publish
      // would be refused the same way, so it is a REFUSE gate rather than an
      // error page.
      const message = error instanceof Error ? error.message : String(error);
      findings.push({ code: 'PUB_CALENDAR_REFUSED', count: 1, entries: [{ label: message.slice(0, 300) }] });
      result = empty;
    }
    const changedNothing =
      result.created + result.cancelled + (draft ? draft.moved + draft.removed + draft.adopted + draft.audience : 0) === 0;
    findings.push({ code: 'PUB_NOTHING_TO_PUBLISH', count: changedNothing ? 1 : 0, info: true });
    const gates = settleGates(findings, context.policy);
    return { context, result, draft, masters, changedMasterIds, previousAudience, publishedBefore, carried, batchCancelled, gates, verdict: gateVerdict(gates) };
  }

  /** How long a publication of the school may take, read before its transaction (a transaction's time is set when it begins; a mode changed in between gives the other time and no harm). */
  private async publishTimeout(schoolId: string, user: AuthenticatedUser): Promise<number> {
    const policy = await this.prisma.queryWithRls(user, (db) => db.publicationSettings.findUnique({ where: { schoolId } }));
    return toSettings(policy).publishMode === 'DRAFT' ? DRAFT_PUBLISH_TIMEOUT_MS : PUBLISH_TIMEOUT_MS;
  }

  /**
   * A DRAFT publish tells each roster whose published lessons moved or went
   * (lesson-roster.ts: the classes, their teaching groups and the pupils
   * named on the lesson), and their guardians, as DIRECT's update() tells it
   * per edit — once per recipient here, with the first changed lesson that
   * reaches them, since one publish may carry many edits and a notice per
   * edit would be a pile of them.
   */
  private async tellClasses(
    tx: PrismaClient,
    schoolId: string,
    masters: readonly PublishedMaster[],
    changedMasterIds: readonly string[],
    previousAudience?: ReadonlyMap<string, PreviousAudience>,
    publishedBefore: readonly LaidLesson[] = [],
    days?: { from: string; to: string },
    actorId?: string,
    carried?: Pick<DraftCarry, 'taughtBefore' | 'newToWeeks' | 'takenFromTray' | 'exchanged'>,
  ): Promise<void> {
    const byId = new Map(masters.map((master) => [master.id, master]));
    const told = new Set<string>();
    // A lesson whose audience changed is told to everybody it had and everybody it has, once each (E9, beslutet ~17:40): the sum of the roster as it was and the one
    // it is. Those who stay hear that the lesson has another audience, those who come that it is in their week, those who leave that it is gone from it. EVERY LESSON'S
    // RECIPIENTS ARE READ AT ONCE (E9, "carryDraft"): asked lesson by lesson, a publication of a year that had moved paid four statements for each of its lessons.
    const changed = changedMasterIds.flatMap((id) => {
      const master = byId.get(id);
      return master ? [{ master, earlier: previousAudience?.get(id) }] : [];
    });
    // A lesson on the tray that lost rows had them where the last publication laid it, not where the tray has it: the families are told that place.
    const laidAt = new Map(publishedBefore.map((lesson) => [lesson.id, lesson]));
    const changedRosters = changed.length === 0 ? [] : await this.notifications.recipientsPerLesson(
      tx,
      changed.flatMap(({ master, earlier }) =>
        earlier ? [{ subjectId: master.subjectId, groupIds: [master.studentGroupId, ...earlier.groupIds], participantIds: earlier.studentIds }, scopeOf(master)] : [scopeOf(master)],
      ),
    );
    // The lessons that vanished under their id, and those that came under a new one, chosen by what they hold (rearranged-lessons.ts, g561 L-4; beslutet 2026-12-05): the new ones
    // first, so that whose lesson was made again hears of the new one, then those that only went. Everybody's rosters are read at once (after a Generera it is the school's).
    const { gone, fresh, retaught } = rearrangedLessons(publishedBefore, masters.map((master) => ({ ...master, extraGroupIds: master.extraGroups.map((entry) => entry.studentGroupId), studentIds: master.participants.map((entry) => entry.studentId) })), days);
    // A lesson that was on the tray and is deleted since is none of those (draft-publish.ts, TakenFromTray): it went all the same, for its families and its teachers.
    const fromTray = carried?.takenFromTray ?? [];
    const went = [...gone, ...fromTray.map((entry) => entry.lesson)];
    const rest = [...fresh, ...went];
    // The lessons' teachers (teacher-notices.ts): of a changed lesson those it had and those it has, of one made again or taken away those it names. The day a
    // notice carries is none before the publication's first.
    const clockOf = (value: Date) => value.toISOString().slice(11, 16);
    const placed = (lesson: { subjectId: string; teacherId: string | null; coTeacherId?: string | null; dayOfWeek: number; startTime: Date; endTime: Date }) => ({
      subjectId: lesson.subjectId,
      teacherId: lesson.teacherId,
      coTeacherId: lesson.coTeacherId ?? null,
      dayOfWeek: lesson.dayOfWeek,
      startTime: clockOf(lesson.startTime),
      endTime: clockOf(lesson.endTime),
    });
    const onTaken = new Map(fromTray.map((entry) => [entry.lesson.id, entry.teacherIds]));
    const held = (lessonId: string) => [...(carried?.taughtBefore.get(lessonId) ?? []), ...(onTaken.get(lessonId) ?? [])];
    // Their teachers alone hear of a lesson that comes to published weeks which did not hold it, and of a second teacher changed on one that holds what it did.
    const heard = new Set([...changed.map(({ master }) => master.id), ...fresh.map((lesson) => lesson.id)]);
    const unheard = [
      ...masters.filter((master) => !heard.has(master.id) && carried?.newToWeeks.has(master.id)).map((master) => taughtChange(master.id, placed(master), held(master.id))),
      ...retaught.map(({ lesson, had }) => taughtChange(lesson.id, placed(lesson), had)),
    ];
    // Who left a row that a lesson made again took over: they alone for that, since who stands on it still sees no change.
    const exchanged = (carried?.exchanged ?? []).flatMap(({ lessonId, teacherIds }) => {
      const master = byId.get(lessonId);
      return master ? [taughtChange(lessonId, { ...placed(master), teacherId: null, coTeacherId: null }, teacherIds)] : [];
    });
    await tellTeachers(tx, this.notifications, {
      schoolId,
      actorId,
      from: days?.from,
      changes: [
        ...changed.map(({ master }) => {
          const before = laidAt.get(master.id);
          const shown = placed(master.isParked && before ? before : master);
          return taughtChange(master.id, { ...shown, teacherId: master.teacherId, coTeacherId: master.coTeacherId }, [before?.teacherId ?? null, before?.coTeacherId ?? null, ...held(master.id)]);
        }),
        ...rest.map((lesson) => taughtChange(lesson.id, placed(lesson), held(lesson.id))),
        ...unheard,
        ...exchanged,
      ],
    });
    const restRosters = rest.length === 0 ? [] : await this.notifications.recipientsPerLesson(tx, rest.map(scopeOfLaid));
    // Each person is told once for the whole publication, so a guardian's notice names every one of their children it reaches, not only those of the lesson it names.
    const children = await this.notifications.childrenToName(tx, [...new Set([...changedRosters.flat(), ...restRosters.flat()])]);

    let at = 0;
    for (const { master, earlier } of changed) {
      const reached = changedRosters[at++] ?? [];
      const recipients = (earlier ? audienceRecipients(reached, changedRosters[at++] ?? []) : reached).filter((userId) => !told.has(userId));
      await this.tellOnce(tx, schoolId, told, recipients, master.subject.name, (master.isParked ? laidAt.get(master.id) : undefined) ?? master, children);
    }

    if (rest.length === 0) return;
    // A lesson that only went is not among the draft's: its subject's name is read once for all of them.
    const names = new Map(masters.map((master) => [master.subjectId, master.subject.name]));
    const unnamed = [...new Set(went.map((lesson) => lesson.subjectId).filter((id) => !names.has(id)))];
    if (unnamed.length > 0) {
      for (const subject of await tx.subject.findMany({ where: { id: { in: unnamed } }, select: { id: true, name: true } })) names.set(subject.id, subject.name);
    }
    for (const [index, lesson] of rest.entries()) {
      await this.tellOnce(tx, schoolId, told, (restRosters[index] ?? []).filter((userId) => !told.has(userId)), names.get(lesson.subjectId) ?? '', lesson, children);
    }
  }

  /** One SCHEDULE_CHANGED to those of `recipients` a publication has not told yet (`told` takes them): the lesson it names is the one that reached them. */
  private async tellOnce(
    tx: PrismaClient,
    schoolId: string,
    told: Set<string>,
    recipients: string[],
    subjectName: string,
    lesson: { dayOfWeek: number; startTime: Date; endTime: Date },
    children: NoticeChildren,
  ): Promise<void> {
    if (recipients.length === 0) return;
    for (const userId of recipients) told.add(userId);
    await this.notifications.notifyUsers(tx, {
      schoolId,
      userIds: recipients,
      type: 'SCHEDULE_CHANGED',
      children,
      meta: {
        subjectName,
        dayOfWeek: lesson.dayOfWeek,
        startTime: lesson.startTime.toISOString().slice(11, 16),
        endTime: lesson.endTime.toISOString().slice(11, 16),
      },
    });
  }

  /**
   * The old POST /calendar/publish: the same writes and the same answer as
   * before, plus a LEGACY_PUBLISH log row in the same transaction. Its gates
   * are asked only when the school has set one to REFUSE — a school that has
   * not set one is refused nothing it could do before, and pays nothing for
   * checks it would only be warned about.
   */
  async legacyPublish(dto: PublishScheduleDto, user: AuthenticatedUser): Promise<PublishResult> {
    const schoolId = requireSchoolId(user);
    const policy = await this.prisma.queryWithRls(user, (db) =>
      db.publicationSettings.findUnique({ where: { schoolId } }),
    );
    if (toSettings(policy).publishMode === 'DRAFT') {
      // The old route materialises the masters — in DRAFT, the draft. It has
      // no validity, no gate and no snapshot to keep a draft apart from what
      // is published, so a DRAFT school publishes through POST /publications.
      throw publishesThroughDraft();
    }
    const gated = refusesAnything(toSettings(policy));
    const external = gated ? await this.externalFindings(dto.academicYearId, schoolId, user) : [];

    type Attempt = { kind: 'published'; result: PublishResult } | { kind: 'refused'; gates: GateItem[]; context: PublishContext };
    const attempt = await settle<Attempt>(() =>
      this.prisma.withRls(
        user,
        async (tx): Promise<Attempt> => {
          // The first statement, as every grundschema writer's (publish-mode.ts). The mode read above was read before the lock: a switch committed while this waited for it stands.
          if ((await enterGrundschemaWrite(tx, schoolId)) === 'DRAFT') throw publishesThroughDraft();
          await claimYearPublication(tx, schoolId, dto.academicYearId);
          if (await yearHasRunningHandover(tx, dto.academicYearId)) throw teacherHandoverRunning();
          const year = await this.requireYear(tx, dto.academicYearId);
          const window = publishWindow(year, dto);
          let gates: GateItem[] = [];
          let asked: { context: PublishContext; findings: GateFinding[] } | undefined;
          if (gated) {
            const context = await this.contextOf(tx, schoolId, {
              academicYearId: dto.academicYearId,
              validFrom: window.fromDate,
              validTo: window.toDate,
            });
            asked = { context, findings: [...external, ...(await this.internalFindings(tx, user, context))] };
            gates = settleGates(asked.findings, context.policy);
            if (gateVerdict(gates).refused) throw new Rollback<Attempt>({ kind: 'refused', gates, context });
          }
          const result = await this.calendar.materialise(tx, schoolId, dto);
          // A bulk avbokning or an activity still in force takes what this
          // materialised into its days (S7), as POST /publications does.
          await reapplyActiveBatches(tx, schoolId, year.id, result.fromDate, result.toDate, year.timezone);
          // The checks that read what was just written: a lesson materialised onto the time of a parked one or a moved pass is refused with it, and nothing of this stays.
          if (asked) {
            const rows = await this.rowClashes(tx, user, asked.context);
            if (rows.some((finding) => finding.count > 0)) {
              gates = settleGates([...asked.findings, ...rows], asked.context.policy);
              if (gateVerdict(gates).refused) throw new Rollback<Attempt>({ kind: 'refused', gates, context: asked.context });
            }
          }
          await tx.timetablePublication.create({
            data: {
              schoolId,
              academicYearId: dto.academicYearId,
              kind: 'LEGACY_PUBLISH',
              outcome: 'PUBLISHED',
              publishMode: 'DIRECT',
              validFrom: new Date(`${result.fromDate}T00:00:00.000Z`),
              validTo: new Date(`${result.toDate}T00:00:00.000Z`),
              publishedByUserId: user.userId ?? null,
              created: result.created,
              cancelled: result.cancelled,
              skipped: result.skipped,
              gates: gates as unknown as Prisma.InputJsonValue,
            },
            select: { id: true },
          });
          // As POST /publications: the version of what was published, in the same transaction (E9).
          await this.versions.snapshotInTransaction(tx, dto.academicYearId, publicationVersionName(result.fromDate, result.toDate), user);
          this.flagExternalClashesAfterCommit(tx, user, schoolId);
          return { kind: 'published', result };
        },
        { timeoutMs: 120_000 },
      ),
    );
    if (attempt.kind === 'published') {
      // The version it left (g520 L-7): the administrators who have Versioner open read the list again.
      this.realtime.notifyMasterTimetableChanged(schoolId, { draft: true });
      return attempt.result;
    }
    const refusedRow = await this.logRefusal(
      user,
      schoolId,
      dto.academicYearId,
      'LEGACY_PUBLISH',
      attempt.context,
      attempt.gates,
    );
    throw refusedConflict(attempt.gates, refusedRow);
  }

  // ---------------------------------------------------------------------

  /**
   * Lokal (K3): a publication writes a term of lessons and asks no booking, so a lesson may land in a room
   * an association has on Tuesdays. Once the publication has committed, the expedition is told how many days
   * of external bookings now clash (external-clashes.ts). After the commit and in a transaction of its own:
   * a publication that is rolled back tells nobody, and a failure here is logged and never undoes one.
   */
  private flagExternalClashesAfterCommit(tx: PrismaClient, user: AuthenticatedUser, schoolId: string): void {
    this.prisma.onCommit(tx, async () => {
      try {
        await this.prisma.withRls(user, (db) => flagAfterPublication(db, this.notifications, schoolId));
      } catch (error) {
        this.logger.warn(`External bookings were not checked after a publication [school=${schoolId}]: ${error instanceof Error ? error.message : 'unknown'}`);
      }
    });
  }

  private async logRefusal(
    user: AuthenticatedUser,
    schoolId: string,
    academicYearId: string,
    kind: 'PUBLISH' | 'LEGACY_PUBLISH',
    context: PublishContext,
    gates: GateItem[],
  ): Promise<string> {
    const row = await this.prisma.withRls(user, (tx) =>
      tx.timetablePublication.create({
        data: {
          schoolId,
          academicYearId,
          kind,
          outcome: 'REFUSED',
          publishMode: context.mode,
          validFrom: new Date(`${context.validFrom}T00:00:00.000Z`),
          validTo: new Date(`${context.validTo}T00:00:00.000Z`),
          publishedByUserId: user.userId ?? null,
          gates: gates as unknown as Prisma.InputJsonValue,
        },
        select: { id: true },
      }),
    );
    this.logger.log(`Timetable publish refused by the school's gates [publication=${row.id}]`);
    return row.id;
  }

  private async requireYear(
    tx: PrismaClient,
    academicYearId: string,
  ): Promise<{ id: string; startDate: Date; endDate: Date; timezone: string; placements: number }> {
    const year = await tx.academicYear.findUnique({
      where: { id: academicYearId },
      select: { id: true, startDate: true, endDate: true, school: { select: { timezone: true } }, _count: { select: YEAR_PLACEMENT_COUNTS } },
    });
    if (!year) throw new NotFoundException({ message: 'Academic year not found.', code: ACADEMIC_YEAR_NOT_FOUND });
    const placements = (year._count?.teachingRequirements ?? 0) + (year._count?.teachingBlocks ?? 0);
    return { id: year.id, startDate: year.startDate, endDate: year.endDate, timezone: year.school.timezone, placements };
  }

  /** The window, the policy, the mode and the digest, read once per attempt. */
  private async contextOf(tx: PrismaClient, schoolId: string, dto: PublicationRangeDto): Promise<PublishContext> {
    const year = await this.requireYear(tx, dto.academicYearId);
    const settings = toSettings(await tx.publicationSettings.findUnique({ where: { schoolId } }));
    const today = asDay(todayInZone(year.timezone));
    let window: { fromDate: string; toDate: string };
    let pendingIds: string[] = [];
    if (settings.publishMode === 'DRAFT') {
      // The exclusive publication lock, before the masters are read: no
      // grundschema write lands between what this reads and what it writes
      // (publish-mode.ts). A DIRECT publish takes none.
      if ((await enterPublication(tx, schoolId)) !== 'DRAFT') throw modeSwitched();
      const draft = draftWindow({ start: asDay(year.startDate), end: asDay(year.endDate) }, today, dto);
      if ('error' in draft) {
        throw new BadRequestException({
          message:
            draft.error === 'PAST'
              ? `Ett utkast publiceras från i dag (${today}) eller senare; det som redan har hänt skrivs aldrig om.`
              : 'Giltighetsintervallet är tomt.',
          code: draft.error === 'PAST' ? PUBLISH_FROM_IN_PAST : PUBLISH_RANGE_EMPTY,
          params: { today },
        });
      }
      window = { fromDate: draft.validFrom, toDate: draft.validTo };
      pendingIds = (
        await tx.publicationPendingRemoval.findMany({
          where: { academicYearId: dto.academicYearId },
          select: { calendarLessonId: true },
          orderBy: { calendarLessonId: 'asc' },
        })
      ).map((row) => row.calendarLessonId);
    } else {
      // The shared side, which no other writer waits for: only the exclusive
      // holders do. A schemabrytande aktivitet settles after it commits by
      // trying for the exclusive lock for one short pass (schedule-activities
      // .service.ts, tryEnterPublication), and the pass has to be able to
      // tell that a DIRECT publish is still open beside the activity, or it
      // would not see the lessons that publish writes into the activity's days
      // and the activity would leave them standing. A publish that starts
      // after the pass sees the activity.
      if ((await enterGrundschemaWrite(tx, schoolId)) !== 'DIRECT') throw modeSwitched();
      window = publishWindow(year, { fromDate: dto.validFrom, toDate: dto.validTo });
    }
    const lessons = await readGateLessons(tx, dto.academicYearId);
    const publications = await tx.timetablePublication.findMany({
      where: { academicYearId: dto.academicYearId, outcome: 'PUBLISHED' },
      orderBy: [{ publishedAt: 'asc' }, { id: 'asc' }],
      select: { id: true, kind: true, publishedAt: true, validFrom: true, validTo: true },
    });
    const ranges: PublicationRange[] = publications
      .filter((row) => row.kind !== 'REFILL')
      .map((row) => ({ id: row.id, publishedAt: row.publishedAt, validFrom: asDay(row.validFrom), validTo: asDay(row.validTo) }));
    return {
      schoolId,
      year: { ...year, start: asDay(year.startDate), end: asDay(year.endDate) },
      mode: settings.publishMode,
      policy: settings,
      validFrom: window.fromDate,
      validTo: window.toDate,
      today,
      lessons,
      ranges,
      digest: digestOf(dto.academicYearId, window, lessons, ranges, pendingIds),
    };
  }

  /** Records the gates shown that name a teacher for a limit of their post, in a transaction of its own: a preview's is rolled back. */
  private async recordPostReads(user: AuthenticatedUser, gates: readonly GateItem[]): Promise<void> {
    const ids = postTeachersOf(gates);
    if (ids.length === 0) return;
    await this.prisma.withRls(user, (tx) => recordRead(tx as PrismaClient, 'EMPLOYMENT', ids, user.channel));
  }

  private windowDto(context: PublishContext): PublishScheduleDto {
    return { academicYearId: context.year.id, fromDate: context.validFrom, toDate: context.validTo };
  }

  /** The checks read inside the publish's own transaction. */
  private async internalFindings(
    tx: PrismaClient,
    user: AuthenticatedUser,
    context: PublishContext,
  ): Promise<GateFinding[]> {
    const weekly = weeklyClosedOfYear(tx, context.year.id);
    const findings: GateFinding[] = [
      // The förläggningar, read only for a year that has one (L2e): the clash check names the ones that meet a lesson Generera keeps.
      ...(await clashFindings(tx, user, context.year.id, context.lessons, weekly, context.year.placements > 0 ? (await readLunchYear(tx, { academicYearId: context.year.id, schoolId: context.schoolId })).placements : [])),
      await otherSchoolFinding(tx, context.schoolId, context.lessons, {
        from: context.validFrom,
        to: context.validTo,
        yearId: context.year.id,
        yearStart: context.year.start,
        yearEnd: context.year.end,
      }),
      ...lessonFindings(context.lessons),
      exemptionFinding(context.lessons),
      await unstaffedFinding(tx, context.year.id),
      // The weeks this publication covers only: a lesson that ran its other weeks before the range, or after it, gives no week of it too many.
      await extraLessonsFinding(tx, { id: context.year.id, startDate: parseDay(context.validFrom), endDate: parseDay(context.validTo) }, context.lessons),
      await sharedOverFinding(tx, { id: context.year.id, startDate: parseDay(context.validFrom), endDate: parseDay(context.validTo) }, context.lessons),
      await lunchFinding(tx, context.schoolId),
      await lunchBreakFinding(tx, user, context.year.id, context.schoolId, { from: context.validFrom, to: context.validTo }),
      ...(await dayRulesFindings(tx, user, context.year.id, context.schoolId, { from: context.validFrom, to: context.validTo })),
      ...(await weekRulesFindings(tx, context.year.id, context.lessons, { from: context.validFrom, to: context.validTo }, weekly)),
      await blockSplitFinding(tx, context.year.id, context.lessons),
      await emptyHalfFinding(tx, context.year.id, context.lessons),
      await deviationsFinding(tx, context.year.id),
    ];
    if (context.mode === 'DIRECT' && context.validFrom < context.today) {
      findings.push({
        code: 'PUB_FROM_IN_PAST',
        count: 1,
        params: { validFrom: context.validFrom, today: context.today },
        entries: [{ label: `${context.validFrom} – ${nextDay(context.today, -1)}`, from: context.validFrom, to: nextDay(context.today, -1) }],
      });
    }
    findings.push(...(await this.rangeFindings(tx, context)));
    return findings;
  }

  /**
   * What the calendar's rows hold that no check of the grundschema sees, asked after the writes: the rows of lessons parked by hand (PUB_PARKED_CLASHES, asked only of a year that has one) and the
   * passes moved for their day (PUB_MOVED_CLASHES, one statement every time: whether there are any is what it asks).
   */
  private async rowClashes(tx: PrismaClient, user: AuthenticatedUser, context: PublishContext): Promise<GateFinding[]> {
    const range = { schoolId: context.schoolId, academicYearId: context.year.id, from: context.validFrom, to: context.validTo, now: new Date() };
    const parked = context.lessons.some((lesson) => lesson.isParked) ? [await parkedClashFinding(tx, user, range)] : [];
    return [...parked, await movedClashFinding(tx, user, range)];
  }

  /** PUB_RANGE_OVERLAP and PUB_RANGE_GAP, from the publications already made. */
  private async rangeFindings(tx: PrismaClient, context: PublishContext): Promise<GateFinding[]> {
    const before = effectiveSegments(context.ranges);
    const overlaps = classifyOverlap(before, context.validFrom, context.validTo, context.today);
    const split = overlaps.some((overlap) => overlap.kind === 'SPLIT');
    const findings: GateFinding[] = [
      {
        code: 'PUB_RANGE_OVERLAP',
        count: overlaps.length,
        // DIRECT republishes are idempotent and overlap by nature; in DRAFT
        // only a range that leaves an older one valid on both sides warns.
        info: context.mode === 'DIRECT' || !split,
        entries: overlaps.map((overlap) => ({
          label: `${overlap.from} – ${overlap.to} (${overlap.kind})`,
          from: overlap.from,
          to: overlap.to,
        })),
      },
    ];

    // The school days the new range leaves uncovered next to a neighbour.
    const after = effectiveSegments([
      ...context.ranges,
      { id: '__new__', publishedAt: new Date(8.64e15), validFrom: context.validFrom, validTo: context.validTo },
    ]);
    const horizonFrom = context.today > context.year.start ? context.today : context.year.start;
    if (horizonFrom <= context.year.end) {
      const gaps = uncoveredRanges(after, horizonFrom, context.year.end).filter((gap) => {
        const touchesBefore = nextDay(gap.to) === context.validFrom && after.some((s) => s.to === nextDay(gap.from, -1));
        const touchesAfter = nextDay(gap.from, -1) === context.validTo && after.some((s) => s.from === nextDay(gap.to));
        return touchesBefore || touchesAfter;
      });
      if (gaps.length > 0) {
        const breaks = await tx.schoolBreak.findMany({
          where: { academicYearId: context.year.id, minGradeLevel: null, maxGradeLevel: null },
          select: { startDate: true, endDate: true },
        });
        const isSchoolDay = (date: string): boolean => {
          const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
          if (weekday === 0 || weekday === 6) return false;
          return !breaks.some((entry) => asDay(entry.startDate) <= date && date <= asDay(entry.endDate));
        };
        let days = 0;
        const entries = [];
        for (const gap of gaps) {
          let count = 0;
          for (let date = gap.from; date <= gap.to; date = nextDay(date)) if (isSchoolDay(date)) count++;
          if (count > 0) entries.push({ label: `${gap.from} – ${gap.to}: ${count} skoldagar`, from: gap.from, to: gap.to });
          days += count;
        }
        findings.push({ code: 'PUB_RANGE_GAP', count: days, entries, params: { days } });
      }
    }
    return findings;
  }

  /**
   * The checks that are another module's whole report, asked through its
   * public method so the gate reads what the admin's own page shows:
   *
   *   PUB_UNPLACED         timplan layer 2 (schemalagt mot planerat): lines
   *                        UNSCHEDULED or SHORT;
   *   PUB_TIMPLAN          timplan layer 1 (planerat mot timplan): its warnings;
   *   PUB_STAFFING_REFUSE  what the staffing policy's REFUSE modes would
   *                        refuse today: unqualified rows under a REFUSE
   *                        qualificationMode, teachers OVER target under a
   *                        REFUSE overAllocationMode. Asked only then.
   */
  private async externalFindings(
    academicYearId: string,
    schoolId: string,
    user: AuthenticatedUser,
  ): Promise<GateFinding[]> {
    const findings: GateFinding[] = [];
    // Both timplan layers are read to judge, and not recorded: the gate hands
    // out group lines and the verdicts' sentences, and a pupil verdict's
    // sentence ("En elev i 7A ...") names no pupil.
    const scheduled = await this.coverage.scheduled({ academicYearId }, user, { record: false });
    const short = scheduled.groups.flatMap((group) =>
      group.lines
        .filter((line) => line.status === 'UNSCHEDULED' || line.status === 'SHORT')
        .map((line) => ({ group, line })),
    );
    if (short.length > 0) {
      const names = await this.prisma.queryWithRls(user, (db) =>
        db.subject.findMany({ where: { id: { in: short.map((s) => s.line.subjectId) } }, select: { id: true, name: true } }),
      );
      const groups = await this.prisma.queryWithRls(user, (db) =>
        db.studentGroup.findMany({ where: { id: { in: short.map((s) => s.group.studentGroupId) } }, select: { id: true, name: true } }),
      );
      const subjectName = new Map(names.map((row) => [row.id, row.name]));
      const groupName = new Map(groups.map((row) => [row.id, row.name]));
      findings.push({
        code: 'PUB_UNPLACED',
        count: short.length,
        entries: short.map(({ group, line }) => ({
          label: `${subjectName.get(line.subjectId) ?? '?'} för ${groupName.get(group.studentGroupId) ?? '?'}: ${line.scheduledMinutesPerWeek} av ${line.plannedMinutesPerWeek} min/vecka`,
          requirementId: line.requirementIds[0],
        })),
      });
    }
    const planned = await this.coverage.planned({ academicYearId }, user, { record: false });
    const warnings = planned.verdicts.filter((verdict) => verdict.severity === 'warning');
    findings.push({
      code: 'PUB_TIMPLAN',
      count: warnings.length,
      entries: warnings.map((verdict) => ({ label: verdict.message })),
    });

    const policy = await this.prisma.withRls(user, (tx) => readCheckPolicy(tx as PrismaClient, schoolId, readsHr(user)));
    if (policy.qualificationMode === 'REFUSE' || policy.overAllocationMode === 'REFUSE') {
      // The whole load report is read to judge, and not recorded as such:
      // the check hands out only the teachers it stops on, and records those
      // (EMPLOYMENT, their posts' figures) with their names below.
      const report = await this.load.load(academicYearId, 'planned', user, { record: false, travel: false, scope: false });
      const unqualified = policy.qualificationMode === 'REFUSE' ? report.unqualifiedAssignments : [];
      const over = policy.overAllocationMode === 'REFUSE' ? report.teachers.filter((row) => row.status === 'OVER') : [];
      const ids = [...new Set([...unqualified.map((row) => row.userId), ...over.map((row) => row.userId)])];
      const people = ids.length
        ? await this.prisma.withRls(user, async (tx) => {
            const named = await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } });
            await recordRead(tx, 'EMPLOYMENT', ids, user.channel);
            return named;
          })
        : [];
      const nameOf = new Map(people.map((row) => [row.id, `${row.firstName} ${row.lastName}`]));
      findings.push({
        code: 'PUB_STAFFING_REFUSE',
        count: unqualified.length + over.length,
        entries: [
          ...unqualified.map((row) => ({
            label: `${nameOf.get(row.userId) ?? '?'} saknar behörighet: ${row.subjectName} för ${row.groupName}`,
            teacherId: row.userId,
            requirementId: row.requirementId,
          })),
          ...over.map((row) => {
            // A post that changes during the year is OVER by its worst
            // stretch: the sentence names that one, not the year's average.
            const stretch = worstOverStretch(row.periods ?? []);
            const name = nameOf.get(row.userId) ?? '?';
            return {
              label: stretch
                ? `${name} över mål ${stretch.from}–${stretch.to}: ${stretch.countedMinutesPerWeek} av ${stretch.targetMinutesPerWeek ?? '?'} min/vecka`
                : `${name} över mål: ${row.countedMinutesPerWeek} av ${row.targetMinutesPerWeek ?? '?'} min/vecka`,
              teacherId: row.userId,
            };
          }),
        ],
      });
    }
    return findings;
  }
}

/**
 * The stretch a post that changes during the year is most over in: the
 * lowest saldo among the stretches judged OVER — a stretch with no taught
 * week is judged by nothing. Null for a post the same all year.
 */
function worstOverStretch(periods: readonly PeriodLoad[]): PeriodLoad | null {
  let worst: PeriodLoad | null = null;
  for (const period of periods) {
    if (period.effectiveFrom === null || period.teachingWeeks === 0 || period.status !== 'OVER') continue;
    if (worst === null || (period.balanceMinutesPerWeek ?? 0) < (worst.balanceMinutesPerWeek ?? 0)) worst = period;
  }
  return worst;
}

/** What one attempt reads before it judges or writes. */
export interface PublishContext {
  schoolId: string;
  year: { id: string; startDate: Date; endDate: Date; timezone: string; start: string; end: string; placements: number };
  mode: PublishModeName;
  policy: GatePolicy;
  validFrom: string;
  validTo: string;
  today: string;
  lessons: GateLesson[];
  ranges: PublicationRange[];
  digest: string;
}

function toSettings(
  row: (GatePolicy & Partial<PublicViewerSettings> & { publishMode: PublishModeName }) | null,
): PublicationSettingsResponse {
  const policy = { ...DEFAULT_GATE_POLICY };
  if (row) for (const key of GATE_POLICY_KEYS) policy[key] = row[key];
  const viewer = { ...DEFAULT_VIEWER_SETTINGS };
  if (row) for (const key of VIEWER_KEYS) if (row[key] !== undefined) (viewer as Record<string, unknown>)[key] = row[key];
  return { publishMode: row?.publishMode ?? 'DIRECT', ...policy, ...viewer, stored: row != null };
}

/** Which log rows decide validity: every PUBLISHED one but a refill of an older one. */
function countsForValidity(row: PublicationRow): boolean {
  return row.outcome === 'PUBLISHED' && row.kind !== 'REFILL';
}

function refusedConflict(gates: GateItem[], publicationId: string): ConflictException {
  return new ConflictException({
    message:
      'Skolans publiceringsregler stoppar publiceringen. Förhandsgranska för att se vilka kontroller som stoppar den.',
    code: PUBLISH_GATES_REFUSED,
    params: {
      refused: gates.filter((gate) => gate.severity === 'REFUSE').map((gate) => gate.code).join(','),
      publicationId,
    },
  });
}

/**
 * What a preview promised: the year, the window, every lesson as the gates
 * read it, and the publications already made. A publish whose digest differs
 * would publish something the admin did not preview.
 */
function digestOf(
  academicYearId: string,
  window: { fromDate: string; toDate: string },
  lessons: readonly GateLesson[],
  ranges: readonly PublicationRange[],
  pendingIds: readonly string[] = [],
): string {
  const hash = createHash('sha256');
  hash.update(JSON.stringify([academicYearId, window.fromDate, window.toDate]));
  for (const lesson of lessons) {
    hash.update(
      JSON.stringify([
        lesson.id,
        lesson.subjectId,
        lesson.studentGroupId,
        lesson.teacherId,
        lesson.coTeacherId,
        lesson.roomId,
        lesson.dayOfWeek,
        lesson.startTime,
        lesson.endTime,
        lesson.recurrence,
        lesson.startDate,
        lesson.endDate,
        lesson.isParked,
        lesson.extraGroupIds,
        lesson.studentIds,
        // What the publication takes of a lesson on the tray's calendar (tray-rows.ts): a preview made before it was noted is not the publication's.
        ...(lesson.trayRows ? [lesson.trayRows] : []),
      ]),
    );
  }
  hash.update(JSON.stringify(ranges.map((range) => range.id)));
  if (pendingIds.length > 0) hash.update(JSON.stringify(pendingIds));
  return hash.digest('hex');
}
