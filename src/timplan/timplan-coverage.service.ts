import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../database/prisma.service';
import { requireSchoolId } from '../common/utils/request-context';
import { lydelseIsTioarig } from '../common/grade-numbering';
import {
  computePlannedCoverage,
  type PlannedCoverage,
  type PlannedCoverageInput,
  type PlannedPupil,
  type PlannedPupilInput,
  type PlannedVerdict,
  type PupilLine,
} from '../common/timplan-planned';
import {
  computeScheduledCoverage,
  type ScheduledCoverage,
  type ScheduledLessonInput,
  type ScheduledVerdict,
} from '../common/timplan-scheduled';
import {
  computeDeliveredCoverage,
  deliveredDatesToAsk,
  type DeliveredCoverage,
  type DeliveredVerdict,
} from '../common/timplan-delivered';
import { todayInZone } from '../common/utils/time';
import type { TimplanCoverageQueryDto, TimplanPlannedPupilsQueryDto } from './dto/timplan-coverage.dto';
import { describeDeliveredVerdict } from './timplan-delivered-messages';
import { readGrundschema } from '../publication/published-grundschema';
import { readDeliveredRows } from './timplan-delivered.sql';
import { publishBreaksOf, readPublishClosures } from './publish-context';
import { describePlannedVerdict } from './timplan-planned-messages';
import { describeScheduledVerdict } from './timplan-scheduled-messages';
import { readHomePupils, rostersOfYear, type RosterViewer } from '../year-rollover/projected-rosters';
import { ACADEMIC_YEAR_NOT_FOUND, COVERAGE_PLANNED_ADMIN_ONLY, STUDENT_GROUP_NOT_FOUND } from '../common/problems';
import { COVERAGE_LAYER_NO_GROUP_VIEW } from '../common/kept-sentences';

const asDay = (value: Date): string => value.toISOString().slice(0, 10);
const asDayOrNull = (value: Date | null): string | null => (value === null ? null : asDay(value));

/** A @db.Time back out as the wall clock it is, "HH:MM". */
const asClock = (value: Date): string => value.toISOString().slice(11, 16);

/** The layer-2 document, each verdict with its Swedish sentence. */
export interface ScheduledCoverageResponse extends Omit<ScheduledCoverage, 'verdicts'> {
  academicYearId: string;
  layer: 'scheduled';
  verdicts: (ScheduledVerdict & { message: string })[];
}

/** The layer-3 document, each verdict with its Swedish sentence. */
export interface DeliveredCoverageResponse extends Omit<DeliveredCoverage, 'verdicts'> {
  academicYearId: string;
  verdicts: (DeliveredVerdict & { message: string })[];
}

/** The layer-1 document, each verdict with its Swedish sentence. */
export interface TimplanCoverageResponse extends Omit<PlannedCoverage, 'verdicts'> {
  academicYearId: string;
  layer: 'planned';
  verdicts: (PlannedVerdict & { message: string })[];
}

/**
 * Timplanstäckning, layer 1: planerat mot timplan for one läsår.
 *
 * EVERY ROW IS READ UNDER THE CALLER'S RLS, IN ONE TRANSACTION, then handed to
 * the pure module (src/common/timplan-planned.ts) — the same arithmetic the
 * web's Mål mode repaints with. Nothing is stored: a requirement saved a
 * second ago is in the next answer.
 *
 * THE ROLE SPLIT. SCHOOL_ADMIN gets the pupil level: the listed pupils, the
 * per-class min/median/max and the pupil verdicts. TEACHER gets the group level
 * only — the module's includePupils false strips every pupil id, figure and
 * verdict. A teacher's coverage is still COMPUTED from the pupils (a class
 * carried by its språkval groups is covered when every pupil is), from
 * memberships the staff arms already let a teacher read; only the answer is
 * narrower.
 *
 * PUPIL IDS ONLY, NEVER NAMES. The response names no pupil — the web resolves
 * ids against the people it already holds — and nothing here logs one. The
 * läslogg records the ids the administrator's answer carries (TEACHING_TIME,
 * pupilsNamedBy).
 *
 * Deactivated pupils are left out: a pupil who has left the school is not
 * under anybody's timplan.
 */
/**
 * The pupils a coverage answer names, for the läslogg (TEACHING_TIME): the
 * pupil level's rows and the verdicts that name a pupil. Only the
 * administrator's answer has either; a teacher's names no pupil, so it
 * records nothing. Computed in the read's transaction, so the row says whom
 * the answer named rather than every pupil it was computed from.
 */
export function pupilsNamedBy(coverage: {
  pupils: ReadonlyArray<{ pupilId: string }> | null;
  verdicts: ReadonlyArray<{ pupilId?: string }>;
}): string[] {
  return [...(coverage.pupils ?? []).map((pupil) => pupil.pupilId), ...coverage.verdicts.map((verdict) => verdict.pupilId)].filter(
    (id): id is string => typeof id === 'string',
  );
}

/** One line of a pupil's planned timplan, with its difference from the target. */
export interface PlannedPupilFigure extends PupilLine {
  /** Planned less target; null where the plan has no target for the line. */
  deltaMinutesPerWeek: number | null;
}

/** One pupil of the drilled class: every line, not only the lines of a finding. */
export interface PlannedClassPupil extends Omit<PlannedPupil, 'lines'> {
  lines: PlannedPupilFigure[];
}

/** The planned layer's per-class pupil read: ids only, the page names them. */
export interface PlannedClassPupilsResponse {
  academicYearId: string;
  layer: 'planned';
  studentGroupId: string;
  gradeLevel: number | null;
  pupils: PlannedClassPupil[];
}

@Injectable()
export class TimplanCoverageService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * `record: false` is for a caller that reads the coverage to judge
   * something and hands out none of its pupils (the publication check, which
   * passes on group lines and the verdicts' sentences, and a pupil verdict's
   * sentence names no pupil). Every route that returns the coverage records
   * it, as StaffingLoadService.load does.
   */
  async planned(
    query: TimplanCoverageQueryDto,
    user: AuthenticatedUser,
    options: { record?: boolean } = {},
  ): Promise<TimplanCoverageResponse> {
    requireSchoolId(user);
    if (query.studentGroupId !== undefined) {
      // P2's answer has one shape, and it has no drill-down to give.
      throw new BadRequestException(
        { message: "studentGroupId: gäller lagren 'scheduled' och 'delivered'; planerat mot timplan har ingen elevvy per grupp.", code: COVERAGE_LAYER_NO_GROUP_VIEW },
      );
    }
    const includePupils = user.role === Role.SCHOOL_ADMIN;
    const coverage = await this.prisma.withRls(user, async (tx) => {
      const input = await readPlannedInput(tx, user, query.academicYearId, includePupils);
      if (!input) return null;
      const computed = computePlannedCoverage(input);
      if (options.record !== false) await recordRead(tx, 'TEACHING_TIME', pupilsNamedBy(computed), user.channel);
      return computed;
    });
    if (!coverage) throw new NotFoundException({ message: 'Läsåret finns inte.', code: ACADEMIC_YEAR_NOT_FOUND });
    return {
      academicYearId: query.academicYearId,
      layer: 'planned',
      ...coverage,
      verdicts: coverage.verdicts.map((verdict) => ({
        ...verdict,
        message: describePlannedVerdict(verdict),
      })),
    };
  }

  /**
   * The planned layer's drill-down, one class at a time: every pupil of the
   * class with every line — target, planned, the difference, the status and
   * the sources (the groups and subjects the minutes come from) — where the
   * overview lists only the pupils with a finding of their own. A pupil who
   * is short because the class is short is in the overview's `below` count and
   * nowhere else; this is where they can be read.
   *
   * The same read and the same arithmetic as planned(): readPlannedInput under
   * the caller's RLS in one transaction, then computePlannedCoverage with the
   * class as drillGroupId, so a line's min / median / max and `below` in the
   * overview are these pupils' figures (timplan-planned.drill.spec.ts). The
   * overview stays small because the pupils are fetched when a class is opened.
   *
   * SCHOOL_ADMIN only — the controller says so, and the service says it again,
   * since a teacher's coverage strips every pupil figure and this answer is
   * nothing else. Pupil ids only, as everywhere; the läslogg records every
   * pupil the answer names (TEACHING_TIME).
   */
  async plannedPupils(query: TimplanPlannedPupilsQueryDto, user: AuthenticatedUser): Promise<PlannedClassPupilsResponse> {
    requireSchoolId(user);
    if (user.role !== Role.SCHOOL_ADMIN) {
      throw new ForbiddenException({ message: 'Elevernas planerade tid läses av administratören.', code: COVERAGE_PLANNED_ADMIN_ONLY });
    }
    const read = await this.prisma.withRls(user, async (tx) => {
      const input = await readPlannedInput(tx, user, query.academicYearId, true);
      if (!input) return 'NO_YEAR' as const;
      const group = input.groups.find((entry) => entry.id === query.studentGroupId && entry.kind === 'CLASS');
      if (!group) return 'NO_CLASS' as const;
      const computed = computePlannedCoverage({ ...input, drillGroupId: group.id });
      const pupils = (computed.pupils ?? [])
        .filter((pupil) => pupil.homeGroupId === group.id)
        .map((pupil) => ({
          ...pupil,
          lines: pupil.lines.map((line) => ({
            ...line,
            deltaMinutesPerWeek:
              line.targetMinutesPerWeek === null ? null : line.plannedMinutesPerWeek - line.targetMinutesPerWeek,
          })),
        }));
      await recordRead(tx, 'TEACHING_TIME', pupilsNamedBy({ pupils, verdicts: [] }), user.channel);
      return { gradeLevel: group.gradeLevel, pupils };
    });
    if (read === 'NO_YEAR') throw new NotFoundException({ message: 'Läsåret finns inte.', code: ACADEMIC_YEAR_NOT_FOUND });
    if (read === 'NO_CLASS') throw new NotFoundException({ message: 'Klassen finns inte i läsåret.', code: STUDENT_GROUP_NOT_FOUND });
    return {
      academicYearId: query.academicYearId,
      layer: 'planned',
      studentGroupId: query.studentGroupId,
      ...read,
    };
  }

  /**
   * Layer 3, genomfört mot schemalagt. What counts as delivered is the SQL's
   * (src/timplan/timplan-delivered.sql.ts) and nowhere else; this reads, under
   * the caller's RLS in one transaction: P2's rows and rosters, the school's
   * timezone (asOfDate is the school's day, R24), the year's master lessons,
   * credits, breaks and dated class closures (what publish skips by), and the
   * aggregate statements (timplan-delivered.sql.ts). The pure module does the
   * rest.
   *
   * The roles as layers 1 and 2: the admin gets the pupil level and, with
   * studentGroupId, every pupil of the group; a teacher gets the group level,
   * the drill-down's detail included, and no pupil id. No calendar at all is
   * 200 with one notice; no timplan is needed.
   */
  async delivered(
    query: TimplanCoverageQueryDto,
    user: AuthenticatedUser,
  ): Promise<DeliveredCoverageResponse> {
    requireSchoolId(user);
    const includePupils = user.role === Role.SCHOOL_ADMIN;
    const now = new Date();
    const coverage = await this.prisma.withRls(user, async (tx) => {
      const planned = await readPlannedInput(tx, user, query.academicYearId, includePupils);
      if (!planned) return null;
      const school = await tx.academicYear.findUnique({
        where: { id: query.academicYearId },
        select: { school: { select: { timezone: true } } },
      });
      const timezone = school?.school?.timezone ?? 'Europe/Stockholm';
      const asOfDate = asDay(todayInZone(timezone, now));
      const window = {
        schoolId: requireSchoolId(user),
        academicYearId: query.academicYearId,
        yearStart: planned.year.startDate,
        yearEnd: planned.year.endDate,
        asOf: now,
      };
      // A teacher in a DRAFT school reads the published grundschema, and the
      // calendar on its published key (published-grundschema.ts).
      const { rows: masters, source } = await readGrundschema(
        tx,
        { role: user.role, schoolId: requireSchoolId(user) },
        query.academicYearId,
        () =>
          tx.masterLesson.findMany({
            where: { academicYearId: query.academicYearId },
            select: {
              id: true,
              studentGroupId: true,
              subjectId: true,
              teacherId: true,
              coTeacherId: true,
              dayOfWeek: true,
              startTime: true,
              endTime: true,
              recurrence: true,
              startDate: true,
              endDate: true,
              isParked: true,
              extraGroups: { select: { studentGroupId: true } },
              participants: { select: { studentId: true } },
            },
            orderBy: { id: 'asc' },
          }),
        { timezone },
      );
      const credits = await tx.timplanCredit.findMany({
        where: { academicYearId: query.academicYearId },
        select: {
          id: true,
          date: true,
          minutes: true,
          subjectId: true,
          studentGroupId: true,
          minGradeLevel: true,
          maxGradeLevel: true,
          name: true,
          // Handed off by a bulk avbokning: kept out of the schedule gap
          // (TimplanCreditRow.fromCancellationBatch). A count inside this
          // statement, not a relation load of its own.
          _count: { select: { batchLinks: true } },
        },
        orderBy: [{ date: 'asc' }, { id: 'asc' }],
      });
      // What publish skips by besides the lov: dated closures of a class or an årskurs.
      const closures = await readPublishClosures(tx, window);
      const breaks = publishBreaksOf(planned.closures);
      const creditRows = credits.map(({ _count, ...row }) => ({
        ...row,
        date: asDay(row.date),
        ...((_count?.batchLinks ?? 0) > 0 ? { fromCancellationBatch: true } : {}),
      }));
      const rows = await readDeliveredRows(
        tx,
        window,
        deliveredDatesToAsk(creditRows, breaks, planned.year, asOfDate),
        source.kind === 'PUBLISHED' ? { publicationId: source.publicationId } : null,
      );
      const computed = computeDeliveredCoverage({
        planned,
        audiences: rows.audiences,
        horizon: rows.horizon,
        dates: rows.dates,
        masterLessons: masters.map((row) => ({
          id: row.id,
          studentGroupId: row.studentGroupId,
          subjectId: row.subjectId,
          extraGroupIds: row.extraGroups.map((entry) => entry.studentGroupId),
          studentIds: row.participants.map((entry) => entry.studentId),
          teacherId: row.teacherId,
          coTeacherId: row.coTeacherId,
          dayOfWeek: row.dayOfWeek,
          startTime: asClock(row.startTime),
          endTime: asClock(row.endTime),
          recurrence: row.recurrence,
          startDate: asDayOrNull(row.startDate),
          endDate: asDayOrNull(row.endDate),
          isParked: row.isParked,
        })),
        publish: { breaks, closures, timezone },
        credits: creditRows,
        asOf: now.toISOString(),
        asOfDate,
        published: rows.published,
        publishedDays: rows.publishedDays,
        drillGroupId: query.studentGroupId ?? null,
      });
      await recordRead(tx, 'TEACHING_TIME', pupilsNamedBy(computed), user.channel);
      return computed;
    });
    if (!coverage) throw new NotFoundException({ message: 'Läsåret finns inte.', code: ACADEMIC_YEAR_NOT_FOUND });
    return {
      academicYearId: query.academicYearId,
      ...coverage,
      verdicts: coverage.verdicts.map((verdict) => ({
        ...verdict,
        message: describeDeliveredVerdict(verdict),
      })),
    };
  }

  /**
   * Layer 2 — see readScheduledInput for what is read and who sees what.
   * `record: false` as for planned().
   */
  async scheduled(
    query: TimplanCoverageQueryDto,
    user: AuthenticatedUser,
    options: { record?: boolean } = {},
  ): Promise<ScheduledCoverageResponse> {
    requireSchoolId(user);
    const includePupils = user.role === Role.SCHOOL_ADMIN;
    const coverage = await this.prisma.withRls(user, async (tx) => {
      const input = await readScheduledInput(tx, user, query.academicYearId, includePupils);
      if (!input) return null;
      const { planned, lessons } = input;
      const computed = computeScheduledCoverage({
        year: planned.year,
        closures: planned.closures,
        subjects: planned.subjects,
        groups: planned.groups,
        requirements: planned.requirements,
        lessons,
        pupils: planned.pupils,
        includePupils,
        drillGroupId: includePupils ? (query.studentGroupId ?? null) : null,
      });
      if (options.record !== false) await recordRead(tx, 'TEACHING_TIME', pupilsNamedBy(computed), user.channel);
      return computed;
    });
    if (!coverage) throw new NotFoundException({ message: 'Läsåret finns inte.', code: ACADEMIC_YEAR_NOT_FOUND });
    return {
      academicYearId: query.academicYearId,
      layer: 'scheduled',
      ...coverage,
      verdicts: coverage.verdicts.map((verdict) => ({
        ...verdict,
        message: describeScheduledVerdict(verdict),
      })),
    };
  }
}

/**
 * Layer 2, schemalagt mot planerat: the year's grundschema against its
 * timplansposter (src/common/timplan-scheduled.ts). P2's rows and rosters
 * through readPlannedInput, unchanged, plus the year's master lessons — parked
 * ones included, for the tray's minutes — in the same transaction.
 *
 * The roles as layer 1: SCHOOL_ADMIN gets the pupil level and, with
 * studentGroupId, every pupil of that group; TEACHER gets the group level,
 * studentGroupId or not (includePupils false strips every pupil id). No
 * timplan is needed — target columns belong to layer 1 — and a year without a
 * grundschema answers 200 with TIMPLAN_SCHEDULE_NONE.
 */
export async function readScheduledInput(
  tx: Prisma.TransactionClient,
  viewer: RosterViewer & { schoolId?: string | null },
  academicYearId: string,
  includePupils: boolean,
): Promise<{ planned: PlannedCoverageInput; lessons: ScheduledLessonInput[] } | null> {
  const planned = await readPlannedInput(tx, viewer, academicYearId, includePupils);
  if (!planned) return null;
  const live = () => tx.masterLesson.findMany({
    where: { academicYearId },
    select: {
      id: true,
      studentGroupId: true,
      subjectId: true,
      startTime: true,
      endTime: true,
      recurrence: true,
      startDate: true,
      endDate: true,
      isParked: true,
      extraGroups: { select: { studentGroupId: true } },
      participants: { select: { studentId: true } },
    },
    orderBy: { id: 'asc' },
  });
  // A teacher in a DRAFT school reads the published grundschema (published-grundschema.ts).
  const rows = viewer.schoolId
    ? (await readGrundschema(tx as PrismaClient, { role: viewer.role, schoolId: viewer.schoolId }, academicYearId, live)).rows
    : await live();
  return {
    planned,
    lessons: rows.map((row) => ({
      id: row.id,
      studentGroupId: row.studentGroupId,
      subjectId: row.subjectId,
      startTime: asClock(row.startTime),
      endTime: asClock(row.endTime),
      recurrence: row.recurrence,
      startDate: asDayOrNull(row.startDate),
      endDate: asDayOrNull(row.endDate),
      isParked: row.isParked,
      extraGroupIds: row.extraGroups.map((entry) => entry.studentGroupId),
      studentIds: row.participants.map((entry) => entry.studentId),
    })),
  };
}

/**
 * Whether a läsår's rosters are read from the class history (timplan P4):
 * a year that is not the active one and began before it. Structural, like
 * rostersOfYear's basis — never by today — and it covers both chains (R4)
 * and schools that never roll over but move pupils by hand (R2's past
 * years). rostersOfYear and the routes reaching it are untouched: the
 * enrolment basis is decided here, in the reader of planned and delivered
 * time, and only when the history has rows for the year.
 */
export function enrolmentBasisOf(
  year: { isActive: boolean; startDate: Date | string },
  activeYear: { startDate: Date | string } | null | undefined,
): boolean {
  if (year.isActive || !activeYear) return false;
  const day = (value: Date | string) => (typeof value === 'string' ? value : asDay(value));
  return day(year.startDate) < day(activeYear.startDate);
}

/**
 * The year's rows, as the pure module wants them. Null when RLS hides the
 * year. One statement after another in the caller's transaction (a
 * transaction is one connection; see load-input.ts on Promise.all).
 */
export async function readPlannedInput(
  tx: Prisma.TransactionClient,
  viewer: RosterViewer,
  academicYearId: string,
  includePupils: boolean,
): Promise<PlannedCoverageInput | null> {
  const year = await tx.academicYear.findUnique({
    where: { id: academicYearId },
    select: { startDate: true, endDate: true, isActive: true, predecessorId: true, gradeNumbering: true },
  });
  if (!year) return null;
  // A past year with class history reads ITS rosters (timplan P4): each
  // pupil's last segment that year is their home class, and a pupil
  // deactivated since still sat there, so is counted. A past year the
  // history says nothing about reads today's rosters, as before, and P3
  // says so (TIMPLAN_DELIVERED_PAST_YEAR_ROSTERS). The active year asks
  // nothing more.
  //
  // Only segments holding a day of the year count, the stage view's
  // clipToYear rule: the trigger opens a pupil placed in an ENDED year's
  // class at endDate + 1 (a straggler, in the summer before the activation
  // moves them on), so that pupil never sat a day of it.
  let enrolled: { studentId: string; studentGroupId: string | null }[] | null = null;
  if (!year.isActive) {
    const active = await tx.academicYear.findFirst({ where: { isActive: true }, select: { startDate: true } });
    if (enrolmentBasisOf(year, active)) {
      const first = asDay(year.startDate);
      const last = asDay(year.endDate);
      const segments = (
        await tx.studentEnrollment.findMany({
          where: { academicYearId },
          select: { studentId: true, studentGroupId: true, validFrom: true, validTo: true },
          orderBy: [{ studentId: 'asc' }, { validFrom: 'asc' }],
        })
      ).filter((segment) => asDay(segment.validFrom) <= last && (segment.validTo === null || asDay(segment.validTo) > first));
      if (segments.length > 0) enrolled = segments.map(({ studentId, studentGroupId }) => ({ studentId, studentGroupId }));
    }
  }
  // The pupils as the year's activation would place them, for a rolled year
  // not yet activated (projected-rosters.ts).
  const basis = enrolled ? null : await rostersOfYear(tx, viewer, academicYearId, year);

  const { attachments, plans, subjects, groups, requirements, closures } = await readPlannedRows(tx, academicYearId);

  const classIds = groups.filter((g) => g.kind === 'CLASS').map((g) => g.id);
  const teachingIds = groups.filter((g) => g.kind === 'TEACHING_GROUP').map((g) => g.id);
  // From the history: the last segment each pupil had in the year (ordered by
  // validFrom), its class or none (a class since deleted).
  const lastHome = new Map<string, string | null>();
  for (const segment of enrolled ?? []) lastHome.set(segment.studentId, segment.studentGroupId);
  const homes = enrolled
    ? [...lastHome].map(([id, studentGroupId]) => ({ id, studentGroupId }))
    : classIds.length === 0
      ? []
      : await readHomePupils(tx, basis!, { role: 'STUDENT', isActive: true }, classIds);
  const memberships =
    teachingIds.length === 0
      ? []
      : await tx.studentGroupMember.findMany({
          where: enrolled
            ? { studentGroupId: { in: teachingIds }, studentId: { in: [...lastHome.keys()] } }
            : { studentGroupId: { in: teachingIds }, student: { isActive: true } },
          select: { studentId: true, studentGroupId: true },
        });

  const pupils = new Map<string, PlannedPupilInput>();
  for (const row of homes) {
    pupils.set(row.id, { id: row.id, homeGroupId: row.studentGroupId, groupIds: [] });
  }
  for (const row of memberships) {
    const pupil = pupils.get(row.studentId) ?? { id: row.studentId, homeGroupId: null, groupIds: [] };
    pupil.groupIds.push(row.studentGroupId);
    pupils.set(row.studentId, pupil);
  }

  return {
    year: { startDate: asDay(year.startDate), endDate: asDay(year.endDate) },
    gradeNumbering: year.gradeNumbering,
    closures,
    plans,
    attachments,
    subjects,
    groups,
    requirements,
    pupils: [...pupils.values()],
    includePupils,
    ...(enrolled ? { rostersFrom: 'ENROLLMENT' as const } : {}),
  };
}

/**
 * P2's rows of a year without its pupils: the attachments and their plans,
 * the school's subjects, the year's groups, timplansposter and lov. Shared by
 * readPlannedInput (which adds the rosters) and the stage totals (timplan P4,
 * whose rosters are the class history's), so both read the same rows in the
 * same statements. Six or seven statements in the caller's transaction.
 */
export async function readPlannedRows(
  tx: Prisma.TransactionClient,
  academicYearId: string,
): Promise<Omit<PlannedCoverageInput, 'year' | 'pupils' | 'includePupils' | 'rostersFrom'>> {
  const attachments = await tx.academicYearTimplan.findMany({
    where: { academicYearId },
    select: { gradeLevel: true, localTimplanId: true },
  });
  const planIds = [...new Set(attachments.map((row) => row.localTimplanId))];
  const plans =
    planIds.length === 0
      ? []
      : await tx.localTimplan.findMany({
          where: { id: { in: planIds } },
          select: {
            id: true,
            name: true,
            status: true,
            entries: { select: { subjectId: true, gradeLevel: true, minutesPerWeek: true } },
            nationalVersion: { select: { appliesFromCohortTerm: true } },
          },
        });
  const subjectRows = await tx.subject.findMany({
    select: { id: true, name: true, nationalCode: true, countsTowardTimplan: true },
  });
  // The ämnesgrupp of each national code that has one (BI under NO, GE under
  // SO), one more statement: the children only, seven rows of a reference
  // table, which P1 and Stadium read in full beside this. A line is keyed on
  // the top code (common/timplan-planned.ts). Prisma reads a relation in a
  // second statement of its own here, so naming the relation in the subjects'
  // select would cost the same and hide it.
  const parentOf = new Map(
    (
      await tx.nationalSubject.findMany({
        where: { parentCode: { not: null } },
        select: { code: true, parentCode: true },
      })
    ).map((row) => [row.code, row.parentCode]),
  );
  const groups = await tx.studentGroup.findMany({
    where: { academicYearId },
    select: { id: true, name: true, kind: true, gradeLevel: true, replacesSubjectId: true, halfOfId: true },
  });
  const requirements = await tx.teachingRequirement.findMany({
    where: { academicYearId },
    select: {
      id: true,
      studentGroupId: true,
      subjectId: true,
      lessonsPerWeek: true,
      minutesPerLesson: true,
      lessonLengths: true,
      recurrence: true,
      startDate: true,
      endDate: true,
    },
    orderBy: { id: 'asc' },
  });
  const breaks = await tx.schoolBreak.findMany({
    where: { academicYearId },
    select: { startDate: true, endDate: true, minGradeLevel: true, maxGradeLevel: true },
  });

  return {
    closures: breaks.map((row) => ({
      startDate: asDay(row.startDate),
      endDate: asDay(row.endDate),
      minGradeLevel: row.minGradeLevel,
      maxGradeLevel: row.maxGradeLevel,
    })),
    // Each plan says which numbering its rows are in (its lydelse's), so an
    // årskurs reads the row of its own årskull (planRowOfInput).
    plans: plans.map(({ nationalVersion, ...plan }) => ({
      ...plan,
      tioarig: lydelseIsTioarig(nationalVersion.appliesFromCohortTerm),
    })),
    attachments,
    // The parent on the subjects that have one only, as the groups' fields
    // below: every other subject reaches the modules as it always did.
    subjects: subjectRows.map((subject) => {
      const parentCode = subject.nationalCode === null ? undefined : parentOf.get(subject.nationalCode);
      return parentCode ? { ...subject, parentCode } : subject;
    }),
    // Ersättande grupper: the subject a teaching group's members leave, on the
    // groups that replace one (common/replacing-groups.ts) — the pupil lines
    // of P2, layer 2, P3 and P4 apply THE RULE with it — and the class of a
    // half, on halves, since every other teaching group keeps its members on
    // its own rows (keptByOf). Left off every other group, so a school without
    // either hands the modules the rows it always did.
    groups: groups.map(({ replacesSubjectId, halfOfId, ...group }) => ({
      ...group,
      ...(replacesSubjectId ? { replacesSubjectId } : {}),
      ...(halfOfId ? { halfOfId } : {}),
    })),
    requirements: requirements.map((row) => ({
      ...row,
      startDate: asDayOrNull(row.startDate),
      endDate: asDayOrNull(row.endDate),
    })),
  };
}
