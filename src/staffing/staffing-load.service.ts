import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { Role } from '../auth/enums/role.enum';
import { recordRead } from '../access-log/access-log';
import { PrismaService } from '../database/prisma.service';
import { requireSchoolId, requireUserId } from '../common/utils/request-context';
import { readLoadInput, type LoadRead } from './load-input';
import { buildScopeReport, hideScopeHr, type ScopeReport } from './assignment-scope';
import { readScopeVersions, withScopeAssessments } from './assignment-scope-reader';
import {
  buildTeacherLoadReport,
  everyRequirement,
  type LoadInput,
  type TeacherLoadReport,
  type UnstaffedRequirement,
} from './teacher-load';
import type { YearBounds } from './teaching-weeks';
import { toScheduledRequirements, type ScheduledMaster } from './scheduled-load';
import { buildReconciliation, type StaffingReconciliation } from './staffing-reconciliation';
import { readPublishedSpans, staffingCreditStatement, type StaffingCreditRow } from '../timplan/timplan-delivered.sql';
import { readGrundschema } from '../publication/published-grundschema';
import { publishBreaksOf, readPublishClosures } from '../timplan/publish-context';
import { todayInZone } from '../common/utils/time';
import { addDays } from '../common/year-rollover';
import type { StaffingDeliveredQueryDto } from './dto/staffing-delivered.dto';
import { suggestTeachers, type TeacherSuggestions } from './suggest-teachers';
import { readLastYearTeachersOf } from './last-year-teachers';
import { readActiveStaff } from './staff-candidates';
import { hideHr, mayReadHrOf, readsHr } from './hr-visibility';
import { hasTravel, readSiteMap } from '../common/site-travel';
import { travelLoad, type TeacherTravel } from './travel-load';
import type { TeacherSupervision } from '../supervision/supervision-load';
import { ACADEMIC_YEAR_NOT_FOUND, DATE_RANGE_ORDER, LOAD_HORIZON_UNKNOWN, LOAD_PERIOD_OUTSIDE_YEAR } from '../common/problems';
import { SHARE_MINUTES_NO_SUCH_SHARE } from '../common/kept-sentences';

/**
 * The horizons the weekly report can be asked for: the timplansposter
 * (planned) or the grundschema (scheduled, Fas 3). Delivered time is a range,
 * not a week, and has its own route (GET /staffing/delivered).
 */
export const LOAD_HORIZONS = ['planned', 'scheduled'] as const;
export type LoadHorizon = (typeof LOAD_HORIZONS)[number];

export interface TeacherLoadReportResponse extends TeacherLoadReport {
  /**
   * True when tjänst % and nedsättning were left out for an administrator
   * without HR-läs (hr-visibility.ts): each post's two percentages are null.
   */
  hrHidden?: true;
  academicYearId: string;
  horizon: LoadHorizon;
  year: YearBounds;
  /**
   * False under horizon=scheduled: the unstaffed, unqualified and bottleneck
   * lists are about timplansposter and belong to the planned horizon, so they
   * are empty there rather than computed over lessons.
   */
  listsComputed: boolean;
  /**
   * Restid, arbetstid beside the undervisning (Skolområden och restid,
   * travel-load.ts): each teacher's walks between sites in the grundschema,
   * whatever the horizon, for the teachers who walk at all. Null at a school
   * with no travel figure — one site, or none — which reads the report it
   * always did. Never part of the counted minutes, the saldo or the status.
   */
  travel: { teachers: TeacherTravel[] } | null;
  /**
   * Rastvakt (Rastvaktsschema, supervision-load.ts): each teacher's passes in
   * the year's rastvaktsschema, their counted part, toppvecka and annual
   * hours, and the ram their RASTVAKT uppdrag set, for the teachers with a
   * pass. Unlike restid it IS in the counted figures: the passes are uppdrag
   * in the report (dutyMinutesPerWeek, and against the target where the
   * area counts as teaching), and this block is their own line beside them.
   * Null when the year has no pass, whatever the horizon.
   */
  supervision: { teachers: TeacherSupervision[] } | null;
  /**
   * Undervisningsuppdragets omfattning (assignment-scope.ts, SFS 2026:1487): each teacher's teaching hours over the
   * läsår against the ordinance's span for their stage, the planning floor, and a verdict. Judged on the rows the
   * horizon charges. NOT the counted minutes, the saldo or the status, which are the school's riktmärke and stay what
   * they were; this is the law's own measure, in clock hours, unweighted. Null for a caller that never reads it
   * (the publication check).
   */
  scope: ScopeReport | null;
}

/** GET /staffing/delivered's answer. */
export interface StaffingReconciliationResponse extends StaffingReconciliation {
  academicYearId: string;
  year: YearBounds;
  /** The instant "held" is measured at, and the school's day it falls on. */
  asOf: string;
  asOfDate: string;
}

const asDay = (value: Date): string => value.toISOString().slice(0, 10);
const asDayOrNull = (value: Date | null): string | null => (value === null ? null : asDay(value));
/** A @db.Time back out as the wall clock it is, "HH:MM". */
const asClock = (value: Date): string => value.toISOString().slice(11, 16);

/**
 * Reads the rows the report is computed from, in ONE RLS transaction, and hands
 * them to the arithmetic in teacher-load.ts.
 *
 * One transaction so the figures agree with each other: a requirement read
 * before an admin's PATCH and an employment read after it would make a row
 * whose minutes and target come from two different moments. The reads are
 * plain — nothing is written, so no lock is needed.
 *
 * A TEACHER gets their own row. RLS already hands them only their own
 * employment, and the requirements and qualifications they may read are the
 * school's, so the arithmetic runs on the whole school and the response is cut
 * down afterwards: a teacher's share of Ma is a fact about their own rows, but
 * the list of unstaffed requirements is the admin's to act on, and the
 * unqualified list is filtered to the one person it is about.
 */
@Injectable()
export class StaffingLoadService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * `record: false` is for a caller that reads the report to judge something
   * and hands out only part of it (the publication check, which names the
   * teachers it stops on and records those itself). Every route that returns
   * the report records it. `travel: false` leaves the restid out (null) for a
   * caller that never reads it, the same check: it is a walk through the
   * whole grundschema, and the check judges the counted minutes alone. `scope: false` leaves the ordinance's
   * omfattning out (null), for the same caller: one read of the reference tables it never uses.
   */
  async load(
    academicYearId: string,
    horizon: string | undefined,
    user: AuthenticatedUser,
    options: { record?: boolean; travel?: boolean; scope?: boolean } = {},
  ): Promise<TeacherLoadReportResponse> {
    requireSchoolId(user);
    const chosen = horizon ?? 'planned';
    if (!(LOAD_HORIZONS as readonly string[]).includes(chosen)) {
      throw new BadRequestException(
        { message: `Horisonten "${chosen}" finns inte — välj "planned" (timplansposterna) eller "scheduled" (grundschemat). Genomförd tid över en period läses från /staffing/delivered.`, code: LOAD_HORIZON_UNKNOWN, params: { value: chosen } },
      );
    }

    const scheduled = chosen === 'scheduled';
    const { year, report, travel, supervision, scope } = await this.prisma.withRls(user, async (tx) => {
      const read = scheduled
        ? await this.readScheduledInput(tx, academicYearId, user)
        : await this.readInput(tx, academicYearId, user);
      const built = buildTeacherLoadReport(read.input);
      // Each teacher's post, percentages and target: EMPLOYMENT in the
      // läslogg, in the read's transaction. Only what the response carries:
      // a teacher is answered their own row alone (below), which is theirs.
      if (user.role === Role.SCHOOL_ADMIN && options.record !== false) {
        await recordRead(tx, 'EMPLOYMENT', built.teachers.map((row) => row.userId), user.channel);
      }
      const walks = options.travel === false ? null : await this.readTravel(tx, academicYearId, user, read.year, read.input.closures);
      // The report's teachers alone: a person put on a lesson by hand with no
      // post, row or uppdrag has no row to stand beside.
      const reported = new Set(built.teachers.map((row) => row.userId));
      const travel = walks && { teachers: walks.teachers.filter((row) => reported.has(row.userId)) };
      // Every teacher with a pass has a row: the passes are their uppdrag.
      const supervision = read.supervision && { teachers: read.supervision.filter((row) => reported.has(row.userId)) };
      // The ordinance's omfattning over the same rows, in the same transaction, so that its hours and the report's minutes
      // are about one moment.
      // With the rektor's own levels and exceptions, read only for a year the ordinance reaches (withScopeAssessments).
      let scope: ScopeReport | null = null;
      if (options.scope !== false) {
        const versions = await readScopeVersions(tx, read.year.startDate);
        scope = buildScopeReport(await withScopeAssessments(tx, read.input, versions, academicYearId), built, versions);
      }
      return { year: read.year, report: built, travel, supervision, scope };
    });

    const response: TeacherLoadReportResponse = {
      academicYearId,
      horizon: chosen as LoadHorizon,
      year,
      ...report,
      listsComputed: !scheduled,
      travel,
      supervision,
      scope,
      ...(scheduled
        ? { unstaffedRequirements: [], unqualifiedAssignments: [], subjectBottlenecks: [], bottlenecksComputed: false }
        : {}),
    };
    if (user.role === Role.SCHOOL_ADMIN) {
      if (readsHr(user)) return response;
      // Tjänst % and nedsättning, and every figure read off them that would
      // give them back (a subject's share of the tjänst, the year's
      // reglerad tid, årsarbetstid and semestervecka), for rektor, full and
      // HR-läs only; so too the post's stretches, which say when and how it
      // changes. The target in minutes stays: it is what tjänstefördelning is
      // done against.
      // A person's own row is their own (mayReadHrOf): an administrator who teaches and has no HR-läs reads their
      // own tjänst whole and nobody else's. `hrHidden` stays true, for the rows that are.
      return {
        ...response,
        hrHidden: true,
        // The span times the post, and the working time less the teaching, give the percentage back: the verdict stays.
        scope: scope && {
          ...scope,
          teachers: scope.teachers.map((row) => (mayReadHrOf(user, row.userId) ? row : hideScopeHr(row))),
        },
        teachers: response.teachers.map((row) => mayReadHrOf(user, row.userId) ? row : ({
          ...row,
          employment: row.employment ? (hideHr(row.employment) as unknown as typeof row.employment) : null,
          subjects: row.subjects.map((subject) => ({ ...subject, percentOfEmployment: null })),
          periods: [],
          annual: {
            ...row.annual,
            regulatedHoursPerYear: null,
            annualHours: null,
            unregulatedHoursPerYear: null,
            semesterHoursPerWeek: null,
            percentOfRegulated: null,
          },
        })),
      };
    }

    const own = requireUserId(user);
    return {
      ...response,
      teachers: report.teachers.filter((row) => row.userId === own),
      travel: travel && { teachers: travel.teachers.filter((row) => row.userId === own) },
      supervision: supervision && { teachers: supervision.teachers.filter((row) => row.userId === own) },
      scope: scope && {
        ...scope,
        teachers: scope.teachers.filter((row) => row.userId === own),
        // An interpretation with a `cause` explains a ROW (assignment-scope.ts, UNREGULATED_HOURS): the report carries it when SOME
        // teacher has that row, and a teacher is answered their own row alone, so whether a colleague has it is not hers to learn.
        interpretations: scope.interpretations.filter(
          (one) => one.cause === undefined || scope.teachers.some((row) => row.userId === own && row.overOnlyWithUnregulated === true),
        ),
      },
      unstaffedRequirements: [],
      unqualifiedAssignments: report.unqualifiedAssignments.filter(
        (row) => row.userId === own,
      ),
      // Capacity per subject is a sum over colleagues' targets — and RLS has
      // handed this caller no colleague's post, so the figure would be wrong
      // as well as not theirs.
      subjectBottlenecks: [],
      bottlenecksComputed: false,
      totals: { teacherMinutesPerWeek: 0, lessonMinutesPerWeek: 0, dutyMinutesPerWeek: 0 },
    };
  }

  /**
   * Planerat, schemalagt och genomfört per lärare över [from, to]: the
   * reconciliation of src/staffing/staffing-reconciliation.ts, read in ONE
   * RLS transaction —
   *
   *   1. the year's master lessons (their groups are the spans' groups);
   *   2. readLoadInput, asked for those groups too: the timplansposter, the
   *      posts, the lov, the policy and the load weights — the planned load's
   *      own reader, so the planned column IS the report's arithmetic. It
   *      reaches the year's roster basis (projected-rosters.ts), so on a
   *      rolled year not yet activated this answers R6's 409 as /load does;
   *   3. the school's timezone: "held" is measured now, the range's default
   *      end is the school's today;
   *   4. the dated class and årskurs closures publish skips by
   *      (src/timplan/publish-context.ts, P3's reader);
   *   5. the published range and days (P3's statement C);
   *   6. statement E (src/timplan/timplan-delivered.sql.ts) over P3's one
   *      definition of held.
   *
   * SCHOOL_ADMIN gets every teacher, the bortfall per group and the totals. A
   * TEACHER gets their own row: statement E is asked for their id alone, and
   * the group losses and totals stay empty — the reconciliation never
   * computes a colleague's figure for them. Ids only; the web names people.
   */
  async delivered(
    query: StaffingDeliveredQueryDto,
    user: AuthenticatedUser,
  ): Promise<StaffingReconciliationResponse> {
    const schoolId = requireSchoolId(user);
    const own = user.role === Role.SCHOOL_ADMIN ? null : requireUserId(user);
    const now = new Date();
    if (query.from !== undefined && query.to !== undefined && query.from > query.to) {
      throw new BadRequestException({ message: 'from: periodens början ligger efter dess slut.', code: DATE_RANGE_ORDER });
    }
    return this.prisma.withRls(user, async (tx) => {
      // A teacher in a DRAFT school reads the published grundschema, and the
      // calendar on its published key (published-grundschema.ts).
      const { rows: masters, source } = await readGrundschema(tx, { role: user.role, schoolId }, query.academicYearId, () =>
        readMasters(tx, query.academicYearId),
      );
      const key = source.kind === 'PUBLISHED' ? { publicationId: source.publicationId } : null;
      const read = await readLoadInput(tx, user, query.academicYearId, schoolId, {
        alsoGroupIds: masterGroupIds(masters),
      });
      if (!read) throw new NotFoundException({ message: 'Academic year not found.', code: ACADEMIC_YEAR_NOT_FOUND });
      const school = await tx.academicYear.findUnique({
        where: { id: query.academicYearId },
        select: { school: { select: { timezone: true } } },
      });
      const timezone = school?.school?.timezone ?? 'Europe/Stockholm';
      const asOfDate = asDay(todayInZone(timezone, now));
      const { year } = read;

      // The range: the asked days, or the year's start to the school's
      // YESTERDAY, clamped into the year. Yesterday, not today: planned
      // counts today in full while today's lessons are held only as they
      // end, so a default through today would show every teacher behind by
      // the rest of the day on every load. A year that begins today (or
      // later) has no yesterday in it and keeps today.
      const askedFrom = query.from ?? year.startDate;
      const yesterday = addDays(asOfDate, -1);
      const lastClosed = yesterday >= year.startDate ? yesterday : asOfDate;
      const askedTo = query.to ?? (lastClosed < year.endDate ? lastClosed : year.endDate);
      if (askedTo < year.startDate || askedFrom > year.endDate) {
        throw new BadRequestException(
          { message: `from/to: perioden ligger helt utanför läsåret (${year.startDate} – ${year.endDate}).`, code: LOAD_PERIOD_OUTSIDE_YEAR, params: { start: year.startDate, end: year.endDate } },
        );
      }
      const from = askedFrom < year.startDate ? year.startDate : askedFrom;
      const to = askedTo > year.endDate ? year.endDate : askedTo;
      if (from > to) {
        // The defaults themselves cross: a year that has not begun yet.
        throw new BadRequestException({ message: 'from: periodens början ligger efter dess slut.', code: DATE_RANGE_ORDER });
      }
      const clamped = (query.from !== undefined && from !== query.from) || (query.to !== undefined && to !== query.to);

      const window = { schoolId, academicYearId: query.academicYearId, yearStart: year.startDate, yearEnd: year.endDate, asOf: now };
      const closures = await readPublishClosures(tx, window);
      const spans = await readPublishedSpans(tx, window, key);
      const credits =
        spans.published === null
          ? []
          : await tx.$queryRaw<StaffingCreditRow[]>(staffingCreditStatement(window, { from, to }, own, key));
      const groups = await tx.studentGroup.findMany({
        where: { academicYearId: query.academicYearId },
        select: { id: true, gradeLevel: true, kind: true },
      });

      const reconciliation = buildReconciliation({
        year,
        from,
        to,
        clamped,
        asOfDate,
        loadModel: read.loadModel,
        published: spans.published,
        publishedDays: spans.publishedDays,
        requirements: everyRequirement(read.input),
        employmentUserIds: read.input.employments.map((row) => row.userId),
        groups: groups.map((g) => ({ id: g.id, gradeLevel: g.gradeLevel, kind: String(g.kind) })),
        closures: read.input.closures,
        masters: masters.map((m) => toScheduledMaster(m, read)),
        publish: { breaks: publishBreaksOf(read.input.closures), closures, timezone },
        credits,
        weightOf: read.weightOf,
        own,
      });
      // Each teacher's planned, scheduled and delivered hours: EMPLOYMENT in
      // the läslogg (a teacher's own row is their own).
      await recordRead(tx, 'EMPLOYMENT', reconciliation.teachers.map((row) => row.userId), user.channel);
      return {
        academicYearId: query.academicYearId,
        year,
        asOf: now.toISOString(),
        asOfDate,
        ...reconciliation,
      };
    });
  }

  /**
   * Analys och planering (src/analysis): the planned and the scheduled report
   * from ONE read of the rows, in the caller's transaction, so that a teacher's
   * undervisning according to the tjänstefördelning and according to the
   * grundschema are two builds of the same arithmetic over the same moment.
   * The scheduled report is built as readScheduledInput builds it (one
   * requirement-shaped row per non-parked master lesson, no behörigheter) from
   * the planned read, which was asked about the master lessons' groups too;
   * it is null when no lesson is laid. Nothing is hidden or recorded here:
   * who may see tjänst % and which reads the läslogg gets are the caller's.
   */
  async readReports(
    tx: PrismaClient,
    user: AuthenticatedUser,
    academicYearId: string,
    options: { scheduled?: boolean } = {},
  ): Promise<{ read: LoadRead; planned: TeacherLoadReport; scheduled: TeacherLoadReport | null }> {
    const schoolId = requireSchoolId(user);
    // The cost basis wants the planned report alone: no master lesson is read for it.
    const { rows: masters } =
      options.scheduled === false
        ? { rows: [] as MasterRow[] }
        : await readGrundschema(tx, { role: user.role, schoolId }, academicYearId, () => readMasters(tx, academicYearId));
    const read = await readLoadInput(tx, user, academicYearId, schoolId, { alsoGroupIds: masterGroupIds(masters) });
    if (!read) throw new NotFoundException({ message: 'Academic year not found.', code: ACADEMIC_YEAR_NOT_FOUND });
    const planned = buildTeacherLoadReport(read.input);
    const laid = masters.filter((master) => !master.isParked);
    const scheduled =
      laid.length === 0
        ? null
        : buildTeacherLoadReport({
            ...read.input,
            // The lessons are the rows: what a handed-over post was before is in their own teachers and dates.
            pastRequirements: undefined,
            requirements: toScheduledRequirements(
              masters.map((m) => toScheduledMaster(m, read)),
              everyRequirement(read.input),
              (groupIds) => read.spanOf(groupIds),
              read.loadModel === 'FACTOR' ? read.weightOf : null,
            ),
            qualifications: [],
          });
    return { read, planned, scheduled };
  }

  /** The year's requirements with no lead teacher, with their minutes and span. */
  async unstaffed(
    academicYearId: string,
    user: AuthenticatedUser,
  ): Promise<UnstaffedRequirement[]> {
    requireSchoolId(user);
    const { input } = await this.prisma.withRls(user, (tx) =>
      this.readInput(tx, academicYearId, user),
    );
    return buildTeacherLoadReport(input).unstaffedRequirements;
  }

  /**
   * Who should take one timplanspost, ranked (suggest-teachers.ts), from the
   * same rows the report reads and in the same single transaction — so a
   * candidate's remainingMinutesPerWeek is the matrix's saldo for them minus
   * this row's charge: room left AFTER taking it, which the web words as
   * "kvar efter raden" to keep it apart from the dialog's "kvar" (today's).
   *
   * Candidates are the school's ACTIVE teachers and the administrators who
   * teach (Users.teaches): a teaching rektor is assigned rows here once
   * marked. An administrator without the mark is staff but no candidate
   * (staff-candidates.ts), so she is not ranked. The requirement is read
   * first and answers 404 when RLS hides it, as every other route names a
   * foreign id.
   *
   * CONTINUITY. When the row's group has a predecessor (StudentGroup
   * .predecessorId, set by the year rollover), one more plain read names who
   * taught the subject for it (last-year-teachers.ts, the fold the staffing
   * proposal reads too). The read runs after the others, on its own, and only
   * then — a school that never rolls makes the same statements as before and
   * gets the same ranking.
   */
  async suggestTeachers(
    requirementId: string,
    user: AuthenticatedUser,
    /** Delade lektioner: rank for the row's teacherless share of this length, not its lead. */
    shareMinutes: number | null = null,
  ): Promise<TeacherSuggestions> {
    requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const requirement = await tx.teachingRequirement.findUnique({
        where: { id: requirementId },
        select: {
          academicYearId: true,
          subjectId: true,
          studentGroup: { select: { predecessorId: true } },
        },
      });
      if (!requirement) {
        throw new NotFoundException('The requested record does not exist.');
      }
      const [{ input: yearInput }, staff] = await Promise.all([
        this.readInput(tx, requirement.academicYearId, user),
        readActiveStaff(tx, requirement.academicYearId),
      ]);
      const predecessorId = requirement.studentGroup.predecessorId;
      const lastYear = predecessorId
        ? await readLastYearTeachersOf(tx, predecessorId, requirement.subjectId)
        : null;
      // A share is asked for by its length, and only one nobody teaches can
      // be given a teacher from the unstaffed panel.
      if (
        shareMinutes !== null &&
        !yearInput.requirements
          .find((row) => row.id === requirementId)
          ?.shares?.some((share) => share.teacherId === null && share.minutes === shareMinutes)
      ) {
        throw new BadRequestException({ message: 'shareMinutes: posten har ingen andel utan lärare med den längden.', code: SHARE_MINUTES_NO_SUCH_SHARE });
      }
      // Without HR-läs a changing post's room is the year's, as the report
      // states it (suggest-teachers.ts showsPeriods).
      const answer = suggestTeachers(
        yearInput,
        requirementId,
        staff.candidateIds,
        lastYear,
        readsHr(user),
        shareMinutes === null ? null : { minutes: shareMinutes },
      );
      // A candidate's room is their target less their load: their tjänst, as
      // the load report hands it out, so recorded as the report is
      // (EMPLOYMENT), in this transaction. A candidate without a post has no
      // room and nothing of a tjänst to read.
      await recordRead(
        tx,
        'EMPLOYMENT',
        answer.candidates.filter((candidate) => candidate.remainingMinutesPerWeek !== null).map((candidate) => candidate.userId),
        user.channel,
      );
      return answer;
    });
  }

  /**
   * The restid of travel-load.ts, from the reader's grundschema: the draft
   * for an administrator, the published one for a teacher
   * (published-grundschema.ts). One question and nothing more at a school
   * with no travel figure.
   */
  private async readTravel(
    tx: PrismaClient,
    academicYearId: string,
    user: AuthenticatedUser,
    year: YearBounds,
    closures: LoadInput['closures'],
  ): Promise<{ teachers: TeacherTravel[] } | null> {
    const schoolId = requireSchoolId(user);
    const map = await readSiteMap(tx, schoolId);
    if (!hasTravel(map)) return null;
    const { rows } = await readGrundschema(tx, { role: user.role, schoolId }, academicYearId, () =>
      tx.masterLesson.findMany({
        where: { academicYearId, isParked: false },
        select: {
          id: true,
          teacherId: true,
          coTeacherId: true,
          roomId: true,
          dayOfWeek: true,
          startTime: true,
          endTime: true,
          recurrence: true,
          startDate: true,
          endDate: true,
          isParked: true,
          studentGroupId: true,
        },
        orderBy: { id: 'asc' },
      }),
    );
    // The classes' årskurser, for a lov that closes some grades (one statement).
    const grades = new Map(
      (
        await tx.studentGroup.findMany({
          where: { id: { in: [...new Set(rows.map((row) => row.studentGroupId))] } },
          select: { id: true, gradeLevel: true },
        })
      ).map((group) => [group.id, group.gradeLevel]),
    );
    const minutes = (value: Date) => value.getUTCHours() * 60 + value.getUTCMinutes();
    const masters = rows
      .filter((row) => !row.isParked)
      .map((row) => ({
        id: row.id,
        teacherIds: [row.teacherId, row.coTeacherId].filter((id): id is string => id !== null),
        dayOfWeek: row.dayOfWeek,
        start: minutes(row.startTime),
        end: minutes(row.endTime),
        roomId: row.roomId,
        recurrence: row.recurrence,
        startDate: asDayOrNull(row.startDate),
        endDate: asDayOrNull(row.endDate),
        gradeLevel: grades.get(row.studentGroupId) ?? null,
      }));
    return { teachers: travelLoad(map, masters, year, closures) };
  }

  private async readInput(
    tx: PrismaClient,
    academicYearId: string,
    user: AuthenticatedUser,
  ): Promise<{ year: YearBounds; input: LoadInput; supervision: LoadRead['supervision'] }> {
    const read = await readLoadInput(tx, user, academicYearId, requireSchoolId(user));
    if (!read) {
      throw new NotFoundException({ message: 'Academic year not found.', code: ACADEMIC_YEAR_NOT_FOUND });
    }
    return { year: read.year, input: read.input, supervision: read.supervision };
  }

  /**
   * The SCHEDULED horizon's input: the planned input with its requirements
   * replaced by one row per non-parked master lesson
   * (src/staffing/scheduled-load.ts), and no behörigheter — the
   * requirement-shaped lists are the planned horizon's, and asking them of
   * lessons would flag a lesson twice for a row. requirementCount counts
   * lessons here. One statement more than planned: the master lessons, read
   * first so their groups' spans are derived with the rest.
   */
  private async readScheduledInput(
    tx: PrismaClient,
    academicYearId: string,
    user: AuthenticatedUser,
  ): Promise<{ year: YearBounds; input: LoadInput; supervision: LoadRead['supervision'] }> {
    const { rows: masters } = await readGrundschema(tx, { role: user.role, schoolId: requireSchoolId(user) }, academicYearId, () =>
      readMasters(tx, academicYearId),
    );
    const read = await readLoadInput(tx, user, academicYearId, requireSchoolId(user), {
      alsoGroupIds: masterGroupIds(masters),
    });
    if (!read) {
      throw new NotFoundException({ message: 'Academic year not found.', code: ACADEMIC_YEAR_NOT_FOUND });
    }
    return {
      year: read.year,
      input: {
        ...read.input,
        // The lessons are the rows: what a handed-over post was before is in their own teachers and dates.
        pastRequirements: undefined,
        requirements: toScheduledRequirements(
          masters.map((m) => toScheduledMaster(m, read)),
          everyRequirement(read.input),
          (groupIds) => read.spanOf(groupIds),
          read.loadModel === 'FACTOR' ? read.weightOf : null,
        ),
        qualifications: [],
      },
      supervision: read.supervision,
    };
  }
}

type MasterRow = Awaited<ReturnType<typeof readMasters>>[number];

/** The year's master lessons, parked ones included (the walk skips them), in id order. */
function readMasters(tx: PrismaClient, academicYearId: string) {
  return tx.masterLesson.findMany({
    where: { academicYearId },
    select: {
      id: true,
      subjectId: true,
      studentGroupId: true,
      teacherId: true,
      coTeacherId: true,
      dayOfWeek: true,
      startTime: true,
      endTime: true,
      recurrence: true,
      startDate: true,
      endDate: true,
      isParked: true,
      subject: { select: { name: true } },
      studentGroup: { select: { name: true } },
      extraGroups: { select: { studentGroupId: true } },
    },
    orderBy: { id: 'asc' },
  });
}

function masterGroupIds(masters: readonly MasterRow[]): string[] {
  return [...new Set(masters.flatMap((m) => [m.studentGroupId, ...m.extraGroups.map((g) => g.studentGroupId)]))];
}

function toScheduledMaster(m: MasterRow, read: LoadRead): ScheduledMaster {
  return {
    id: m.id,
    subjectId: m.subjectId,
    subjectName: m.subject.name,
    studentGroupId: m.studentGroupId,
    groupName: m.studentGroup.name ?? read.groupName(m.studentGroupId) ?? '',
    extraGroupIds: m.extraGroups.map((g) => g.studentGroupId),
    teacherId: m.teacherId,
    coTeacherId: m.coTeacherId,
    dayOfWeek: m.dayOfWeek,
    startTime: asClock(m.startTime),
    endTime: asClock(m.endTime),
    recurrence: m.recurrence,
    startDate: asDayOrNull(m.startDate),
    endDate: asDayOrNull(m.endDate),
    isParked: m.isParked,
  };
}
